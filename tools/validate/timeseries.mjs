#!/usr/bin/env node
/**
 * Backtest of js/algos/timeseries.js against the ORIGINAL Python libraries
 * (ruptures, statsmodels STL/MSTL, pymannkendall, scipy.stats.norm) on the user's real data.
 *
 *   PULSE_VALIDATE_PY=/path/to/venv/bin/python node tools/validate/timeseries.mjs [bundle.json]
 *
 * The venv needs: pip install ruptures statsmodels pymannkendall numpy scipy
 * Default bundle: ~/Desktop/Health/pulse_history.json (private, never copied into the repo).
 * Inputs/outputs go to a temp dir that is deleted afterwards; nothing is written to the repo.
 * Exit code 1 if any check fails its tolerance.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as T from '../../js/algos/timeseries.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = process.argv[2] || path.join(os.homedir(), 'Desktop/Health/pulse_history.json');
const py = process.env.PULSE_VALIDATE_PY || 'python3';
const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
const S = T.buildSeries(bundle);

const arr = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null));
const cases = [];
const add = (c, js) => { const t = performance.now(); const r = js(); c.jsMs = performance.now() - t; cases.push({ c, js: r }); };

/* ---------------- change points (ruptures) ---------------- */
const cpSeries = [
  ['steps', 30], ['sleep_whoop', 14], ['inbed_iphone', 30], ['hrv_whoop', 14], ['rhr_whoop', 14],
  ['hrv_fitbit', 7], ['sleep_fitbit', 7],
];
for (const [key, minSize] of cpSeries) {
  const s = S[key];
  if (!s || s.values.length < 2 * minSize + 2) continue;
  const y = T.fillGaps(s.values).values;
  const { pen } = T.bicPenalty(y);
  for (const jump of [1, 5]) {
    const c = { name: `PELT l2 ${key} (min_size=${minSize}, jump=${jump}, BIC)`, kind: 'pelt', model: 'l2', y: arr(y), pen, minSize, jump, dates: s.dates };
    add(c, () => T.pelt(y, { pen, model: 'l2', minSize, jump }));
  }
  const c2 = { name: `Binseg l2 ${key} (pen=BIC, jump=1)`, kind: 'binseg', model: 'l2', y: arr(y), pen, minSize, jump: 1, dates: s.dates };
  add(c2, () => T.binseg(y, { pen, model: 'l2', minSize, jump: 1 }));
  const c3 = { name: `Binseg l2 ${key} (n_bkps=3, jump=1)`, kind: 'binseg', model: 'l2', y: arr(y), nBkps: 3, minSize, jump: 1, dates: s.dates };
  add(c3, () => T.binseg(y, { nBkps: 3, model: 'l2', minSize, jump: 1 }));
}
{ // rbf on weekly means of steps (O(n^2) kernel -> weekly aggregation)
  const wk = T.bucketMeans(S.steps.dates, S.steps.values, 'week', { minCount: 4 });
  const y = T.fillGaps(wk.values).values;
  const dates = wk.keys;
  for (const pen of [3, 6]) {
    const c = { name: `PELT rbf weekly steps (min_size=4, jump=1, pen=${pen})`, kind: 'pelt', model: 'rbf', y: arr(y), pen, minSize: 4, jump: 1, dates, unitDays: 7 };
    add(c, () => T.pelt(y, { pen, model: 'rbf', minSize: 4, jump: 1 }));
  }
  const c = { name: 'Binseg rbf weekly steps (n_bkps=6)', kind: 'binseg', model: 'rbf', y: arr(y), nBkps: 6, minSize: 4, jump: 1, dates, unitDays: 7 };
  add(c, () => T.binseg(y, { nBkps: 6, model: 'rbf', minSize: 4, jump: 1 }));
  // direct CostRbf.error() values (catches Gram-diagonal / gamma differences that a
  // breakpoint comparison at a comfortable penalty would hide)
  const segs = [[0, y.length], [0, 2], [5, 9], [10, 60], [y.length - 30, y.length], [1, y.length - 1]];
  const cr = { name: 'CostRbf.error on weekly steps segments', kind: 'rbf_cost', y: arr(y), segs };
  add(cr, () => { const k = T.costRbf(y); return { gamma: k.gamma, err: segs.map(([a, b]) => k.error(a, b)) }; });
}

/* ---------------- STL / MSTL (statsmodels) ---------------- */
for (const key of ['steps', 'sleep_whoop', 'hrv_whoop', 'rhr_whoop', 'hrv_fitbit', 'inbed_iphone']) {
  const s = S[key];
  const y = T.fillGaps(s.values).values;
  for (const robust of [false, true]) {
    const c = { name: `STL period=7 ${key}${robust ? ' robust' : ''}`, kind: 'stl', y: arr(y), period: 7, kw: { robust } };
    add(c, () => T.stl(y, { period: 7, robust }));
  }
}
{
  const y = T.fillGaps(S.steps.values).values;
  const c = { name: 'MSTL periods=(7,365) steps, statsmodels defaults', kind: 'mstl', y: arr(y), periods: [7, 365] };
  add(c, () => { const r = T.mstl(y, { periods: [7, 365] }); return { seasonal: r.seasonal, trend: r.trend, resid: r.resid }; });
  const per = { 7: T.stlFastJumps(7, 11), 365: T.stlFastJumps(365, 15) };
  const snake = (o) => ({ seasonal_jump: o.seasonalJump, trend_jump: o.trendJump, low_pass_jump: o.lowPassJump, robust: false });
  const c2 = { name: 'MSTL (7,365) steps, per-period R-style jumps (config used by summarize)', kind: 'mstl_manual', y: arr(y), periods: [7, 365], windows: [11, 15], perPeriod: { 7: snake(per[7]), 365: snake(per[365]) } };
  add(c2, () => { const r = T.mstl(y, { periods: [7, 365], stlOpts: (p, w) => ({ robust: false, ...T.stlFastJumps(p, w) }) }); return { seasonal: r.seasonal, trend: r.trend, resid: r.resid }; });
  const c3 = { name: 'STL period=365 seasonal=15 robust steps (R-style jumps)', kind: 'stl', y: arr(y), period: 365, kw: { seasonal: 15, robust: true, seasonal_jump: per[365].seasonalJump, trend_jump: per[365].trendJump, low_pass_jump: per[365].lowPassJump } };
  add(c3, () => T.stl(y, { period: 365, seasonal: 15, robust: true, ...per[365] }));
}

/* ---------------- Mann-Kendall / Theil-Sen (pymannkendall) ---------------- */
const mkInputs = [];
{
  const st = S.steps;
  mkInputs.push(['steps monthly means', T.bucketMeans(st.dates, st.values, 'month', { minCount: 10 }).values, null]);
  mkInputs.push(['steps last 90 days', st.values.slice(-90), null]);
  mkInputs.push(['steps last 365 days, lag=3', st.values.slice(-365), 3]);
  mkInputs.push(['steps all days (n~2600)', st.values, null]);
  mkInputs.push(['steps weekly means', T.bucketMeans(st.dates, st.values, 'week', { minCount: 4 }).values, null]);
  for (const key of ['sleep_whoop', 'hrv_whoop', 'rhr_whoop', 'hrv_fitbit', 'sleep_fitbit', 'rhr_fitbit']) {
    mkInputs.push([`${key} daily (with gaps)`, S[key].values, null]);
    mkInputs.push([`${key} last 90 days`, S[key].values.slice(-90), null]);
  }
  mkInputs.push(['inbed_iphone monthly means', T.bucketMeans(S.inbed_iphone.dates, S.inbed_iphone.values, 'month', { minCount: 10 }).values, null]);
}
for (const [label, y, lag] of mkInputs) {
  const c = { name: `MK/Hamed-Rao/Sen ${label}`, kind: 'mk', y: arr(y), lag };
  add(c, () => ({ original: T.mannKendall(y), hamed_rao: T.hamedRao(y, { lag }), sens: T.sensSlope(y) }));
}

/* ---------------- normal distribution helpers (scipy) ---------------- */
{
  const z = [-12, -8, -5, -3, -1.96, -1, -0.5, 0, 0.3, 1, 1.645, 1.96, 2.5, 3, 4, 6, 8, 10, 20, 37];
  const p = [1e-12, 1e-6, 0.001, 0.025, 0.05, 0.1, 0.3, 0.5, 0.7, 0.9, 0.95, 0.975, 0.999, 1 - 1e-9];
  add({ name: 'normal cdf/sf/ppf', kind: 'norm', z, p }, () => ({ cdf: z.map(T.normCdf), sf: z.map(T.normSf), ppf: p.map(T.normPpf) }));
}

/* ---------------- run Python ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-validate-ts-'));
const inFile = path.join(tmp, 'in.json'), outFile = path.join(tmp, 'out.json');
fs.writeFileSync(inFile, JSON.stringify(cases.map((x) => { const { dates, ...rest } = x.c; return rest; })));
let pyOut;
try {
  execFileSync(py, [path.join(here, 'timeseries.py'), inFile, outFile], { stdio: ['ignore', 'inherit', 'inherit'], maxBuffer: 1 << 30 });
  pyOut = JSON.parse(fs.readFileSync(outFile, 'utf8'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ---------------- compare ---------------- */
const rows = [];
let failures = 0;
const fmt = (v) => (v === 0 ? '0' : Math.abs(v) < 1e-3 || Math.abs(v) >= 1e5 ? v.toExponential(2) : v.toPrecision(3));
function cmpArrays(a, b) {
  let maxAbs = 0, se = 0, n = 0, scale = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i] == null ? NaN : b[i];
    const d = Math.abs(x - y);
    if (!Number.isFinite(d)) { maxAbs = Infinity; continue; }
    if (d > maxAbs) maxAbs = d;
    se += d * d; n++;
    scale = Math.max(scale, Math.abs(y));
  }
  return { maxAbs, rmse: Math.sqrt(se / Math.max(1, n)), scale };
}
function relDiff(a, b) {
  if (a === b) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return (Number.isNaN(a) && (b == null || Number.isNaN(b))) ? 0 : Infinity;
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
}

cases.forEach(({ c, js }, i) => {
  const ref = pyOut.results[i];
  let ok = true, detail = '';
  if (c.kind === 'pelt' || c.kind === 'binseg') {
    const a = js.slice(0, -1), b = ref.bkps.slice(0, -1);
    const unit = c.unitDays || 1;
    const within = (x, arr2) => arr2.some((y) => Math.abs(x - y) * unit <= 3);
    const exact = a.length === b.length && a.every((x, k) => x === b[k]);
    const matchedJs = a.filter((x) => within(x, b)).length;
    const matchedPy = b.filter((x) => within(x, a)).length;
    ok = matchedJs === a.length && matchedPy === b.length;
    detail = `js ${a.length} / py ${b.length} changepoints, ${exact ? 'IDENTICAL' : `${matchedJs}/${a.length} within +-3 d`}`;
    if (!exact) detail += ` [js ${a.map((k) => c.dates?.[k]).join(',')} | py ${b.map((k) => c.dates?.[k]).join(',')}]`;
  } else if (c.kind === 'stl' || c.kind === 'mstl' || c.kind === 'mstl_manual') {
    const parts = [];
    const sj = Array.isArray(js.seasonal) ? js.seasonal : [js.seasonal];
    const sp = c.kind === 'stl' ? [ref.seasonal] : ref.seasonal;
    sj.forEach((s, k) => parts.push(['seasonal' + (sj.length > 1 ? c.periods[k] : ''), cmpArrays(s, sp[k])]));
    parts.push(['trend', cmpArrays(js.trend, ref.trend)]);
    parts.push(['resid', cmpArrays(js.resid, ref.resid)]);
    if (ref.weights) parts.push(['weights', cmpArrays(js.weights, ref.weights)]);
    const ys = Math.max(...c.y.filter((v) => v != null).map(Math.abs));
    ok = parts.every(([, r]) => r.maxAbs <= 1e-6 * Math.max(1, ys));
    detail = parts.map(([k, r]) => `${k} rmse ${fmt(r.rmse)} max ${fmt(r.maxAbs)}`).join('; ') + ` (|y|max ${fmt(ys)})`;
  } else if (c.kind === 'mk') {
    const d = [];
    for (const t of ['original', 'hamed_rao']) {
      const a = js[t], b = ref[t];
      const dp = Math.abs(a.p - b.p), dz = relDiff(a.z, b.z), ds = relDiff(a.slope, b.slope), dv = relDiff(a.var_s, b.var_s);
      const same = a.trend === b.trend && a.h === b.h && a.s === b.s;
      if (!(same && dp < 1e-9 && dz < 1e-9 && ds < 1e-12 && dv < 1e-9)) ok = false;
      d.push(`${t}: S ${a.s}/${b.s} p ${fmt(a.p)} (|dp| ${fmt(dp)}) rel dz ${fmt(dz)} trend ${a.trend === b.trend ? 'same' : `${a.trend}!=${b.trend}`}`);
    }
    const ds = relDiff(js.sens.slope, ref.sens.slope), di = relDiff(js.sens.intercept, ref.sens.intercept);
    if (!(ds < 1e-12 && di < 1e-12)) ok = false;
    d.push(`Sen slope ${fmt(js.sens.slope)}/day rel diff ${fmt(ds)}, intercept ${fmt(di)}`);
    detail = d.join(' | ');
  } else if (c.kind === 'rbf_cost') {
    const dg = relDiff(js.gamma, ref.gamma);
    const de = Math.max(...js.err.map((v, k) => relDiff(v, ref.err[k])));
    ok = dg < 1e-12 && de < 1e-9;
    detail = `gamma rel diff ${fmt(dg)}, error() max rel diff ${fmt(de)} over ${js.err.length} segments`;
  } else if (c.kind === 'norm') {
    const cdf = Math.max(...js.cdf.map((v, k) => Math.abs(v - ref.cdf[k])));
    const sfr = Math.max(...js.sf.map((v, k) => relDiff(v, ref.sf[k])));
    const ppf = Math.max(...js.ppf.map((v, k) => Math.abs(v - ref.ppf[k])));
    ok = cdf < 1e-14 && sfr < 1e-12 && ppf < 1e-9;
    detail = `cdf max abs ${fmt(cdf)}, sf max rel ${fmt(sfr)}, ppf max abs ${fmt(ppf)}`;
  }
  if (!ok) failures++;
  rows.push({ ok, name: c.name, detail, jsMs: c.jsMs, pyMs: ref.ms });
});

console.log(`reference: ${Object.entries(pyOut.versions).map(([k, v]) => `${k} ${v}`).join(', ')}`);
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  [js ${r.jsMs.toFixed(1)} ms, py ${r.pyMs.toFixed(0)} ms]\n      ${r.detail}`);

const t = performance.now();
const summary = T.summarize(bundle);
const sumMs = performance.now() - t;
console.log(`\nsummarize(full bundle): ${sumMs.toFixed(0)} ms, ${JSON.stringify(summary).length} bytes JSON`);
console.log(`\n${rows.length - failures}/${rows.length} checks passed`);
process.exit(failures ? 1 : 0);
