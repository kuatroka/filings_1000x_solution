# Proposal: Check if x1000 Multiplier is Needed for SEC 13F Filings

## Summary

Automate the detection and correction of SEC 13F filings where values need to be multiplied by 1000 to represent actual dollar amounts.

## Problem Statement

Files in `ANTIGRAVITY_FINAL_CLEAN_SCHEMA` folder contain recently processed SEC 13F filings. Some of these filings have values that were represented in thousands in the original filing, requiring each row's value to be multiplied by 1000 to display the actual amount.

**Key constraints:**
- It's either ALL rows need x1000 or NONE (per file)
- Some files are correct, some need correction
- Need automated solution for future batches

## Data Sources

| Directory | Purpose | Access |
|-----------|---------|--------|
| `ANTIGRAVITY_FINAL_CLEAN_SCHEMA` | Files to check | READ-ONLY |
| `CONS_CIK_MISSING_BATCH_1` | Consolidated CIK data (verified) | READ-ONLY |
| `FILINGS_PARQ_MISSING_BATCH_1` | Raw quarterly filings (verified) | READ-ONLY |
| `TR_02_1_FILINGS_PARQ` | Complete reference dataset | READ-ONLY |
| `ANTIGRAVITY_FINAL_x1000` | Output directory | WRITE |

## Proposed Solution

### Detection Strategies

1. **Adjacent Quarter Comparison** (Weight: 1.5)
   - Compare total value with previous/next quarter for same CIK
   - Ratio 500-1500x indicates x1000 needed

2. **Consolidated View Comparison** (Weight: 2.0)
   - Direct comparison with verified consolidated data for same quarter
   - Highest confidence strategy

3. **Value/Shares Ratio Analysis** (Weight: 1.8)
   - Compare value/shares ratios against 450K+ reference filings
   - If >70% of rows indicate x1000 needed, apply correction

4. **Statistical Outlier Detection** (Weight: 1.0)
   - Z-score analysis of quarterly time series
   - Flag values that normalize with x1000 multiplier

5. **Absolute Value Heuristics** (Weight: 1.2)
   - Total < $500K or avg per holding < $10K suggests x1000 needed
   - Placeholder values (value=1) indicate data issues

### Visual Dashboard

- Simple HTML/JS app with Bun backend
- ECharts for time series visualization
- Select CIK, view all quarters, highlight ANTIGRAVITY files in red
- Orange projection shows x1000 effect for visual confirmation

### Output Structure

```
ANTIGRAVITY_FINAL_x1000/
├── corrected/     # Files with x1000 applied
├── no_change/     # Files already correct
├── unclear/       # Need manual review
└── reports/       # JSON + CSV analysis reports
```

## Decision Algorithm

1. Run all 5 strategies on each file
2. Weight votes by strategy weight × confidence
3. Final decision:
   - vote_x1000 > 60% → Apply x1000
   - vote_no_change > 60% → No change
   - Otherwise → Manual review (unclear)

## Success Criteria

- Automated detection accuracy > 90%
- Unclear rate < 10% (requiring manual review)
- Visual dashboard enables 5-second verification per CIK
