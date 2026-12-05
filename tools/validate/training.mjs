// Backtest + cross-implementation validation for js/algos/training.js.
//
//   node tools/validate/training.mjs
//
// Env (all optional):
//   PULSE_HISTORY  path to the private daily bundle   (default ~/Desktop/Health/pulse_history.json)
//   PYTHON         interpreter with numpy + scipy     (default python3)
//   RSCRIPT        Rscript with zoo + jsonlite        (default Rscript; skipped if missing)
//   HEALTH_CSV     combined_health_csv folder; with ZONES=1 also re-runs the zone-definition probe (~20 s)
//
// What is compared (max |Δ| and max relative Δ printed for each):
//   A. Published reference values: geniemax-core's unit tests (ScoresTests/BaselineTests), OpenStrap/analytics'
//      readiness tests and its strain anchor table (load_trimp.dart), Edwards/Lucia hand examples.
//   B. Same inputs through reference implementations (tools/validate/training.py, training.R):
//      geniemax transliteration (TRIMP, strain, τ, PMC, full recovery series on the real nights), scipy (Φ, quad
//      integral of the zone weight, Pearson/Spearman, multi-start least_squares Banister fit), OpenStrap/Plews
//      independent numpy implementations, Athlytics' own ACWR R code (rolling + EWMA) on the real daily loads.
//   C. Synthetic Banister data with known parameters (does the fitter recover them?).
// Private data is only read; intermediate JSON goes to the OS temp dir, never into the repo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as T from "../../js/algos/training.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HIST = process.env.PULSE_HISTORY || path.join(os.homedir(), "Desktop/Health/pulse_history.json");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-validate-training-"));
const rows = [];
let failed = 0;

/** Compare two numeric arrays (nulls must coincide). */
function cmp(name, js, ref, tol = 1e-6, note = "") {
  let maxAbs = 0, maxRel = 0, n = 0, nullMismatch = 0;
  for (let i = 0; i < Math.max(js.length, ref.length); i++) {
    const a = js[i], b = ref[i];
    const an = a === null || a === undefined || Number.isNaN(a), bn = b === null || b === undefined || Number.isNaN(b);
    if (an || bn) { if (an !== bn) nullMismatch++; continue; }
    const d = Math.abs(a - b); n++;
    maxAbs = Math.max(maxAbs, d); maxRel = Math.max(maxRel, d / Math.max(1e-12, Math.abs(b)));
  }
  const ok = maxAbs <= tol && nullMismatch === 0;
  if (!ok) failed++;
  rows.push({ check: name, n, maxAbs: +maxAbs.toPrecision(3), maxRel: +maxRel.toPrecision(3), nullMismatch, tol, ok, note });
}

// ------------------------------------------------------------------ A. published reference values
// geniemax-core Tests/GenieMaxTests/ScoresTests.swift
cmp("geniemax test: recovery(zH=1,zR=-1,zRR=-1,zS=1)", [T.recoveryGenie(1, -1, -1, 1), T.recoveryGenie(0, 0, 0, 0)], [84.134475, 50], 1e-4, "ScoresTests.recoveryComposite");
cmp("geniemax test: custom weights", [T.recoveryGenie(1, 1, 1, 1, [1, 0, 0, 0]), T.recoveryGenie(1, 1, 1, 1, [0, 1, 0, 0])], [84.134475, 15.865525], 1e-4);
cmp("geniemax test: calibrateTau(12,130) & strain", [T.calibrateTau(12, 130), T.strainGenie(130, T.calibrateTau(12, 130))], [153.428925, 12], 1e-4);
{ const p = T.pmc([0.9, 3.3]); cmp("geniemax test: PMC [0.9,3.3] day 2 ctl/atl/tsb", [p.ctl[1], p.atl[1], p.tsb[1]], [0.0983206927, 0.5431634768, -0.4448427841], 1e-9); }
{ const b = new T.RollingBaseline(0.25); for (const v of [50, 52, 48, 51, 49, 53]) b.update(v); const before = b.z(60); b.update(47); const c = new T.RollingBaseline(0.25); for (let i = 0; i < 10; i++) c.update(50);
  cmp("geniemax test: baseline ≥7 gate, sd=0 → null", [before === null ? 1 : 0, b.z(60) !== null ? 1 : 0, c.z(50) === null ? 1 : 0], [1, 1, 1], 0, "BaselineTests"); }
// OpenStrap/analytics test/onehz/readiness_calibration_test.dart
{ const c1 = T.readinessCompositeOpenStrap({ rhr: -1, resp: 1 }); const unc = T.readinessScoreOpenStrap(-1, []);
  const hist20 = Array.from({ length: 20 }, (_, i) => (i % 2 ? 0.5 : -0.5)); const cal = T.readinessScoreOpenStrap(-1, hist20);
  const floorH = new Array(20).fill(0); const fl = T.readinessScoreOpenStrap(-1, floorH);
  const sig = 1.4826 * 0.5; // ±0.5 alternating: median 0, MAD 0.5 (20 nights ≥ 14 → calibrated)
  cmp("openstrap test: weightSum 0.90 & z=(0.70·−1+0.20·1)/0.90", [c1.weightSum, c1.z], [0.9, (0.7 * -1 + 0.2 * 1) / 0.9], 1e-12);
  cmp("openstrap test: uncalibrated 100/(1+e^1); floor σ=0.3; σ=MAD·1.4826", [unc.score, fl.sigma, fl.score, cal.sigma, cal.score], [100 / (1 + Math.exp(1)), 0.3, 100 / (1 + Math.exp(0.65 / 0.3)), sig, 100 / (1 + Math.exp(0.65 / sig))], 1e-9);
  const capped = T.readinessScoreOpenStrap(0, new Array(20).fill(-0.8));
  cmp("openstrap test: centre capped −0.8 → −0.5", [capped.centre, capped.score], [-0.5, 100 / (1 + Math.exp(-0.65 * 0.5 / 0.3))], 1e-9); }
// OpenStrap/analytics lib/src/onehz/clinical/load_trimp.dart anchor table (RHR 60, HRmax 187, male, 960 waking min at 85 bpm)
{ const day = (blocks) => { const s = [{ t: 0, hr: 85 }]; let t = 0; for (const [m, hr] of blocks) for (let i = 0; i < m; i++) s.push({ t: (t += 60), hr }); return s; };
  const scen = [[[960, 85]], [[900, 85], [60, 105]], [[915, 85], [45, 145]], [[870, 85], [90, 165]], [[660, 85], [300, 160]]];
  const trimps = scen.map((b) => T.banisterTrimpSeries(day(b), 60, 187, "M", 90));
  cmp("openstrap anchors: day TRIMP (176.5/192.3/237.9/392.9/806.9)", trimps, [176.5, 192.3, 237.9, 392.9, 806.9], 0.06, "table printed to 0.1");
  cmp("openstrap anchors: lump strain Q=0.20 (0/2.70/8.55/16.54/21)", trimps.map((t) => T.openStrapDayStrain(t, 960, 0.2)), [0, 2.7, 8.55, 16.54, 21], 0.006, "table printed to 0.01"); }
// Edwards / Lucia hand examples
{ const w = { src: "whoop", min: 50, hrz: [10, 10, 10, 10, 10] }; const bands = T.zoneBands(w, 200, 50);
  cmp("Edwards: 10 min in each zone → 150", [T.edwardsTrimp(bands, 200)], [150], 1e-9);
  const lb = [{ lo: 100, hi: 100, min: 30 }, { lo: 160, hi: 160, min: 20 }, { lo: 190, hi: 190, min: 10 }];
  cmp("Lucia: 30 <VT1, 20 VT1-VT2, 10 >VT2 → 100", [T.luciaTrimp(lb, 200)], [100], 1e-9); }
// GoldenCheetah TRIMPPoints formula identity: avg-HR TRIMP == per-sample TRIMP at constant HR
cmp("GoldenCheetah avg-HR TRIMP == constant-HR series", [T.banisterTrimpAvg(45, 150, 50, 200, "M"), T.banisterTrimpAvg(45, 150, 50, 200, "F")],
  [T.banisterTrimpSeries([{ t: 0, hr: 150 }, ...Array.from({ length: 45 }, (_, i) => ({ t: 60 * (i + 1), hr: 150 }))], 50, 200, "M"), T.banisterTrimpSeries([{ t: 0, hr: 150 }, ...Array.from({ length: 45 }, (_, i) => ({ t: 60 * (i + 1), hr: 150 }))], 50, 200, "F")], 1e-9);

// ------------------------------------------------------------------ B. same inputs through reference code
let A = null;
if (fs.existsSync(HIST)) {
  const bundle = JSON.parse(fs.readFileSync(HIST, "utf8"));
  const t0 = performance.now(); const S = T.summarize({ bundle }); const ms = performance.now() - t0;
  A = T.analyze({ bundle });
  console.log(`summarize() on the real bundle: ${ms.toFixed(0)} ms (budget 200 ms), ${A.nights.length} nights, ${A.workouts.length} workouts, ${A.dates.length} load days`);

  // Banister fit cases (same training rows the JS uses)
  const dIdx = new Map(A.dates.map((d, i) => [d, i]));
  const rec = A.dates.map(() => null); for (const n of A.nights) if (n.src === "whoop" && n.rec != null && dIdx.has(n.d)) rec[dIdx.get(n.d)] = n.rec;
  const meas = rec.map((v, i) => (v != null ? i : -1)).filter((i) => i >= 0), cut = meas[Math.floor(meas.length * 0.7)], train = meas.filter((i) => i < cut);
  const jsRec = T.fitBanister(A.loads, rec, { idx: train });
  // synthetic: known parameters on the real load pattern + seeded Gaussian noise
  let seed = 42; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const truth = { p0: 60, k1: 0.08, k2: 0.25, tau1: 30, tau2: 5 };
  const synth = T.banisterPredict(A.loads, truth).map((v) => v + 1.0 * gauss());
  const sIdx = synth.map((_, i) => i).filter((i) => i >= 60);
  const jsSyn = T.fitBanister(A.loads, synth, { idx: sIdx });
  cmp("synthetic Banister: recovered τ1, τ2 (truth 30, 5)", [jsSyn.tau1, jsSyn.tau2], [30, 5], 3, "1 SD noise; tolerance 3 days");
  cmp("synthetic Banister: recovered k1, k2 (truth 0.08, 0.25)", [jsSyn.k1, jsSyn.k2], [0.08, 0.25], 0.03);

  const nightsLite = A.nights.map((n) => ({ d: n.d, src: n.src, hrv: n.hrv, rhr: n.rhr, resp: n.resp, sleepPerf: n.sleepPerf, asleep: n.asleep, need: n.need }));
  const trimpCases = [], strainCases = [], tauCases = [], zoneCases = [], phiGrid = [];
  for (const dt of [1, 30, 60]) for (const hrr of [-0.1, 0, 0.25, 0.5, 0.75, 1, 1.2]) for (const male of [true, false]) trimpCases.push({ dt, hrr, male });
  for (const trimp of [0, 10, 50, 100, 250, 800]) for (const tau of [47.6, 100, 153.4]) strainCases.push({ trimp, tau });
  for (const strain of [2, 8, 12, 18, 20.5]) for (const trimp of [20, 130, 400]) tauCases.push({ strain, trimp });
  for (const [x1, x2] of [[0, 0.1], [0.1, 0.35], [0.35, 0.5], [0.5, 0.7], [0.7, 0.9], [0.9, 1], [0.95, 1.2], [-0.2, 0.2]]) for (const sex of ["M", "F"]) zoneCases.push({ x1, x2, sex });
  for (let z = -4; z <= 4; z += 0.25) phiGrid.push(z);
  const corr = { x: A.nights.map((n, i) => A.series.ensemble[i]).filter((v, i) => v != null && A.nights[i].rec != null), y: A.nights.filter((n, i) => A.series.ensemble[i] != null && n.rec != null).map((n) => n.rec) };
  const input = { loads: A.loads, nights: nightsLite, trimpCases, strainCases, tauCases, zoneCases, phiGrid, corr,
    banister: { whoopRecovery: { loads: A.loads, perf: rec, idx: train, js: jsRec }, synthetic: { loads: A.loads, perf: synth, idx: sIdx, js: jsSyn } } };
  const inPath = path.join(tmp, "in.json"), pyOut = path.join(tmp, "py.json"), rOut = path.join(tmp, "r.json");
  fs.writeFileSync(inPath, JSON.stringify(input));

  let P = null;
  try { execFileSync(process.env.PYTHON || "python3", [path.join(here, "training.py"), inPath, pyOut], { stdio: ["ignore", "inherit", "inherit"] }); P = JSON.parse(fs.readFileSync(pyOut, "utf8")); }
  catch (e) { console.log("python reference failed (needs numpy+scipy; set PYTHON=…):", e.message); failed++; }
  if (P) {
    cmp("geniemax port: banisterTRIMP grid", trimpCases.map((c) => T.banisterTrimpSeries([{ t: 0, hr: 100 }, { t: c.dt * 60, hr: 60 + c.hrr * 120 }], 60, 180, c.male ? "M" : "F", 1e9)), P.genie_trimp, 1e-9, "series form, HR inside 40..220");
    cmp("geniemax port: strain(trimp,τ)", strainCases.map((c) => T.strainGenie(c.trimp, c.tau)), P.genie_strain, 1e-12);
    cmp("geniemax port: calibrateTau", tauCases.map((c) => T.calibrateTau(c.strain, c.trimp)), P.genie_tau, 1e-9);
    cmp("geniemax port: PMC CTL on real loads", A.pmc.ctl, P.genie_ctl, 1e-9);
    cmp("geniemax port: PMC ATL on real loads", A.pmc.atl, P.genie_atl, 1e-9);
    cmp("geniemax port: recovery series on real nights", A.series.genie, P.genie_recovery, 1e-4, "Φ via erf approximation (≤1.5e-7)");
    cmp("scipy: Φ(z) grid", phiGrid.map(T.phi), P.phi, 2e-7);
    cmp("scipy quad: zone-averaged Banister weight", zoneCases.map((c) => T.banisterZoneWeight(c.x1, c.x2, c.sex)), P.zoneWeight, 1e-9);
    cmp("scipy.stats: Pearson / Spearman", [T.pearson(corr.x, corr.y), T.spearman(corr.x, corr.y)], [P.pearson, P.spearman], 1e-9);
    cmp("OpenStrap (numpy, from docs): readiness score", A.series.openstrap.map((o) => o.score), P.openstrap_score, 1e-9);
    cmp("OpenStrap (numpy, from docs): composite z", A.series.openstrap.map((o) => o.z), P.openstrap_z, 1e-9);
    cmp("Plews (numpy): HRV status score", A.series.hrvStatus.map((o) => o.score), P.plews, 2e-5);
    for (const [name, js] of [["whoopRecovery", jsRec], ["synthetic", jsSyn]]) {
      const sp = P.banister[name];
      const ratio = js.sse / sp.sse;
      rows.push({ check: `Banister fit (${name}): JS grid SSE / scipy least_squares SSE`, n: js.n, maxAbs: +ratio.toFixed(4), maxRel: null, nullMismatch: 0, tol: "≤1.01", ok: ratio <= 1.01, note: `JS τ1=${js.tau1} τ2=${js.tau2} k1=${js.k1.toPrecision(3)} k2=${js.k2.toPrecision(3)} | scipy τ1=${sp.params.tau1.toFixed(2)} τ2=${sp.params.tau2.toFixed(2)} k1=${sp.params.k1.toPrecision(3)} k2=${sp.params.k2.toPrecision(3)}` });
      if (ratio > 1.01) failed++;
    }
  }
  try {
    execFileSync(process.env.RSCRIPT || "Rscript", [path.join(here, "training.R"), inPath, rOut], { stdio: ["ignore", "inherit", "inherit"] });
    const R = JSON.parse(fs.readFileSync(rOut, "utf8"));
    const nn = (a) => a.map((v) => (v === "NA" ? null : v));
    cmp("Athlytics R: EWMA acute / chronic", [...A.acwrEwma.acute, ...A.acwrEwma.chronic], nn([...R.ewma.acute, ...R.ewma.chronic]), 1e-9);
    cmp("Athlytics R: EWMA ACWR + 7-d smooth", [...A.acwrEwma.acwr, ...A.acwrEwma.acwrSmooth], nn([...R.ewma.acwr, ...R.ewma.acwr_smooth]), 1e-9);
    cmp("Athlytics R: rolling 7/28 acute / chronic", [...A.acwrRolling.acute, ...A.acwrRolling.chronic], nn([...R.rolling.acute, ...R.rolling.chronic]), 1e-9);
    cmp("Athlytics R: rolling ACWR + 7-d smooth", [...A.acwrRolling.acwr, ...A.acwrRolling.acwrSmooth], nn([...R.rolling.acwr, ...R.rolling.acwr_smooth]), 1e-9);
  } catch (e) { console.log("Rscript reference skipped:", e.message.split("\n")[0]); }

  // backtest summary (what the app will show)
  console.log("\nBacktest on the real data:");
  console.log(JSON.stringify({ strain: S.strain.calibration, dayStrain: S.strain.day, recoveryVsWhoop: S.recovery.vsWhoop,
    banister: Object.fromEntries(Object.entries(S.banister).map(([k, v]) => [k, v && { params: v.params, testRmse: v.testRmse, naiveMeanRmse: v.naiveMeanRmse, persistenceRmse: v.persistenceRmse, rolling7Rmse: v.rolling7Rmse, skillVsMean: v.skillVsMean, beatsAllNaive: v.beatsAllNaive }])) }, null, 1));
  if (ms > 200) { console.log("summarize() over the 200 ms budget"); failed++; }

  // CSV preprocessing helpers must key days exactly like the bundle (wake date for nights, workout start date)
  const HC = process.env.HEALTH_CSV || path.join(os.homedir(), "Desktop/Health/combined_health_csv");
  const cycF = path.join(HC, "whoop/physiological_cycles.csv"), wkF = path.join(HC, "whoop/workouts.csv");
  if (fs.existsSync(cycF) && fs.existsSync(wkF)) {
    const cn = T.whoopNightsFromCsv(fs.readFileSync(cycF, "utf8")), bn = new Map(A.nights.filter((n) => n.src === "whoop").map((n) => [n.d, n]));
    const dupN = cn.length - new Set(cn.map((n) => n.d)).size;
    const pn = cn.filter((n) => n.rec != null && bn.get(n.d)?.rec != null);
    cmp("whoopNightsFromCsv day key vs bundle: recovery", pn.map((n) => n.rec), pn.map((n) => bn.get(n.d).rec), 0.5, `${pn.length} nights, ${dupN} duplicate keys`);
    if (dupN) failed++;
    const cw = T.whoopWorkoutsFromCsv(fs.readFileSync(wkF, "utf8")), bw = new Map(A.workouts.filter((w) => w.src === "whoop").map((w) => [String(w.start).slice(0, 16).replace("T", " "), w]));
    const pw = cw.filter((w) => bw.has(String(w.start).slice(0, 16)));
    cmp("whoopWorkoutsFromCsv day key == bundle", pw.map((w) => (bw.get(String(w.start).slice(0, 16)).d === w.d ? 1 : 0)), pw.map(() => 1), 0, `${pw.length} workouts`);
  }

  if (process.env.ZONES === "1") {
    const H = process.env.HEALTH_CSV || path.join(os.homedir(), "Desktop/Health/combined_health_csv");
    const out = execFileSync(process.env.PYTHON || "python3", [path.join(here, "training.py"), "--zones", path.join(H, "apple/records/heart_rate.csv"), HIST, path.join(H, "whoop/workouts.csv"), path.join(H, "whoop/physiological_cycles.csv")], { maxBuffer: 1 << 24 }).toString();
    const Z = JSON.parse(out); const best = (b) => Z.whoop.filter((r) => r.basis === b).sort((x, y) => x.medianL1pct - y.medianL1pct)[0];
    console.log("\nZone-definition probe:", JSON.stringify({ whoopMatched: Z.whoop_matched, bestHrmax: best("hrmax"), bestHrr: best("hrr"), fitbitMatched: Z.fitbit_matched, fitbit: Z.fitbit }));
  }
} else console.log(`(no private bundle at ${HIST}: only published-reference checks ran)`);

// edge cases
{ const e = T.summarize({}), s = T.summarize({ bundle: { days: [{ d: "2026-01-01", w: { hrv: 80, rhr: 50, rec: 60 } }] } });
  cmp("empty / 1-night input does not throw", [e.ok ? 1 : 0, s.ok ? 1 : 0], [0, 1], 0); }

console.table(rows.map((r) => ({ ...r, note: (r.note || "").slice(0, 90) })));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
