/**
 * Dashboard API Server
 *
 * Uses the unified detection engine for all detection and processing logic.
 * This ensures CLI and Dashboard use the exact same algorithms.
 */

import { serve, file } from "bun";
import { join } from "path";
import {
  getDetectionEngine,
  CONFIG
} from "../src/detection-engine";
import {
  getFileStats,
  parseFilename,
  quarterToSortKey
} from "../src/parquet-utils";
import { readdirSync } from "fs";

const PORT = 3005;

// Get the detection engine singleton
const engine = getDetectionEngine();
const stateManager = engine.getStateManager();

serve({
  port: PORT,
  idleTimeout: 120, // 2 minutes timeout for slow queries

  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    // Serve static files
    if (path === "/" || path === "/index.html") {
      return new Response(file(join(import.meta.dir, "index.html")));
    }

    // Get list of CIKs with file counts
    if (path === "/api/ciks") {
      const cikMap = engine.getAllCiks();
      const ciks = Array.from(cikMap.entries()).map(([cik, files]) => ({
        cik,
        fileCount: files.length,
        files: files
      }));
      ciks.sort((a, b) => a.cik - b.cik);
      return Response.json(ciks);
    }

    // Get data for a specific CIK
    if (path.startsWith("/api/cik/")) {
      const cik = parseInt(path.split("/")[3]);

      // Get verified filings
      const verified = await engine.getVerifiedFilings(cik);

      // Get antigravity files
      let antigravity = await engine.getAntigravityFiles(cik);

      // Filter out already processed files (from shared state)
      if (stateManager) {
        antigravity = antigravity.filter(ag => !stateManager.isProcessed(ag.filename));
      }

      // Get processed count for this CIK
      const cikStatus = stateManager?.getCikStatus(cik);

      return Response.json({
        cik,
        verified: verified.map(v => ({
          quarter: v.quarter,
          value: v.value,
          rowCount: v.rowCount,
          accessionNumber: v.accessionNumber,
          medianPricePerShare: v.medianPricePerShare
        })),
        antigravity: antigravity.map(ag => ({
          filename: ag.filename,
          quarter: ag.quarter,
          date: ag.date,
          accessionNumber: ag.accessionNumber,
          value: ag.value,
          rowCount: ag.rowCount,
          medianPricePerShare: ag.medianPricePerShare
        })),
        processedCount: cikStatus?.processedFiles || 0
      });
    }

    // Get summary statistics
    if (path === "/api/summary") {
      const cikMap = engine.getAllCiks();
      const stateSummary = stateManager?.getSummary();

      return Response.json({
        totalCiks: cikMap.size,
        totalFiles: Array.from(cikMap.values()).reduce((sum, files) => sum + files.length, 0),
        processedFiles: stateSummary?.processedFiles || 0,
        pendingFiles: stateSummary?.pendingFiles || 0
      });
    }

    // Run detection for a CIK using the unified engine
    if (path === "/api/detect" && req.method === "POST") {
      try {
        const { cik } = await req.json();
        const evaluations = await engine.evaluateCik(cik);

        return Response.json({
          cik,
          evaluations: evaluations.map(e => ({
            filename: e.filename,
            quarter: e.quarter,
            status: e.status,
            message: e.message,
            confidence: e.confidence,
            strategyUsed: e.strategyUsed,
            currentValue: e.currentValue,
            projectedValue: e.projectedValue
          }))
        });
      } catch (e: any) {
        return Response.json({ error: e.message }, { status: 500 });
      }
    }

    // Apply x1000 multiplication to selected files
    if (path === "/api/apply-x1000" && req.method === "POST") {
      try {
        const body = await req.json();
        const files: string[] = body.files || [];

        if (files.length === 0) {
          return Response.json({ success: false, error: "No files specified" });
        }

        let processed = 0;
        const errors: string[] = [];
        const results: any[] = [];

        for (const filename of files) {
          const result = await engine.applyX1000(filename, 'dashboard_manual');

          if (result.success) {
            processed++;
            results.push({
              filename,
              originalValue: result.originalValue,
              newValue: result.newValue
            });
          } else {
            errors.push(`${filename}: ${result.error}`);
          }
        }

        return Response.json({
          success: true,
          processed,
          errors: errors.length > 0 ? errors : undefined,
          results
        });
      } catch (e: any) {
        return Response.json({ success: false, error: e.message });
      }
    }

    // Divide by 1000
    if (path === "/api/divide-1000" && req.method === "POST") {
      try {
        const body = await req.json();
        const files: string[] = body.files || [];

        if (files.length === 0) {
          return Response.json({ success: false, error: "No files specified" });
        }

        let processed = 0;
        const errors: string[] = [];

        for (const filename of files) {
          const result = await engine.divideBy1000(filename, 'dashboard_manual');

          if (result.success) {
            processed++;
          } else {
            errors.push(`${filename}: ${result.error}`);
          }
        }

        return Response.json({
          success: true,
          processed,
          errors: errors.length > 0 ? errors : undefined
        });
      } catch (e: any) {
        return Response.json({ success: false, error: e.message });
      }
    }

    // Revert last operation on a file
    if (path === "/api/revert" && req.method === "POST") {
      try {
        const { filename } = await req.json();

        if (!filename) {
          return Response.json({ success: false, error: "No filename specified" });
        }

        const result = await engine.revertLastOperation(filename);

        return Response.json({
          success: result.success,
          originalValue: result.originalValue,
          newValue: result.newValue,
          error: result.error
        });
      } catch (e: any) {
        return Response.json({ success: false, error: e.message });
      }
    }

    // Get operation history for a file
    if (path === "/api/operations" && req.method === "GET") {
      const filename = url.searchParams.get("filename");

      if (filename && stateManager) {
        const operations = stateManager.getOperationsForFile(filename);
        return Response.json(operations);
      }

      // Return all recent operations
      const operations = stateManager?.getAllOperations(100) || [];
      return Response.json(operations);
    }

    // Get processed CIKs (for marking as corrected in dropdown)
    if (path === "/api/processed-ciks") {
      const processedCiks = stateManager?.getProcessedCiks() || [];
      return Response.json(processedCiks.map(c => String(c)));
    }

    // Get system status
    if (path === "/api/status") {
      const summary = stateManager?.getSummary();
      return Response.json(summary || {});
    }

    return new Response("Not Found", { status: 404 });
  }
});

console.log(`
╔════════════════════════════════════════════════════════════╗
║           SEC 13F x1000 Dashboard Server                   ║
║                                                            ║
║  Dashboard: http://localhost:${PORT}                          ║
║  Using unified detection engine                            ║
╚════════════════════════════════════════════════════════════╝
`);
