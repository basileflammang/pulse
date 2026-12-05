/**
 * Pulse · js/algos/anomaly.js
 * Illness / physiological-anomaly detection from consumer wearables, translated from the official
 * code of the Stanford (Snyder lab) COVID-19 wearable studies. Dependency-free ES module.
 *
 * WHERE THE CODE COMES FROM (all permissive licences, translated with attribution):
 *  1. RHR-Diff (offline rank-scan) + CuSum (online alarms)
 *       github.com/mwgrassgreen/WearableDetection  (MIT, (c) 2020 Meng Wang) R/detection_fn.R
 *       Paper: Mishra T, Wang M, Metwally AA, et al. "Pre-symptomatic detection of COVID-19 from
 *       smartwatch data." Nat Biomed Eng 4:1208-1220 (2020). doi:10.1038/s41551-020-00640-6
 *       Rank scan: Arias-Castro E, Castro RM, Tanczos E, Wang M. JASA 113:789-801 (2018).
 *  2. NightSignal (overnight resting-HR finite-state alert machine)
 *       github.com/StanfordBioinformatics/wearable-infection  (Apache-2.0) nightsignal.py
 *       Paper: Alavi A, Bogu GK, Wang M, et al. "Real-time alerting system for COVID-19 and other
 *       stress events using wearable data." Nat Med 28:175-184 (2022). doi:10.1038/s41591-021-01593-2
 *  3. HROS-AD (heart-rate-over-steps, Elliptic Envelope)
 *       github.com/gireeshkbogu/AnomalyDetect  (MIT, (c) Gireesh K. Bogu) scripts/hrosad_offline.py
 *       + scikit-learn MinCovDet / EllipticEnvelope / FastMCD (BSD-3-Clause)
 *       sklearn/covariance/_robust_covariance.py, _elliptic_envelope.py (Rousseeuw & Van Driessen 1999)
 *       and numpy's legacy MT19937 RandomState.permutation (BSD-3-Clause) so random_state=10 is reproduced.
 *
 * The R/Python logic is reproduced line by line, quirks included (they are marked "QUIRK"), so the JS output
 * matches the original programs. tools/validate/anomaly.mjs re-checks this (see its header for results).
 *
 * INPUT LEVELS
 *  - minute level (exact algorithms): {dates, hr:{date:Float64Array(1440)}, steps:{date:Float64Array(1440)}}
 *    built by minuteDataFromRecords() from Apple-Health-style CSV rows.
 *  - hourly level (what a phone bundle can carry): per day `anomalyHourly` = buildAnomalyHourly(minuteData)
 *    -> {rn,rm,rs (resting-HR minute count/mean/sd per hour), hn,hros,sp (HROS inputs), nsN,nsSum (night)}.
 *    CuSum/RHR-Diff on hourly sufficient statistics equal the minute-level original once the initial 28
 *    baseline days have slid out of the window (the original smooths only that first baseline with a 10-min
 *    rolling mean, which hourly data cannot redo); HROS-AD on hourly data is an approximation (99.9% same labels).
 *  - daily level: NightSignal on a device's daily resting HR (WHOOP/Fitbit/Apple) from the Pulse bundle.
 *  No algorithm here needs RR intervals or raw PPG/accelerometer.
 */

export const SOURCES = [
  {
    repo: 'mwgrassgreen/WearableDetection',
    url: 'https://github.com/mwgrassgreen/WearableDetection',
    stars: 17,
    license: 'MIT',
    paper: 'Mishra T, Wang M, Metwally AA, et al. Pre-symptomatic detection of COVID-19 from smartwatch data. Nat Biomed Eng 4:1208-1220 (2020). doi:10.1038/s41551-020-00640-6',
    what: 'Official code of the paper: RHR-Diff offline detection (rank scan over hourly standardized resting-HR residuals vs a 28-day sliding baseline) and CuSum online alarms. Translated line by line from R/detection_fn.R.',
  },
  {
    repo: 'StanfordBioinformatics/wearable-infection',
    url: 'https://github.com/StanfordBioinformatics/wearable-infection',
    stars: 18,
    license: 'Apache-2.0',
    paper: 'Alavi A, Bogu GK, Wang M, et al. Real-time alerting system for COVID-19 and other stress events using wearable data. Nat Med 28:175-184 (2022). doi:10.1038/s41591-021-01593-2',
    what: 'NightSignal: overnight resting HR (00:00-06:59, zero steps) vs running median baseline; yellow (+3 bpm) / red (+4 bpm) alerts after 2 consecutive nights. Translated from nightsignal.py.',
  },
  {
    repo: 'gireeshkbogu/AnomalyDetect',
    url: 'https://github.com/gireeshkbogu/AnomalyDetect',
    stars: 33,
    license: 'MIT',
    paper: 'Mishra et al. 2020 (above), HROS-AD method',
    what: 'HROS-AD: heart rate / (steps+1), 400-sample rolling mean, hourly mean, z-score, Elliptic Envelope (contamination 0.1, support 0.7, seed 10). Translated from scripts/hrosad_offline.py.',
  },
  {
    repo: 'scikit-learn/scikit-learn',
    url: 'https://github.com/scikit-learn/scikit-learn',
    stars: 68482,
    license: 'BSD-3-Clause',
    paper: 'Rousseeuw PJ, Van Driessen K. A fast algorithm for the minimum covariance determinant estimator. Technometrics 41:212-223 (1999)',
    what: 'MinCovDet (FastMCD), EllipticEnvelope and numpy legacy MT19937 permutation, translated so HROS-AD reproduces sklearn bit-for-bit up to float rounding.',
  },
];

const H = 24;
const MPD = 1440;
const isNum = (x) => typeof x === 'number' && !Number.isNaN(x);

// ----------------------------------------------------------------------------------------------
// small helpers
// ----------------------------------------------------------------------------------------------

/** R quantile(type=7, na.rm=TRUE). */
export function quantile7(arr, p) {
  const a = [];
  for (const v of arr) if (isNum(v)) a.push(v);
  if (!a.length) return NaN;
  a.sort((x, y) => x - y);
  const h = (a.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, a.length - 1);
  return a[lo] + (h - lo) * (a[hi] - a[lo]);
}

/** R rank() with ties.method = "average" (1-based ranks). */
export function rankAverage(x) {
  const n = x.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => x[a] - x[b] || a - b);
  const r = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && x[idx[j + 1]] === x[idx[i]]) j++;
    const avg = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) r[idx[k]] = avg;
    i = j + 1;
  }
  return r;
}

const dayMs = 86400000;
const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
/** whole days between two YYYY-MM-DD strings (b - a) */
export const dayDiff = (a, b) => Math.round((toUTC(b) - toUTC(a)) / dayMs);
export const addDays = (d, k) => new Date(toUTC(d) + k * dayMs).toISOString().slice(0, 10);
const hh = (h) => (h < 10 ? '0' : '') + h + ':00:00';

/** Seedable PRNG (mulberry32) for permutation nulls where R's RNG cannot be reproduced anyway. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ----------------------------------------------------------------------------------------------
// PREPROCESSING (minute grid from Apple-Health-style rows)
// ----------------------------------------------------------------------------------------------

/**
 * Parse "YYYY-MM-DD HH:MM:SS +0100" (Apple export) or "YYYY-MM-DD HH:MM:SS" into local wall clock.
 * The original algorithms work on local clock time (daily curves, 00:00-06:59 nights), so the offset is ignored.
 * @returns {{date:string, min:number, sec:number}|null}
 */
export function parseLocalStamp(s) {
  if (!s || s.length < 16) return null;
  const date = s.slice(0, 10);
  const min = +s.slice(11, 13) * 60 + +s.slice(14, 16);
  const sec = s.length >= 19 ? +s.slice(17, 19) : 0;
  if (!(min >= 0 && min < MPD)) return null;
  return { date, min, sec };
}

/**
 * Build the per-minute grid the original code uses.
 *  - HR: median of all samples inside each minute (WearableDetection dat.format.fn: tapply(..., median)).
 *  - steps: each step record's count is spread over the minutes it overlaps (proportional to seconds);
 *    several sources are combined with a per-minute MAX (avoids double counting phone + watch).
 * @param {Iterable<{start:string,value:number}>} hrRows
 * @param {Iterable<{start:string,end:string,value:number}>} stepRows
 * @returns {{dates:string[], hr:Object<string,Float64Array>, steps:Object<string,Float64Array>}}
 */
export function minuteDataFromRecords(hrRows, stepRows) {
  const buckets = new Map(); // date -> Array(1440) of number[] (lazily)
  for (const r of hrRows || []) {
    const p = parseLocalStamp(r.start);
    const v = +r.value;
    if (!p || !(v > 0)) continue;
    let b = buckets.get(p.date);
    if (!b) buckets.set(p.date, (b = new Array(MPD)));
    (b[p.min] || (b[p.min] = [])).push(v);
  }
  const hr = {};
  for (const [d, b] of buckets) {
    const a = new Float64Array(MPD).fill(NaN);
    for (let m = 0; m < MPD; m++) {
      const v = b[m];
      if (!v) continue;
      if (v.length === 1) { a[m] = v[0]; continue; }
      v.sort((x, y) => x - y);
      const k = v.length >> 1;
      a[m] = v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2;
    }
    hr[d] = a;
  }
  // steps: per source per minute, then max across sources
  const perSrc = new Map();
  for (const r of stepRows || []) {
    const a = parseLocalStamp(r.start), b = parseLocalStamp(r.end);
    const v = +r.value;
    if (!a || !b || !(v > 0)) continue;
    const src = r.source || '_';
    let S = perSrc.get(src);
    if (!S) perSrc.set(src, (S = new Map()));
    const t0 = toUTC(a.date) / 1000 + a.min * 60 + a.sec;
    let t1 = toUTC(b.date) / 1000 + b.min * 60 + b.sec;
    if (t1 < t0) continue;
    if (t1 - t0 > 86400) continue; // corrupt record
    if (t1 === t0) t1 = t0 + 1;
    const dur = t1 - t0;
    for (let t = Math.floor(t0 / 60) * 60; t < t1; t += 60) {
      const ov = Math.min(t + 60, t1) - Math.max(t, t0);
      if (ov <= 0) continue;
      const d = new Date(t * 1000).toISOString();
      const date = d.slice(0, 10), m = +d.slice(11, 13) * 60 + +d.slice(14, 16);
      let arr = S.get(date);
      if (!arr) S.set(date, (arr = new Float64Array(MPD)));
      arr[m] += (v * ov) / dur;
    }
  }
  const steps = {};
  for (const S of perSrc.values())
    for (const [d, arr] of S) {
      const o = steps[d] || (steps[d] = new Float64Array(MPD));
      for (let m = 0; m < MPD; m++) if (arr[m] > o[m]) o[m] = arr[m];
    }
  return { dates: Object.keys(hr).sort(), hr, steps };
}

/** WearableDetection step mask: a minute with steps>0 hides that minute and the next `rest` minutes (same day). */
function restMask(x, st, rest = 10) {
  const out = Float64Array.from(x);
  if (!st) return out;
  for (let i = 0; i < MPD; i++) if (st[i] > 0) for (let k = 0; k <= rest && i + k < MPD; k++) out[i + k] = NaN;
  return out;
}

/** per-hour sufficient statistics {n, mean, m2} of a 1440-minute vector (NaN = missing). */
function cellsFromMinutes(x) {
  const n = new Float64Array(H), mean = new Float64Array(H), m2 = new Float64Array(H);
  for (let h = 0; h < H; h++) {
    let c = 0, s = 0;
    for (let m = h * 60; m < h * 60 + 60; m++) if (isNum(x[m])) { c++; s += x[m]; }
    if (!c) { mean[h] = NaN; continue; }
    const mu = s / c;
    let q = 0;
    for (let m = h * 60; m < h * 60 + 60; m++) if (isNum(x[m])) q += (x[m] - mu) ** 2;
    n[h] = c; mean[h] = mu; m2[h] = q;
  }
  return { n, mean, m2 };
}

/**
 * Hourly summary per day that a phone bundle can carry (all arrays length 24, null when empty):
 *   rn/rm/rs  resting-HR minutes (no steps in that minute and the 10 before), their mean and SD (n-1)
 *   sn/sm/ss  same on the 10-min rolling-mean HR (only used if the day is in an initial baseline)
 *   hn/hros/sp HROS inputs: minutes with HR, mean of HR/(steps+1), mean of (steps+1)
 *   nsN/nsSum  NightSignal night (00:00-06:59, minute steps==0): count and sum of trunc(HR)
 * @param {{dates:string[],hr:Object,steps:Object}} md output of minuteDataFromRecords
 * @returns {Object<string,{rn:number[],rm:(number|null)[],rs:(number|null)[],hn:number[],hros:(number|null)[],sp:(number|null)[],nsN:number,nsSum:number}>}
 */
export function buildAnomalyHourly(md) {
  const out = {};
  const r2 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
  for (const d of md.dates) {
    const x = md.hr[d], st = md.steps[d];
    const c = cellsFromMinutes(restMask(x, st, 10));
    const rn = [], rm = [], rs = [], hn = [], hros = [], sp = [];
    for (let h = 0; h < H; h++) {
      rn.push(c.n[h]); rm.push(r2(c.mean[h]));
      rs.push(c.n[h] > 1 ? r2(Math.sqrt(c.m2[h] / (c.n[h] - 1))) : null);
      let k = 0, a = 0, b = 0;
      for (let m = h * 60; m < h * 60 + 60; m++) if (isNum(x[m])) { const s1 = (st ? st[m] : 0) + 1; k++; a += x[m] / s1; b += s1; }
      hn.push(k); hros.push(k ? r2(a / k) : null); sp.push(k ? r2(b / k) : null);
    }
    let nsN = 0, nsSum = 0;
    for (let m = 0; m < 420; m++) if (isNum(x[m]) && !(st && st[m] > 0)) { nsN++; nsSum += Math.trunc(x[m]); }
    // 10-min right-aligned rolling mean (needs the previous day's last 9 minutes), rest-masked: used only
    // when this day ends up in an initial 28-day baseline (original smooths that baseline only)
    const prev = md.hr[addDays(d, -1)];
    const sm = new Float64Array(MPD).fill(NaN);
    for (let m = 0; m < MPD; m++) {
      if (!isNum(x[m])) continue;
      let q = 0, ok = true;
      for (let u = m - 9; u <= m; u++) { const v = u >= 0 ? x[u] : prev ? prev[MPD + u] : NaN; if (!isNum(v)) { ok = false; break; } q += v; }
      if (ok) sm[m] = q / 10;
    }
    const cs = cellsFromMinutes(restMask(sm, st, 10));
    const sn = [], smn = [], ssd = [];
    for (let h = 0; h < H; h++) { sn.push(cs.n[h]); smn.push(r2(cs.mean[h])); ssd.push(cs.n[h] > 1 ? r2(Math.sqrt(cs.m2[h] / (cs.n[h] - 1))) : null); }
    out[d] = { rn, rm, rs, sn, sm: smn, ss: ssd, hn, hros, sp, nsN, nsSum };
  }
  return out;
}

// ----------------------------------------------------------------------------------------------
// 1. WearableDetection: residuals, CuSum statistics, p-values (get.stats.fn + stats.fn)
// ----------------------------------------------------------------------------------------------

function cellsFromHourly(o) {
  const n = new Float64Array(H), mean = new Float64Array(H), m2 = new Float64Array(H);
  for (let h = 0; h < H; h++) {
    const c = o && o.rn ? +o.rn[h] || 0 : 0;
    if (!c || !isNum(o.rm[h])) { mean[h] = NaN; continue; }
    const sd = isNum(o.rs && o.rs[h]) ? o.rs[h] : 0;
    n[h] = c; mean[h] = o.rm[h]; m2[h] = c > 1 ? sd * sd * (c - 1) : 0;
  }
  return { n, mean, m2 };
}

/** base.stand.res.fn pooled over days: per-hour centre (mean) and sd (n-1) of all minute values */
function poolBaseline(cols) {
  const cen = new Float64Array(H), sd = new Float64Array(H);
  for (let h = 0; h < H; h++) {
    let N = 0, S = 0;
    for (const c of cols) if (c.n[h]) { N += c.n[h]; S += c.n[h] * c.mean[h]; }
    if (!N) { cen[h] = NaN; sd[h] = NaN; continue; }
    const mu = S / N;
    let M2 = 0;
    for (const c of cols) if (c.n[h]) M2 += c.m2[h] + c.n[h] * (c.mean[h] - mu) ** 2;
    cen[h] = mu;
    sd[h] = N > 1 ? Math.sqrt(M2 / (N - 1)) : NaN;
  }
  return { cen, sd };
}

function zFromCells(c, base, zmax) {
  const z = new Float64Array(H);
  for (let h = 0; h < H; h++) {
    const v = c.n[h] ? (c.mean[h] - base.cen[h]) / base.sd[h] : NaN;
    z[h] = Math.max(Math.min(v, zmax), -zmax); // NaN stays NaN, +-Inf is clamped (as R pmin/pmax)
  }
  return z;
}

function cusumFrom(zs, r, start) {
  const out = [];
  let w = start;
  for (const z of zs) { w = Math.max(0, w + z - r); out.push(w); }
  return out;
}

/** null.ecdf.fn: for run starts (0 -> >0) the max of the next k statistics; returns sorted samples per k */
function nullEcdf(bt) {
  const ind0 = [];
  for (let i = 0; i < bt.length - 1; i++) if (bt[i] === 0 && bt[i + 1] > 0) ind0.push(i);
  if (!ind0.length) return null;
  let maxStep = 1;
  if (ind0.length > 1) { maxStep = 0; for (let j = 1; j < ind0.length; j++) maxStep = Math.max(maxStep, ind0[j] - ind0[j - 1]); }
  const list = [];
  for (let k = 1; k <= maxStep; k++) {
    const v = [];
    for (const s of ind0) {
      if (s + k >= bt.length) continue; // R: index beyond length -> NA -> dropped
      let m = -Infinity;
      for (let t = s; t <= s + k; t++) if (bt[t] > m) m = bt[t];
      v.push(m);
    }
    v.sort((a, b) => a - b);
    list.push(v);
  }
  return list;
}
function ecdfAt(sorted, x) {
  if (!sorted.length) return NaN;
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= x) lo = mid + 1; else hi = mid; }
  return lo / sorted.length;
}
function riskOf(ind, val, ecdf) {
  const L = ecdf ? ecdf.length : 0;
  if (ind >= 2 && ind <= L) return ecdfAt(ecdf[ind - 1], val - 0.001);
  if (ind > L) return 1;
  return NaN;
}

function baseInfo(cols, dates, o) {
  const base = poolBaseline(cols);
  const zNames = [], zAll = [];
  cols.forEach((c, j) => { const z = zFromCells(c, base, o.zmax); for (let h = 0; h < H; h++) { zNames.push(dates[j] + ' ' + hh(h)); zAll.push(z[h]); } });
  const testR = o.testR != null ? o.testR : quantile7(zAll, o.resQuantile) / 2;
  const keep = [], keepNames = [];
  zAll.forEach((z, i) => { if (isNum(z)) { keep.push(z); keepNames.push(zNames[i]); } });
  const cus = cusumFrom(keep, testR, 0);
  const ecdf = nullEcdf(cus);
  const ind = [];
  for (let i = 0; i < cus.length; i++) ind.push(i === 0 ? (cus[0] === 0 ? 0 : 1) : cus[i] > 0 ? ind[i - 1] + 1 : 0);
  return { base, zNames, zAll, testR, cus, cusNames: keepNames, ecdf, ind };
}

/**
 * Days with enough data for resting-HR inference (Pulse pre-filter, not in the original): at least
 * `minHrMinutes` minutes with HR, `minRestMinutes` resting minutes (no steps in the 10 previous minutes)
 * spread over >= `minRestHours` clock hours. Needed because some sources only write HR during workouts
 * (WHOOP -> Apple Health): such days have 1-6 "resting" hours at 100-150 bpm and would poison the baseline.
 * @returns {string[]} sorted dates
 */
export function qualifiedDays(input, opt = {}) {
  const o = { minHrMinutes: 240, minRestMinutes: 120, minRestHours: 8, restMin: 10, ...opt };
  const out = [];
  if (input && input.minute) {
    const md = input.minute;
    for (const d of md.dates) {
      const x = md.hr[d];
      if (!x) continue;
      let n = 0; for (let m = 0; m < MPD; m++) if (isNum(x[m])) n++;
      let r = 0, rh = 0; const c = cellsFromMinutes(restMask(x, md.steps[d], o.restMin)); for (let h = 0; h < H; h++) { r += c.n[h]; if (c.n[h] > 0) rh++; }
      if (n >= o.minHrMinutes && r >= o.minRestMinutes && rh >= o.minRestHours) out.push(d);
    }
  } else if (input && input.hourly) {
    for (const d of Object.keys(input.hourly)) {
      const x = input.hourly[d];
      if (!x) continue;
      const n = (x.hn || []).reduce((a, b) => a + (+b || 0), 0), r = (x.rn || []).reduce((a, b) => a + (+b || 0), 0);
      const rh = (x.rn || []).filter((v) => v > 0).length;
      if (n >= o.minHrMinutes && r >= o.minRestMinutes && rh >= o.minRestHours) out.push(d);
    }
  }
  return out.sort();
}

/** split sorted dates into blocks separated by gaps >= `gap` days (the original restarts after such gaps). */
export function splitSegments(dates, gap = 60) {
  const segs = [];
  for (const d of dates) {
    const s = segs[segs.length - 1];
    if (s && dayDiff(s[s.length - 1], d) < gap) s.push(d); else segs.push([d]);
  }
  return segs;
}

/**
 * Port of get.stats.fn()/stats.fn() (WearableDetection). Sliding 28-day baseline of resting HR per
 * clock hour, standardized hourly residuals (clamped +-4), CuSum with reference value
 * k = quantile(baseline residuals, 0.9)/2, empirical null for run maxima, p-values; days whose hours
 * are all non-significant are appended to the baseline (keeps the last 28).
 *
 * @param {Object} input either {minute: minuteData} (exact) or {hourly: {date: anomalyHourly}} (bundle level)
 * @param {Object} [opt] {baseDays=28, resQuantile=0.9, pvalThres=0.01, smoothK=10, restMin=10, testR=null, startDay=null}
 * @returns {null|{resNames:string[],res:number[],names:string[],cusum:number[],ind:number[],pval:number[],thr:number[],baselineDays:number,mode:string}}
 */
export function wearableStats(input, opt = {}) {
  const o = { baseDays: 28, resQuantile: 0.9, pvalThres: 0.01, smoothK: 10, restMin: 10, zmax: 4, testR: null, startDay: null, dates: null, minHrMinutes: 0, minRestMinutes: 0, ...opt };
  let dates, testCells, initCells, mode;
  if (input && input.minute) {
    const md = input.minute;
    dates = md.dates.filter((d) => md.hr[d]).sort();
    mode = 'minute';
    testCells = (d) => cellsFromMinutes(restMask(md.hr[d], md.steps[d], o.restMin));
    initCells = (ds) => {
      // QUIRK (original): only the initial baseline is smoothed (rolling mean over the 28 concatenated
      // days, crossing midnight); later test days use the raw minute values.
      const N = ds.length * MPD, x = new Float64Array(N);
      ds.forEach((d, j) => x.set(md.hr[d], j * MPD));
      const conv = new Float64Array(N).fill(NaN);
      const K = o.smoothK;
      let s = 0, bad = 0;
      for (let t = 0; t < N; t++) {
        if (isNum(x[t])) s += x[t]; else bad++;
        if (t >= K) { if (isNum(x[t - K])) s -= x[t - K]; else bad--; }
        if (t >= K - 1 && bad === 0) {
          // exact window mean (re-summed to avoid drift)
          let q = 0; for (let u = t - K + 1; u <= t; u++) q += x[u];
          conv[t] = q / K;
        }
        if (!isNum(x[t])) conv[t] = NaN;
      }
      return ds.map((d, j) => cellsFromMinutes(restMask(conv.subarray(j * MPD, (j + 1) * MPD), md.steps[d], o.restMin)));
    };
  } else if (input && input.hourly) {
    const hd = input.hourly;
    // every day with ANY heart rate is a column in the original hr.mx (also days whose minutes are all
    // step-masked): dropping them would shift the 28-day baseline window and the 60-day gap restart
    dates = Object.keys(hd).filter((d) => hd[d] && ((hd[d].hn && hd[d].hn.some((v) => v > 0)) || (hd[d].rn && hd[d].rn.some((v) => v > 0)))).sort();
    mode = 'hourly';
    testCells = (d) => cellsFromHourly(hd[d]);
    initCells = (ds) => ds.map((d) => (hd[d].sn ? cellsFromHourly({ rn: hd[d].sn, rm: hd[d].sm, rs: hd[d].ss }) : cellsFromHourly(hd[d])));
  } else return null;

  // Pulse addition (off by default): keep only whitelisted / well-covered days
  if (o.dates) { const w = new Set(o.dates); dates = dates.filter((d) => w.has(d)); }
  if (o.minHrMinutes > 0 || o.minRestMinutes > 0) { const ok = new Set(qualifiedDays(input, o)); dates = dates.filter((d) => ok.has(d)); }

  // restart after the last gap >= 60 days (original)
  for (let i = dates.length - 1; i > 0; i--) if (dayDiff(dates[i - 1], dates[i]) >= 60) { dates = dates.slice(i); break; }
  if (o.startDay && dates.length && dates[0] < o.startDay) dates = dates.filter((d) => d >= o.startDay);
  if (dates.length <= o.baseDays) return null;

  let baseDates = dates.slice(0, o.baseDays);
  let baseCols = initCells(baseDates);
  let bi = baseInfo(baseCols, baseDates, o);
  const resNames = [...bi.zNames], res = [...bi.zAll], thrRes = bi.zAll.map(() => bi.testR);
  const names = [...bi.cusNames], cusum = [...bi.cus], ind = [...bi.ind], thr = bi.cus.map(() => bi.testR);
  const risk = bi.cus.map((v, j) => riskOf(bi.ind[j], v, bi.ecdf));
  const scoreThres = 1 - o.pvalThres;

  for (let k = o.baseDays; k < dates.length; k++) {
    const d = dates[k];
    const c = testCells(d);
    const z = zFromCells(c, bi.base, o.zmax);
    let nn = 0;
    for (const v of z) if (isNum(v)) nn++;
    if (nn < 2) continue;
    for (let h = 0; h < H; h++) { resNames.push(d + ' ' + hh(h)); res.push(z[h]); thrRes.push(bi.testR); }
    const zs = [], zn = [];
    for (let h = 0; h < H; h++) if (isNum(z[h])) { zs.push(z[h]); zn.push(d + ' ' + hh(h)); }
    const xt = cusumFrom(zs, bi.testR, cusum.length ? cusum[cusum.length - 1] : 0);
    const xi = [xt[0] === 0 ? 0 : 1];
    if (ind.length && ind[ind.length - 1] > 0 && xi[0] === 1) xi[0] = 1 + ind[ind.length - 1];
    for (let i = 1; i < xt.length; i++) xi.push(xt[i] > 0 ? xi[i - 1] + 1 : 0);
    let anySig = false;
    for (let j = 0; j < xt.length; j++) {
      const r = riskOf(xi[j], xt[j], bi.ecdf);
      if (r > scoreThres) anySig = true;
      names.push(zn[j]); cusum.push(xt[j]); ind.push(xi[j]); risk.push(r); thr.push(bi.testR);
    }
    if (!anySig) {
      baseDates = [...baseDates, d].slice(-o.baseDays);
      baseCols = [...baseCols, c].slice(-o.baseDays);
      bi = baseInfo(baseCols, baseDates, o);
    }
  }
  return { resNames, res, thrRes, names, cusum, ind, pval: risk.map((r) => (isNum(r) ? 1 - r : NaN)), thr, mode, firstDay: dates[0], lastDay: dates[dates.length - 1], nDays: dates.length };
}

/**
 * Port of cusum.detection.fn(): every CuSum run (consecutive hours with statistic > 0) whose p-value
 * drops below pvalThres is a candidate ("yellow"); it is a confirmed alarm ("red") when the run lasts
 * > durHour hours in total and its maximum is reached > maxHour hours into the run.
 * @returns {{candidates:Array, alarms:Array}}
 */
export function cusumDetection(st, opt = {}) {
  const o = { pvalThres: 0.01, maxHour: 24, durHour: 48, ...opt };
  const out = { candidates: [], alarms: [] };
  if (!st || !st.cusum.length) return out;
  const n = st.cusum.length, scoreThres = 1 - o.pvalThres;
  let i = 0;
  while (i < n) {
    if (!(st.ind[i] > 0)) { i++; continue; }
    let j = i;
    while (j + 1 < n && st.ind[j + 1] > 0) j++;
    let first = -1, mx = -Infinity, mxAt = -1;
    for (let t = i; t <= j; t++) {
      const risk = isNum(st.pval[t]) ? 1 - st.pval[t] : 0;
      if (first < 0 && risk > scoreThres) first = t;
      if (st.cusum[t] > mx) { mx = st.cusum[t]; mxAt = t; }
    }
    if (first >= 0) {
      const rec = {
        alarmTime: st.names[first], runStart: st.names[i], runEnd: st.names[j], maxTime: st.names[mxAt],
        alarmHour: st.ind[first], hoursToMax: st.ind[mxAt], runPosOfMax: mxAt - i + 1, totalHours: j - i + 1,
        maxCusum: mx, cusumAtAlarm: st.cusum[first], pAtAlarm: st.pval[first],
      };
      out.candidates.push(rec);
      if (rec.totalHours > o.durHour && rec.runPosOfMax > o.maxHour) out.alarms.push(rec);
    }
    i = j + 1;
  }
  return out;
}

// ----------------------------------------------------------------------------------------------
// RHR-Diff offline detection: rank scan (Arias-Castro et al. 2018) as in rhr.diff.detection.fn
// ----------------------------------------------------------------------------------------------

/** hourly residual grid over every calendar hour first..last day, missing -> 0 (original) */
export function residualGrid(st) {
  if (!st || !st.resNames.length) return { names: [], z: new Float64Array(0) };
  const d0 = st.resNames[0].slice(0, 10), d1 = st.resNames[st.resNames.length - 1].slice(0, 10);
  const nd = dayDiff(d0, d1) + 1;
  const z = new Float64Array(nd * H);
  const names = new Array(nd * H);
  for (let k = 0; k < nd; k++) { const d = addDays(d0, k); for (let h = 0; h < H; h++) names[k * H + h] = d + ' ' + hh(h); }
  for (let i = 0; i < st.resNames.length; i++) {
    const nm = st.resNames[i];
    const k = dayDiff(d0, nm.slice(0, 10)) * H + +nm.slice(11, 13);
    z[k] = isNum(st.res[i]) ? st.res[i] : 0;
  }
  return { names, z };
}

/**
 * Permutation null of the rank-scan statistic (crt.val.rank / GetRankScan): dyadic windows 2^1..2^(Q-1),
 * max over windows of sum(rank - (N+1)/2)/sqrt(len). Distribution-free: depends only on N.
 * R's sample() RNG cannot be reproduced, so this uses a seeded PRNG (Monte-Carlo noise only).
 */
export function rankScanNull(N, Q, B = 1000, seed = 1) {
  const rnd = mulberry32(seed);
  const perm = new Float64Array(N), P = new Float64Array(N + 1), out = new Float64Array(B);
  const mu = (N + 1) / 2;
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < N; i++) perm[i] = i + 1;
    for (let i = N - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    for (let i = 0; i < N; i++) P[i + 1] = P[i] + perm[i] - mu;
    let best = -Infinity;
    for (let q = 1; q <= Q - 1; q++) {
      const L = 2 ** q;
      if (L > N) break;
      let m = -Infinity;
      for (let i = 0; i + L <= N; i++) { const s = P[i + L] - P[i]; if (s > m) m = s; }
      const v = m / Math.sqrt(L);
      if (v > best) best = v;
    }
    out[b] = best;
  }
  return out;
}

/**
 * rank_scan_est(): all intervals of length 2,4,...,2^q (capped at the end) whose |normalized rank sum| > d,
 * then greedy selection of the largest non-overlapping ones (ties kept together, as in the R code).
 * @returns {Array<{i:number,j:number,stat:number}>} 0-based inclusive indices
 */
export function rankScanEstimate(a, q, d) {
  const b = a.length, mu = (b + 1) / 2;
  const P = new Float64Array(b + 1);
  for (let i = 0; i < b; i++) P[i + 1] = P[i] + (a[i] - mu);
  let list = [];
  for (let i = 1; i <= b - 1; i++) {
    let prevJ = -1;
    for (let e = 1; e <= q; e++) {
      const j = Math.min(b, i + 2 ** e - 1);
      if (j === prevJ) continue; // R stores capped duplicates in the same slot
      prevJ = j;
      const x = (P[j] - P[i - 1]) / Math.sqrt(j - i + 1);
      if (Math.abs(x) > d) list.push([i, j, x]);
    }
  }
  const peaks = [];
  while (list.length) {
    let m = -Infinity;
    for (const r of list) if (Math.abs(r[2]) > m) m = Math.abs(r[2]);
    const top = list.filter((r) => Math.abs(r[2]) === m);
    for (const r of top) peaks.push({ i: r[0] - 1, j: r[1] - 1, stat: r[2] });
    list = list.filter((r) => !top.some((s) => r[0] <= s[1] && r[1] >= s[0]));
  }
  return peaks;
}

const NULL_CACHE = new Map();

/**
 * Port of rhr.diff.detection.fn(): offline RHR-Diff intervals (>= 24 h, positive residual shift),
 * FWER alpha via the permutation null.
 * @param {Object} st output of wearableStats
 * @param {Object} [opt] {alpha=0.05, B=1000, seed=1, crit=null (use a given critical value), nullSample=null}
 */
export function rhrDiffDetection(st, opt = {}) {
  const o = { alpha: 0.05, B: 1000, seed: 1, crit: null, nullSample: null, ...opt };
  const g = residualGrid(st);
  const n = g.z.length;
  if (n < 48) return { intervals: [], crit: NaN, n };
  const Q = Math.floor(Math.log2(n));
  const ck = `${n}|${Q}|${o.B}|${o.seed}`;
  let nul = o.nullSample || NULL_CACHE.get(ck);
  if (!nul) { nul = rankScanNull(n, Q, o.B, o.seed); if (NULL_CACHE.size > 16) NULL_CACHE.clear(); NULL_CACHE.set(ck, nul); }
  const d = o.crit != null ? o.crit : quantile7(nul, 1 - o.alpha);
  const a = rankAverage(g.z);
  const peaks = rankScanEstimate(a, Q, d);
  const seen = new Set();
  const intervals = [];
  for (const p of peaks) {
    const key = p.stat.toFixed(3);
    if (seen.has(key)) continue; // detect[!duplicated(detect[,3]),]
    seen.add(key);
    if (p.j - p.i < 24) continue; // difftime(end, start) >= 24 h
    if (!(p.stat > 0)) continue;
    let ge = 0;
    for (const v of nul) if (v >= Math.abs(p.stat)) ge++;
    intervals.push({ start: g.names[p.i], end: g.names[p.j], stat: p.stat, p: ge / (1 + nul.length) });
  }
  return { intervals, crit: d, n, Q };
}

// ----------------------------------------------------------------------------------------------
// 2. NightSignal (nightsignal.py)
// ----------------------------------------------------------------------------------------------

/**
 * Night average from minute data, Fitbit branch of nightsignal.py: minutes 00:00-06:59 whose step value
 * is 0; each HR truncated to int; avg = int(sum/n).
 * @returns {Array<{d:string, avg:number}>}
 */
export function nightlyFromMinutes(md, opt = {}) {
  const minN = opt.minMinutes || 0;
  const out = [];
  for (const d of md.dates) {
    const x = md.hr[d], st = md.steps[d];
    let n = 0, s = 0;
    for (let m = 0; m < 420; m++) if (isNum(x[m]) && !(st && st[m] > 0)) { n++; s += Math.trunc(x[m]); }
    if (n && n >= minN) out.push({ d, avg: Math.trunc(s / n) });
  }
  return out;
}

/**
 * Night average, AppleWatch branch of nightsignal.py: HR samples on dates that have step records, whose
 * HH:MM is not covered by a same-day step record (minutes from start, stepping 1 min while <= end),
 * between 00:00 and 06:59; avg = int(sum(int(hr))/n).
 * @param {Array<{date:string,time:string,hr:number}>} hrRows  time 'HH:MM:SS'
 * @param {Array<{startDate:string,startTime:string,endDate:string,endTime:string}>} stepRows
 */
export function nightlyFromAppleWatch(hrRows, stepRows) {
  const covered = new Map();
  const sec = (t) => +t.slice(0, 2) * 3600 + +t.slice(3, 5) * 60 + +t.slice(6, 8);
  for (const s of stepRows || []) {
    if (s.startDate !== s.endDate) continue; // original: "We need to add handler for the other one"
    let set = covered.get(s.startDate);
    if (!set) covered.set(s.startDate, (set = new Set()));
    for (let t = sec(s.startTime), e = sec(s.endTime); t <= e; t += 60) set.add(Math.floor(t / 60));
  }
  const acc = new Map();
  for (const r of hrRows || []) {
    const set = covered.get(r.date);
    if (!set) continue; // dates without any step record are skipped entirely (original)
    const m = Math.floor(sec(r.time) / 60);
    if (set.has(m) || m >= 420) continue;
    const a = acc.get(r.date) || [0, 0];
    a[0]++; a[1] += Math.trunc(+r.hr);
    acc.set(r.date, a);
  }
  return [...acc.keys()].sort().map((d) => ({ d, avg: Math.trunc(acc.get(d)[1] / acc.get(d)[0]) }));
}

/** Same as nightlyFromMinutes but from the bundle's hourly summary (nsN/nsSum). */
export function nightlyFromHourly(hourly, opt = {}) {
  const minN = Math.max(1, opt.minMinutes || 0);
  return Object.keys(hourly).sort().filter((d) => hourly[d] && hourly[d].nsN >= minN).map((d) => ({ d, avg: Math.trunc(hourly[d].nsSum / hourly[d].nsN) }));
}

/**
 * Device daily resting HR from the Pulse bundle as the nightly value (substitute when no minute data).
 * @param {Array} days bundle.days
 * @param {(day:Object)=>number|undefined} pick e.g. (x)=>x.w&&x.w.rhr
 */
export function nightlyFromDaily(days, pick) {
  const out = [];
  for (const x of days || []) { const v = pick(x); if (isNum(v) && v > 0) out.push({ d: x.d, avg: Math.trunc(v) }); }
  return out;
}

/**
 * NightSignal deterministic finite automaton (Alavi et al. 2022), translated from nightsignal.py.
 * Imputes single missing nights (Fitbit: both directions, int; AppleWatch: one direction, float), baseline
 * = int(median of all nightly averages up to and including that night), potential red: avg >= med+4,
 * potential yellow: avg >= med+3; an alert is raised on the 2nd (and following) consecutive potential night.
 * @param {Array<{d:string,avg:number}>} nights
 * @param {{device?:'Fitbit'|'AppleWatch', yellow?:number, red?:number}} [opt]
 * @returns {{days:Array<{d:string,avg:number,med:number,imputed:boolean,alert:0|1|2}>, red:string[], yellow:string[], episodes:Array}}
 */
export function nightSignal(nights, opt = {}) {
  const o = { device: 'Fitbit', yellow: 3, red: 4, ...opt };
  const avg = new Map();
  for (const r of nights || []) if (isNum(r.avg)) avg.set(r.d, r.avg);
  const keys = [...avg.keys()].sort();
  const missed = new Map();
  for (let i = 1; i < keys.length - 1; i++) {
    const dn = dayDiff(keys[i], keys[i + 1]), dp = dayDiff(keys[i - 1], keys[i]);
    if (dn === 1 && dp === 2) {
      const md = addDays(keys[i], -1);
      if (o.device === 'Fitbit') {
        if (!missed.has(md) && !avg.has(md)) missed.set(md, Math.trunc((avg.get(keys[i]) + avg.get(keys[i - 1])) / 2));
      } else missed.set(md, (avg.get(keys[i]) + avg.get(keys[i - 1])) / 2);
    }
    if (o.device === 'Fitbit' && dn === 2 && dp === 1) {
      const md = addDays(keys[i], 1);
      if (!missed.has(md) && !avg.has(md)) missed.set(md, Math.trunc((avg.get(keys[i]) + avg.get(keys[i + 1])) / 2));
    }
  }
  for (const [k, v] of missed) if (!avg.has(k)) avg.set(k, v);
  const all = [...avg.keys()].sort();
  // running median of all nights so far (MedianOfAvgs), int()
  const sorted = [];
  const med = new Map();
  for (const k of all) {
    const v = avg.get(k);
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; }
    sorted.splice(lo, 0, v);
    const n = sorted.length;
    const m = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    med.set(k, Math.trunc(m));
  }
  const potR = all.filter((k) => avg.get(k) >= med.get(k) + o.red);
  const potY = all.filter((k) => avg.get(k) >= med.get(k) + o.yellow);
  const red = [];
  for (let i = 0; i < potR.length - 1; i++) if (dayDiff(potR[i], potR[i + 1]) === 1) red.push(potR[i + 1]);
  const redSet = new Set(red);
  const yellow = [];
  for (let i = 0; i < potY.length - 1; i++) if (dayDiff(potY[i], potY[i + 1]) === 1 && !redSet.has(potY[i + 1])) yellow.push(potY[i + 1]);
  const ySet = new Set(yellow);
  const given = new Set((nights || []).map((r) => r.d));
  const days = all.map((k) => ({ d: k, avg: avg.get(k), med: med.get(k), imputed: !given.has(k), alert: redSet.has(k) ? 2 : ySet.has(k) ? 1 : 0 }));
  // episodes = consecutive alert dates; "clustered" (>= 3 consecutive alerts) is the paper's plotted signal
  const alertDates = [...new Set([...red, ...yellow])].sort();
  const episodes = [];
  for (const d of alertDates) {
    const last = episodes[episodes.length - 1];
    if (last && dayDiff(last.end, d) === 1) { last.end = d; last.days++; last.red = last.red || redSet.has(d); }
    else episodes.push({ start: d, end: d, days: 1, red: redSet.has(d) });
  }
  for (const e of episodes) e.clustered = e.days >= 3;
  return { days, red, yellow, episodes };
}

// ----------------------------------------------------------------------------------------------
// 3. HROS-AD with a faithful scikit-learn EllipticEnvelope / MinCovDet (FastMCD) for 2 features
// ----------------------------------------------------------------------------------------------

/** numpy legacy RandomState (MT19937 init_genrand + random_interval + Fisher-Yates permutation). */
export class NumpyLegacyRandom {
  constructor(seed) {
    const mt = (this.mt = new Uint32Array(624));
    mt[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) { const s = mt[i - 1] ^ (mt[i - 1] >>> 30); mt[i] = (Math.imul(1812433253, s) + i) >>> 0; }
    this.idx = 624;
  }
  nextU32() {
    const mt = this.mt;
    if (this.idx >= 624) {
      for (let i = 0; i < 624; i++) {
        const y = (mt[i] & 0x80000000) | (mt[(i + 1) % 624] & 0x7fffffff);
        let v = mt[(i + 397) % 624] ^ (y >>> 1);
        if (y & 1) v ^= 0x9908b0df;
        mt[i] = v >>> 0;
      }
      this.idx = 0;
    }
    let y = mt[this.idx++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  }
  interval(max) {
    if (max === 0) return 0;
    let mask = max;
    mask |= mask >>> 1; mask |= mask >>> 2; mask |= mask >>> 4; mask |= mask >>> 8; mask |= mask >>> 16;
    let v;
    while ((v = (this.nextU32() & mask) >>> 0) > max);
    return v;
  }
  permutation(n) {
    const a = new Int32Array(n);
    for (let i = 0; i < n; i++) a[i] = i;
    for (let i = n - 1; i >= 1; i--) { const j = this.interval(i); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
}

function meanCov2(X0, X1, idx) {
  const n = idx.length;
  let s0 = 0, s1 = 0;
  for (const i of idx) { s0 += X0[i]; s1 += X1[i]; }
  const m0 = s0 / n, m1 = s1 / n;
  let a = 0, b = 0, c = 0;
  for (const i of idx) { const d0 = X0[i] - m0, d1 = X1[i] - m1; a += d0 * d0; b += d0 * d1; c += d1 * d1; }
  return { loc: [m0, m1], cov: [a / n, b / n, c / n] }; // MLE (np.cov bias=1)
}
const logdet2 = (cv) => { const d = cv[0] * cv[2] - cv[1] * cv[1]; return d > 0 ? Math.log(d) : -Infinity; };
function prec2(cv) {
  const d = cv[0] * cv[2] - cv[1] * cv[1];
  if (d > 0) return [cv[2] / d, -cv[1] / d, cv[0] / d];
  // singular: Moore-Penrose pseudo-inverse of a rank<=1 symmetric matrix
  const t = cv[0] + cv[2];
  if (!(t > 0)) return [0, 0, 0];
  const k = 1 / (t * t);
  return [cv[0] * k, cv[1] * k, cv[2] * k];
}
function mahal2(X0, X1, loc, P, out) {
  const n = X0.length;
  const D = out || new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = X0[i] - loc[0], b = X1[i] - loc[1]; D[i] = a * (a * P[0] + b * P[1]) + b * (a * P[1] + b * P[2]); }
  return D;
}
/** indices of the h smallest values (argpartition equivalent; ties broken by index) */
function smallestH(D, h) {
  const n = D.length;
  if (h >= n) return Int32Array.from({ length: n }, (_, i) => i);
  const tmp = Float64Array.from(D);
  // quickselect for the h-th smallest value
  let lo = 0, hi = n - 1, k = h - 1;
  while (lo < hi) {
    const pv = tmp[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) { while (tmp[i] < pv) i++; while (tmp[j] > pv) j--; if (i <= j) { const t = tmp[i]; tmp[i] = tmp[j]; tmp[j] = t; i++; j--; } }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  const thr = tmp[k];
  const out = new Int32Array(h);
  let c = 0;
  for (let i = 0; i < n && c < h; i++) if (D[i] < thr) out[c++] = i;
  for (let i = 0; i < n && c < h; i++) if (D[i] === thr) out[c++] = i;
  return out;
}

/** sklearn _c_step for 2 features (including the quirk that the returned dist uses the previous precision). */
function cStep(X0, X1, h, rng, nIter, init) {
  const n = X0.length;
  let supp;
  if (!init) supp = rng.permutation(n).subarray(0, h);
  else supp = smallestH(mahal2(X0, X1, init.loc, prec2(init.cov)), h);
  let { loc, cov } = meanCov2(X0, X1, supp);
  let det = logdet2(cov);
  let P = det === -Infinity ? prec2(cov) : null;
  let prevDet = Infinity, prevLoc, prevCov, prevSupp, dist = null, rem = nIter;
  while (det < prevDet && rem > 0 && det !== -Infinity) {
    prevLoc = loc; prevCov = cov; prevDet = det; prevSupp = supp;
    P = prec2(cov);
    dist = mahal2(X0, X1, loc, P);
    supp = smallestH(dist, h);
    ({ loc, cov } = meanCov2(X0, X1, supp));
    det = logdet2(cov);
    rem--;
  }
  const prevDist = dist;
  dist = mahal2(X0, X1, loc, P);
  let res = null;
  if (det === -Infinity) res = [loc, cov, det, supp, dist];
  if (Math.abs(det - prevDet) <= 1e-8 + 1e-5 * Math.abs(prevDet)) res = [loc, cov, det, supp, dist];
  else if (det > prevDet) res = [prevLoc, prevCov, prevDet, prevSupp, prevDist];
  if (rem === 0) res = [loc, cov, det, supp, dist];
  if (!res) res = [loc, cov, det, supp, dist];
  return { loc: res[0], cov: res[1], det: res[2], supp: res[3], dist: res[4] };
}
function selectCandidates(X0, X1, h, trials, select, nIter, rng) {
  const all = [];
  if (typeof trials === 'number') for (let j = 0; j < trials; j++) all.push(cStep(X0, X1, h, rng, nIter, null));
  else for (const e of trials) all.push(cStep(X0, X1, h, rng, nIter, e));
  const order = all.map((_, i) => i).sort((a, b) => all[a].det - all[b].det || a - b);
  return order.slice(0, select).map((i) => all[i]);
}
const pick = (X, idx) => { const o = new Float64Array(idx.length); for (let i = 0; i < idx.length; i++) o[i] = X[idx[i]]; return o; };

/** sklearn fast_mcd for 2 features. */
export function fastMCD2(X0, X1, supportFraction, rng) {
  const n = X0.length, p = 2;
  const h = supportFraction == null ? Math.min(Math.ceil(0.5 * (n + p + 1)), n) : Math.floor(supportFraction * n);
  if (n > 500) {
    const nSub = Math.floor(n / 300), nss = Math.floor(n / nSub);
    const shuffle = rng.permutation(n);
    const hSub = Math.ceil(nss * (h / n));
    const nTrials = Math.max(10, Math.floor(500 / nSub));
    const best = [];
    for (let i = 0; i < nSub; i++) {
      const idx = shuffle.subarray(i * nss, (i + 1) * nss);
      for (const c of selectCandidates(pick(X0, idx), pick(X1, idx), hSub, nTrials, 10, 2, rng)) best.push({ loc: c.loc, cov: c.cov });
    }
    const nMerged = Math.min(1500, n);
    const hMerged = Math.ceil(nMerged * (h / n));
    const nBestMerged = n > 1500 ? 10 : 1;
    const sel = rng.permutation(n).subarray(0, nMerged);
    const merged = selectCandidates(pick(X0, sel), pick(X1, sel), hMerged, best, nBestMerged, 30, rng);
    if (n < 1500) {
      const supp = new Uint8Array(n), dist = new Float64Array(n);
      const ms = new Uint8Array(nMerged);
      for (const i of merged[0].supp) ms[i] = 1;
      for (let i = 0; i < nMerged; i++) { supp[sel[i]] = ms[i]; dist[sel[i]] = merged[0].dist[i]; }
      return { loc: merged[0].loc, cov: merged[0].cov, support: supp, dist };
    }
    const full = selectCandidates(X0, X1, h, merged.map((c) => ({ loc: c.loc, cov: c.cov })), 1, 30, rng)[0];
    const supp = new Uint8Array(n);
    for (const i of full.supp) supp[i] = 1;
    return { loc: full.loc, cov: full.cov, support: supp, dist: full.dist };
  }
  const best = selectCandidates(X0, X1, h, 30, 10, 2, rng);
  const full = selectCandidates(X0, X1, h, best.map((c) => ({ loc: c.loc, cov: c.cov })), 1, 30, rng)[0];
  const supp = new Uint8Array(n);
  for (const i of full.supp) supp[i] = 1;
  return { loc: full.loc, cov: full.cov, support: supp, dist: full.dist };
}

function percentileLinear(arr, q) {
  const a = Float64Array.from(arr).sort();
  const n = a.length;
  const qq = q / 100;
  const vi = n * qq + (1 + qq * (1 - 1 - 1)) - 1; // numpy 'linear' virtual index
  const lo = Math.max(0, Math.min(n - 1, Math.floor(vi))), hi = Math.min(n - 1, lo + 1);
  const t = vi - Math.floor(vi);
  const diff = a[hi] - a[lo];
  return t >= 0.5 ? a[hi] - diff * (1 - t) : a[lo] + diff * t;
}

/**
 * scikit-learn EllipticEnvelope(contamination, support_fraction, random_state).fit(X).predict(X) for 2 features.
 * correction: 'median' = scikit-learn <= 1.5 (AnomalyDetect pinned 0.23.1); 'consistency' = newer releases.
 * @returns {{labels:Int8Array, dist:Float64Array, location:number[], covariance:number[], offset:number}}
 */
export function ellipticEnvelope2(X0, X1, opt = {}) {
  const o = { contamination: 0.1, supportFraction: 0.7, randomState: 10, correction: 'median', ...opt };
  const n = X0.length;
  const rng = new NumpyLegacyRandom(o.randomState);
  const raw = fastMCD2(X0, X1, o.supportFraction, rng);
  let dist = Float64Array.from(raw.dist);
  if (o.correction === 'median') {
    const s = Float64Array.from(dist).sort();
    const medv = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    const corr = medv / (2 * Math.LN2); // chi2(2).isf(0.5)
    for (let i = 0; i < n; i++) dist[i] /= corr;
  } else {
    let ns = 0; for (const v of raw.support) ns += v;
    const alpha = ns / n, qa = -2 * Math.log(1 - alpha); // chi2(2).ppf
    const cdf4 = 1 - Math.exp(-qa / 2) * (1 + qa / 2);
    const cf = alpha / cdf4;
    for (let i = 0; i < n; i++) dist[i] /= cf;
  }
  const lim = -2 * Math.log(0.025); // chi2(2).isf(0.025)
  const mask = [];
  for (let i = 0; i < n; i++) if (dist[i] < lim) mask.push(i);
  const { loc, cov } = meanCov2(X0, X1, mask);
  let covR = cov;
  if (o.correction !== 'median') {
    const qa = -2 * Math.log(0.025), alpha = 0.975;
    const cf = alpha / (1 - Math.exp(-qa / 2) * (1 + qa / 2));
    covR = cov.map((v) => v * cf);
  }
  const P = prec2(covR);
  dist = mahal2(X0, X1, loc, P);
  const offset = percentileLinear(Array.from(dist, (v) => -v), 100 * o.contamination);
  const labels = new Int8Array(n);
  for (let i = 0; i < n; i++) labels[i] = -dist[i] - offset >= 0 ? 1 : -1;
  return { labels, dist, location: loc, covariance: covR, offset };
}

/**
 * HROS-AD (hrosad_offline.py). rows = time-ordered joined samples {t: ms (local clock as UTC), hr, steps}.
 * HROS = hr/(steps+1); 400-row rolling mean of [HROS, steps+1]; hourly mean; drop empty hours; +0.1;
 * z-score (population sd); Elliptic Envelope; anomalies = label -1 with positive standardized HROS.
 * @param {Array<{t:number,hr:number,steps:number}>} rows
 * @param {{window?:number, contamination?:number, supportFraction?:number, randomState?:number, correction?:string}} [opt]
 */
export function hrosAD(rows, opt = {}) {
  const o = { window: 400, ...opt };
  const r = (rows || []).filter((x) => isNum(x.hr) && isNum(x.steps) && isNum(x.t));
  return hrosFromRolled(rollHourly(r, o.window), o);
}
function rollHourly(r, W) {
  const v0 = new Float64Array(r.length), v1 = new Float64Array(r.length), hk = new Float64Array(r.length);
  for (let i = 0; i < r.length; i++) { v1[i] = r[i].steps + 1; v0[i] = r[i].hr / v1[i]; hk[i] = Math.floor(r[i].t / 3600000); }
  return rollHourlyVals(v0, v1, hk, W);
}
/** pandas rolling(W).mean() over rows, then resample('1H').mean(), dropping empty hours */
function rollHourlyVals(v0, v1, hk, W) {
  const hours = [];
  let s0 = 0, s1 = 0, cur = null;
  for (let i = 0; i < v0.length; i++) {
    s0 += v0[i]; s1 += v1[i];
    if (i >= W) { s0 -= v0[i - W]; s1 -= v1[i - W]; }
    if (i >= W - 1) {
      if (i % 4096 === 0) { s0 = 0; s1 = 0; for (let k = i - W + 1; k <= i; k++) { s0 += v0[k]; s1 += v1[k]; } } // limit float drift
      if (!cur || cur.hour !== hk[i]) hours.push((cur = { hour: hk[i], a: 0, b: 0, n: 0 }));
      cur.a += s0 / W; cur.b += s1 / W; cur.n++;
    }
  }
  return hours.map((e) => ({ hour: e.hour, hros: e.a / e.n, steps: e.b / e.n }));
}
function hrosFromRolled(hrs, o) {
  const n = hrs.length;
  if (n < 30) return { n, anomalies: [], hours: [], note: 'too few hours' };
  const z = (k) => {
    const v = hrs.map((x) => x[k] + 0.1);
    const m = v.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    return Float64Array.from(v, (x) => (sd > 0 ? (x - m) / sd : 0));
  };
  const X0 = z('hros'), X1 = z('steps');
  const ee = ellipticEnvelope2(X0, X1, o);
  const iso = (k) => new Date(k * 3600000).toISOString().slice(0, 13).replace('T', ' ') + ':00:00';
  const hours = hrs.map((x, i) => ({ time: iso(x.hour), zHros: X0[i], zSteps: X1[i], label: ee.labels[i] }));
  return { n, hours, anomalies: hours.filter((x) => x.label === -1 && x.zHros > 0), location: ee.location, offset: ee.offset };
}

/**
 * HROS-AD from the bundle's hourly summary (approximation): each hour contributes hn rows with the
 * hour's mean HROS / mean steps+1; the 400-row rolling mean is then reproduced on these piecewise-constant rows.
 */
export function hrosADHourly(hourly, opt = {}) {
  const o = { window: 400, dates: null, ...opt };
  let N = 0;
  const keep = o.dates ? new Set(o.dates) : null;
  const ds = Object.keys(hourly || {}).sort().filter((d) => !keep || keep.has(d));
  for (const d of ds) { const x = hourly[d]; if (!x) continue; for (let h = 0; h < H; h++) if (x.hn && x.hn[h] > 0 && isNum(x.hros[h]) && isNum(x.sp[h])) N += x.hn[h]; }
  const v0 = new Float64Array(N), v1 = new Float64Array(N), hk = new Float64Array(N);
  let i = 0;
  for (const d of ds) {
    const x = hourly[d], base = toUTC(d) / 3600000;
    if (!x) continue;
    for (let h = 0; h < H; h++) {
      if (!(x.hn && x.hn[h] > 0 && isNum(x.hros[h]) && isNum(x.sp[h]))) continue;
      for (let k = 0; k < x.hn[h]; k++, i++) { v0[i] = x.hros[h]; v1[i] = x.sp[h]; hk[i] = base + h; }
    }
  }
  return hrosFromRolled(rollHourlyVals(v0, v1, hk, o.window), o);
}

// ----------------------------------------------------------------------------------------------
// summarize(): compact JSON for the UI
// ----------------------------------------------------------------------------------------------

const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);

/**
 * @param {Object} input
 *   input.bundle  Pulse bundle {days:[{d, w:{rhr}, f:{rhr}, rhrA}]} -> NightSignal on each device's daily RHR
 *   input.hourly  {date: anomalyHourly} (buildAnomalyHourly) -> CuSum, RHR-Diff, HROS-AD, NightSignal(night HR)
 *   input.minute  minute data (minuteDataFromRecords) -> exact versions of the same (slower; for tools)
 *   input.options {B (rank-scan permutations, default 400), seed, today (YYYY-MM-DD, default = last data day),
 *                  recentDays (2), nightMinMinutes (120), quality {minHrMinutes 240, minRestMinutes 120, minRestHours 8}}
 * @returns {Object} JSON-serialisable summary
 */
export function summarize(input = {}) {
  const t0 = Date.now();
  const opt = { B: 400, seed: 1, today: null, recentDays: 2, nightMinMinutes: 120, quality: { minHrMinutes: 240, minRestMinutes: 120, minRestHours: 8 }, ...(input.options || {}) };
  const out = { key: 'anomaly', sources: SOURCES.map((s) => ({ repo: s.repo, url: s.url, license: s.license })), status: 'no-data', headline: 'Not enough data for illness detection yet.', nightSignal: {}, cusum: null, rhrDiff: null, hros: null, caveats: [] };

  const LV = ['green', 'yellow', 'red'];
  const days = input.bundle && Array.isArray(input.bundle.days) ? input.bundle.days : [];
  const src = input.minute ? { minute: input.minute } : input.hourly ? { hourly: input.hourly } : null;
  const dataDates = [days.length ? days[days.length - 1].d : '', ...(src ? (src.minute ? src.minute.dates : Object.keys(src.hourly)) : [])].filter(Boolean).sort();
  const today = opt.today || dataDates[dataDates.length - 1] || null;
  const recent = (d) => !!(d && today && dayDiff(d.slice(0, 10), today) <= opt.recentDays);
  const good = src ? qualifiedDays(src, opt.quality) : [];

  // --- NightSignal (daily device RHR from the bundle; exact overnight HR when hourly/minute data exist)
  const devs = [
    ['whoop', (x) => x.w && x.w.rhr, 'WHOOP RHR is measured during the last slow-wave sleep, not an overnight average; NightSignal was designed on overnight averages.'],
    ['fitbit', (x) => x.f && x.f.rhr, 'Fitbit daily RHR is Fitbit\'s own day-level estimate; the original Fitbit path averages zero-step minutes 00:00-06:59.'],
    ['apple', (x) => x.rhrA, 'Apple Health resting HR is whatever source wrote it (often WHOOP); mostly duplicates the WHOOP series.'],
  ];
  if (src) devs.unshift(['nightHR', null, 'Overnight HR from raw heart-rate samples with no steps 00:00-06:59 (the exact NightSignal input); nights with < 2 h of such samples are skipped.']);
  for (const [name, pickFn, cav] of devs) {
    if (name === 'apple' && (out.nightSignal.whoop || out.nightSignal.fitbit)) continue; // mixes devices -> fake shifts
    const nights = name === 'nightHR'
      ? (src.minute ? nightlyFromMinutes(src.minute, { minMinutes: opt.nightMinMinutes }) : nightlyFromHourly(src.hourly, { minMinutes: opt.nightMinMinutes }))
      : nightlyFromDaily(days, pickFn);
    if (nights.length < 7) continue;
    const ns = nightSignal(nights, { device: 'Fitbit' });
    const last = ns.days[ns.days.length - 1];
    out.nightSignal[name] = {
      nights: nights.length, from: nights[0].d, to: nights[nights.length - 1].d,
      latest: last ? { d: last.d, rhr: last.avg, baseline: last.med, alert: LV[last.alert], current: recent(last.d) } : null,
      redDays: ns.red.length, yellowDays: ns.yellow.length,
      episodes: ns.episodes.map((e) => ({ start: e.start, end: e.end, days: e.days, level: e.red ? 'red' : 'yellow', clustered: e.clustered })),
      explain: 'Alert when overnight resting HR is >= 3 bpm (yellow) or >= 4 bpm (red) above your running median for 2+ nights in a row; 3+ alert nights in a row is the paper\'s "clustered" signal.',
      caveat: cav,
    };
  }

  // --- CuSum + RHR-Diff per well-covered segment (the original restarts after a >= 60-day gap)
  if (src && good.length) {
    const segs = splitSegments(good, 60).filter((sg) => sg.length > 28);
    const alarms = [], intervals = [];
    let lastSt = null, nCand = 0, crit = null;
    for (const sg of segs) {
      const st = wearableStats(src, { dates: sg });
      if (!st) continue;
      const det = cusumDetection(st);
      nCand += det.candidates.length;
      for (const a of det.alarms) alarms.push({ start: a.runStart, alarm: a.alarmTime, peak: a.maxTime, end: a.runEnd, hours: a.totalHours, maxCusum: r2(a.maxCusum) });
      const rd = rhrDiffDetection(st, { B: opt.B, seed: opt.seed });
      crit = r1(rd.crit);
      for (const x of rd.intervals) if (x.p <= 0.05) intervals.push({ start: x.start, end: x.end, hours: Math.round((Date.parse(x.end.replace(' ', 'T') + 'Z') - Date.parse(x.start.replace(' ', 'T') + 'Z')) / 3600000) + 1, stat: r1(x.stat), p: r2(x.p) });
      lastSt = st;
    }
    if (lastSt) {
      const st = lastSt, lastI = st.cusum.length - 1;
      const runOpen = lastI >= 0 && st.ind[lastI] > 0 && recent(st.names[lastI]);
      out.cusum = {
        mode: st.mode, segments: segs.map((sg) => [sg[0], sg[sg.length - 1], sg.length]), usableDays: good.length,
        current: lastI >= 0 ? { time: st.names[lastI], cusum: r2(st.cusum[lastI]), hoursElevated: st.ind[lastI], p: r2(st.pval[lastI]), threshold: r2(st.thr[lastI]) } : null,
        status: runOpen && st.pval[lastI] < 0.01 ? (st.ind[lastI] > 24 ? 'red' : 'yellow') : 'green',
        alarms, candidates: nCand,
        explain: 'Each hour your resting HR is compared with the same clock hour over your last 28 normal days; sustained excess accumulates (CuSum). Alarm = p<0.01, elevated > 48 h, peak after 24 h.',
        caveat: (st.mode === 'hourly' ? 'Hourly summaries match the minute-level original once the first 28 baseline days have rolled out of the window. ' : '') + 'Only days with >= 4 h of HR and >= 2 h of resting HR over >= 8 clock hours are used (sources that only log workouts are skipped).',
      };
      intervals.sort((x, y) => y.stat - x.stat);
      out.rhrDiff = {
        intervals: intervals.slice(0, 12), crit, permutations: opt.B,
        explain: 'Offline scan for stretches (>= 24 h) where hourly resting-HR residuals rank unusually high (rank scan, family-wise alpha 0.05).',
      };
    }
    const hr = src.minute ? hrosAD(minuteRows(src.minute, good)) : hrosADHourly(src.hourly, { dates: good });
    if (hr && hr.hours && hr.hours.length) {
      const byDay = new Map();
      for (const a of hr.anomalies) byDay.set(a.time.slice(0, 10), (byDay.get(a.time.slice(0, 10)) || 0) + 1);
      out.hros = {
        hours: hr.n, anomalousHours: hr.anomalies.length,
        topDays: [...byDay.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([d, n]) => ({ d, hours: n })),
        explain: 'Heart rate per step, HR/(steps+1), smoothed and scored by a robust Gaussian envelope; the 10% least typical hours are outliers and those with high HR-per-step are listed. Always ~10% by design: a ranking, not an alert.',
        caveat: 'Steps come from the phone: hours when the phone is not carried look like rest.',
      };
    }
  }

  // --- headline: only current signals count
  const nsList = Object.values(out.nightSignal).filter((x) => x.latest && x.latest.current);
  const nsLevel = nsList.reduce((m, x) => Math.max(m, LV.indexOf(x.latest.alert)), 0);
  const csLevel = out.cusum ? LV.indexOf(out.cusum.status) : 0;
  const level = Math.max(nsLevel, csLevel);
  if (out.cusum || nsList.length || Object.keys(out.nightSignal).length) {
    out.status = LV[level];
    out.headline = level === 2 ? 'Resting heart rate has been clearly above your baseline for 2+ nights: a pattern often seen 1-3 days before a cold or infection, but also after alcohol, stress or hard training.'
      : level === 1 ? 'Resting heart rate is starting to run above your baseline (often stress, alcohol, late meals, or an infection starting).'
      : 'Resting heart rate is within your normal range.';
  }
  out.caveats = [
    'Research algorithms from the Stanford COVID-19 wearables studies; they flag elevated resting HR from any cause (infection, alcohol, stress, travel, hard training), not a diagnosis.',
    'Validated in the papers on Fitbit / Apple Watch minute data; WHOOP, Fitbit (Google Health) and Bluetooth HR are mixed here, and a device change can itself shift the baseline.',
  ];
  out.ms = Date.now() - t0;
  return out;
}

/** minute grid -> joined rows for hrosAD (minutes having HR; steps 0 where none recorded). */
export function minuteRows(md, dates = null) {
  const rows = [];
  for (const d of dates || md.dates) {
    if (!md.hr[d]) continue;
    const x = md.hr[d], st = md.steps[d], base = toUTC(d);
    for (let m = 0; m < MPD; m++) if (isNum(x[m])) rows.push({ t: base + m * 60000, hr: x[m], steps: st ? st[m] : 0 });
  }
  return rows;
}
