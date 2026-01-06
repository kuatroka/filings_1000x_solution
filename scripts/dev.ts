#!/usr/bin/env bun
/**
 * Development script to start both API server and React frontend in parallel
 */

import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(__dirname);

console.log(`
╔════════════════════════════════════════════════════════════╗
║    SEC 13F x1000 - Full Application (Dev Mode)             ║
║                                                            ║
║  Starting API server and React frontend in parallel...     ║
╚════════════════════════════════════════════════════════════╝
`);

let processCount = 0;
let readyCount = 0;

const processes: any[] = [];

function onProcessReady() {
  readyCount++;
  if (readyCount === 2) {
    console.log(`
╔════════════════════════════════════════════════════════════╗
║              ✅ Application Ready!                         ║
║                                                            ║
║  API Server:  http://localhost:3005                        ║
║  Dashboard:   http://localhost:5173                        ║
║                                                            ║
║  Press Ctrl+C to stop all services                         ║
╚════════════════════════════════════════════════════════════╝
`);
  }
}

// Start API Server
console.log("Starting API server on port 3005...");
const apiServer = spawn("bun", ["run", "dashboard-mosaic/server.ts"], {
  cwd: rootDir,
  stdio: "inherit",
  shell: true
});

processes.push(apiServer);
processCount++;

// Give API server 1 second to start before frontend
await new Promise(resolve => setTimeout(resolve, 1000));

// Start React Frontend
console.log("\nStarting React frontend on port 5173...");
const frontend = spawn("bun", ["run", "dev"], {
  cwd: join(rootDir, "dashboard-mosaic"),
  stdio: "inherit",
  shell: true
});

processes.push(frontend);
processCount++;

onProcessReady();

// Handle cleanup on exit
process.on("SIGINT", () => {
  console.log("\n\nShutting down services...");
  processes.forEach(p => p.kill());
  setTimeout(() => process.exit(0), 500);
});

process.on("SIGTERM", () => {
  processes.forEach(p => p.kill());
  process.exit(0);
});

// Wait for processes
await Promise.all([
  new Promise(() => apiServer.on("exit", () => {})),
  new Promise(() => frontend.on("exit", () => {}))
]);
