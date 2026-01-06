/**
 * Unified Detection Engine for x1000 detection.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH for detection logic.
 * Used by both CLI (batch mode) and Dashboard (interactive mode).
 *
 * Detection Strategies (evaluated per-file individually):
 *   A: Check if value is ALREADY correct (0.1x-10x of reference median)
 *   B: Check if value×1000 aligns with verified median
 *   C: Price-per-share comparison (if ~1000x smaller than verified)
 *   D: Adjacent quarter comparison (forward - next quarter)
 *   E: Adjacent quarter comparison (backward - previous quarter)
 *   F: Absolute value sanity check (very low vs high verified)
 */

import { readdirSync } from "fs";
import { join } from "path";
import {
  getFileStats,
  parseFilename,
  getNextQuarter,
  getPreviousQuarter,
  quarterToSortKey,
  applyX1000ToFile,
  divideBy1000ToFile,
  isZeroemptyFile,
  moveFile,
  getMarketPriceComparison
} from "./parquet-utils";
import { StateManager } from "./state-manager";
import type {
  FileEvaluation,
  ReferenceData,
  VerifiedFiling,
  AntigravityFile,
  OperationResult,
  DecisionSource,
  DetectionSignal
} from "./types";

// Configuration
export const CONFIG = {
  ANTIGRAVITY_SOURCE: "/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA",
  FILINGS_PARQ_MISSING: "/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/FILINGS_PARQ_MISSING_BATCH_1",
  STATE_DB: "/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/x1000_state/state.db",
  ZEROEMPTY_DEST: "/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_x1000_ZEROEMPTY_1_CUSIP",

  // Detection thresholds
  RATIO_LOW: 0.1,   // Value is correct if within 0.1x to 10x of reference
  RATIO_HIGH: 10,
  PPS_RATIO_LOW: 500,   // Price-per-share indicates x1000 if ratio is 500-2000
  PPS_RATIO_HIGH: 2000,
  MIN_VERIFIED_VALUE: 10_000_000,  // $10M minimum for "trustworthy" verified data
  MIN_VERIFIED_PPS: 1,  // $1 minimum for trustworthy price-per-share
  ABSOLUTE_HIGH_VERIFIED: 100_000_000,  // $100M threshold for Strategy F
  ABSOLUTE_LOW_MISSING: 1_000_000,  // $1M threshold for Strategy F
};

export class DetectionEngine {
  private stateManager: StateManager | null = null;

  constructor(stateDbPath?: string) {
    if (stateDbPath) {
      this.stateManager = new StateManager(stateDbPath);
    }
  }

  /**
   * Get all CIKs that have antigravity files.
   */
  getAllCiks(): Map<number, string[]> {
    const cikMap = new Map<number, string[]>();
    const files = readdirSync(CONFIG.ANTIGRAVITY_SOURCE).filter(f => f.endsWith('.parquet'));

    for (const f of files) {
      const { cik } = parseFilename(f);
      if (!cikMap.has(cik)) cikMap.set(cik, []);
      cikMap.get(cik)!.push(f);
    }

    return cikMap;
  }

  /**
   * Get verified filings for a CIK from FILINGS_PARQ_MISSING.
   * Returns RAW filings (not aggregated) to preserve individual accession numbers.
   */
  async getVerifiedFilings(cik: number): Promise<VerifiedFiling[]> {
    const files = readdirSync(CONFIG.FILINGS_PARQ_MISSING)
      .filter(f => f.endsWith('.parquet') && f.startsWith(`${cik}-`));

    const filings: VerifiedFiling[] = [];
    for (const filename of files) {
      const { quarter, accessionNumber } = parseFilename(filename);
      const filePath = join(CONFIG.FILINGS_PARQ_MISSING, filename);
      const stats = await getFileStats(filePath);

      filings.push({
        quarter,
        value: stats.totalValue,
        rowCount: stats.rowCount,
        accessionNumber,
        medianPricePerShare: stats.medianPricePerShare
      });
    }

    // Return RAW filings sorted by quarter (aggregation happens in calculateReferenceData)
    return filings.sort((a, b) =>
      quarterToSortKey(a.quarter) - quarterToSortKey(b.quarter)
    );
  }

  /**
   * Get antigravity files for a CIK, including market price comparison.
   */
  async getAntigravityFiles(cik: number): Promise<AntigravityFile[]> {
    const cikMap = this.getAllCiks();
    const filenames = cikMap.get(cik) || [];

    const files: AntigravityFile[] = [];
    for (const filename of filenames) {
      const { quarter, date, accessionNumber } = parseFilename(filename);
      const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);

      // Get file stats and market comparison in parallel
      const [stats, marketComparison] = await Promise.all([
        getFileStats(filePath),
        getMarketPriceComparison(filePath, quarter)
      ]);

      files.push({
        filename,
        quarter,
        date,
        accessionNumber,
        value: stats.totalValue,
        rowCount: stats.rowCount,
        medianPricePerShare: stats.medianPricePerShare,
        marketComparison
      });
    }

    return files.sort((a, b) => quarterToSortKey(a.quarter) - quarterToSortKey(b.quarter));
  }

  /**
   * Calculate reference data from verified filings.
   * This is the "ground truth" we compare antigravity files against.
   *
   * Input: RAW filings with individual accession numbers (not aggregated)
   * Output: Reference data with both accession-level and quarter-level lookups
   */
  calculateReferenceData(rawFilings: VerifiedFiling[]): ReferenceData {
    // FIRST: Create accession number lookup map from RAW filings (individual accession numbers)
    const verifiedByAccession = new Map<string, VerifiedFiling>();
    for (const v of rawFilings) {
      verifiedByAccession.set(v.accessionNumber, v);
    }

    // Aggregate by quarter (for quarter-level comparison)
    const quarterMap = new Map<string, VerifiedFiling>();
    for (const f of rawFilings) {
      const existing = quarterMap.get(f.quarter);
      if (existing) {
        existing.value += f.value;
        existing.rowCount += f.rowCount;
        // Keep the median PPS from the first filing (reasonable approximation)
      } else {
        quarterMap.set(f.quarter, { ...f });
      }
    }
    const aggregatedByQuarter = Array.from(quarterMap.values());

    // Find "trustworthy" verified data: high values and reasonable price/share
    const trustworthy = aggregatedByQuarter.filter(v =>
      v.value > CONFIG.MIN_VERIFIED_VALUE &&
      v.medianPricePerShare !== null &&
      v.medianPricePerShare > CONFIG.MIN_VERIFIED_PPS
    );

    // If no trustworthy data, use all verified with value > $10M
    const reference = trustworthy.length > 0
      ? trustworthy
      : aggregatedByQuarter.filter(v => v.value > CONFIG.MIN_VERIFIED_VALUE);

    // Calculate median value from aggregated data
    let medianValue: number | null = null;
    if (reference.length > 0) {
      const values = reference.map(v => v.value).sort((a, b) => a - b);
      medianValue = values[Math.floor(values.length / 2)];
    }

    // Calculate median price-per-share
    let medianPPS: number | null = null;
    const ppsValues = reference
      .map(v => v.medianPricePerShare)
      .filter((p): p is number => p !== null && p > 0)
      .sort((a, b) => a - b);
    if (ppsValues.length > 0) {
      medianPPS = ppsValues[Math.floor(ppsValues.length / 2)];
    }

    // Create quarter lookup map from aggregated data
    const verifiedByQuarter = new Map<string, VerifiedFiling>();
    for (const v of aggregatedByQuarter) {
      verifiedByQuarter.set(v.quarter, v);
    }

    return {
      medianValue,
      medianPricePerShare: medianPPS,
      verifiedByQuarter,
      verifiedByAccession
    };
  }

  /**
   * Evaluate a SINGLE file using WEIGHTED VOTING across multiple strategies.
   * THIS IS THE CORE DETECTION LOGIC - same as dashboard.
   *
   * Strategy weights (higher = more reliable):
   *   ACC: Same-accession verified match (1.0) - DEFINITIVE
   *   M:   Market price consensus (0.95)
   *   A0:  Same-quarter verified match (0.85)
   *   D/E: Adjacent quarter comparison (0.75)
   *   A/B: Verified median match (0.65)
   *   C:   Price-per-share comparison (0.60)
   *
   * Sanity checks (negative signals):
   *   - Projected value per holding > $100M (suspicious)
   *   - Projected total > $50B for small CIK (suspicious)
   */
  evaluateFile(file: AntigravityFile, reference: ReferenceData): FileEvaluation {
    const projectedValue = file.value * 1000;
    const signals: DetectionSignal[] = [];
    const cik = parseFilename(file.filename).cik;

    // ========== STRATEGY ACC: SAME-ACCESSION VERIFIED (DEFINITIVE) ==========
    // If we have the EXACT same accession number in verified data, use that
    const sameAccessionVerified = reference.verifiedByAccession.get(file.accessionNumber);
    if (sameAccessionVerified) {
      const ratio = file.value / sameAccessionVerified.value;

      // If values are similar (0.1x-10x), file is correct
      if (ratio > CONFIG.RATIO_LOW && ratio < CONFIG.RATIO_HIGH) {
        return this.createResult(file, 'correct', 0.99,
          `Matches same accession verified $${sameAccessionVerified.value.toLocaleString()} (ratio ${ratio.toFixed(2)})`,
          'ACC: Same accession match');
      }

      // If file is already 1000x the verified value, it's been corrected
      if (ratio > 500 && ratio < 2000) {
        return this.createResult(file, 'correct', 0.99,
          `Already x1000 of same accession verified $${sameAccessionVerified.value.toLocaleString()} (ratio ${ratio.toFixed(0)}x)`,
          'ACC: Already x1000');
      }

      // If file x1000 would match verified, needs x1000
      const projectedRatio = projectedValue / sameAccessionVerified.value;
      if (projectedRatio > CONFIG.RATIO_LOW && projectedRatio < CONFIG.RATIO_HIGH) {
        return this.createResult(file, 'needs-x1000', 0.99,
          `x1000 matches same accession verified $${sameAccessionVerified.value.toLocaleString()}`,
          'ACC: x1000 matches accession', projectedValue);
      }
    }

    // ========== STRATEGY M: MARKET PRICE CONSENSUS ==========
    if (file.marketComparison && file.marketComparison.matchedCusips >= 1) {
      const mc = file.marketComparison;
      if (mc.confidence >= 0.6 && mc.verdict !== 'unclear') {
        signals.push({
          strategy: 'M: Market consensus',
          verdict: mc.verdict,
          confidence: mc.confidence,
          weight: 0.95,
          reason: `${mc.matchedCusips} CUSIPs, median ratio ${mc.medianRatio?.toFixed(4) || 'N/A'}`
        });
      }
    }

    // Find adjacent quarters
    const nextQ = getNextQuarter(file.quarter);
    const prevQ = getPreviousQuarter(file.quarter);
    const nextVerified = nextQ ? reference.verifiedByQuarter.get(nextQ) : null;
    const prevVerified = prevQ ? reference.verifiedByQuarter.get(prevQ) : null;
    const sameQuarterVerified = reference.verifiedByQuarter.get(file.quarter);

    // ========== STRATEGY A0: SAME-QUARTER VERIFIED ==========
    if (sameQuarterVerified && sameQuarterVerified.accessionNumber !== file.accessionNumber) {
      const currentRatio = file.value / sameQuarterVerified.value;
      const projectedRatio = projectedValue / sameQuarterVerified.value;

      if (currentRatio > CONFIG.RATIO_LOW && currentRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'A0: Same quarter',
          verdict: 'correct',
          confidence: 0.85,
          weight: 0.85,
          reason: `${(currentRatio * 100).toFixed(0)}% of $${sameQuarterVerified.value.toLocaleString()}`
        });
      } else if (projectedRatio > CONFIG.RATIO_LOW && projectedRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'A0: Same quarter',
          verdict: 'needs-x1000',
          confidence: 0.85,
          weight: 0.85,
          reason: `x1000 → ${(projectedRatio * 100).toFixed(0)}% of $${sameQuarterVerified.value.toLocaleString()}`
        });
      } else if (currentRatio > 500 && currentRatio < 2000) {
        signals.push({
          strategy: 'A0: Already x1000',
          verdict: 'correct',
          confidence: 0.90,
          weight: 0.90,
          reason: `${currentRatio.toFixed(0)}x same-quarter verified`
        });
      }
    }

    // ========== STRATEGY D: NEXT QUARTER ==========
    if (nextVerified && nextVerified.value > CONFIG.MIN_VERIFIED_VALUE) {
      const currentRatio = file.value / nextVerified.value;
      const projectedRatio = projectedValue / nextVerified.value;

      if (currentRatio > CONFIG.RATIO_LOW && currentRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'D: Next quarter',
          verdict: 'correct',
          confidence: 0.75,
          weight: 0.75,
          reason: `Similar to ${nextQ} $${nextVerified.value.toLocaleString()}`
        });
      } else if (projectedRatio > CONFIG.RATIO_LOW && projectedRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'D: Next quarter',
          verdict: 'needs-x1000',
          confidence: 0.75,
          weight: 0.75,
          reason: `x1000 aligns with ${nextQ}`
        });
      }
    }

    // ========== STRATEGY E: PREVIOUS QUARTER ==========
    if (prevVerified && prevVerified.value > CONFIG.MIN_VERIFIED_VALUE) {
      const currentRatio = file.value / prevVerified.value;
      const projectedRatio = projectedValue / prevVerified.value;

      if (currentRatio > CONFIG.RATIO_LOW && currentRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'E: Prev quarter',
          verdict: 'correct',
          confidence: 0.75,
          weight: 0.75,
          reason: `Similar to ${prevQ} $${prevVerified.value.toLocaleString()}`
        });
      } else if (projectedRatio > CONFIG.RATIO_LOW && projectedRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'E: Prev quarter',
          verdict: 'needs-x1000',
          confidence: 0.75,
          weight: 0.75,
          reason: `x1000 aligns with ${prevQ}`
        });
      }
    }

    // ========== STRATEGY A/B: VERIFIED MEDIAN ==========
    if (reference.medianValue) {
      const currentRatio = file.value / reference.medianValue;
      const projectedRatio = projectedValue / reference.medianValue;

      if (currentRatio > CONFIG.RATIO_LOW && currentRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'A: Verified median',
          verdict: 'correct',
          confidence: 0.70,
          weight: 0.65,
          reason: `${(currentRatio * 100).toFixed(0)}% of median $${reference.medianValue.toLocaleString()}`
        });
      } else if (projectedRatio > CONFIG.RATIO_LOW && projectedRatio < CONFIG.RATIO_HIGH) {
        signals.push({
          strategy: 'B: x1000 → median',
          verdict: 'needs-x1000',
          confidence: 0.70,
          weight: 0.65,
          reason: `x1000 → ${(projectedRatio * 100).toFixed(0)}% of median`
        });
      }
    }

    // ========== STRATEGY C: PRICE-PER-SHARE ==========
    if (reference.medianPricePerShare && file.medianPricePerShare) {
      const ppsRatio = reference.medianPricePerShare / file.medianPricePerShare;
      if (ppsRatio > CONFIG.PPS_RATIO_LOW && ppsRatio < CONFIG.PPS_RATIO_HIGH) {
        signals.push({
          strategy: 'C: Price/share',
          verdict: 'needs-x1000',
          confidence: 0.80,
          weight: 0.60,
          reason: `PPS ${ppsRatio.toFixed(0)}x lower than verified`
        });
      } else if (ppsRatio > 0.5 && ppsRatio < 2) {
        signals.push({
          strategy: 'C: Price/share',
          verdict: 'correct',
          confidence: 0.80,
          weight: 0.60,
          reason: `PPS similar to verified`
        });
      }
    }

    // ========== SANITY CHECKS (NEGATIVE SIGNALS) ==========
    const projectedPerHolding = file.rowCount > 0 ? projectedValue / file.rowCount : projectedValue;

    // Sanity check: Projected value per holding > $100M is suspicious
    if (projectedPerHolding > 100_000_000) {
      signals.push({
        strategy: 'Sanity: Per-holding',
        verdict: 'correct',  // Don't apply x1000 if result would be unrealistic
        confidence: 0.85,
        weight: 0.80,
        reason: `x1000 would mean $${(projectedPerHolding / 1_000_000).toFixed(0)}M per holding`
      });
    }

    // Sanity check: If projected total > $50B for a small filing, suspicious
    if (projectedValue > 50_000_000_000 && file.rowCount < 10) {
      signals.push({
        strategy: 'Sanity: Total value',
        verdict: 'correct',  // Don't apply x1000
        confidence: 0.90,
        weight: 0.85,
        reason: `x1000 would mean $${(projectedValue / 1_000_000_000).toFixed(0)}B with only ${file.rowCount} holdings`
      });
    }

    // ========== WEIGHTED VOTING ==========
    let correctScore = 0;
    let needsX1000Score = 0;
    let totalWeight = 0;
    const votingDetails: string[] = [];

    for (const signal of signals) {
      const score = signal.confidence * signal.weight;
      totalWeight += signal.weight;

      if (signal.verdict === 'correct') {
        correctScore += score;
        votingDetails.push(`${signal.strategy}: correct (+${score.toFixed(2)})`);
      } else if (signal.verdict === 'needs-x1000') {
        needsX1000Score += score;
        votingDetails.push(`${signal.strategy}: needs-x1000 (+${score.toFixed(2)})`);
      }
    }

    // Make final decision based on weighted votes
    if (signals.length === 0) {
      // No signals - use default logic
      if (file.value > CONFIG.MIN_VERIFIED_VALUE) {
        return this.createResult(file, 'correct', 0.5,
          'No clear signals, but value >$10M', 'Default: High value');
      }
      return this.createResult(file, 'unclear', 0.3,
        'Unable to determine - insufficient data', 'None: Unclear');
    }

    // Determine winner
    const margin = Math.abs(correctScore - needsX1000Score);
    const totalScore = correctScore + needsX1000Score;
    const confidence = totalScore > 0 ? Math.min(0.95, 0.5 + margin / totalScore * 0.45) : 0.5;

    // Need clear margin to call needs-x1000
    if (needsX1000Score > correctScore && margin > 0.3) {
      const topSignal = signals.find(s => s.verdict === 'needs-x1000');
      return this.createResult(file, 'needs-x1000', confidence,
        `Weighted vote: ${needsX1000Score.toFixed(2)} vs ${correctScore.toFixed(2)} (${topSignal?.reason || ''})`,
        topSignal?.strategy || 'Weighted voting', projectedValue);
    } else if (correctScore >= needsX1000Score) {
      const topSignal = signals.find(s => s.verdict === 'correct');
      return this.createResult(file, 'correct', confidence,
        `Weighted vote: ${correctScore.toFixed(2)} vs ${needsX1000Score.toFixed(2)} (${topSignal?.reason || ''})`,
        topSignal?.strategy || 'Weighted voting');
    }

    return this.createResult(file, 'unclear', 0.5,
      'Weighted vote inconclusive', 'None: Unclear');
  }

  /**
   * Helper to create a FileEvaluation result.
   */
  private createResult(
    file: AntigravityFile,
    status: 'needs-x1000' | 'correct' | 'unclear',
    confidence: number,
    message: string,
    strategyUsed: string,
    projectedValue?: number
  ): FileEvaluation {
    return {
      filename: file.filename,
      cik: parseFilename(file.filename).cik,
      quarter: file.quarter,
      accessionNumber: file.accessionNumber,
      currentValue: file.value,
      rowCount: file.rowCount,
      medianPricePerShare: file.medianPricePerShare,
      status,
      message,
      confidence,
      strategyUsed,
      ...(projectedValue !== undefined && { projectedValue })
    };
  }

  /**
   * Evaluate all files for a CIK.
   */
  async evaluateCik(cik: number): Promise<FileEvaluation[]> {
    const verified = await this.getVerifiedFilings(cik);
    const antigravity = await this.getAntigravityFiles(cik);
    const reference = this.calculateReferenceData(verified);

    return antigravity.map(file => this.evaluateFile(file, reference));
  }

  /**
   * Apply x1000 to a file and record the operation.
   */
  async applyX1000(
    filename: string,
    source: DecisionSource
  ): Promise<OperationResult> {
    const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);
    const result = await applyX1000ToFile(filePath);

    if (result.success && this.stateManager) {
      this.stateManager.recordOperation(
        filename,
        'x1000',
        result.originalValue!,
        result.newValue!,
        source
      );
    }

    return {
      success: result.success,
      filename,
      operation: 'x1000',
      originalValue: result.originalValue,
      newValue: result.newValue,
      error: result.error
    };
  }

  /**
   * Divide by 1000 and record the operation.
   */
  async divideBy1000(
    filename: string,
    source: DecisionSource
  ): Promise<OperationResult> {
    const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);
    const result = await divideBy1000ToFile(filePath);

    if (result.success && this.stateManager) {
      this.stateManager.recordOperation(
        filename,
        'divide_1000',
        result.originalValue!,
        result.newValue!,
        source
      );
    }

    return {
      success: result.success,
      filename,
      operation: 'divide_1000',
      originalValue: result.originalValue,
      newValue: result.newValue,
      error: result.error
    };
  }

  /**
   * Revert the last operation on a file.
   */
  async revertLastOperation(filename: string): Promise<OperationResult> {
    if (!this.stateManager) {
      return { success: false, filename, operation: 'revert', error: 'No state manager' };
    }

    const lastOp = this.stateManager.getLastOperation(filename);
    if (!lastOp) {
      return { success: false, filename, operation: 'revert', error: 'No operation to revert' };
    }

    // Apply the reverse operation
    let result: OperationResult;
    if (lastOp.operation === 'x1000') {
      const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);
      const divResult = await divideBy1000ToFile(filePath);
      result = {
        success: divResult.success,
        filename,
        operation: 'revert',
        originalValue: divResult.originalValue,
        newValue: divResult.newValue,
        error: divResult.error
      };
    } else if (lastOp.operation === 'divide_1000') {
      const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);
      const mulResult = await applyX1000ToFile(filePath);
      result = {
        success: mulResult.success,
        filename,
        operation: 'revert',
        originalValue: mulResult.originalValue,
        newValue: mulResult.newValue,
        error: mulResult.error
      };
    } else {
      return { success: false, filename, operation: 'revert', error: 'Unknown operation type' };
    }

    if (result.success) {
      this.stateManager.markOperationReverted(lastOp.id!);
    }

    return result;
  }

  /**
   * Get state manager for external access.
   */
  getStateManager(): StateManager | null {
    return this.stateManager;
  }

  /**
   * Close resources.
   */
  close(): void {
    this.stateManager?.close();
  }
}

// Export a singleton for shared use
let _engine: DetectionEngine | null = null;

export function getDetectionEngine(): DetectionEngine {
  if (!_engine) {
    _engine = new DetectionEngine(CONFIG.STATE_DB);
  }
  return _engine;
}
