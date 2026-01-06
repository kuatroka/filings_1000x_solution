# Tasks: Check x1000 Multiplier

## 1. Detection Engine

- [x] 1.1 Create config.py with paths and thresholds
- [x] 1.2 Implement filename parser (extract CIK, accession, date, quarter)
- [x] 1.3 Implement Strategy 1: Adjacent Quarter Comparison
- [x] 1.4 Implement Strategy 2: Consolidated View Comparison
- [x] 1.5 Implement Strategy 3: Value/Shares Ratio Analysis
- [x] 1.6 Implement Strategy 4: Statistical Outlier Detection
- [x] 1.7 Implement Strategy 5: Absolute Value Heuristics
- [x] 1.8 Implement weighted voting algorithm for final decision
- [x] 1.9 Create main runner script with dry-run support

## 2. Visual Dashboard (Bun + HTML/JS + ECharts)

- [x] 2.1 Create Bun server to serve static files and API endpoints
- [x] 2.2 Implement API endpoint to list CIKs with ANTIGRAVITY files
- [x] 2.3 Implement API endpoint to get quarterly data for a CIK
- [x] 2.4 Create index.html with CIK selector dropdown
- [x] 2.5 Integrate ECharts for time series visualization
- [x] 2.6 Add red markers for ANTIGRAVITY quarters
- [x] 2.7 Add orange projection showing x1000 effect
- [x] 2.8 Add summary statistics panel

## 3. File Processing

- [x] 3.1 Create output directory structure
- [x] 3.2 Implement file copy for no_change files
- [x] 3.3 Implement x1000 correction and save for corrected files
- [x] 3.4 Implement copy to unclear folder for manual review
- [x] 3.5 Generate JSON analysis report
- [x] 3.6 Generate CSV summary report

## 4. Testing & Validation

- [ ] 4.1 Run dry-run on sample of 50 files
- [ ] 4.2 Validate detection accuracy with visual dashboard
- [ ] 4.3 Run full detection on all ANTIGRAVITY files
- [ ] 4.4 Review unclear files manually via dashboard

---

## How to Run

### Detection Engine (Python + DuckDB)

```bash
# Install dependencies
pip install duckdb

# Dry run on sample
python run_detection.py --sample 50 --dry-run

# Full run
python run_detection.py
```

### Visual Dashboard (Bun + DuckDB)

```bash
cd dashboard
bun run start
# Open http://localhost:3005
```

**Note:** Dashboard requires `duckdb` Python package for parquet reading.
