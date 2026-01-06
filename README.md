# SEC 13F x1000 Detector

Tools to identify and correct SEC 13F filings where values need to be multiplied by 1000.

## Architecture (v2.0 - Unified)

The system now uses a **single TypeScript/Bun codebase** for both CLI and Dashboard:

```
filings_1000x_solution/
├── src/
│   ├── detection-engine.ts  # SINGLE SOURCE OF TRUTH for detection logic
│   ├── state-manager.ts     # SQLite state (shared between CLI & Dashboard)
│   ├── parquet-utils.ts     # DuckDB parquet operations
│   ├── types.ts             # Shared TypeScript types
│   └── cli.ts               # CLI for batch processing
├── dashboard/
│   └── server.ts            # Dashboard API (uses detection-engine)
├── dashboard-mosaic/        # React frontend with ECharts
└── data/
    └── x1000_state/         # Shared SQLite state database
```

## Quick Start

### Dashboard (Interactive Mode)

```bash
# Terminal 1: Start API server
bun run dashboard

# Terminal 2: Start React frontend
cd dashboard-mosaic && bun run dev

# Open: http://localhost:5173
```

### CLI (Batch Mode)

```bash
# Analyze all files
bun run analyze

# Analyze specific CIK
bun run cli analyze --cik 1000097

# Process files (apply x1000)
bun run cli process --dry-run    # Preview
bun run cli process              # Execute

# Check status
bun run status

# Revert an operation
bun run cli revert 1000097-xxx.parquet
```

## Detection Strategies

The unified detection engine (`src/detection-engine.ts`) uses multiple strategies to evaluate **each file individually**, ordered by reliability:

| Strategy | Description |
|----------|-------------|
| **M** | **Market price consensus** - Compare per-CUSIP prices against market-wide median prices from all SEC filers. Most reliable strategy. |
| A0 | Same-quarter verified match - Compare against verified filing for the same quarter |
| B0 | x1000 matches same-quarter verified |
| A | Check if value is already correct (0.1x-10x of verified median) |
| B | Check if value×1000 aligns with verified median |
| C | Price-per-share comparison (1000x smaller = needs x1000) |
| D | Adjacent quarter comparison (forward - next quarter) |
| E | Adjacent quarter comparison (backward - previous quarter) |
| F | Absolute value sanity check (very low vs high verified) |

### Market Price Consensus (Strategy M)

The primary detection method compares each filing's per-CUSIP prices against market-wide median prices:

1. For each CUSIP in the filing, calculate: `ratio = file_price / market_median_price`
2. If most ratios are ~0.001 (prices 1000x lower than market), the file needs x1000
3. If most ratios are ~1 (prices match market), the file is correct
4. Confidence is weighted by `count_ciks_per_cusip_per_quarter` (how many filers reported that CUSIP)

**Data source**: `/Users/yo_macbook/Documents/app_data/MASTER_DATA/MD_02_CUSIP/MD_02_CONSO_MEDIAN_PRICES_SPLITS/MD_02_CONSO_MEDIAN_PRICES_SPLITS_FILE.parquet`

**Key improvements**:
- Uses market-wide consensus pricing (most robust)
- Doesn't depend on the CIK having historical data
- Handles CIKs with shrinking portfolios correctly
- Per-CUSIP comparison catches partial corrections

## Shared State

Both CLI and Dashboard share a SQLite database (`data/x1000_state/state.db`) that tracks:

- **File status**: pending, needs_x1000, correct, processed, etc.
- **Operations log**: All x1000/divide operations with timestamps
- **CIK status**: Completion percentage per CIK

This ensures:
- Files processed via CLI don't appear in Dashboard
- Files processed via Dashboard don't get re-processed by CLI
- All operations can be reverted from either interface

## CLI Commands

```bash
bun run src/cli.ts <command> [options]

Commands:
  analyze              Analyze files, move ZEROEMPTY files, show detection results
  process              Apply x1000 to files that need it
  status               Show processing status summary
  revert <filename>    Revert last operation on a file
  list-operations      List recent operations

Options:
  --cik <number>       Only process specific CIK
  --dry-run            Show what would be done without doing it
                       (for analyze: won't move ZEROEMPTY files)
  --skip-processed     Skip already processed files (default: true)
  --sample <number>    Only process N files/CIKs (for testing)
  --help               Show help
```

### CLI Usage Examples

```bash
# Analyze all files and detect x1000 issues
bun run analyze

# Analyze with dry-run (preview ZEROEMPTY moves without actually moving)
bun run cli analyze --dry-run

# Analyze specific CIK
bun run cli analyze --cik 1000097

# Analyze only first 10 CIKs (for testing)
bun run cli analyze --sample 10

# Preview what would be processed (x1000 applied)
bun run cli process --dry-run

# Apply x1000 to all files that need it
bun run cli process

# Apply x1000 to specific CIK only
bun run cli process --cik 1000097

# Check processing status
bun run status

# List recent operations
bun run cli list-operations

# Revert the last operation on a specific file
bun run cli revert 1000097-xxx.parquet
```

### ZEROEMPTY Detection

During `analyze`, files where ALL cusips equal 'ZEROEMPTY' are automatically moved to:
```
data/ANTIGRAVITY_FINAL_x1000_ZEROEMPTY_1_CUSIP/
```

Use `--dry-run` to preview which files would be moved without actually moving them.

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/ciks` | GET | List all CIKs with file counts |
| `/api/cik/:cik` | GET | Get verified & antigravity data for CIK |
| `/api/detect` | POST | Run detection for a CIK |
| `/api/apply-x1000` | POST | Apply x1000 to files |
| `/api/divide-1000` | POST | Divide files by 1000 |
| `/api/revert` | POST | Revert last operation on file |
| `/api/operations` | GET | Get operation history |
| `/api/processed-ciks` | GET | Get CIKs that have been processed |
| `/api/status` | GET | Get system status summary |

## Data Directories

| Directory | Description |
|-----------|-------------|
| `ANTIGRAVITY_FINAL_CLEAN_SCHEMA` | Source parquet files (modified in-place) |
| `FILINGS_PARQ_MISSING_BATCH_1` | Verified filings for reference |
| `x1000_state/` | SQLite database for shared state |

## Detection Thresholds

Configured in `src/detection-engine.ts`:

| Parameter | Default | Description |
|-----------|---------|-------------|
| `RATIO_LOW` | 0.1 | Value correct if 0.1x-10x of reference |
| `RATIO_HIGH` | 10 | Upper bound for "correct" ratio |
| `PPS_RATIO_LOW` | 500 | Price-per-share indicates x1000 if 500-2000x |
| `PPS_RATIO_HIGH` | 2000 | Upper bound for PPS ratio |
| `MIN_VERIFIED_VALUE` | $10M | Minimum for "trustworthy" verified |
| `MIN_VERIFIED_PPS` | $1 | Minimum price-per-share |
