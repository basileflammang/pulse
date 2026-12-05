#!/usr/bin/env node
/**
 * tools/validate/sleep.mjs - backtest js/algos/sleep.js against the ORIGINAL
 * implementations, on the same inputs (real data + seeded synthetic cases).
 *
 *   SRI   : GGIR CalcSleepRegularityIndex.R (R, sourced from a wadpac/GGIR clone)
 *           mengelhard/sri calculate_sri / calculate_midpoint (python, clone)
 *           pyActigraphy sri() (python, module file of a ghammad/pyActigraphy clone)
 *   Stats : yasa Hypnogram.sleep_statistics() + transition_matrix() (python, pip)
 *   MCTQ  : {mctq} CRAN package (R)
 *   CPD   : nocturn composite_phase_deviation() (R, sourced from a clone)
 *
 * Environment (defaults match the dev machine; nothing is written into the repo):
 *   PULSE_BUNDLE, APPLE_SLEEP_CSV, WHOOP_SLEEPS_CSV   real data (optional)
 *   VALIDATE_PY   python of a venv with `pip install yasa pyActigraphy`
 *   VALIDATE_R    Rscript;  R_LIBS_USER with mctq, dplyr, lubridate, circular installed
 *   GGIR_DIR, NOCTURN_DIR, MENGELHARD_DIR, PYACTIGRAPHY_DIR  git clones of the reference repos
 *   VALIDATE_TMP  scratch dir for exchanged files
 * Usage: node tools/validate/sleep.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as S from '../../js/algos/sleep.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCR = '/private/tmp/claude-501/s/011943598758/scratchpad';
const env = (k, d) => process.env[k] || d;
const H = os.homedir();
const P = {
  bundle: env('PULSE_BUNDLE', `${H}/Desktop/Health/pulse_history.json`),
  apple: env('APPLE_SLEEP_CSV', `${H}/Desktop/Health/combined_health_csv/apple/records/sleep_analysis.csv`),
  whoop: env('WHOOP_SLEEPS_CSV', `${H}/Desktop/Health/combined_health_csv/whoop/sleeps.csv`),
  py: env('VALIDATE_PY', `${SCR}/venv-sleep/bin/python`),
  R: env('VALIDATE_R', 'Rscript'),
  rlib: env('R_LIBS_USER', `${SCR}/Rlib-sleep`),
  ggir: env('GGIR_DIR', `${SCR}/src-sleep/wadpac__GGIR`),
  noct: env('NOCTURN_DIR', `${SCR}/src-sleep/nocturn`),
  meng: env('MENGELHARD_DIR', `${SCR}/src-sleep/mengelhard__sri`),
  pya: env('PYACTIGRAPHY_DIR', `${SCR}/src-sleep/ghammad__pyActigraphy`),
  tmp: env('VALIDATE_TMP', path.join(fs.existsSync(SCR) ? SCR : os.tmpdir(), 'validate-sleep')),
};
fs.mkdirSync(P.tmp, { recursive: true });
const W = (f, s) => fs.writeFileSync(path.join(P.tmp, f), s);

// seeded RNG (mulberry32)
let seed = 20261205;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ---------------------------------------------------------------- real episodes
let eps = [];
const have = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
if (have(P.bundle)) eps = S.mergeEpisodes(eps, S.episodesFromBundle(JSON.parse(fs.readFileSync(P.bundle, 'utf8'))));
if (have(P.apple)) eps = S.mergeEpisodes(eps, S.episodesFromSegments(S.segmentsFromAppleSleepCsv(fs.readFileSync(P.apple, 'utf8'))));
if (have(P.whoop)) eps = S.mergeEpisodes(eps, S.episodesFromWhoopSleepsCsv(fs.readFileSync(P.whoop, 'utf8')));
const bySrc = {}; for (const e of eps) (bySrc[e.src] ||= []).push(e);
console.log(`real episodes: ${Object.entries(bySrc).map(([k, v]) => `${k}=${v.length}`).join(', ') || 'none (synthetic only)'}`);

// ---------------------------------------------------------------- SRI cases
const sriCases = {}; const complete = [];
const isoMin = (day0, i) => new Date(Date.parse(day0 + 'T00:00:00Z') + i * 60000).toISOString().slice(0, 19);
function addSri(name, day0, state, isComplete) {
  sriCases[name] = { day0, state };
  W(`sri_${name}.csv`, 'time,sleep\n' + Array.from(state, (v, i) => `${isoMin(day0, i)},${v < 0 ? 'NA' : v}`).join('\n'));
  if (isComplete) complete.push(name);
}
function longestCompleteRun(ms) {
  let best = [0, 0], cur = 0;
  for (let d = 0; d < ms.nDays; d++) {
    let ok = true; for (let k = 0; k < 1440; k++) if (ms.state[d * 1440 + k] < 0) { ok = false; break; }
    cur = ok ? cur + 1 : 0; if (cur > best[1]) best = [d - cur + 1, cur];
  }
  return best;
}
for (const src of ['WHOOP', 'Fitbit']) {
  if (!bySrc[src]) continue;
  const ms = S.minuteSeries(bySrc[src], { wakeBoutMaxMin: 30 });
  addSri(`${src}_all`, ms.day0, ms.state, false);
  const msEp = S.minuteSeries(bySrc[src], { wakeBoutMaxMin: Infinity });
  addSri(`${src}_all_episodelevel`, msEp.day0, msEp.state, false);
  const [d0, len] = longestCompleteRun(ms);
  if (len >= 7) {
    const st = ms.state.slice(d0 * 1440, (d0 + len) * 1440);
    addSri(`${src}_complete${len}d`, new Date(Date.parse(ms.day0) + d0 * 86400000).toISOString().slice(0, 10), st, true);
  }
}
for (let k = 0; k < 12; k++) { // synthetic sleep schedules, half with missing days
  const days = 8 + Math.floor(rnd() * 20), st = new Int8Array(days * 1440);
  for (let d = 0; d < days; d++) {
    const on = Math.floor((22 + rnd() * 5) * 60) % 1440 + (rnd() < 0.5 ? 0 : 0), len = Math.floor((5 + rnd() * 4) * 60);
    for (let m = 0; m < len; m++) { const i = d * 1440 + on + m; if (i < st.length) st[i] = 1; }
    if (rnd() < 0.3) { const ws = d * 1440 + on + Math.floor(rnd() * len); for (let m = 0; m < 20; m++) if (ws + m < st.length) st[ws + m] = 0; }
  }
  const withMissing = k % 2 === 1;
  if (withMissing) { const md = 1 + Math.floor(rnd() * (days - 2)); for (let i = md * 1440; i < (md + 1) * 1440; i++) st[i] = -1; for (let i = 0; i < 300; i++) st[Math.floor(rnd() * st.length)] = -1; }
  addSri(`synth${k}${withMissing ? '_missing' : ''}`, '2026-01-05', st, !withMissing);
}
W('sri_cases.csv', 'case\n' + Object.keys(sriCases).join('\n'));
W('sri_complete_cases.json', JSON.stringify(complete));

// ---------------------------------------------------------------- hypnograms
const hyps = [];
for (const e of eps) { const h = S.hypnogramFromEpisode(e, 30); if (h) hyps.push({ id: `${e.src}_${e.date}_${e.onset}`, labels: h }); }
const nReal = hyps.length;
for (let k = 0; k < 300; k++) { // Markov synthetic hypnograms incl. edge cases
  const four = k % 2 === 0, L = four ? ['WAKE', 'LIGHT', 'DEEP', 'REM'] : ['WAKE', 'SLEEP'];
  const n = k < 4 ? [2, 3, 5, 12][k] : 20 + Math.floor(rnd() * 1000);
  const lab = []; let cur = L[Math.floor(rnd() * L.length)];
  for (let i = 0; i < n; i++) { if (rnd() < 0.12) cur = L[Math.floor(rnd() * L.length)]; lab.push(rnd() < 0.01 ? 'UNS' : cur); }
  if (k === 6) lab.fill('WAKE');
  if (k === 8) lab.fill('LIGHT');
  hyps.push({ id: `synth${k}`, labels: lab });
}
W('hypnograms.json', JSON.stringify(hyps));

// ---------------------------------------------------------------- MCTQ cases
const mc = [];
const nightsBy = {}; for (const [src, L] of Object.entries(bySrc)) nightsBy[src] = L.filter((e) => !e.nap).map(S.nightMetrics);
for (const [src, N] of Object.entries(nightsBy)) {
  for (const [tag, list] of [['all', N], ['last28', N.slice(-28)]]) {
    const r = S.mctqFromNights(list); if (r) mc.push({ id: `${src}_${tag}`, soW: r.soW, seW: r.seW, soF: r.soF, seF: r.seF, wd: 5 });
  }
}
for (let k = 0; k < 500; k++) mc.push({ id: `rand${k}`, soW: rnd() * 86400, seW: rnd() * 86400, soF: rnd() * 86400, seF: rnd() * 86400, wd: Math.floor(rnd() * 8) });
W('mctq_cases.csv', 'id,soW,seW,soF,seF,wd\n' + mc.map((m) => [m.id, m.soW, m.seW, m.soF, m.seF, m.wd].join(',')).join('\n'));

// ---------------------------------------------------------------- CPD cases (nocturn input: minute-precision mid-sleep)
const cpdRows = []; const cpdNights = {};
const isWork = (date) => { const d = new Date(date + 'T00:00:00Z').getUTCDay(); return d >= 1 && d <= 5; };
for (const src of ['WHOOP', 'Fitbit']) {
  if (!nightsBy[src]) continue;
  for (const [tag, list] of [['all', nightsBy[src]], ['last28', nightsBy[src].slice(-28)]]) {
    const cs = `${src}_${tag}`; cpdNights[cs] = [];
    for (const n of list) {
      const lm = Math.floor(n.msL);
      const iso = new Date(lm * 60000).toISOString();
      cpdRows.push([cs, `${iso.slice(0, 10)} ${iso.slice(11, 16)}:00`, isWork(n.date) ? 'TRUE' : 'FALSE', n.date, Math.round(n.sd * 60)].join(','));
      cpdNights[cs].push({ date: n.date, msClockH: ((lm % 1440) + 1440) % 1440 / 60 });
    }
  }
}
W('cpd_cases.csv', 'case,time_at_midsleep,is_workday,night,sleep_period\n' + cpdRows.join('\n'));

// ---------------------------------------------------------------- run originals
const run = (cmd, args, extraEnv = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...extraEnv }, maxBuffer: 1 << 28 });
  if (r.status !== 0) { console.error(`${cmd} failed:\n${r.stderr || r.error}`); process.exit(2); }
  return r.stdout;
};
let t = Date.now();
run(P.py, ['-I', path.join(here, 'sleep.py'), P.tmp, P.meng, P.pya]);
console.log(`python originals: ${((Date.now() - t) / 1000).toFixed(1)} s`); t = Date.now();
run(P.R, ['--vanilla', path.join(here, 'sleep.R'), P.tmp, P.ggir, P.noct], { R_LIBS_USER: P.rlib, R_LIBS: P.rlib });
console.log(`R originals: ${((Date.now() - t) / 1000).toFixed(1)} s`);

const readCsv = (f) => S.parseCsv(fs.readFileSync(path.join(P.tmp, f), 'utf8'));
const py = JSON.parse(fs.readFileSync(path.join(P.tmp, 'out_py.json'), 'utf8'));
if (py.errors) console.log('python warnings:', py.errors.join('; '));

// ---------------------------------------------------------------- compare
const rows = []; let fail = false;
function cmp(name, pairs, tol) {
  let maxAbs = 0, maxRel = 0, n = 0, nanMismatch = 0;
  for (const [a, b] of pairs) {
    const na = a == null || Number.isNaN(a), nb = b == null || b === '' || b === 'NA' || Number.isNaN(+b);
    if (na || nb) { if (na !== nb) nanMismatch++; continue; }
    const d = Math.abs(a - +b); n++;
    maxAbs = Math.max(maxAbs, d); maxRel = Math.max(maxRel, d / Math.max(1e-12, Math.abs(+b)));
  }
  const ok = maxAbs <= tol && nanMismatch === 0;
  if (!ok) fail = true;
  rows.push({ check: name, n, maxAbs: +maxAbs.toPrecision(3), maxRel: +maxRel.toPrecision(3), nanMismatch, tol, ok });
}

// SRI vs GGIR
const gg = Object.fromEntries(readCsv('out_ggir.csv').map((r) => [r.case, r]));
const ggPer = readCsv('out_ggir_perday.csv');
cmp('SRI GGIR summary (weighted, frac>2/3)', Object.entries(sriCases).map(([c, v]) => [S.sriGGIR(v.state, { day0: v.day0 }).sri, gg[c].ggir_sri]), 1e-9);
cmp('SRI GGIR per-day-pair values', ggPer.map((r) => [S.sriGGIR(sriCases[r.case].state).perDay[+r.i - 1].sri, r.sri]), 1e-9);
cmp('SRI GGIR per-day frac_valid', ggPer.map((r) => [S.sriGGIR(sriCases[r.case].state).perDay[+r.i - 1].fracValid, r.frac]), 1e-9);
cmp('SRI GGIR n day-pairs', Object.entries(sriCases).map(([c, v]) => [S.sriGGIR(v.state).nDayPairs, gg[c].ggir_ndaypairs]), 0);
// SRI vs mengelhard / pyActigraphy (complete data)
cmp('SRI pooled vs mengelhard/sri', py.sri.map((r) => [S.sriPooled(sriCases[r.case].state).sri, r.mengelhard_sri]), 1e-9);
cmp('SRI pooled vs pyActigraphy', py.sri.map((r) => [S.sriPooled(sriCases[r.case].state).sri, r.pyactigraphy_sri]), 1e-9);
cmp('Sleep midpoint vs mengelhard (epoch)', py.sri.map((r) => [S.sleepMidpoint(sriCases[r.case].state) * 60, r.mengelhard_mid_epoch]), 1e-9);
// YASA
const KEYS = new Set();
const yasaPairs = [], tmPairs = []; let keyMismatch = 0;
py.yasa.forEach((y, i) => {
  const js = S.sleepStatistics(hyps[i].labels, 30);
  const ks = new Set([...Object.keys(js), ...Object.keys(y.stats)]);
  for (const k of ks) { KEYS.add(k); if (!(k in js) || !(k in y.stats)) { keyMismatch++; continue; } yasaPairs.push([js[k], y.stats[k]]); }
  const tm = S.transitionMatrix(hyps[i].labels);
  if (tm.stages.join() !== y.tm_stages.join()) keyMismatch++;
  tm.counts.forEach((row, a) => row.forEach((c, b) => tmPairs.push([c, y.tm_counts[a]?.[b]])));
  tm.probs.forEach((row, a) => row.forEach((c, b) => tmPairs.push([c, y.tm_probs[a]?.[b]])));
});
cmp(`YASA sleep_statistics (${py.yasa.length} hypnograms: ${nReal} real, ${py.yasa.length - nReal} synthetic; ${KEYS.size} keys; YASA rounds 4 dp)`, yasaPairs, 5.0001e-5);
rows[rows.length - 1].keyMismatch = keyMismatch;
if (keyMismatch) fail = true;
cmp('YASA transition matrix counts+probs', tmPairs, 1e-12);
// MCTQ
const mo = Object.fromEntries(readCsv('out_mctq.csv').map((r) => [r.id, r]));
for (const k of ['sdW', 'sdF', 'msw', 'msf', 'sdWeek', 'msfSc', 'sjlRel', 'sjl', 'sjlScRel', 'sjlSc']) {
  cmp(`mctq ${k} (s)`, mc.map((m) => {
    const sdW = S.sdu(m.soW, m.seW), sdF = S.sdu(m.soF, m.seF), msw = S.msl(m.soW, sdW), msf = S.msl(m.soF, sdF), sdWk = S.sdWeek(sdW, sdF, m.wd);
    const js = { sdW, sdF, msw, msf, sdWeek: sdWk, msfSc: S.msfSc(msf, sdW, sdF, sdWk, false), sjlRel: S.sjl(msw, msf, false), sjl: S.sjl(msw, msf, true),
      sjlScRel: S.sjlSc(m.soW, m.seW, m.soF, m.seF, false), sjlSc: S.sjlSc(m.soW, m.seW, m.soF, m.seF, true) }[k];
    return [js, mo[m.id][k]];
  }), 1e-6);
}
// CPD vs nocturn (same chronotype reference, nocturn ordering: lag over sorted nights)
const co = readCsv('out_cpd.csv');
cmp('CPD vs nocturn (h)', co.map((r) => [S.cpd(cpdNights[r.case], { reference: +r.chronotype, requireConsecutive: false }).cpd, r.cpd]), 1e-9);

console.table(rows);
for (const r of co) {
  const mcj = S.mctqFromNights(nightsBy[r.case.split('_')[0]].slice(r.case.endsWith('last28') ? -28 : 0));
  console.log(`info ${r.case}: nocturn chronotype ${(+r.chronotype).toFixed(3)} h vs JS MCTQ MSFsc ${(mcj.msfSc / 3600).toFixed(3)} h (different correction: nocturn uses mean of all nights, MCTQ the 5:2 weekly mean)`);
}
console.log(`py versions ${JSON.stringify(py.versions)}`);
console.log(fail ? 'VALIDATION FAILED' : 'ALL CHECKS PASSED');
process.exit(fail ? 1 : 0);
