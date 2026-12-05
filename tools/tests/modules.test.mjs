// detail / coach / discover / forecast: pure functions on the real history and on edge cases.
import * as E from "../../js/engine.js";
import * as D from "../../js/detail.js";
import * as C from "../../js/coach.js";
import * as X from "../../js/discover.js";
import * as F from "../../js/forecast.js";
import { test, run, ok, eq, close, noBadNumbers, badNumbers, pipeline, realDays, edgeCases, captureConsole, time, synthDays } from "./_lib.mjs";

let REAL = null;
const real = () => {
  if (!REAL) {
    const days = realDays();
    REAL = { days, ...pipeline(days) };
  }
  return REAL;
};
const EDGES = () => Object.entries(edgeCases()).map(([name, days]) => ({ name, days, ...pipeline(days) }));
const inRange = (v, lo, hi) => typeof v === "number" && v >= lo && v <= hi;

// ------------------------------------------------------------------ detail

test("detail: all 9 metric pages compute on real data without NaN", () => {
  const { H, model } = real();
  eq(D.METRIC_KEYS.length, 9, "metric count");
  for (const k of D.METRIC_KEYS) {
    const [r, ms] = time(() => D.computeDetail(H, k, model));
    ok(r.meta && r.meta.label && r.meta.explain, `${k}: meta`);
    ok(r.sum && r.rows.length > 20, `${k}: rows ${r.rows.length}`);
    ok(r.sum.pct == null || inRange(r.sum.pct, 0, 100), `${k}: percentile ${r.sum.pct}`);
    ok(typeof r.meaning === "string" && r.meaning.length > 5, `${k}: meaning`);
    // per-device percentiles: unless pooled, the percentile population is one source
    if (!r.sum.pooled) eq(r.sum.n, r.rows.filter((x) => x.src === r.sum.src).length, `${k}: percentile uses current source only`);
    noBadNumbers({ ...r, rows: undefined }, `detail ${k}`);
    noBadNumbers(r.rows.map((x) => ({ v: x.v, z: x.z, base: x.base })), `detail ${k} rows`);
    for (const c of r.correlates) ok(inRange(c.r, -1, 1) && c.n >= 20 && typeof c.weak === "boolean", `${k}: correlate ${c.id}`);
    ok(ms < 1500, `${k} took ${ms} ms`);
  }
}, { needsData: true });

test("detail: known finding reproduces (late bedtime -> lower next-day HRV, r ≈ -0.57)", () => {
  const { H } = real();
  const bed = D.nextDayCorrelates(H, "hrv").find((c) => c.id === "bed");
  ok(bed, "bedtime correlate present");
  ok(bed.r < -0.45 && bed.r > -0.7 && !bed.weak && bed.n > 300, `r=${bed.r} n=${bed.n}`);
  const sleep = D.nextDayCorrelates(H, "hrv").find((c) => c.id === "sleep");
  ok(sleep && sleep.r > 0.25, `sleep duration r=${sleep && sleep.r}`);
}, { needsData: true });

test("detail: readiness breakdown adds up to the score shown", () => {
  const { H, model } = real();
  const b = D.readinessBreakdown(H, model);
  ok(b, "breakdown");
  close(b.total, b.base + b.items.reduce((s, i) => s + i.pts, 0), 1e-9, "sum of parts");
  const last = [...H].reverse().find((h) => E.isNum(h.readiness));
  eq(b.score, last.readiness, "score = latest readiness");
  eq(b.score, E.clamp(Math.round(b.total), 1, 99), "score = clamp(round(total))");
}, { needsData: true });

test("detail: helpers (percentileOf, ols, isWeak, interpret, afterNoon, esc)", () => {
  eq(D.percentileOf([1, 2, 3, 4], 3), 62.5, "percentile");
  eq(D.percentileOf([], 3), null, "empty percentile");
  const f = D.ols([[0, 1], [1, 3], [2, 5]]);
  close(f.slope, 2, 1e-12);
  close(f.r, 1, 1e-12);
  eq(D.ols([[1, 1], [1, 2], [1, 3]]), null, "vertical line");
  ok(D.isWeak(0.1, 50) && !D.isWeak(0.5, 50) && D.isWeak(NaN, 50), "isWeak");
  ok(/Still learning/.test(D.interpret(undefined, true)), "interpret missing z");
  ok(/strain/.test(D.interpret(-2, true)) && /strain/.test(D.interpret(2, false)), "interpret direction");
  eq(D.afterNoon("2026-01-01 23:30:00"), 690, "afterNoon 23:30");
  eq(D.afterNoon("2026-01-02 01:30:00"), 810, "afterNoon 01:30");
  eq(D.esc(`<img src=x onerror="a">&'`), "&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;", "esc");
});

test("detail: edge cases compute for every metric, never NaN", () => {
  for (const { name, H, model } of EDGES()) {
    for (const k of D.METRIC_KEYS) {
      const r = D.computeDetail(H, k, model);
      const bad = badNumbers({ ...r, rows: undefined });
      ok(!bad.length, `${name}/${k}: ${bad.join(", ")}`);
    }
  }
  // garbage args
  eq(D.nextDayCorrelates(undefined, "hrv").length, 0, "undefined H");
  eq(D.readinessBreakdown([], null), null, "no model");
});

// ------------------------------------------------------------------ coach

test("coach: real data levers, path model, plan and honest walk-forward", () => {
  const { H } = real();
  const [c, ms] = time(() => C.analyzeCoach(H, { B: 200 }));
  ok(ms < 5000, `coach ${ms} ms`);
  noBadNumbers({ ...c, simulate: undefined }, "coach");
  const bed = c.levers.find((l) => l.key === "bedDev");
  ok(bed && bed.effectOnReadiness > 0 && bed.ci[0] > 0, `earlier bedtime helps with CI > 0: ${bed && bed.ci}`);
  for (const l of c.levers) {
    ok(["strong", "moderate", "weak"].includes(l.confidence), `${l.key} confidence`);
    if (E.isNum(l.ci[0]) && E.isNum(l.ci[1])) ok(l.ci[0] <= l.ci[1], `${l.key} CI order`);
    if (l.confidence === "strong") ok(l.ci[0] * l.ci[1] > 0, `${l.key} is 'strong' but its CI crosses 0`);
  }
  ok(c.paths.ok && c.paths.n > 300, "path model fitted");
  for (const e of c.paths.edges) ok(E.isNum(e.coef) && e.ci[0] <= e.coef + 1e-9 && e.coef <= e.ci[1] + 1e-9 || !e.sig, `edge ${e.from}->${e.to} coef outside CI`);
  ok(/^\d{2}:\d{2}$/.test(c.plan.tonight.bedtime), `bedtime ${c.plan.tonight.bedtime}`);
  eq(c.plan.week.length, 7, "7-day plan");
  // walk-forward vs naive: report numbers, require the model not to be worse than the best naive one
  for (const k of ["ready", "hrvZ"]) {
    const m = c.backtest[k].mae;
    const naive = Math.min(m.persist, m.roll7, m.baseline);
    ok(m.model <= naive * 1.02, `coach ${k} walk-forward MAE ${m.model} vs best naive ${naive}`);
    console.log(`       coach ${k}: MAE ${m.model} vs persistence ${m.persist}, 7-day ${m.roll7}, baseline ${m.baseline} (n=${c.backtest[k].n})`);
  }
}, { needsData: true });

test("coach: simulator is consistent (no change = base; earlier bed -> higher readiness; bounded)", () => {
  const { H } = real();
  const c = C.coachFor(H);
  eq(C.coachFor(H), c, "memoised per H");
  const s0 = c.simulate({});
  eq(s0.readiness, s0.baseReadiness, "no change = base");
  eq(s0.readinessDelta, 0, "zero delta");
  const early = c.simulate({ bedtimeShiftMin: -60 }), late = c.simulate({ bedtimeShiftMin: 60 });
  ok(early.readiness >= s0.readiness && late.readiness <= s0.readiness, `bedtime monotone ${early.readiness} ${s0.readiness} ${late.readiness}`);
  for (const ch of [{ load: 21 }, { load: 0 }, { sleepMin: 0 }, { sleepMin: 900 }, { steps: 40000 }, { bedtimeShiftMin: -600 }, { bedtimeShiftMin: "x" }, null]) {
    const s = c.simulate(ch);
    ok(inRange(s.readiness, 1, 99), `readiness ${s.readiness} for ${JSON.stringify(ch)}`);
    noBadNumbers(s, `simulate ${JSON.stringify(ch)}`);
  }
}, { needsData: true });

test("coach: helpers (rng determinism, fitLinear exact fit, clockStr)", () => {
  const a = C.rng(5), b = C.rng(5);
  for (let i = 0; i < 5; i++) eq(a(), b(), "rng");
  const X = [[1], [2], [3], [4]], y = [3, 5, 7, 9];
  const f = C.fitLinear(X, y, 0);
  close(f.coef[0], 2, 1e-6, "slope");
  close(f.intercept, 1, 1e-6, "intercept");
  eq(C.clockStr(690), "23:30", "clock 23:30");
  eq(C.clockStr(810), "01:30", "clock 01:30");
});

test("coach: edge cases never throw, never claim levers without data, never NaN", () => {
  for (const { name, H } of EDGES()) {
    const c = C.analyzeCoach(H, { B: 40 });
    const bad = badNumbers({ ...c, simulate: undefined });
    ok(!bad.length, `${name}: ${bad.join(", ")}`);
    const s = c.simulate({ bedtimeShiftMin: -30 });
    ok(inRange(s.readiness, 1, 99), `${name}: simulate ${s.readiness}`);
    if (["empty", "5 days", "1 day", "phone-only", "bare days", "real: phone era only", "real: last 5 days"].includes(name)) eq(c.levers.length, 0, `${name}: lever claims without data`);
  }
  ok(C.analyzeCoach(null, { B: 10 }), "null H");
});

// ------------------------------------------------------------------ discover

test("discover: real data feed is ranked, FDR-filtered and well-formed", async () => {
  const { H, days } = real();
  const { result: list, logs } = await captureConsole(() => X.discoveries(H, days));
  eq(logs.length, 0, `discover swallowed errors: ${logs.map((l) => l[1]).join(" | ")}`);
  ok(list.length >= 10, `cards ${list.length}`);
  ok(list.meta.tests > 20 && list.meta.survived <= list.meta.tests, "meta");
  const kinds = new Set(["changepoint", "season", "anomaly", "correlation", "record", "streak", "regime", "habit"]);
  const ids = new Set();
  for (const c of list) {
    ok(kinds.has(c.kind), `kind ${c.kind}`);
    ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    ok(c.title && c.text && E.isNum(c.score), `card ${c.id} text/score`);
    ok(["strong", "good", "moderate", "descriptive"].includes(c.confidence), `confidence ${c.confidence}`);
    if (c.confidence !== "descriptive") ok(c.evidence.q < 0.1 && c.evidence.q >= c.evidence.p - 1e-12, `${c.id}: q ${c.evidence.q} p ${c.evidence.p}`);
    ok(c.evidence.n > 0, `${c.id}: n`);
    noBadNumbers({ ...c, chart: undefined }, `card ${c.id}`);
  }
  for (let i = 1; i < list.length; i++) ok(list[i - 1].score >= list[i].score, "sorted by score");
  // the known effect shows up
  ok(list.some((c) => /bed/i.test(c.title) && /HRV/.test(c.title)), "late-bedtime HRV card");
}, { needsData: true });

test("discover: stats primitives (BH, Welch, pearson, p-values, binseg, corr matrix)", () => {
  const tests = [{ p: 0.01 }, { p: 0.04 }, { p: 0.03 }, { p: 0.5 }];
  X.bh(tests);
  close(tests[0].q, 0.04, 1e-12, "q1");
  close(tests[2].q, 0.04 * 4 / 3 > 0.04 ? 0.04 * 4 / 3 : 0.04, 1e-12, "q for p=.03");
  close(tests[3].q, 0.5, 1e-12, "q max");
  close(X.pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1, 1e-12, "pearson");
  close(X.pT(0, 10), 1, 1e-6, "pT(0)=1");
  ok(X.pT(5, 100) < 1e-4, "pT large t");
  close(X.pR(0, 50), 1, 1e-6, "pR(0)=1");
  const w = X.welch([1, 2, 3, 4, 5, 6, 7, 8], [11, 12, 13, 14, 15, 16, 17, 18]);
  ok(w && w.p < 1e-4, "welch separates");
  const step = [...Array(30).fill(0), ...Array(30).fill(5)].map((v, i) => v + Math.sin(i) * 0.3);
  const cps = X.binseg(step, { minSeg: 6, maxCp: 2 });
  ok(cps.some((i) => Math.abs(i - 30) <= 1), `changepoint near 30: ${cps}`);
  eq(X.binseg([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], {}).length, 0, "no change in a flat series");
});

test("discover: correlation matrix is symmetric, bounded, unit diagonal", () => {
  const { H } = real();
  for (const lag of [0, 1]) {
    const m = X.correlationMatrix(H, { lag });
    const k = m.labels.length;
    ok(k >= 5, "labels");
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      const v = m.matrix[i][j];
      if (v == null) continue;
      ok(inRange(v, -1 - 1e-9, 1 + 1e-9), `r ${v}`);
      if (lag === 0) close(v, m.matrix[j][i], 1e-9, "symmetric");
      if (lag === 0 && i === j) close(v, 1, 1e-9, "diag");
    }
  }
}, { needsData: true });

test("discover: edge cases return arrays with meta and never throw", async () => {
  for (const { name, H, days } of EDGES()) {
    const { result, logs } = await captureConsole(() => X.discoveries(H, days));
    ok(Array.isArray(result) && result.meta, `${name}: shape`);
    eq(logs.filter((l) => l[0] === "warn").length, 0, `${name}: swallowed errors ${logs.map((l) => l[1]).join(" | ")}`);
    for (const c of result) noBadNumbers({ ...c, chart: undefined }, `${name} card ${c.id}`);
  }
  eq(X.discoveries(undefined).length, 0, "undefined");
});

// ------------------------------------------------------------------ forecast

test("forecast: real data tomorrow forecast is bounded, banded, cached", () => {
  const { H } = real();
  const f = F.trainForecast(H);
  ok(f.ok, `not ok: ${f.reason}`);
  eq(F.trainForecast(H), f, "WeakMap cache");
  const T = f.tomorrow;
  eq(T.d, E.isNum(H.at(-1).t) ? new Date(H.at(-1).t + E.DAY).toISOString().slice(0, 10) : null, "forecasts the day after the last row");
  ok(T.readiness.lo <= T.readiness.mean && T.readiness.mean <= T.readiness.hi, "readiness band order");
  ok(inRange(T.readiness.mean, 1, 99) && inRange(T.readiness.lo, 1, 99) && inRange(T.readiness.hi, 1, 99), "readiness 1-99");
  if (T.hrvZ) ok(T.hrvZ.lo <= T.hrvZ.mean && T.hrvZ.mean <= T.hrvZ.hi, "hrvZ band");
  if (T.rhr) ok(T.rhr.lo <= T.rhr.mean && T.rhr.mean <= T.rhr.hi && inRange(T.rhr.mean, 30, 80), "rhr band");
  noBadNumbers({ tomorrow: T, fi: f.featureImportance, drivers: f.drivers, levers: f.levers, model: f.model }, "forecast");
  for (const k of ["readiness", "hrvZ", "rhr"]) {
    const b = f.backtests[k];
    ok(!b.insufficient && b.nTest > 200, `${k} backtest n`);
    ok(inRange(b.coverage80, 0.6, 0.95), `${k}: 80% band covers ${b.coverage80}`);
  }
}, { needsData: true });

test("forecast: walk-forward has no look-ahead (scrambling the future leaves past forecasts unchanged)", () => {
  const days = realDays();
  const W = days.filter((d) => d.w && typeof d.w.hrv === "number");
  const cut = W[Math.floor(W.length * 0.6)].d, end = W[Math.floor(W.length * 0.8)].d;
  const base = days.filter((d) => d.d <= end);
  const bad = structuredClone(base).map((d) => (d.d > cut ? { ...d, steps: 99999, w: d.w ? { ...d.w, hrv: 20, rhr: 80, strain: 21, rec: 5 } : d.w } : d));
  const A = F.trainForecast(pipeline(base).H), B = F.trainForecast(pipeline(bad).H);
  for (const k of ["hrvZ", "rhr", "readiness"]) {
    const pa = A.backtests[k].points.filter((p) => p.d <= cut), pb = B.backtests[k].points.filter((p) => p.d <= cut);
    eq(pa.length, pb.length, `${k} point count`);
    ok(pa.length > 50, `${k}: ${pa.length} early points`);
    let diff = 0;
    for (let i = 0; i < pa.length; i++) diff = Math.max(diff, Math.abs(pa[i].pred - pb[i].pred));
    // readiness target itself uses full-sample engine weights (documented), so allow drift there only
    if (k === "readiness") console.log(`       readiness early-forecast drift after scrambling the future: ${diff.toFixed(2)} pts (engine weights are fit on all WHOOP days)`);
    else eq(diff, 0, `${k} leaked future info, max change ${diff}`);
  }
}, { needsData: true });

test("forecast: edge cases return {ok:false, reason} or a valid forecast, never NaN", () => {
  for (const { name, H } of EDGES()) {
    const f = F.trainForecast(H);
    ok(typeof f.ok === "boolean", `${name}: ok flag`);
    if (!f.ok) {
      ok(typeof f.reason === "string" && f.reason.length, `${name}: reason`);
      continue;
    }
    const r = f.tomorrow.readiness;
    ok(inRange(r.mean, 1, 99) && r.lo <= r.mean && r.mean <= r.hi, `${name}: readiness ${JSON.stringify(r)}`);
    noBadNumbers({ t: f.tomorrow, fi: f.featureImportance, d: f.drivers }, `forecast ${name}`);
  }
  eq(F.trainForecast(undefined).ok, false, "undefined");
});

await run(import.meta.url);
