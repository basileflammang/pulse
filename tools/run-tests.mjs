#!/usr/bin/env node
// Runs every tools/tests/*.test.mjs in its own node process and exits non-zero on any failure.
//   node tools/run-tests.mjs [/path/to/pulse_history.json]      (or set PULSE_DATA)
// Without a data path, the tests that need the private history are skipped (synthetic ones still run).
// The history is only read from that path; nothing is copied into the repo.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "tests");
const data = process.argv[2] || process.env.PULSE_DATA || "";
if (data && !fs.existsSync(data)) {
  console.error(`data file not found: ${data}`);
  process.exit(2);
}
const only = process.argv.slice(3);
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.mjs") && (!only.length || only.some((o) => f.includes(o)))).sort();
console.log(`Pulse tests: ${files.length} files, ${data ? "with private history" : "NO data path (real-data tests skipped)"}\n`);
const t0 = Date.now();
let failed = [], pass = 0, fail = 0, skip = 0;
for (const f of files) {
  console.log(`▸ ${f}`);
  const r = spawnSync(process.execPath, [path.join(dir, f), ...(data ? [data] : [])], { encoding: "utf8", env: { ...process.env, PULSE_DATA: data }, timeout: 300000 });
  process.stdout.write(r.stdout || "");
  if (r.stderr) process.stdout.write(r.stderr.split("\n").map((l) => (l ? "  ! " + l : l)).join("\n"));
  const m = (r.stdout || "").match(/(\d+) passed, (\d+) failed, (\d+) skipped/);
  if (m) {
    pass += +m[1];
    fail += +m[2];
    skip += +m[3];
  }
  if (r.status !== 0 || !m) failed.push(f + (r.signal ? ` (${r.signal})` : !m ? " (crashed)" : ""));
}
console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failed.length) {
  console.log(`FAILED: ${failed.join(", ")}`);
  process.exit(1);
}
console.log("ALL GREEN");
