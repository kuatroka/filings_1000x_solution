/**
 * Parquet file utilities using native DuckDB (@duckdb/node-api).
 *
 * No Python subprocess needed - uses DuckDB directly in Bun.
 */

import { DuckDBInstance } from "@duckdb/node-api";
import { existsSync } from "fs";
import { join } from "path";

// Singleton DuckDB instance
let dbInstance: Awaited<ReturnType<typeof DuckDBInstance.create>> | null = null;

async function getDB() {
  if (!dbInstance) {
    dbInstance = await DuckDBInstance.create();
  }
  return dbInstance;
}

export interface ParquetFileStats {
  totalValue: number;
  rowCount: number;
  medianPricePerShare: number | null;
}

/**
 * Execute a DuckDB query and return results as array of objects.
 */
export async function queryParquet(query: string): Promise<any[]> {
  const db = await getDB();
  const connection = await db.connect();

  try {
    const reader = await connection.runAndReadAll(query);
    const rows = reader.getRows();
    const columns = reader.columnNames();

    // Convert to array of objects
    return rows.map(row => {
      const obj: any = {};
      columns.forEach((col, i) => {
        obj[col] = row[i];
      });
      return obj;
    });
  } finally {
    connection.closeSync();
  }
}

/**
 * Execute a DuckDB command (for write operations).
 */
export async function executeDuckDB(command: string): Promise<{ success: boolean; error?: string }> {
  const db = await getDB();
  const connection = await db.connect();

  try {
    await connection.run(command);
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  } finally {
    connection.closeSync();
  }
}

/**
 * Get file statistics from a parquet file.
 */
export async function getFileStats(filePath: string): Promise<ParquetFileStats> {
  const result = await queryParquet(`
    SELECT
      COALESCE(SUM(value), 0) as total_value,
      COUNT(*) as row_count,
      MEDIAN(CASE WHEN shares > 0 THEN CAST(value AS DOUBLE) / shares ELSE NULL END) as median_price_per_share
    FROM read_parquet('${filePath}')
  `);

  if (result.length === 0) {
    return { totalValue: 0, rowCount: 0, medianPricePerShare: null };
  }

  return {
    totalValue: Number(result[0].total_value),
    rowCount: Number(result[0].row_count),
    medianPricePerShare: result[0].median_price_per_share != null
      ? Number(result[0].median_price_per_share)
      : null
  };
}

/**
 * Apply x1000 multiplication to a parquet file (in-place).
 */
export async function applyX1000ToFile(
  filePath: string
): Promise<{ success: boolean; originalValue?: number; newValue?: number; error?: string }> {
  if (!existsSync(filePath)) {
    return { success: false, error: `File not found: ${filePath}` };
  }

  const dir = filePath.substring(0, filePath.lastIndexOf('/'));
  const filename = filePath.substring(filePath.lastIndexOf('/') + 1);
  const tempPath = join(dir, `_temp_${filename}`);

  try {
    // Get original value
    const originalResult = await queryParquet(
      `SELECT COALESCE(SUM(value), 0) as total FROM read_parquet('${filePath}')`
    );
    const originalValue = originalResult.length > 0 ? Number(originalResult[0].total) : 0;

    // Apply x1000 and write to temp file
    const result = await executeDuckDB(`
      COPY (
        SELECT * REPLACE (value * 1000 AS value)
        FROM read_parquet('${filePath}')
      ) TO '${tempPath}' (FORMAT PARQUET)
    `);

    if (!result.success) {
      return { success: false, error: result.error };
    }

    // Replace original with temp using Bun's shell
    const proc = Bun.spawn(["mv", tempPath, filePath]);
    await proc.exited;

    // Get new value
    const newResult = await queryParquet(
      `SELECT COALESCE(SUM(value), 0) as total FROM read_parquet('${filePath}')`
    );
    const newValue = newResult.length > 0 ? Number(newResult[0].total) : 0;

    return { success: true, originalValue, newValue };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/**
 * Apply /1000 division to a parquet file (in-place).
 */
export async function divideBy1000ToFile(
  filePath: string
): Promise<{ success: boolean; originalValue?: number; newValue?: number; error?: string }> {
  if (!existsSync(filePath)) {
    return { success: false, error: `File not found: ${filePath}` };
  }

  const dir = filePath.substring(0, filePath.lastIndexOf('/'));
  const filename = filePath.substring(filePath.lastIndexOf('/') + 1);
  const tempPath = join(dir, `_temp_${filename}`);

  try {
    // Get original value
    const originalResult = await queryParquet(
      `SELECT COALESCE(SUM(value), 0) as total FROM read_parquet('${filePath}')`
    );
    const originalValue = originalResult.length > 0 ? Number(originalResult[0].total) : 0;

    // Apply /1000 and write to temp file
    const result = await executeDuckDB(`
      COPY (
        SELECT * REPLACE (CAST(value / 1000 AS BIGINT) AS value)
        FROM read_parquet('${filePath}')
      ) TO '${tempPath}' (FORMAT PARQUET)
    `);

    if (!result.success) {
      return { success: false, error: result.error };
    }

    // Replace original with temp
    const proc = Bun.spawn(["mv", tempPath, filePath]);
    await proc.exited;

    // Get new value
    const newResult = await queryParquet(
      `SELECT COALESCE(SUM(value), 0) as total FROM read_parquet('${filePath}')`
    );
    const newValue = newResult.length > 0 ? Number(newResult[0].total) : 0;

    return { success: true, originalValue, newValue };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/**
 * Parse filename to extract CIK, date, quarter, and accession number.
 */
export function parseFilename(filename: string): {
  cik: number;
  date: string;
  quarter: string;
  accessionNumber: string;
} {
  // Filename format: CIK-ACCESSION_PART1-ACCESSION_PART2-ACCESSION_PART3-YEAR-MONTH-DAY.parquet
  // Example: 1000097-0000919574-01-501191-2001-11-14.parquet
  const parts = filename.replace('.parquet', '').split('-');
  const cik = parseInt(parts[0]);
  const year = parts[parts.length - 3];
  const month = parseInt(parts[parts.length - 2]);
  const day = parts[parts.length - 1];
  const date = `${year}-${parts[parts.length - 2]}-${day}`;

  // Accession number is parts 1-3 (e.g., "0000919574-01-501191")
  const accessionNumber = `${parts[1]}-${parts[2]}-${parts[3]}`;

  let quarter: string;
  if (month <= 3) quarter = `${year}-Q1`;
  else if (month <= 6) quarter = `${year}-Q2`;
  else if (month <= 9) quarter = `${year}-Q3`;
  else quarter = `${year}-Q4`;

  return { cik, date, quarter, accessionNumber };
}

/**
 * Get next quarter string.
 */
export function getNextQuarter(quarter: string): string | null {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (!match) return null;
  const year = parseInt(match[1]);
  const q = parseInt(match[2]);
  if (q === 4) {
    return `${year + 1}-Q1`;
  }
  return `${year}-Q${q + 1}`;
}

/**
 * Get previous quarter string.
 */
export function getPreviousQuarter(quarter: string): string | null {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (!match) return null;
  const year = parseInt(match[1]);
  const q = parseInt(match[2]);
  if (q === 1) {
    return `${year - 1}-Q4`;
  }
  return `${year}-Q${q - 1}`;
}

/**
 * Convert quarter string to sortable numeric key.
 */
export function quarterToSortKey(quarter: string): number {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (match) {
    return parseInt(match[1]) * 10 + parseInt(match[2]);
  }
  return 0;
}

/**
 * Check if a file contains only ZEROEMPTY cusip values.
 * Returns true if ALL rows have cusip = 'ZEROEMPTY'.
 */
export async function isZeroemptyFile(filePath: string): Promise<boolean> {
  try {
    const result = await queryParquet(`
      SELECT
        COUNT(*) as total_rows,
        SUM(CASE WHEN cusip = 'ZEROEMPTY' THEN 1 ELSE 0 END) as zeroempty_rows
      FROM read_parquet('${filePath}')
    `);

    if (result.length === 0) return false;

    const totalRows = Number(result[0].total_rows);
    const zeroemptyRows = Number(result[0].zeroempty_rows);

    // File is ZEROEMPTY if all rows have cusip = 'ZEROEMPTY'
    return totalRows > 0 && totalRows === zeroemptyRows;
  } catch (e) {
    return false;
  }
}

/**
 * Move a file to a destination directory.
 */
export async function moveFile(
  sourcePath: string,
  destDir: string
): Promise<{ success: boolean; destPath?: string; error?: string }> {
  if (!existsSync(sourcePath)) {
    return { success: false, error: `Source file not found: ${sourcePath}` };
  }

  const filename = sourcePath.substring(sourcePath.lastIndexOf('/') + 1);
  const destPath = join(destDir, filename);

  try {
    const proc = Bun.spawn(["mv", sourcePath, destPath]);
    await proc.exited;
    return { success: true, destPath };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/**
 * Market price comparison result for a file.
 */
export interface MarketPriceComparison {
  matchedCusips: number;        // Number of CUSIPs with market data
  totalCusips: number;          // Total CUSIPs in file
  totalFilerWeight: number;     // Sum of count_ciks_per_cusip (confidence indicator)
  medianRatio: number | null;   // Median of (file_price / market_price) ratios
  avgRatio: number | null;      // Average ratio
  minRatio: number | null;
  maxRatio: number | null;
  needsX1000Weight: number;     // Filer-weighted count of CUSIPs with ratio ~0.001
  correctWeight: number;        // Filer-weighted count of CUSIPs with ratio ~1
  verdict: 'needs-x1000' | 'correct' | 'unclear';
  confidence: number;           // 0-1 confidence score
}

// Path to market median prices file
const MARKET_PRICES_PATH = '/Users/yo_macbook/Documents/app_data/MASTER_DATA/MD_02_CUSIP/MD_02_CONSO_MEDIAN_PRICES_SPLITS/MD_02_CONSO_MEDIAN_PRICES_SPLITS_FILE.parquet';

/**
 * Convert quarter format from "2008-Q4" to "2008Q4" for market data lookup.
 */
function toMarketQuarterFormat(quarter: string): string {
  return quarter.replace('-', '');
}

/**
 * Compare file's per-CUSIP prices against market median prices.
 * This is the most reliable detection method as it uses market-wide consensus.
 */
export async function getMarketPriceComparison(
  filePath: string,
  quarter: string
): Promise<MarketPriceComparison> {
  const marketQuarter = toMarketQuarterFormat(quarter);

  try {
    const result = await queryParquet(`
      WITH file_cusips AS (
        SELECT
          cusip,
          value,
          shares,
          CASE WHEN shares > 0 THEN CAST(value AS DOUBLE) / shares ELSE NULL END as file_price
        FROM read_parquet('${filePath}')
        WHERE cusip IS NOT NULL AND cusip != 'ZEROEMPTY'
      ),
      market AS (
        SELECT
          cusip,
          median_sec_price,
          count_ciks_per_cusip_per_quarter as num_filers
        FROM read_parquet('${MARKET_PRICES_PATH}')
        WHERE quarter = '${marketQuarter}'
          AND median_sec_price IS NOT NULL
          AND median_sec_price > 0
      ),
      matched AS (
        SELECT
          f.cusip,
          f.file_price,
          m.median_sec_price,
          m.num_filers,
          f.file_price / m.median_sec_price as ratio
        FROM file_cusips f
        INNER JOIN market m ON f.cusip = m.cusip
        WHERE f.file_price IS NOT NULL AND f.file_price > 0
      )
      SELECT
        (SELECT COUNT(DISTINCT cusip) FROM matched) as matched_cusips,
        (SELECT COUNT(DISTINCT cusip) FROM file_cusips) as total_cusips,
        COALESCE(SUM(num_filers), 0) as total_filer_weight,
        MEDIAN(ratio) as median_ratio,
        AVG(ratio) as avg_ratio,
        MIN(ratio) as min_ratio,
        MAX(ratio) as max_ratio,
        SUM(CASE WHEN ratio BETWEEN 0.0003 AND 0.003 THEN num_filers ELSE 0 END) as needs_x1000_weight,
        SUM(CASE WHEN ratio BETWEEN 0.1 AND 10 THEN num_filers ELSE 0 END) as correct_weight
      FROM matched
    `);

    if (result.length === 0 || result[0].matched_cusips === 0) {
      return {
        matchedCusips: 0,
        totalCusips: 0,
        totalFilerWeight: 0,
        medianRatio: null,
        avgRatio: null,
        minRatio: null,
        maxRatio: null,
        needsX1000Weight: 0,
        correctWeight: 0,
        verdict: 'unclear',
        confidence: 0
      };
    }

    const r = result[0];
    const matchedCusips = Number(r.matched_cusips);
    const totalCusips = Number(r.total_cusips);
    const totalFilerWeight = Number(r.total_filer_weight);
    const medianRatio = r.median_ratio != null ? Number(r.median_ratio) : null;
    const avgRatio = r.avg_ratio != null ? Number(r.avg_ratio) : null;
    const minRatio = r.min_ratio != null ? Number(r.min_ratio) : null;
    const maxRatio = r.max_ratio != null ? Number(r.max_ratio) : null;
    const needsX1000Weight = Number(r.needs_x1000_weight);
    const correctWeight = Number(r.correct_weight);

    // Determine verdict based on weighted voting
    let verdict: 'needs-x1000' | 'correct' | 'unclear' = 'unclear';
    let confidence = 0;

    if (totalFilerWeight > 0) {
      const needsX1000Pct = needsX1000Weight / totalFilerWeight;
      const correctPct = correctWeight / totalFilerWeight;

      if (needsX1000Pct > 0.7) {
        verdict = 'needs-x1000';
        confidence = Math.min(0.95, 0.7 + (matchedCusips / 10) * 0.1 + (totalFilerWeight / 100) * 0.1);
      } else if (correctPct > 0.7) {
        verdict = 'correct';
        confidence = Math.min(0.95, 0.7 + (matchedCusips / 10) * 0.1 + (totalFilerWeight / 100) * 0.1);
      } else if (medianRatio !== null) {
        // Use median ratio as tiebreaker
        if (medianRatio >= 0.0003 && medianRatio <= 0.003) {
          verdict = 'needs-x1000';
          confidence = 0.7;
        } else if (medianRatio >= 0.1 && medianRatio <= 10) {
          verdict = 'correct';
          confidence = 0.7;
        }
      }
    }

    return {
      matchedCusips,
      totalCusips,
      totalFilerWeight,
      medianRatio,
      avgRatio,
      minRatio,
      maxRatio,
      needsX1000Weight,
      correctWeight,
      verdict,
      confidence
    };
  } catch (e) {
    return {
      matchedCusips: 0,
      totalCusips: 0,
      totalFilerWeight: 0,
      medianRatio: null,
      avgRatio: null,
      minRatio: null,
      maxRatio: null,
      needsX1000Weight: 0,
      correctWeight: 0,
      verdict: 'unclear',
      confidence: 0
    };
  }
}

/**
 * Close the DuckDB instance (for cleanup).
 */
export async function closeDuckDB(): Promise<void> {
  if (dbInstance) {
    // DuckDB instance cleanup if needed
    dbInstance = null;
  }
}
