#!/usr/bin/env bun
/**
 * CLI for batch x1000 detection and processing.
 *
 * Usage:
 *   bun run src/cli.ts analyze              # Analyze all files
 *   bun run src/cli.ts analyze --cik 123    # Analyze specific CIK
 *   bun run src/cli.ts process              # Process (apply x1000) all needs-x1000 files
 *   bun run src/cli.ts process --dry-run    # Show what would be processed
 *   bun run src/cli.ts status               # Show processing status
 *   bun run src/cli.ts revert <filename>    # Revert last operation on file
 */

import { parseArgs } from "util";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { getDetectionEngine, CONFIG } from "./detection-engine";
import { isZeroemptyFile, moveFile } from "./parquet-utils";
import type { FileEvaluation } from "./types";

const COLORS = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  dim: "\x1b[2m",
  bold: "\x1b[1m"
};

function log(message: string, color?: keyof typeof COLORS): void {
  if (color) {
    console.log(`${COLORS[color]}${message}${COLORS.reset}`);
  } else {
    console.log(message);
  }
}

function printBanner(): void {
  log("\n╔════════════════════════════════════════════════════════════╗", "cyan");
  log("║           SEC 13F x1000 Detection & Correction             ║", "cyan");
  log("║                    Unified CLI (Bun)                       ║", "cyan");
  log("╚════════════════════════════════════════════════════════════╝\n", "cyan");
}

function printUsage(): void {
  console.log(`
Usage: bun run src/cli.ts <command> [options]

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
  --skip-processed     Skip files already processed (default: true)
  --sample <number>    Only process N files/CIKs (for testing)
  --help               Show this help

Examples:
  bun run src/cli.ts analyze
  bun run src/cli.ts analyze --cik 1000097
  bun run src/cli.ts analyze --dry-run         # Preview ZEROEMPTY moves
  bun run src/cli.ts process --dry-run
  bun run src/cli.ts process --cik 1000097
  bun run src/cli.ts revert 1000097-xxx.parquet

ZEROEMPTY Detection:
  During 'analyze', files where ALL cusips = 'ZEROEMPTY' are moved to:
  ${CONFIG.ZEROEMPTY_DEST}
`);
}

async function analyzeCommand(options: {
  cik?: number;
  sample?: number;
  dryRun?: boolean;
}): Promise<void> {
  const engine = getDetectionEngine();

  log("Initializing detection engine...", "dim");

  // Ensure ZEROEMPTY destination directory exists
  if (!existsSync(CONFIG.ZEROEMPTY_DEST)) {
    mkdirSync(CONFIG.ZEROEMPTY_DEST, { recursive: true });
    log(`Created ZEROEMPTY destination: ${CONFIG.ZEROEMPTY_DEST}`, "dim");
  }

  const cikMap = engine.getAllCiks();
  let ciks = Array.from(cikMap.keys());

  if (options.cik) {
    ciks = ciks.filter(c => c === options.cik);
    if (ciks.length === 0) {
      log(`CIK ${options.cik} not found in antigravity files`, "red");
      return;
    }
  }

  if (options.sample && options.sample < ciks.length) {
    ciks = ciks.slice(0, options.sample);
  }

  log(`\nAnalyzing ${ciks.length} CIKs...\n`, "blue");

  // First pass: Check for ZEROEMPTY files and move them
  log(`Checking for ZEROEMPTY files...${options.dryRun ? ' (DRY RUN)' : ''}`, "dim");
  let zeroemptyCount = 0;
  const zeroemptyErrors: string[] = [];

  for (const cik of ciks) {
    const files = cikMap.get(cik) || [];
    for (const filename of files) {
      const filePath = join(CONFIG.ANTIGRAVITY_SOURCE, filename);
      const isZero = await isZeroemptyFile(filePath);

      if (isZero) {
        if (options.dryRun) {
          zeroemptyCount++;
          log(`  [DRY RUN] Would move ZEROEMPTY: ${filename}`, "cyan");
        } else {
          const result = await moveFile(filePath, CONFIG.ZEROEMPTY_DEST);
          if (result.success) {
            zeroemptyCount++;
            log(`  Moved ZEROEMPTY: ${filename}`, "cyan");
          } else {
            zeroemptyErrors.push(`${filename}: ${result.error}`);
          }
        }
      }
    }
  }

  if (zeroemptyCount > 0) {
    if (options.dryRun) {
      log(`\n[DRY RUN] Would move ${zeroemptyCount} ZEROEMPTY files to ${CONFIG.ZEROEMPTY_DEST}\n`, "cyan");
    } else {
      log(`\n✓ Moved ${zeroemptyCount} ZEROEMPTY files to ${CONFIG.ZEROEMPTY_DEST}\n`, "cyan");
    }
  }
  if (zeroemptyErrors.length > 0) {
    log(`✗ ${zeroemptyErrors.length} ZEROEMPTY move errors:`, "red");
    for (const err of zeroemptyErrors) {
      log(`  • ${err}`, "red");
    }
  }

  // Refresh the CIK map after moving files (to exclude moved files from analysis)
  const cikMapAfterMove = engine.getAllCiks();

  const summary = {
    total: 0,
    needsX1000: 0,
    correct: 0,
    unclear: 0,
    zeroempty: zeroemptyCount
  };

  for (const cik of ciks) {
    // Skip CIKs that no longer have files after ZEROEMPTY removal
    if (!cikMapAfterMove.has(cik)) continue;

    const evaluations = await engine.evaluateCik(cik);
    summary.total += evaluations.length;

    const needsX1000 = evaluations.filter(e => e.status === 'needs-x1000');
    const correct = evaluations.filter(e => e.status === 'correct');
    const unclear = evaluations.filter(e => e.status === 'unclear');

    summary.needsX1000 += needsX1000.length;
    summary.correct += correct.length;
    summary.unclear += unclear.length;

    // Print per-CIK summary
    const cikColor = needsX1000.length > 0 ? "yellow" : "green";
    log(`CIK ${cik}: ${evaluations.length} files`, cikColor);

    if (needsX1000.length > 0) {
      log(`  ├─ Needs x1000: ${needsX1000.length}`, "red");
      for (const e of needsX1000) {
        log(`  │  • ${e.filename} (${e.strategyUsed})`, "dim");
      }
    }
    if (correct.length > 0) {
      log(`  ├─ Correct: ${correct.length}`, "green");
    }
    if (unclear.length > 0) {
      log(`  └─ Unclear: ${unclear.length}`, "yellow");
    }
  }

  // Print summary
  log("\n════════════════════════════════════════════════════════════", "cyan");
  log("                      ANALYSIS SUMMARY", "bold");
  log("════════════════════════════════════════════════════════════", "cyan");
  if (summary.zeroempty > 0) {
    log(`ZEROEMPTY moved:  ${summary.zeroempty}`, "cyan");
  }
  const totalAnalyzed = summary.total > 0 ? summary.total : 1; // Avoid division by zero
  log(`Total analyzed:  ${summary.total}`);
  log(`Needs x1000:     ${summary.needsX1000} (${(summary.needsX1000 / totalAnalyzed * 100).toFixed(1)}%)`, summary.needsX1000 > 0 ? "red" : "green");
  log(`Correct:         ${summary.correct} (${(summary.correct / totalAnalyzed * 100).toFixed(1)}%)`, "green");
  log(`Unclear:         ${summary.unclear} (${(summary.unclear / totalAnalyzed * 100).toFixed(1)}%)`, "yellow");
  log("════════════════════════════════════════════════════════════\n", "cyan");

  engine.close();
}

async function processCommand(options: {
  cik?: number;
  dryRun?: boolean;
  skipProcessed?: boolean;
  sample?: number;
}): Promise<void> {
  const engine = getDetectionEngine();
  const stateManager = engine.getStateManager();

  log("Initializing detection engine...", "dim");

  const cikMap = engine.getAllCiks();
  let ciks = Array.from(cikMap.keys());

  if (options.cik) {
    ciks = ciks.filter(c => c === options.cik);
  }

  log(`\nProcessing ${ciks.length} CIKs${options.dryRun ? ' (DRY RUN)' : ''}...\n`, "blue");

  let processed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const cik of ciks) {
    const evaluations = await engine.evaluateCik(cik);
    const needsX1000 = evaluations.filter(e => e.status === 'needs-x1000');

    for (const eval_ of needsX1000) {
      // Check if already processed
      if (options.skipProcessed !== false && stateManager?.isProcessed(eval_.filename)) {
        skipped++;
        continue;
      }

      if (options.sample && processed >= options.sample) {
        log(`Sample limit reached (${options.sample})`, "yellow");
        break;
      }

      if (options.dryRun) {
        log(`[DRY RUN] Would apply x1000 to: ${eval_.filename}`, "yellow");
        log(`          Current: $${eval_.currentValue.toLocaleString()} → Projected: $${(eval_.currentValue * 1000).toLocaleString()} (${eval_.rowCount} holdings)`, "dim");
        processed++;
      } else {
        log(`Applying x1000 to: ${eval_.filename}`, "blue");
        const result = await engine.applyX1000(eval_.filename, 'cli_auto');

        if (result.success) {
          log(`  ✓ Success: $${result.originalValue?.toLocaleString()} → $${result.newValue?.toLocaleString()} (${eval_.rowCount} holdings)`, "green");
          processed++;
        } else {
          log(`  ✗ Error: ${result.error}`, "red");
          errors.push(`${eval_.filename}: ${result.error}`);
        }
      }
    }

    if (options.sample && processed >= options.sample) break;
  }

  // Print summary
  log("\n════════════════════════════════════════════════════════════", "cyan");
  log("                     PROCESSING SUMMARY", "bold");
  log("════════════════════════════════════════════════════════════", "cyan");
  log(`Processed: ${processed}`, processed > 0 ? "green" : "dim");
  log(`Skipped:   ${skipped}`, "dim");
  if (errors.length > 0) {
    log(`Errors:    ${errors.length}`, "red");
    for (const err of errors) {
      log(`  • ${err}`, "red");
    }
  }
  if (options.dryRun) {
    log("\n*** DRY RUN - No files were actually modified ***", "yellow");
  }
  log("════════════════════════════════════════════════════════════\n", "cyan");

  engine.close();
}

async function statusCommand(): Promise<void> {
  const engine = getDetectionEngine();
  const stateManager = engine.getStateManager();

  if (!stateManager) {
    log("State manager not available", "red");
    return;
  }

  const summary = stateManager.getSummary();
  const processedCiks = stateManager.getProcessedCiks();

  log("\n════════════════════════════════════════════════════════════", "cyan");
  log("                      SYSTEM STATUS", "bold");
  log("════════════════════════════════════════════════════════════", "cyan");
  log(`Total files tracked:    ${summary.totalFiles}`);
  log(`Pending files:          ${summary.pendingFiles}`, "yellow");
  log(`Processed files:        ${summary.processedFiles}`, "green");
  log(`Total operations:       ${summary.totalOperations}`);
  log(`Reverted operations:    ${summary.revertedOperations}`, "dim");
  log(`Processed CIKs:         ${processedCiks.length}`);
  log("════════════════════════════════════════════════════════════\n", "cyan");

  engine.close();
}

async function revertCommand(filename: string): Promise<void> {
  const engine = getDetectionEngine();

  log(`\nReverting last operation on: ${filename}`, "blue");

  const result = await engine.revertLastOperation(filename);

  if (result.success) {
    log(`✓ Successfully reverted: $${result.originalValue?.toLocaleString()} → $${result.newValue?.toLocaleString()}`, "green");
  } else {
    log(`✗ Failed to revert: ${result.error}`, "red");
  }

  engine.close();
}

async function listOperationsCommand(): Promise<void> {
  const engine = getDetectionEngine();
  const stateManager = engine.getStateManager();

  if (!stateManager) {
    log("State manager not available", "red");
    return;
  }

  const operations = stateManager.getAllOperations(50);

  log("\n════════════════════════════════════════════════════════════", "cyan");
  log("                    RECENT OPERATIONS", "bold");
  log("════════════════════════════════════════════════════════════", "cyan");

  if (operations.length === 0) {
    log("No operations recorded yet", "dim");
  } else {
    for (const op of operations) {
      const status = op.reverted ? "[REVERTED]" : "";
      const color = op.reverted ? "dim" : (op.operation === 'x1000' ? "green" : "yellow");
      log(`${op.timestamp} | ${op.operation.padEnd(12)} | ${op.filename} ${status}`, color);
      log(`             | $${op.originalValue.toLocaleString()} → $${op.newValue.toLocaleString()} (${op.source})`, "dim");
    }
  }
  log("════════════════════════════════════════════════════════════\n", "cyan");

  engine.close();
}

// Main
async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      cik: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "skip-processed": { type: "boolean", default: true },
      sample: { type: "string" },
      help: { type: "boolean", default: false }
    },
    allowPositionals: true
  });

  if (values.help || positionals.length === 0) {
    printBanner();
    printUsage();
    process.exit(0);
  }

  const command = positionals[0];
  const options = {
    cik: values.cik ? parseInt(values.cik) : undefined,
    dryRun: values["dry-run"],
    skipProcessed: values["skip-processed"],
    sample: values.sample ? parseInt(values.sample) : undefined
  };

  printBanner();

  switch (command) {
    case "analyze":
      await analyzeCommand(options);
      break;

    case "process":
      await processCommand(options);
      break;

    case "status":
      await statusCommand();
      break;

    case "revert":
      if (positionals.length < 2) {
        log("Error: Please specify a filename to revert", "red");
        process.exit(1);
      }
      await revertCommand(positionals[1]);
      break;

    case "list-operations":
      await listOperationsCommand();
      break;

    default:
      log(`Unknown command: ${command}`, "red");
      printUsage();
      process.exit(1);
  }
}

main().catch(err => {
  console.error("Error:", err);
  process.exit(1);
});
