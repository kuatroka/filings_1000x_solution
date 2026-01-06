/**
 * State manager using SQLite (bun:sqlite) for tracking file operations.
 *
 * This provides shared state between CLI and Dashboard so they don't
 * double-process files and can revert operations from either interface.
 */

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "fs";
import { dirname } from "path";
import type {
  FileStatusRecord,
  OperationLog,
  CikStatusRecord,
  FileStatus,
  DecisionSource,
  OperationType
} from "./types";

export class StateManager {
  private db: Database;

  constructor(dbPath: string) {
    // Ensure directory exists
    const dir = dirname(dbPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS file_status (
        filename TEXT PRIMARY KEY,
        cik INTEGER NOT NULL,
        quarter TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decision_source TEXT,
        original_value REAL,
        current_value REAL,
        confidence REAL,
        message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS operations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        operation TEXT NOT NULL,
        original_value REAL NOT NULL,
        new_value REAL NOT NULL,
        source TEXT NOT NULL,
        timestamp TEXT NOT NULL DEFAULT (datetime('now')),
        reverted INTEGER NOT NULL DEFAULT 0,
        reverted_at TEXT,
        FOREIGN KEY (filename) REFERENCES file_status(filename)
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS cik_status (
        cik INTEGER PRIMARY KEY,
        total_files INTEGER NOT NULL DEFAULT 0,
        processed_files INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        last_updated TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    // Create indexes for common queries
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_file_status_cik ON file_status(cik)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_file_status_status ON file_status(status)`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_operations_filename ON operations(filename)`);
  }

  /**
   * Get files that haven't been processed yet.
   */
  getPendingFiles(cik?: number): string[] {
    let query = `SELECT filename FROM file_status WHERE status = 'pending'`;
    if (cik !== undefined) {
      query += ` AND cik = ${cik}`;
    }
    const rows = this.db.query(query).all() as { filename: string }[];
    return rows.map(r => r.filename);
  }

  /**
   * Get all files for a CIK that need processing (not yet marked as processed).
   */
  getUnprocessedFilesForCik(cik: number): string[] {
    const rows = this.db.query(`
      SELECT filename FROM file_status
      WHERE cik = ? AND status NOT IN ('processed', 'skipped')
    `).all(cik) as { filename: string }[];
    return rows.map(r => r.filename);
  }

  /**
   * Check if a file has been processed.
   */
  isProcessed(filename: string): boolean {
    const row = this.db.query(`
      SELECT status FROM file_status WHERE filename = ?
    `).get(filename) as { status: string } | null;
    return row?.status === 'processed';
  }

  /**
   * Get file status record.
   */
  getFileStatus(filename: string): FileStatusRecord | null {
    const row = this.db.query(`
      SELECT
        filename, cik, quarter, status, decision_source as decisionSource,
        original_value as originalValue, current_value as currentValue,
        confidence, message, created_at as createdAt, updated_at as updatedAt
      FROM file_status WHERE filename = ?
    `).get(filename) as FileStatusRecord | null;
    return row;
  }

  /**
   * Register a file (if not exists) with initial status.
   */
  registerFile(
    filename: string,
    cik: number,
    quarter: string,
    value: number
  ): void {
    this.db.run(`
      INSERT OR IGNORE INTO file_status (filename, cik, quarter, original_value, current_value)
      VALUES (?, ?, ?, ?, ?)
    `, [filename, cik, quarter, value, value]);
  }

  /**
   * Update file status after evaluation.
   */
  updateFileStatus(
    filename: string,
    status: FileStatus,
    decisionSource: DecisionSource,
    confidence: number,
    message: string,
    currentValue?: number
  ): void {
    const now = new Date().toISOString();
    this.db.run(`
      UPDATE file_status
      SET status = ?, decision_source = ?, confidence = ?, message = ?,
          current_value = COALESCE(?, current_value), updated_at = ?
      WHERE filename = ?
    `, [status, decisionSource, confidence, message, currentValue, now, filename]);
  }

  /**
   * Record an operation (x1000, divide, revert).
   */
  recordOperation(
    filename: string,
    operation: OperationType,
    originalValue: number,
    newValue: number,
    source: DecisionSource
  ): number {
    const result = this.db.run(`
      INSERT INTO operations (filename, operation, original_value, new_value, source)
      VALUES (?, ?, ?, ?, ?)
    `, [filename, operation, originalValue, newValue, source]);

    // Update file status to processed
    this.db.run(`
      UPDATE file_status
      SET status = 'processed', current_value = ?, updated_at = datetime('now')
      WHERE filename = ?
    `, [newValue, filename]);

    return Number(result.lastInsertRowid);
  }

  /**
   * Get operation history for a file.
   */
  getOperationsForFile(filename: string): OperationLog[] {
    const rows = this.db.query(`
      SELECT
        id, filename, operation, original_value as originalValue,
        new_value as newValue, source, timestamp, reverted, reverted_at as revertedAt
      FROM operations
      WHERE filename = ?
      ORDER BY timestamp DESC
    `).all(filename) as OperationLog[];
    return rows;
  }

  /**
   * Get the last operation for a file (for reverting).
   */
  getLastOperation(filename: string): OperationLog | null {
    const row = this.db.query(`
      SELECT
        id, filename, operation, original_value as originalValue,
        new_value as newValue, source, timestamp, reverted, reverted_at as revertedAt
      FROM operations
      WHERE filename = ? AND reverted = 0
      ORDER BY timestamp DESC
      LIMIT 1
    `).get(filename) as OperationLog | null;
    return row;
  }

  /**
   * Mark an operation as reverted.
   */
  markOperationReverted(operationId: number): void {
    const now = new Date().toISOString();
    this.db.run(`
      UPDATE operations SET reverted = 1, reverted_at = ? WHERE id = ?
    `, [now, operationId]);
  }

  /**
   * Get all operations (for listing/export).
   */
  getAllOperations(limit: number = 100): OperationLog[] {
    const rows = this.db.query(`
      SELECT
        id, filename, operation, original_value as originalValue,
        new_value as newValue, source, timestamp, reverted, reverted_at as revertedAt
      FROM operations
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(limit) as OperationLog[];
    return rows;
  }

  /**
   * Get processed CIKs (CIKs that have at least one processed file).
   */
  getProcessedCiks(): number[] {
    const rows = this.db.query(`
      SELECT DISTINCT cik FROM file_status WHERE status = 'processed'
      ORDER BY cik
    `).all() as { cik: number }[];
    return rows.map(r => r.cik);
  }

  /**
   * Get CIK status summary.
   */
  getCikStatus(cik: number): CikStatusRecord | null {
    // Calculate from file_status
    const row = this.db.query(`
      SELECT
        cik,
        COUNT(*) as totalFiles,
        SUM(CASE WHEN status = 'processed' THEN 1 ELSE 0 END) as processedFiles,
        CASE
          WHEN COUNT(*) = SUM(CASE WHEN status = 'processed' THEN 1 ELSE 0 END) THEN 'completed'
          WHEN SUM(CASE WHEN status = 'processed' THEN 1 ELSE 0 END) > 0 THEN 'in_progress'
          ELSE 'pending'
        END as status,
        MAX(updated_at) as lastUpdated
      FROM file_status
      WHERE cik = ?
      GROUP BY cik
    `).get(cik) as CikStatusRecord | null;
    return row;
  }

  /**
   * Get summary statistics.
   */
  getSummary(): {
    totalFiles: number;
    pendingFiles: number;
    processedFiles: number;
    totalOperations: number;
    revertedOperations: number;
  } {
    const fileStats = this.db.query(`
      SELECT
        COUNT(*) as totalFiles,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pendingFiles,
        SUM(CASE WHEN status = 'processed' THEN 1 ELSE 0 END) as processedFiles
      FROM file_status
    `).get() as any;

    const opStats = this.db.query(`
      SELECT
        COUNT(*) as totalOperations,
        SUM(CASE WHEN reverted = 1 THEN 1 ELSE 0 END) as revertedOperations
      FROM operations
    `).get() as any;

    return {
      totalFiles: fileStats?.totalFiles || 0,
      pendingFiles: fileStats?.pendingFiles || 0,
      processedFiles: fileStats?.processedFiles || 0,
      totalOperations: opStats?.totalOperations || 0,
      revertedOperations: opStats?.revertedOperations || 0
    };
  }

  /**
   * Close the database connection.
   */
  close(): void {
    this.db.close();
  }
}
