// Runs tools/backtest.mjs on the private history and checks what it reports:
// the walk-forward forecast must beat "same as today" (persistence) on at least one target,
// the leakage self-test must show zero change, and every target's skill is printed honestly
// (including the eras where the model loses).
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, run, ok, DATA_PATH } from "./_lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let OUT = null;
const report = () => (OUT ||= execFileSync(process.execPath, [path.join(ROOT, "tools/backtest.mjs"), DATA_PATH], { encoding: "utf8", timeout: 120000 }));

function targets(out) {
  const res = {};
  const rx = /^(readiness|hrvZ|rhr)\s+nTest\s+(\d+)\s+MAE ([\d.]+).*?persistence ([\d.]+)\s+mean7 ([\d.]+)\s+skill (-?\d+)%\s+\|\s+80% cover (\d+)%/gm;
  for (const m of out.matchAll(rx)) res[m[1]] = { n: +m[2], mae: +m[3], persistence: +m[4], mean7: +m[5], skill: +m[6] / 100, cover: +m[7] / 100 };
  const eras = [...out.matchAll(/^\s+(whoop|fitbit)\s+n\s+(\d+)\s+MAE ([\d.]+)\s+persistence ([\d.]+)\s+mean7 ([\d.]+)\s+skill (-?\d+)%/gm)];
  return { res, eras };
}

test("backtest.mjs runs cleanly and reports all three targets", () => {
  const out = report();
  const { res } = targets(out);
  for (const k of ["readiness", "hrvZ", "rhr"]) ok(res[k] && res[k].n > 100, `target ${k} missing from report`);
  ok(!/NaN|undefined/.test(out), "NaN/undefined in the report");
}, { needsData: true });

test("forecast beats persistence on at least one target (and the report says so honestly)", () => {
  const { res, eras } = targets(report());
  const lines = [];
  let wins = 0;
  for (const [k, r] of Object.entries(res)) {
    const beatsP = r.mae < r.persistence, beatsM = r.mae < r.mean7;
    if (beatsP) wins++;
    lines.push(`${k}: MAE ${r.mae} vs persistence ${r.persistence} (${beatsP ? "beats" : "LOSES"}), vs 7-day mean ${r.mean7} (${beatsM ? "beats" : "LOSES"}), skill ${Math.round(r.skill * 100)}%, 80% band covers ${Math.round(r.cover * 100)}%, n=${r.n}`);
  }
  // eras are listed in target order readiness, hrvZ, rhr (whoop then fitbit)
  const names = ["readiness", "readiness", "hrvZ", "hrvZ", "rhr", "rhr"];
  eras.forEach((m, i) => {
    const skill = +m[6];
    lines.push(`  ${names[i] || "?"} ${m[1]} era: n=${m[2]} MAE ${m[3]} vs persistence ${m[4]}, skill ${skill}%${skill < 0 ? "  <- model loses to a naive forecast in this era (small n)" : ""}`);
  });
  for (const l of lines) console.log("       " + l);
  ok(wins >= 1, "forecast does not beat persistence on any target");
  for (const r of Object.values(res)) ok(r.cover > 0.6 && r.cover < 0.95, `80% band coverage ${r.cover} is badly calibrated`);
}, { needsData: true });

test("leakage self-test reports zero change for forecasts made before the scrambled period", () => {
  const out = report();
  const leaks = [...out.matchAll(/^leak test (\w+): (\d+) forecasts .* = (.*)$/gm)];
  ok(leaks.length >= 2, "leak test lines missing");
  for (const m of leaks) ok(/^0 \(no leakage\)/.test(m[3]), `leak in ${m[1]}: ${m[3]}`);
}, { needsData: true });

test("engine readiness model beats the naive mean out of sample", () => {
  const out = report();
  const learned = out.match(/learned weights\s+OOS MAE ([\d.]+)\s+OOS r2 ([\d.-]+)/);
  const naive = out.match(/train-mean naive\s+OOS MAE ([\d.]+)/);
  ok(learned && naive, "OOS lines missing");
  ok(+learned[1] < +naive[1], `learned ${learned[1]} vs naive ${naive[1]}`);
  ok(+learned[2] > 0.5, `OOS r2 ${learned[2]}`);
}, { needsData: true });

await run(import.meta.url);
