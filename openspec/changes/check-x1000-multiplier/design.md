# Design: x1000 Detection Architecture

## Technology Stack

| Component | Technology | Rationale |
|-----------|------------|-----------|
| Detection Engine | Python + pandas | Best for parquet file handling |
| Web Server | Bun | Fast, simple, modern JS runtime |
| Frontend | Plain HTML/JS | Minimal complexity |
| Charting | ECharts | Lightweight, performant, good for time series |

## Data Flow

```
┌─────────────────────────────────────────────────────────────┐
│                    Detection Pipeline                        │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ANTIGRAVITY_FINAL_CLEAN_SCHEMA                             │
│         │                                                    │
│         ▼                                                    │
│  ┌─────────────┐    ┌──────────────┐    ┌────────────────┐  │
│  │   Strategy  │    │   Strategy   │    │    Strategy    │  │
│  │   Adjacent  │    │ Consolidated │    │  Value/Shares  │  │
│  │   Quarter   │    │    View      │    │     Ratio      │  │
│  └──────┬──────┘    └──────┬───────┘    └───────┬────────┘  │
│         │                  │                     │           │
│         └──────────┬───────┴─────────────────────┘           │
│                    ▼                                         │
│           ┌───────────────┐                                  │
│           │   Weighted    │                                  │
│           │    Voting     │                                  │
│           └───────┬───────┘                                  │
│                   │                                          │
│         ┌─────────┼─────────┐                               │
│         ▼         ▼         ▼                               │
│    corrected/  no_change/  unclear/                         │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

## API Endpoints (Bun Server)

| Endpoint | Method | Response |
|----------|--------|----------|
| `/` | GET | Serve index.html |
| `/api/ciks` | GET | List of CIKs with ANTIGRAVITY files |
| `/api/cik/:id` | GET | Quarterly data for CIK |
| `/api/summary` | GET | Overall analysis summary |

## ECharts Configuration

- Line chart with log scale Y-axis (to show both magnitudes)
- Series 1: Verified filings (blue line)
- Series 2: ANTIGRAVITY values (red scatter)
- Series 3: ANTIGRAVITY × 1000 projection (orange scatter)
- Tooltip showing filename and values
- Legend for series toggle

## File Naming Convention

```
{CIK}-{ACCESSION}-{YY}-{SEQ}-{YYYY}-{MM}-{DD}.parquet
  │       │        │    │      │     │    │
  │       │        │    │      └─────┴────┴── Filing date
  │       │        │    └── Sequence number
  │       │        └── Filing year (2-digit)
  │       └── SEC accession number prefix
  └── Central Index Key (hedge fund ID)
```

## Quarter Calculation

```python
month = int(date_str.split('-')[1])
quarter = 'Q1' if month <= 3 else 'Q2' if month <= 6 else 'Q3' if month <= 9 else 'Q4'
```
