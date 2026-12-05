#!/usr/bin/env node
// Walk-forward backtest report for Pulse's models, run on a private history export.
//   node tools/backtest.mjs /path/to/pulse_history.json
// Prints aggregate metrics only (no per-day data), so the output is safe to paste.

import fs from "node:fs";
import * as E from "../js/engine.js";
import { trainForecast } from "../js/forecast.js";

const file = process.argv[2];
if (!file) {
  console.error("usage: node tools/backtest.mjs <pulse_history.json>");
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(file, "utf8"));
const days = Array.isArray(raw) ? raw : raw.days || [];
const { isNum, mean, median } = E;
const r1 = (x, n = 1) => (isNum(x) ? (Math.round(x * 10 ** n) / 10 ** n).toFixed(n) : "–");
const pc = (x) => (isNum(x) ? `${Math.round(x * 100)}%` : "–");
const line = (s = "") => console.log(s);
const hr = (title) => line(`\n=== ${title} ${"=".repeat(Math.max(0, 66 - title.length))}`);

const t0 = Date.now();
const H = E.addLoad(E.addBaselines(E.harmonise(days)));
const model = E.addReadiness(H);
const tPipe = Date.now() - t0;
const byDev = (d) => H.filter((h) => h.device === d);

hr("Data");
line(`days ${H.length} (${H[0]?.d} .. ${H[H.length - 1]?.d}), whoop ${byDev("whoop").length}, fitbit ${byDev("fitbit").length}, phone ${byDev("phone").length}`);
line(`engine pipeline ${tPipe} ms; in-sample readiness model r2=${r1(model.r2, 3)} n=${model.n} learned=${model.learned}`);

// ------------------------------------------------------------------ forecast
const t1 = Date.now();
const fc = trainForecast(H, { oracleAll: true });
const tFc = Date.now() - t1;
hr(`Tomorrow forecast (trained in ${tFc} ms)`);
if (!fc.ok) line(`not available: ${fc.reason}`);
else {
  const T = fc.tomorrow;
  line(`for ${T.d} (from ${T.basedOn}, ${T.device}) readiness ${r1(T.readiness.mean, 0)} [${r1(T.readiness.lo, 0)}, ${r1(T.readiness.hi, 0)}]`);
  if (T.hrvZ) line(`HRV z ${r1(T.hrvZ.mean, 2)} [${r1(T.hrvZ.lo, 2)}, ${r1(T.hrvZ.hi, 2)}]${isNum(T.hrvZ.ms) ? ` ~ ${r1(T.hrvZ.ms, 0)} ms` : ""}`);
  if (T.rhr) line(`RHR ${r1(T.rhr.mean)} bpm [${r1(T.rhr.lo)}, ${r1(T.rhr.hi)}] (dev ${r1(T.rhr.dev)} vs base ${r1(T.rhr.base)})`);
  line(`sleep need ${T.sleepNeedMin} min (strain ${T.sleep.strainAdj}, debt ${T.sleep.debtAdj}, slope ${r1(T.sleep.slope, 2)} min/strain ${T.sleep.learned ? `learned n=${T.sleep.n}` : "default"})`);
  line(`lambda ${fc.model.lambda}, bedtime lever per hour later: readiness ${r1(fc.levers.bedtimePerHour.readiness, 2)}, hrvZ ${r1(fc.levers.bedtimePerHour.hrvZ, 3)}, rhr ${r1(fc.levers.bedtimePerHour.rhr, 2)} bpm`);
  line("top standardised coefficients (readiness):");
  for (const f of fc.featureImportance.slice(0, 8)) line(`  ${f.label.padEnd(22)} coef ${r1(f.coef, 2).padStart(6)}  tomorrow ${r1(f.contribution, 2).padStart(6)}`);
}

const btRow = (name, b) => {
  if (!b || b.insufficient) return line(`${name}: insufficient (${b ? b.nTrain : 0} rows)`);
  line(`${name.padEnd(10)} nTest ${String(b.nTest).padStart(3)}  MAE ${r1(b.mae, 2)}  RMSE ${r1(b.rmse, 2)}  bias ${r1(b.bias, 2)}  r ${r1(b.r, 2)}  | persistence ${r1(b.baselines.persistence, 2)}  mean7 ${r1(b.baselines.mean7, 2)}  skill ${pc(b.skill)}  | 80% cover ${pc(b.coverage80)} width ${r1(b.width80, 1)}  | oracle-bedtime MAE ${r1(b.oracleBedtimeMae, 2)}`);
  for (const [era, m] of Object.entries(b.byEra || {})) {
    if (!m) continue;
    line(`   ${era.padEnd(7)} n ${String(m.n).padStart(3)}  MAE ${r1(m.mae, 2)}  persistence ${r1(m.baselines.persistence, 2)}  mean7 ${r1(m.baselines.mean7, 2)}  skill ${pc(m.skill)}  cover ${pc(m.coverage80)}`);
  }
};
hr("Forecast walk-forward (expanding window, weekly retrain, ACI 80%)");
for (const k of ["readiness", "hrvZ", "rhr"]) btRow(k, fc.backtests[k]);
line("note: the readiness *target* uses engine weights fitted on all WHOOP days (OOS r2 below is ~equal, so the effect is small);");
line("      hrvZ / rhr targets are fully causal. 'oracle-bedtime' = same model fed the actual bedtime (not known in the evening).");

// leakage self-test: scramble everything after a cutoff; forecasts made before it must not move
{
  const W = days.filter((d) => d.w && typeof d.w.hrv === "number");
  if (W.length > 200) {
    const cut = W[Math.floor(W.length * 0.6)].d;
    const end = W[Math.floor(W.length * 0.8)].d;
    const pipe = (ds) => E.addLoad(E.addBaselines(E.harmonise(ds)));
    const base = days.filter((d) => d.d <= end);
    const bad = base.map((d) => (d.d > cut ? { ...d, steps: 99999, w: d.w ? { ...d.w, hrv: 20, rhr: 80, strain: 21, on: d.w.on ? d.w.on.slice(0, 11) + "05:00:00" : d.w.on } : d.w } : d));
    const A = trainForecast(pipe(base)), B = trainForecast(pipe(bad));
    for (const k of ["hrvZ", "rhr"]) {
      const pa = A.backtests[k].points.filter((p) => p.d <= cut), pb = B.backtests[k].points.filter((p) => p.d <= cut);
      let diff = pa.length === pb.length ? 0 : Infinity;
      for (let i = 0; i < pa.length && isFinite(diff); i++) diff = Math.max(diff, Math.abs(pa[i].pred - pb[i].pred), Math.abs(pa[i].lo - pb[i].lo), Math.abs(pa[i].hi - pb[i].hi));
      line(`leak test ${k}: ${pa.length} forecasts made before ${cut}, max change after scrambling the future = ${diff === 0 ? "0 (no leakage)" : diff}`);
    }
  }
}

// ------------------------------------------------------------------ readiness model OOS
// Re-implements engine.addReadiness's features & ridge, but trains only on the past.
hr("Engine readiness model (learned weights) out-of-sample");
{
  const feat = (h, p) => [1, isNum(h.hrvZ) ? h.hrvZ : 0, isNum(h.rhrZ) ? h.rhrZ : 0, isNum(h.asleepZ) ? h.asleepZ : 0, isNum(h.respZ) ? h.respZ : 0, p && isNum(p.load) ? p.load / 21 : 0];
  const solve = (A, b) => {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      if (Math.abs(M[c][c]) < 1e-9) return null;
      for (let r = 0; r < n; r++) if (r !== c) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  };
  const fit = (X, y) => {
    const k = X[0].length;
    const A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0) + (i === j && i > 0 ? 2 : 0)));
    const b = Array.from({ length: k }, (_, i) => X.reduce((s, r, n) => s + r[i] * y[n], 0));
    return solve(A, b);
  };
  const rows = [];
  for (let i = 1; i < H.length; i++) if (isNum(H[i].rec) && isNum(H[i].hrvZ) && isNum(H[i].rhrZ)) rows.push({ x: feat(H[i], H[i - 1]), y: H[i].rec, t: H[i].t });
  const fallback = [55, 14, -8, 5, -3, -6];
  const pts = [];
  let w = null, lastT = -Infinity;
  for (let k = 40; k < rows.length; k++) {
    if (!w || rows[k].t - lastT >= 7 * E.DAY) {
      w = fit(rows.slice(0, k).map((r) => r.x), rows.slice(0, k).map((r) => r.y));
      lastT = rows[k].t;
    }
    const p = Math.max(1, Math.min(99, rows[k].x.reduce((s, x, j) => s + x * w[j], 0)));
    const pf = Math.max(1, Math.min(99, rows[k].x.reduce((s, x, j) => s + x * fallback[j], 0)));
    const trainMean = mean(rows.slice(0, k).map((r) => r.y));
    pts.push({ y: rows[k].y, p, pf, m: trainMean });
  }
  const mae = (f) => mean(pts.map((q) => Math.abs(q.y - f(q))));
  const ym = mean(pts.map((q) => q.y));
  const sst = pts.reduce((s, q) => s + (q.y - ym) ** 2, 0);
  const r2 = (f) => 1 - pts.reduce((s, q) => s + (q.y - f(q)) ** 2, 0) / sst;
  line(`target = WHOOP recovery %, rows ${rows.length}, OOS test ${pts.length} (first 40 rows warm-up, weekly retrain)`);
  line(`learned weights   OOS MAE ${r1(mae((q) => q.p), 2)}  OOS r2 ${r1(r2((q) => q.p), 3)}   (in-sample r2 ${r1(model.r2, 3)})`);
  line(`fallback weights  OOS MAE ${r1(mae((q) => q.pf), 2)}  OOS r2 ${r1(r2((q) => q.pf), 3)}`);
  line(`train-mean naive  OOS MAE ${r1(mae((q) => q.m), 2)}  OOS r2 ${r1(r2((q) => q.m), 3)}`);
}

// ------------------------------------------------------------------ HRV status band
hr("HRV status band (7-day lnRMSSD vs 60-day mean +/- 0.5 SD)");
for (const dev of ["whoop", "fitbit"]) {
  const D = byDev(dev).filter((h) => h.hrvStatus);
  if (!D.length) {
    line(`${dev}: no status days yet`);
    continue;
  }
  const by = { suppressed: [], normal: [], elevated: [] };
  let flips = 0;
  for (let i = 0; i < D.length; i++) {
    by[D[i].hrvStatus].push(D[i]);
    if (i && D[i].hrvStatus !== D[i - 1].hrvStatus) flips++;
  }
  const byT = new Map(H.map((h, i) => [h.d, i]));
  const next = (h, k, key) => {
    const v = [];
    const i0 = byT.get(h.d);
    for (let j = 1; j <= k; j++) { const n = H[i0 + j]; if (n && n.device === dev && isNum(n[key])) v.push(n[key]); }
    return v.length ? mean(v) : null;
  };
  line(`${dev}: ${D.length} days, status changes on ${pc(flips / Math.max(1, D.length - 1))} of days`);
  for (const [s, arr] of Object.entries(by)) {
    const nz = arr.map((h) => next(h, 3, "hrvZ")).filter(isNum);
    const nr = arr.map((h) => next(h, 1, "readiness")).filter(isNum);
    const nrec = arr.map((h) => next(h, 1, "rec")).filter(isNum);
    line(`   ${s.padEnd(10)} ${pc(arr.length / D.length).padStart(4)} (n ${String(arr.length).padStart(3)})  next-3d hrvZ ${r1(mean(nz), 2).padStart(5)}  next-day readiness ${r1(mean(nr), 0).padStart(3)}  next-day WHOOP rec ${nrec.length ? r1(mean(nrec), 0) : "–"}`);
  }
}

// ------------------------------------------------------------------ NightSignal
hr("NightSignal (overnight RHR vs expanding median, 2 nights in a row)");
for (const dev of ["whoop", "fitbit"]) {
  const D = byDev(dev).filter((h) => isNum(h.rhrMedian));
  if (!D.length) {
    line(`${dev}: still calibrating (needs 10 nights)`);
    continue;
  }
  const y = D.filter((h) => h.nightSignal === "yellow").length, r = D.filter((h) => h.nightSignal === "red").length;
  let episodes = 0;
  for (let i = 0; i < D.length; i++) if (D[i].nightSignal && (!i || !D[i - 1].nightSignal)) episodes++;
  const months = D.length / 30.4;
  const flagged = D.filter((h) => h.nightSignal), clean = D.filter((h) => !h.nightSignal);
  const recF = flagged.map((h) => h.rec).filter(isNum), recC = clean.map((h) => h.rec).filter(isNum);
  const alc = (arr) => arr.filter((h) => h.journal && "Have any alcoholic drinks?" in h.journal);
  const H1 = new Map(H.map((h, i) => [h.d, i]));
  const prevJ = (arr) => arr.map((h) => H[H1.get(h.d) - 1]).filter((p) => p && p.journal && "Have any alcoholic drinks?" in p.journal);
  const aF = prevJ(flagged), aC = prevJ(clean);
  line(`${dev}: ${D.length} nights scored, flagged ${pc((y + r) / D.length)} (yellow ${y}, red ${r}), ${episodes} episodes = ${r1(episodes / months, 2)}/month`);
  line(`   WHOOP recovery on flagged nights ${recF.length ? r1(mean(recF), 0) : "–"} vs others ${recC.length ? r1(mean(recC), 0) : "–"}; median overnight RHR ${r1(median(D.map((h) => h.rhr)), 1)}`);
  if (aF.length + aC.length >= 10) line(`   alcohol logged the day before: flagged ${aF.filter((p) => p.journal["Have any alcoholic drinks?"]).length}/${aF.length}, others ${aC.filter((p) => p.journal["Have any alcoholic drinks?"]).length}/${aC.length}`);
  line(`   note: no illness labels in the data, so every flag is counted toward the alarm rate (upper bound on false alarms)`);
}
line(`\ntotal runtime ${Date.now() - t0} ms`);
