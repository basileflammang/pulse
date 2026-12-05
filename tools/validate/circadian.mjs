#!/usr/bin/env node
/**
 * tools/validate/circadian.mjs - backtest js/algos/circadian.js against the ORIGINAL
 * implementations on the same inputs (seeded synthetic cases + your real data).
 *
 *   IS, IV, L5, M10 (+onsets), RA : pyActigraphy 1.2.2 BaseRaw metrics, metrics._lmx
 *   SRI                           : pyActigraphy sleep.scoring.sri.sri
 *   1-component cosinor + CIs     : CosinorPy 3.1 cosinor1.test_cosinor_single
 *   2-component cosinor           : CosinorPy 3.1 cosinor.fit_me (n_components=2)
 *   find_peaks                    : scipy.signal.find_peaks
 *   Hannay19 model, CBTmin, DLMO  : Arcascope circadian 1.0.3 models.Hannay19
 *   MCTQ msl/sd_week/msf_sc/sjl   : {mctq} 0.3.2 (R, CRAN)
 *
 * Environment (defaults match the dev machine; nothing is written into the repo):
 *   APPLE_RECORDS   folder with step_count.csv, heart_rate.csv, sleep_analysis.csv (optional)
 *   PULSE_BUNDLE    pulse_history.json (optional, for WHOOP/Fitbit sleep episodes)
 *   VALIDATE_PY     python of a venv with the libraries above (recipe in circadian.py)
 *   VALIDATE_R      Rscript;  R_LIBS_USER = library holding {mctq}
 *   VALIDATE_TMP    scratch dir for exchanged files (default: OS temp dir)
 * Usage: node tools/validate/circadian.mjs      (exit code 1 if a tolerance is exceeded)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from '../../js/algos/circadian.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCR = '/private/tmp/claude-501/s/011943598758/scratchpad';
const env = (k, d) => process.env[k] || d;
const H = os.homedir();
const P = {
  rec: env('APPLE_RECORDS', `${H}/Desktop/Health/combined_health_csv/apple/records`),
  bundle: env('PULSE_BUNDLE', `${H}/Desktop/Health/pulse_history.json`),
  py: env('VALIDATE_PY', `${SCR}/venv-circadian/bin/python`),
  R: env('VALIDATE_R', 'Rscript'),
  rlib: env('R_LIBS_USER', `${SCR}/Rlib`),
  tmp: env('VALIDATE_TMP', path.join(os.tmpdir(), 'pulse-validate-circadian')),
};
fs.mkdirSync(P.tmp, { recursive: true });

// ---------------------------------------------------------------- helpers
function rng(seed) { // mulberry32
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const toArr = (v) => Array.from(v, (x) => (Number.isFinite(x) ? x : null));
const exists = (f) => { try { fs.accessSync(f); return true; } catch { return false; } };

function synthActivity(seed, days, binMinutes, { nanDays = [], nanFrac = 0, acro = 15, noise = 120 } = {}) {
  const r = rng(seed), bpd = 1440 / binMinutes, v = new Float64Array(days * bpd);
  for (let i = 0; i < v.length; i++) {
    const h = (i % bpd) * 24 / bpd, d = Math.floor(i / bpd);
    const base = 300 + 280 * Math.cos(2 * Math.PI * (h - acro - 0.6 * Math.sin(d)) / 24) + 90 * Math.cos(4 * Math.PI * (h - 19) / 24);
    v[i] = Math.max(0, Math.round(base + noise * (r() - 0.5) * 2 + (r() < 0.05 ? 900 * r() : 0)));
    if (nanDays.includes(d) || r() < nanFrac) v[i] = NaN;
  }
  return { t0: 0, binMinutes, values: v };
}

const cases = [];
const js = new Map();
function addNonparam(id, s) {
  const c = { id, kind: 'nonparam', binMinutes: s.binMinutes, values: toArr(s.values) };
  cases.push(c); js.set(id, C.nonParametric(s));
}
function addCosinor(id, s) {
  const h = s.binMinutes / 60;
  const t = Float64Array.from(s.values, (_, i) => i * h);
  cases.push({ id: id + ':c1', kind: 'cos1', t: toArr(t), y: toArr(s.values) });
  const a = C.cosinorFit(t, s.values);
  js.set(id + ':c1', a && { mesor: a.mesor, amplitude: a.amplitude, acrophase: a.acrophase, acrophaseHours: a.acrophaseHours,
    seMesor: a.se.mesor, seAmp: a.se.amplitude, seAcr: a.se.acrophase, ciAmpLo: a.ci.amplitude[0], ciAmpHi: a.ci.amplitude[1],
    ciAcrLo: a.ci.acrophase[0], ciAcrHi: a.ci.acrophase[1], pAmp: a.pValues.amplitude, p: a.p, r2: a.r2 });
  cases.push({ id: id + ':c2', kind: 'cos2', t: toArr(t), y: toArr(s.values) });
  const b = C.cosinorMulti(t, s.values, { nComponents: 2 });
  js.set(id + ':c2', b && { mesor: b.mesor, amplitude: b.amplitude, acrophase: b.acrophase, acrophaseHours: b.acrophaseHours % 24,
    peaks: b.peaks, troughs: b.troughs, p: b.p, pReject: b.pReject, SNR: b.SNR, RSS: b.RSS, residSE: b.residSE, ME: b.ME });
}
function addRhythm(id, s) { if (!s) return; addNonparam(id, s); addCosinor(id, s); }

// ---------------------------------------------------------------- synthetic cases
addRhythm('syn/hourly-21d', synthActivity(1, 21, 60));
addRhythm('syn/hourly-14d-nan', synthActivity(2, 14, 60, { nanDays: [3, 9], nanFrac: 0.03, acro: 18 }));
addRhythm('syn/15min-10d', synthActivity(3, 10, 15, { acro: 13, noise: 300 }));
addRhythm('syn/hr-nan-night-21d', (() => { // slots 00-05 never recorded: all-NaN L5 windows must be skipped (pandas rolling sum -> NaN)
  const s = synthActivity(5, 21, 60, { acro: 16, noise: 20 });
  s.values = s.values.map((x, i) => ((i % 24) < 6 || isNaN(x) ? NaN : 50 + x / 20)); return s; })());
addRhythm('syn/hr-like-28d', (() => { const s = synthActivity(4, 28, 60, { acro: 16, noise: 20 }); s.values = s.values.map((x) => (isNaN(x) ? x : 50 + x / 20)); return s; })());
for (let k = 0; k < 3; k++) { // SRI synthetic, complete binary series
  const r = rng(10 + k), bpd = 96, days = 21, v = new Float64Array(days * bpd);
  for (let d = 0; d < days; d++) {
    const on = 92 + Math.round((r() - 0.5) * 12 * (k + 1)), off = on + 28 + Math.round((r() - 0.5) * 8);
    for (let i = 0; i < bpd; i++) { const g = d * bpd + i; v[g] = (g >= d * bpd + on - bpd && g < d * bpd + off - bpd) || (i >= on) ? 1 : 0; if (r() < 0.02) v[g] = 1 - v[g]; }
  }
  cases.push({ id: `syn/sri-${k}`, kind: 'sri', binMinutes: 15, values: toArr(v) });
  js.set(`syn/sri-${k}`, { SRI: C.sleepRegularityIndex(v, bpd) });
}
for (let k = 0; k < 6; k++) { // find_peaks: plateaus (integer data) and distance (continuous data;
  // with tied heights numpy's unstable argsort decides which peak survives, not reproducible)
  const r = rng(100 + k), x = Array.from({ length: 400 }, () => (k % 3 === 2 ? r() * 6 : Math.round(r() * 6)));
  const opt = k % 3 === 0 ? {} : k % 3 === 1 ? { height: 3 } : { distance: 7 + k };
  cases.push({ id: `syn/peaks-${k}`, kind: 'peaks', x, ...opt });
  js.set(`syn/peaks-${k}`, { peaks: C.findPeaks(x, opt) });
}
{ // Hannay19 on the package's 16L:8D 150-lux schedule for 10 days at dt = 0.1 h
  const dt = 0.1, N = Math.round(240 / dt) + 1;
  const time = Float64Array.from({ length: N }, (_, i) => i * dt);
  const light = Float64Array.from(time, (t) => ((t % 24) >= 8 ? 150 : 0));
  addHannay('syn/hannay-16L8D', time, light, 0);
}

function addHannay(id, time, light, spinUpLoops) {
  const per = Math.min(time.length, Math.round(24 * 7 / (time[1] - time[0])) + 1);
  let ic = [...C.HANNAY19_IC];
  for (let l = 0; l < spinUpLoops; l++) {
    const s = C.hannay19Integrate(time.subarray(0, per), light.subarray(0, per), { initialCondition: ic });
    ic = [s.R[per - 1], s.Psi[per - 1], s.n[per - 1]];
  }
  const sol = C.hannay19Integrate(time, light, { initialCondition: ic });
  const mk = C.hannay19Markers(time, sol.Psi);
  const stride = Math.max(1, Math.floor(time.length / 4000));
  const pick = (a) => Array.from(a).filter((_, i) => i % stride === 0);
  cases.push({ id, kind: 'hannay', time: toArr(time), light: toArr(light), ic0: [...C.HANNAY19_IC], spinPoints: per, spinUpLoops, stride });
  js.set(id, { icAfterSpinUp: ic, R: pick(sol.R), Psi: pick(sol.Psi), n: pick(sol.n), cbtmin: mk.cbtmin, dlmo: mk.dlmo });
}

// ---------------------------------------------------------------- real data cases
const mctqRows = [];
const real = { steps: false, hr: false, sleep: false };
const stepsCsv = path.join(P.rec, 'step_count.csv'), hrCsv = path.join(P.rec, 'heart_rate.csv'), slCsv = path.join(P.rec, 'sleep_analysis.csv');
let tJs = {};
if (exists(stepsCsv)) {
  real.steps = true;
  let t = performance.now();
  const steps = C.trimSeries(C.stepsSeriesFromCsv(fs.readFileSync(stepsCsv, 'utf8')));
  tJs.stepsParse = performance.now() - t;
  const end = steps.t0 + steps.values.length * 3600000;
  addRhythm('real/steps-last28d', C.trimSeries(C.sliceSeries(steps, end - 28 * 864e5, end)));
  addRhythm('real/steps-last365d', C.trimSeries(C.sliceSeries(steps, end - 365 * 864e5, end)));
  for (let a = steps.t0, k = 0; a + 14 * 864e5 <= end; a += 182 * 864e5, k++) {
    const w = C.sliceSeries(steps, a, a + 14 * 864e5);
    if (w && w.values.some((x) => !isNaN(x))) addRhythm(`real/steps-14d-${locD(a)}`, w);
  }
  const last120 = C.trimSeries(C.sliceSeries(steps, end - 120 * 864e5, end));
  const { time, light } = C.stepsToLight(last120);
  addHannay('real/hannay-steps-120d', time, light, 3);
  t = performance.now(); C.estimateDlmo(C.trimSeries(C.sliceSeries(steps, end - 365 * 864e5, end))); tJs.dlmo365 = performance.now() - t;
  t = performance.now(); C.rollingRhythm(steps); tJs.rolling7y = performance.now() - t;
}
if (exists(hrCsv)) {
  real.hr = true;
  const hr = C.trimSeries(C.hrSeriesFromCsv(fs.readFileSync(hrCsv, 'utf8')));
  const end = hr.t0 + hr.values.length * 3600000;
  addRhythm('real/hr-last28d', C.trimSeries(C.sliceSeries(hr, end - 28 * 864e5, end)));
  addRhythm('real/hr-last365d', C.trimSeries(C.sliceSeries(hr, end - 365 * 864e5, end)));
}
let eps = [];
if (exists(P.bundle)) eps = C.sleepEpisodesFromBundle(JSON.parse(fs.readFileSync(P.bundle, 'utf8')).days || []);
if (exists(slCsv)) eps = eps.concat(C.sleepEpisodesFromCsv(C.parseCsv(fs.readFileSync(slCsv, 'utf8'))).filter((e) => !eps.some((k) => e.on < k.off && e.off > k.on))).sort((a, b) => a.on - b.on);
if (eps.length) {
  real.sleep = true;
  // SRI on complete (no-NaN) 28-day stretches: pyActigraphy cannot skip missing days
  const sw = C.sleepWakeSeries(eps, { binMinutes: 15 });
  const bpd = 96, nd = Math.floor(sw.values.length / bpd);
  let added = 0;
  for (let d = nd - 28; d >= 0 && added < 4; d--) {
    const seg = sw.values.subarray(d * bpd, (d + 28) * bpd);
    if (seg.some((x) => isNaN(x))) continue;
    const id = `real/sri-28d-${locD(sw.t0 + d * 864e5)}`;
    cases.push({ id, kind: 'sri', binMinutes: 15, values: toArr(seg) });
    js.set(id, { SRI: C.sleepRegularityIndex(seg, bpd) });
    added++; d -= 60;
  }
  for (const r of C.rollingMctq(eps)) mctqRows.push({ id: 'real/' + r.end, soW: r.soW, sdW: r.sdW, soF: r.soF, sdF: r.sdF, js: r });
}
// MCTQ synthetic edge cases: no oversleep, wrap past midnight, negative social jetlag
for (const [k, soW, sdW, soF, sdF] of [[1, 23.5, 7, 0.75, 9], [2, 1, 8, 0.5, 7.5], [3, 22, 6, 23.9, 10.5], [4, 2.25, 6.5, 1.0, 6.4], [5, 23.0, 7.5, 3.5, 8.25]]) {
  const msw = C.msl(soW, sdW), msf = C.msl(soF, sdF), sdWk = C.sdWeek(sdW, sdF, 5);
  mctqRows.push({ id: `syn/mctq-${k}`, soW, sdW, soF, sdF, js: { msw, msf, sdWeek: sdWk, msfSc: C.msfSc(msf, sdW, sdF, sdWk), sjlRel: C.sjlRel(msw, msf) } });
}
function locD(ms) { return C.locDate(ms); }

// ---------------------------------------------------------------- run references
function run(cmd, args, extraEnv = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...extraEnv }, maxBuffer: 1 << 28 });
  if (r.error || r.status !== 0) return { ok: false, msg: (r.error && r.error.message) || (r.stderr || '').split('\n').slice(-6).join('\n') };
  return { ok: true };
}
const inF = path.join(P.tmp, 'in.json'), outF = path.join(P.tmp, 'out.json');
fs.writeFileSync(inF, JSON.stringify(cases));
let t0 = performance.now();
const py = exists(P.py) ? run(P.py, ['-I', path.join(here, 'circadian.py'), inF, outF]) : { ok: false, msg: `python venv not found at ${P.py}` };
const tPy = performance.now() - t0;
const ref = new Map();
if (py.ok) for (const o of JSON.parse(fs.readFileSync(outF, 'utf8'))) ref.set(o.id, o);
const mIn = path.join(P.tmp, 'mctq_in.csv'), mOut = path.join(P.tmp, 'mctq_out.csv');
fs.writeFileSync(mIn, 'id,soW,sdW,soF,sdF\n' + mctqRows.map((r) => [r.id, r.soW, r.sdW, r.soF, r.sdF].join(',')).join('\n') + '\n');
const rr = run(P.R, [path.join(here, 'circadian.R'), mIn, mOut], { R_LIBS_USER: P.rlib });
const rRef = new Map();
if (rr.ok) {
  const lines = fs.readFileSync(mOut, 'utf8').trim().split('\n');
  const hdr = lines[0].split(',').map((s) => s.replace(/"/g, ''));
  for (const l of lines.slice(1)) { const f = l.split(',').map((s) => s.replace(/"/g, '')); const o = {}; hdr.forEach((h, i) => { o[h] = i ? +f[i] : f[i]; }); rRef.set(o.id, o); }
}

// ---------------------------------------------------------------- compare
const ANG = new Set(['acrophase', 'ciAcrLo', 'ciAcrHi']);
const HRS = new Set(['acrophaseHours', 'L5start', 'M10start', 'msw', 'msf', 'msfSc', 'cbtminMod']);
const stats = new Map(); // key kind.field -> {n, maxAbs, maxRel, fail}
const TOL = { default: [1e-6, 1e-6], p: [1e-9, Infinity], pAmp: [1e-9, Infinity], pReject: [1e-9, Infinity], ME: [1e-6, 1e-6] };
let failures = 0;
const errors = [];
function cmpVal(kind, field, a, b, id) {
  const key = `${kind}.${field}`;
  const s = stats.get(key) || { n: 0, maxAbs: 0, maxRel: 0, fail: 0, worst: '' };
  let d;
  if (a == null || b == null) d = a == null && b == null ? 0 : Infinity;
  else if (ANG.has(field)) { d = Math.abs(a - b) % (2 * Math.PI); d = Math.min(d, 2 * Math.PI - d); }
  else if (HRS.has(field)) { d = Math.abs(a - b) % 24; d = Math.min(d, 24 - d); }
  else d = Math.abs(a - b);
  const rel = d === 0 ? 0 : d / Math.max(Math.abs(b ?? 0), 1e-300);
  const [ta, tr] = TOL[field] || TOL.default;
  s.n++; if (d > s.maxAbs) { s.maxAbs = d; s.worst = id; } if (rel > s.maxRel && isFinite(rel)) s.maxRel = rel;
  if (!(d <= ta || rel <= tr)) { s.fail++; failures++; }
  stats.set(key, s);
}
function cmpObj(kind, id, a, b) {
  for (const k of Object.keys(b)) {
    if (Array.isArray(b[k])) {
      const A = a[k] || [];
      if (A.length !== b[k].length) { cmpVal(kind, k + '.length', A.length, b[k].length, id); continue; }
      for (let i = 0; i < A.length; i++) cmpVal(kind, k, A[i], b[k][i], id);
    } else cmpVal(kind, k, a[k], b[k], id);
  }
}
let missing = 0; // a case without a reference result must not count as a pass
for (const c of cases) {
  const r = ref.get(c.id);
  if (!r) { missing++; continue; }
  if (!r.ok) { errors.push(`${c.id}: ${r.err}`); continue; }
  cmpObj(c.kind, c.id, js.get(c.id) || {}, r.res);
}
for (const m of mctqRows) {
  const r = rRef.get(m.id);
  if (!r) { missing++; continue; }
  cmpObj('mctq', m.id, m.js, { msw: r.msw, msf: r.msf, sdWeek: r.sdWeek, msfSc: r.msfSc, sjlRel: r.sjlRel });
}

// ---------------------------------------------------------------- report
const kinds = {};
for (const c of cases) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
console.log('circadian.js backtest');
console.log(`  cases: ${JSON.stringify(kinds)}, mctq rows: ${mctqRows.length}; real data used: ${JSON.stringify(real)}`);
console.log(`  python reference: ${py.ok ? `ok (${(tPy / 1000).toFixed(1)} s)` : 'SKIPPED - ' + py.msg}`);
console.log(`  R {mctq} reference: ${rr.ok ? 'ok' : 'SKIPPED - ' + rr.msg}`);
if (Object.keys(tJs).length) console.log('  JS timings (ms): ' + Object.entries(tJs).map(([k, v]) => `${k}=${v.toFixed(0)}`).join(', '));
console.log('\n  metric                         n     max|abs diff|   max rel diff   fails');
for (const [k, s] of [...stats.entries()].sort()) {
  console.log(`  ${k.padEnd(28)} ${String(s.n).padStart(5)}   ${s.maxAbs.toExponential(2).padStart(12)}   ${s.maxRel.toExponential(2).padStart(12)}   ${s.fail}${s.fail ? '  worst: ' + s.worst : ''}`);
}
if (errors.length) { console.log('\n  reference errors:'); for (const e of errors) console.log('   ', e); }
if (missing) console.log(`\n  ${missing} case(s) had no reference result (reference skipped or failed)`);
console.log(`\n  ${failures || errors.length || missing ? 'FAIL' : 'PASS'}: ${failures} value(s) outside tolerance (abs 1e-6 or rel 1e-6; p-values abs 1e-9)`);
fs.writeFileSync(path.join(P.tmp, 'report.json'), JSON.stringify({ stats: Object.fromEntries(stats), failures, errors, missing }, null, 1));
process.exit(failures || errors.length || missing ? 1 : 0);
