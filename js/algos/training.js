// Training load, fitness/fatigue and recovery scoring — ported from the best open-source
// implementations we could find, then backtested on this user's WHOOP + Fitbit history.
//
// WHERE EACH PIECE COMES FROM (live star counts checked with `gh api repos/OWNER/REPO` on 2026-12-05):
//
//  * GoldenCheetah/GoldenCheetah — 2,275★, GPL-3.0. The reference desktop app for training analysis.
//    RE-IMPLEMENTED FROM ITS DOCUMENTED FORMULAS ONLY (GPL: no code copied): Banister TRIMP on average HR
//    (src/Metrics/TRIMPPoints.cpp header formula), the Performance Manager recurrence
//    CTL_t = CTL_{t-1}·e^(-1/42) + load_t·(1-e^(-1/42)) with ATL τ=7 and TSB shown the following day
//    (src/Metrics/PMCData.cpp), and the Banister impulse-response model g_t = g_{t-1}·e^(-1/τ1) + w_t,
//    perf = p0 + k1·g − k2·h with priors τ1=50, τ2=11 (src/Metrics/Banister.cpp).
//    Papers: Banister EW et al. 1975 (Aust J Sports Med 7:57); Banister 1991 in "Physiological testing of the
//    high-performance athlete" pp 403-424; Morton, Fitz-Clarke & Banister 1990 (J Appl Physiol 69:1171).
//
//  * satayutata/geniemax-core — 158★, MIT (Copyright (c) 2026 GenieMax Contributors), commit 4765501.
//    PORTED (translated from Swift): Physiology.banisterTRIMP, Scores.strain / calibrateTau,
//    Scores.performanceModel, Scores.recovery (100·Φ(0.55 zHRV − 0.20 zRHR − 0.10 zRR + 0.15 zSleep)),
//    RollingBaseline (EWMA mean/variance, ≥7-observation gate, α 0.25 for lnHRV, 0.0645 for the rest),
//    RecoveryEngine.process ordering (z against the baseline BEFORE folding tonight in), and the Plews
//    overreaching rule from HealthContext.swift. MIT notice: permission is granted to use, copy, modify …
//    provided the copyright notice is included — it is, above.
//
//  * OpenStrap/edge — 1,014★, AGPL-3.0, with its scoring library OpenStrap/analytics — 17★, AGPL-3.0
//    (commit 5e07e02). RE-IMPLEMENTED FROM THE DOCUMENTATION COMMENTS ONLY (AGPL: no code copied):
//    readiness = robust (median+MAD) z of ln-HRV, RHR, respiratory rate vs a trailing personal window
//    (≥14 nights), HRV+RHR merged into one autonomic input (weight 0.70), RR 0.20, skin temp 0.10 (gated off
//    by default here as upstream gates it), renormalised over present inputs; score =
//    100/(1+e^(−0.65·(z−ĉ)/σ̂)) once 14 prior composite z's exist, σ̂ = 1.4826·MAD floored at 0.3,
//    ĉ = median capped to ±0.5; 100/(1+e^(−z)) while calibrating. Strain = 21·ln(1+u·14)/ln 15 with
//    u = min(1, netTRIMP/400) and net = TRIMP − wakeMinutes·Q·y(Q), Q = 0.20 HRR.
//
//  * ropensci/Athlytics — 66★, MIT + file LICENSE (rOpenSci peer-reviewed R package), commit 121d92c.
//    PORTED (translated from R): calculate_acwr (rolling 7/28-day means, zoo::rollmean align="right")
//    and calculate_ewma_loads (α = 1 − e^(−ln2/half-life), half-lives 3.5/14 d, seeded with the first load).
//    Paper context: Lolli 2019 / Impellizzeri 2020 — ACWR is shown as a trend, never an injury alarm.
//
//  * Edwards S. The Heart Rate Monitor Book, 1993 (zone TRIMP: minutes in 50-60…90-100 %HRmax × 1…5).
//  * Lucia A et al. 2003, Med Sci Sports Exerc 35:1215 (TRIMP: minutes below VT1 ×1, VT1-VT2 ×2, above VT2 ×3).
//  * Plews DJ et al. 2012 Eur J Appl Physiol 112:3729; 2013 Sports Med 43:773 (7-day rolling lnRMSSD,
//    smallest worthwhile change = 0.5 SD); Kiviniemi 2007 (HRV-guided training).
//
// WHAT THIS DATA CANNOT SUPPORT: no beat-to-beat RR intervals or raw PPG/accelerometer exist, so HRV is the
// device's own nightly RMSSD (WHOOP: last slow-wave episode; Fitbit/Google: deep-sleep / whole-night), and
// TRIMP is built from per-workout zone minutes (uniform HR assumed inside each zone) unless a per-minute HR
// series is passed in. Lucia TRIMP needs lab ventilatory thresholds — VT1/VT2 are approximated as %HRmax.
//
// Contract: pure functions, no DOM, no dependencies; everything JSON-serialisable; empty input → ok:false.

// ----------------------------------------------------------------------------------------------- sources
export const SOURCES = [
  { repo: "GoldenCheetah/GoldenCheetah", url: "https://github.com/GoldenCheetah/GoldenCheetah", stars: 2275, license: "GPL-3.0 (re-implemented from documented formulas, no code copied)",
    paper: "Banister 1975/1991; Morton, Fitz-Clarke & Banister 1990 J Appl Physiol 69:1171", what: "Average-HR Banister TRIMP, Performance Manager (CTL 42 d / ATL 7 d / TSB next-day), Banister impulse-response model with τ1=50/τ2=11 priors" },
  { repo: "satayutata/geniemax-core", url: "https://github.com/satayutata/geniemax-core", stars: 158, license: "MIT (ported from Swift, commit 4765501)",
    paper: "Banister 1991 TRIMP; Plews 2012/2013", what: "Per-sample Banister TRIMP, 0-21 strain 21·(1−e^(−TRIMP/τ)) with τ calibration, EWMA personal baselines and recovery = 100·Φ(weighted z), Plews overreaching flag" },
  { repo: "OpenStrap/edge + OpenStrap/analytics", url: "https://github.com/OpenStrap/analytics", stars: 1014, license: "AGPL-3.0 (re-implemented from documentation comments, no code copied); stars are edge's, analytics has 17",
    paper: "Morton 1990 TRIMP; robust median/MAD baselines", what: "Robust-z readiness composite with autonomic merge and personal logistic calibration; log-curved 0-21 strain over net TRIMP above quiet waking" },
  { repo: "ropensci/Athlytics", url: "https://github.com/ropensci/Athlytics", stars: 66, license: "MIT + file LICENSE (ported from R, commit 121d92c)",
    paper: "Gabbett 2016; Williams 2017 (EWMA ACWR); Impellizzeri 2020 critique", what: "Acute:chronic workload ratio — rolling 7/28-day and EWMA half-life 3.5/14-day variants" },
  { repo: "(paper) Edwards 1993 / Lucia 2003", url: "https://doi.org/10.1249/01.MSS.0000074465.13621.37", stars: 0, license: "published formula",
    paper: "Edwards S. The Heart Rate Monitor Book 1993; Lucia A et al. Med Sci Sports Exerc 2003;35:1215", what: "Zone-weighted TRIMP variants" },
];

// --------------------------------------------------------------------------------------------- helpers
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (isNum(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);
const r3 = (x) => (isNum(x) ? Math.round(x * 1000) / 1000 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const sdPop = (a) => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
const sdSample = (a) => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
function median(a) { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
const DAY = 86400000;
const dayNum = (d) => Math.round(Date.parse(d + "T00:00:00Z") / DAY);
const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);

/** Standard normal CDF Φ via erf (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7). */
export function phi(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + (z >= 0 ? erf : -erf));
}

/** Pearson correlation of paired finite values. */
export function pearson(x, y) {
  const p = []; for (let i = 0; i < x.length; i++) if (isNum(x[i]) && isNum(y[i])) p.push([x[i], y[i]]);
  if (p.length < 3) return null;
  const mx = mean(p.map((q) => q[0])), my = mean(p.map((q) => q[1]));
  let sxy = 0, sxx = 0, syy = 0; for (const [a, b] of p) { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; syy += (b - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}
function ranks(a) { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length); for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; }
/** Spearman rank correlation (average ranks for ties). */
export function spearman(x, y) {
  const p = []; for (let i = 0; i < x.length; i++) if (isNum(x[i]) && isNum(y[i])) p.push([x[i], y[i]]);
  if (p.length < 3) return null;
  return pearson(ranks(p.map((q) => q[0])), ranks(p.map((q) => q[1])));
}
const mae = (x, y) => { const e = []; for (let i = 0; i < x.length; i++) if (isNum(x[i]) && isNum(y[i])) e.push(Math.abs(x[i] - y[i])); return e.length ? mean(e) : null; };
const rmse = (x, y) => { const e = []; for (let i = 0; i < x.length; i++) if (isNum(x[i]) && isNum(y[i])) e.push((x[i] - y[i]) ** 2); return e.length ? Math.sqrt(mean(e)) : null; };

// ============================================================================== preprocessing (CSV / bundle)

/** Minimal RFC-4180 CSV parser → array of objects keyed by the header row. */
export function parseCsv(text) {
  if (!text) return [];
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const num = (s) => { if (s === undefined || s === null || s === "") return null; const v = Number(s); return Number.isFinite(v) ? v : null; };

/**
 * WHOOP export workouts.csv → workouts. Zone % (time in 50-60…90-100 %HRmax) become minutes;
 * `d` is the workout's own local start date — the day key the Pulse bundle uses (verified on 454/454 workouts).
 * (Keying by "Cycle start time" was wrong: a cycle that starts after midnight files an evening workout a day early.)
 * @param {string} text
 * @returns {{d:string,start:string,min:number,avgHr:number|null,maxHr:number|null,strain:number|null,hrz:number[],src:"whoop",type:string}[]}
 */
export function whoopWorkoutsFromCsv(text) {
  return parseCsv(text).map((r) => {
    const min = num(r["Duration (min)"]) ?? 0;
    const pct = [1, 2, 3, 4, 5].map((k) => num(r[`HR Zone ${k} %`]));
    return {
      d: (r["Workout start time"] || r["Cycle start time"] || "").slice(0, 10), start: r["Workout start time"], min, type: r["Activity name"],
      avgHr: num(r["Average HR (bpm)"]), maxHr: num(r["Max HR (bpm)"]), strain: num(r["Activity Strain"]),
      hrz: pct.some((p) => p !== null) ? pct.map((p) => ((p ?? 0) * min) / 100) : null, src: "whoop",
    };
  }).filter((w) => w.d);
}

/** Day key of a WHOOP cycle row: the wake date (what the Pulse bundle uses; 399/399 nights match, no duplicates),
 *  else the date 12 h after the cycle start (a 23:30 start belongs to the next morning). The raw cycle-start date
 *  collides on ~9% of dates (two cycles starting the same calendar day). */
function whoopCycleDay(r) {
  const wake = (r["Wake onset"] || "").slice(0, 10);
  if (wake) return wake;
  const s = r["Cycle start time"] || "";
  if (s.length < 16) return s.slice(0, 10);
  const t = Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16)) + 12 * 3600000;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : s.slice(0, 10);
}

/**
 * WHOOP physiological_cycles.csv → nights (recovery inputs + WHOOP's own recovery/strain for comparison),
 * keyed by wake date like the Pulse bundle.
 * @param {string} text
 */
export function whoopNightsFromCsv(text) {
  return parseCsv(text).map((r) => ({
    d: whoopCycleDay(r), src: "whoop",
    rec: num(r["Recovery score %"]), hrv: num(r["Heart rate variability (ms)"]), rhr: num(r["Resting heart rate (bpm)"]),
    resp: num(r["Respiratory rate (rpm)"]), temp: num(r["Skin temp (celsius)"]), sleepPerf: num(r["Sleep performance %"]),
    asleep: num(r["Asleep duration (min)"]), need: num(r["Sleep need (min)"]), strain: num(r["Day Strain"]),
  })).filter((n) => n.d).sort((a, b) => (a.d < b.d ? -1 : 1))
    // one row per day: an empty no-sleep cycle (no wake onset, no recovery) can share a key with the real night
    .filter((n, i, a) => { const o = a[i - 1]?.d === n.d ? a[i - 1] : a[i + 1]?.d === n.d ? a[i + 1] : null; if (!o) return true; const score = (x) => (isNum(x.rec) ? 2 : 0) + (isNum(x.hrv) ? 1 : 0); return score(n) > score(o) || (score(n) === score(o) && a[i - 1] !== o); });
}

/**
 * Pulse bundle → workouts from WHOOP (w.workouts) and Fitbit/Google Health (f.workouts).
 * WHOOP hrz = minutes in [50-60,60-70,70-80,80-90,90-100] %HRmax; Fitbit hrz = [light, moderate, vigorous, peak].
 * When a day has both, WHOOP is kept (it is the device that produced the strain we calibrate against).
 * @param {{days:any[]}} bundle
 */
export function workoutsFromBundle(bundle) {
  const out = [];
  for (const day of bundle?.days || []) {
    const ww = day.w?.workouts || [], fw = day.f?.workouts || [];
    const use = ww.length ? ww : fw;
    for (const w of use) {
      if (!isNum(w.min)) continue;
      out.push({ d: day.d, start: w.start, min: w.min, avgHr: w.avgHr ?? null, maxHr: w.maxHr ?? null, strain: w.strain ?? null,
        hrz: Array.isArray(w.hrz) ? w.hrz : null, src: w.src || (ww.length ? "whoop" : "fitbit"), type: w.type, kind: w.kind });
    }
  }
  return out;
}

/**
 * Pulse bundle → one record per night with the recovery inputs of whichever wearable was worn.
 * WHOOP nights carry WHOOP's own recovery (`rec`) and day strain for comparison; Fitbit nights don't.
 * @param {{days:any[]}} bundle
 */
export function nightsFromBundle(bundle) {
  const out = [];
  for (const day of bundle?.days || []) {
    const w = day.w, f = day.f;
    if (w && (isNum(w.hrv) || isNum(w.rhr) || isNum(w.strain))) {
      out.push({ d: day.d, src: "whoop", rec: w.rec ?? null, hrv: w.hrv ?? null, rhr: w.rhr ?? null, resp: w.resp ?? null,
        temp: w.skin ?? null, sleepPerf: w.sleepPerf ?? null, asleep: w.asleep ?? null, need: w.need ?? null, strain: w.strain ?? null });
    } else if (f && (isNum(f.hrv) || isNum(f.rhr))) {
      out.push({ d: day.d, src: "fitbit", rec: null, hrv: f.hrv ?? null, rhr: f.rhrNight ?? f.rhr ?? null, resp: f.resp ?? null,
        temp: isNum(f.temp) && isNum(f.tempBase) ? f.temp - f.tempBase : f.temp ?? null, sleepPerf: null, asleep: f.asleep ?? null, need: null, strain: null });
    }
  }
  return out;
}

/**
 * Apple-Health-style heart_rate.csv (start,end,value,unit,source) → per-minute mean HR, optionally one source.
 * Use for per-minute Banister TRIMP / OpenStrap day strain. Pure string parsing, no Date per row.
 * @param {string} text
 * @param {{source?:string}} [opts]
 * @returns {{t:number,hr:number}[]} t = epoch seconds of the minute start (UTC)
 */
export function minuteHrFromCsv(text, { source } = {}) {
  const acc = new Map();
  let i = text.indexOf("\n") + 1;
  while (i > 0 && i < text.length) {
    let j = text.indexOf("\n", i); if (j < 0) j = text.length;
    const line = text.slice(i, j); i = j + 1;
    const c1 = line.indexOf(","), c2 = line.indexOf(",", c1 + 1), c3 = line.indexOf(",", c2 + 1), c4 = line.indexOf(",", c3 + 1);
    if (c4 < 0) continue;
    if (source && line.slice(c4 + 1).trim() !== source) continue;
    const s = line.slice(0, c1); // "YYYY-MM-DD HH:MM:SS +HHMM"
    const hr = +line.slice(c2 + 1, c3); if (!(hr > 25 && hr < 240)) continue;
    const off = s.length >= 25 ? (s[20] === "-" ? -1 : 1) * ((+s.slice(21, 23)) * 60 + (+s.slice(23, 25))) : 0;
    const t = Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16)) / 1000 - off * 60;
    const a = acc.get(t); if (a) { a[0] += hr; a[1]++; } else acc.set(t, [hr, 1]);
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([t, [s, n]]) => ({ t, hr: s / n }));
}

/** Age in years at ISO date `d`. */
export function ageAt(birthDate, d) { if (!birthDate || !d) return null; return (Date.parse(d) - Date.parse(birthDate)) / (365.2425 * DAY); }
/** Tanaka, Monahan & Seals 2001 (JACC 37:153): HRmax = 208 − 0.7·age. */
export const tanakaHrMax = (age) => 208 - 0.7 * age;

/**
 * Personal HRmax: the second-highest recorded workout max HR (robust to one artefact), never below Tanaka.
 * @param {{maxHr:number|null}[]} workouts @param {number|null} age
 */
export function estimateHrMax(workouts, age) {
  const m = workouts.map((w) => w.maxHr).filter((x) => isNum(x) && x > 100 && x < 230).sort((a, b) => b - a);
  const t = isNum(age) ? tanakaHrMax(age) : null;
  if (m.length >= 2) return { hrMax: Math.max(m[1], t ?? 0), source: m[1] >= (t ?? 0) ? "2nd-highest recorded workout max HR" : "Tanaka 208−0.7·age" };
  return t ? { hrMax: t, source: "Tanaka 208−0.7·age" } : { hrMax: 190, source: "default 190" };
}

// ================================================================================================== TRIMP

/** Banister weighting y(x) = c·e^(b·x); men c=0.64 b=1.92, women c=0.86 b=1.67 (Banister 1991; Morton 1990). */
export function banisterCoef(sex) { return sex === "F" ? { c: 0.86, b: 1.67 } : { c: 0.64, b: 1.92 }; }

/**
 * GoldenCheetah "TRIMP Points" (average-HR form of Banister 1991):
 * minutes · x · c·e^(b·x), x = (avgHR − rest)/(max − rest); 0 when avgHR < rest.
 * Note: GoldenCheetah keeps c = 0.64 for women and only switches b to 1.67; here women use the published
 * Morton 1990 / geniemax pair c = 0.86, b = 1.67 (identical to GoldenCheetah for men).
 */
export function banisterTrimpAvg(minutes, avgHr, rest, max, sex = "M") {
  if (!isNum(minutes) || !isNum(avgHr) || !(max > rest) || minutes <= 0 || avgHr < rest) return 0;
  const x = (avgHr - rest) / (max - rest), { c, b } = banisterCoef(sex);
  return minutes * x * c * Math.exp(b * x);
}

/**
 * Per-sample Banister TRIMP (geniemax-core WorkoutAccumulator.feed): Σ Δt·x·c·e^(b·x),
 * Δt = min(max(t_i − t_{i−1}, 0), maxGapSec) in minutes, x = clamp((HR−rest)/(max−rest), 0, 1),
 * HR outside 40..220 ignored.
 * @param {{t:number,hr:number}[]} samples t in seconds
 */
export function banisterTrimpSeries(samples, rest, max, sex = "M", maxGapSec = 90) {
  const { c, b } = banisterCoef(sex); let trimp = 0, last = null;
  for (const s of samples) {
    if (!(s.hr >= 40 && s.hr <= 220)) continue;
    if (last !== null) {
      const dt = Math.min(Math.max(s.t - last, 0), maxGapSec) / 60;
      const x = clamp((s.hr - rest) / (max - rest), 0, 1);
      trimp += Math.max(0, dt) * x * c * Math.exp(b * x);
    }
    last = s.t;
  }
  return trimp;
}

/** Mean of x·c·e^(b·x) over x∈[x1,x2] (HR assumed uniform inside a zone). Closed form ∫x·e^(bx) = e^(bx)(x/b − 1/b²). */
export function banisterZoneWeight(x1, x2, sex = "M") {
  const { c, b } = banisterCoef(sex); x1 = clamp(x1, 0, 1); x2 = clamp(x2, 0, 1);
  if (x2 - x1 < 1e-9) return x1 * c * Math.exp(b * x1);
  const F = (x) => Math.exp(b * x) * (x / b - 1 / (b * b));
  return (c * (F(x2) - F(x1))) / (x2 - x1);
}

/** Zone definitions as fractions of HRmax. WHOOP: documented 50-100 %HRmax in 10 % steps. Fitbit/Google Health
 *  [light, moderate, vigorous, peak]: Google publishes no bands for this API; 30/50/65/85/100 %HRmax was fitted
 *  to this user's raw Google Health HR (see tools/validate/training.mjs). */
export const ZONES = {
  whoop: { label: "WHOOP %HRmax", bounds: [0.5, 0.6, 0.7, 0.8, 0.9, 1.0] },
  fitbit: { label: "Fitbit/Google Health (fitted %HRmax)", bounds: [0.3, 0.5, 0.65, 0.85, 1.0] },
};

/**
 * Zone bands in bpm for a workout. `zoneHrMax` ({whoop, fitbit}) is the HRmax each device draws its zones with
 * (defaults to the personal hrMax; this user's raw HR says WHOOP ≈ 212, Fitbit ≈ 205). Adds a leading "below zones" band [rest, first bound] that holds
 * duration − Σzone minutes (WHOOP and Fitbit omit that time).
 * @returns {{lo:number,hi:number,min:number}[]}
 */
export function zoneBands(w, hrMax, rest, zoneHrMax) {
  if (!Array.isArray(w.hrz)) return null;
  const dev = w.src === "fitbit" ? "fitbit" : "whoop", def = ZONES[dev].bounds;
  const zm = (zoneHrMax && zoneHrMax[dev]) || hrMax; // the HRmax the DEVICE uses to draw its zones
  const bands = w.hrz.map((m, k) => ({ lo: def[k] * zm, hi: def[k + 1] * zm, min: Math.max(0, m || 0) }));
  const below = Math.max(0, (w.min || 0) - bands.reduce((s, z) => s + z.min, 0));
  if (below > 0) bands.unshift({ lo: Math.min(rest, def[0] * zm), hi: def[0] * zm, min: below });
  return bands;
}

/** Banister TRIMP from zone minutes (uniform HR within each band, exact integral). */
export function banisterTrimpZones(bands, rest, max, sex = "M") {
  if (!bands || !(max > rest)) return null;
  let t = 0; for (const z of bands) if (z.min > 0) t += z.min * banisterZoneWeight((z.lo - rest) / (max - rest), (z.hi - rest) / (max - rest), sex);
  return t;
}

/** Minutes of a band [lo,hi] that overlap [a,b] assuming uniform HR inside the band. */
function overlapMin(z, a, b) { if (z.hi <= z.lo) return z.lo >= a && z.lo < b ? z.min : 0; const o = Math.max(0, Math.min(z.hi, b) - Math.max(z.lo, a)); return (z.min * o) / (z.hi - z.lo); }

/** Edwards 1993 TRIMP: minutes in 50-60/60-70/70-80/80-90/90-100 %HRmax × 1/2/3/4/5. */
export function edwardsTrimp(bands, hrMax) {
  if (!bands) return null; let t = 0;
  for (const z of bands) for (let k = 0; k < 5; k++) t += (k + 1) * overlapMin(z, (0.5 + 0.1 * k) * hrMax, k === 4 ? Infinity : (0.6 + 0.1 * k) * hrMax);
  return t;
}

/** Lucia 2003 TRIMP: minutes < VT1 ×1, VT1–VT2 ×2, > VT2 ×3. Without lab thresholds VT1≈0.75·HRmax, VT2≈0.87·HRmax. */
export function luciaTrimp(bands, hrMax, { vt1 = 0.75 * hrMax, vt2 = 0.87 * hrMax } = {}) {
  if (!bands) return null; let t = 0;
  for (const z of bands) t += overlapMin(z, -Infinity, vt1) + 2 * overlapMin(z, vt1, vt2) + 3 * overlapMin(z, vt2, Infinity);
  return t;
}

/**
 * All TRIMP variants for one workout. Falls back to the GoldenCheetah average-HR form when zones are missing.
 * @returns {{banister:number|null,edwards:number|null,lucia:number|null,method:string}}
 */
export function workoutTrimp(w, { hrMax, rest, sex = "M", zoneHrMax }) {
  const bands = zoneBands(w, hrMax, rest, zoneHrMax);
  if (bands) return { banister: banisterTrimpZones(bands, rest, hrMax, sex), edwards: edwardsTrimp(bands, hrMax), lucia: luciaTrimp(bands, hrMax), method: "zones" };
  if (isNum(w.avgHr)) return { banister: banisterTrimpAvg(w.min, w.avgHr, rest, hrMax, sex), edwards: null, lucia: null, method: "avgHR" };
  return { banister: null, edwards: null, lucia: null, method: "none" };
}

// ========================================================================================= 0-21 strain maps

/** geniemax-core Scores.strain: 21·(1 − e^(−TRIMP/τ)), default τ = 100. */
export const strainGenie = (trimp, tau = 100) => 21 * (1 - Math.exp(-Math.max(0, trimp) / tau));
/** geniemax-core Scores.calibrateTau: τ that maps one (TRIMP, WHOOP strain) anchor exactly. */
export const calibrateTau = (whoopStrain, trimp) => -trimp / Math.log(1 - whoopStrain / 21);

/** OpenStrap (re-implemented): 21·ln(1 + u·(C−1))/ln C, u = min(1, net/maxNet), C = 15, maxNet = 400. */
export function strainOpenStrap(netTrimp, { maxNet = 400, curvature = 15 } = {}) {
  if (!isNum(netTrimp) || netTrimp <= 0) return 0;
  const u = Math.min(1, netTrimp / maxNet);
  return (21 * Math.log(1 + u * (curvature - 1))) / Math.log(curvature);
}
/** OpenStrap quiet-waking baseline TRIMP = wakeMinutes · Q · y(Q), Q = 0.20 HRR (subtracted from a whole day's TRIMP). */
export function openStrapBaselineTrimp(wakeMinutes, quietHrr = 0.2, sex = "M") { const { c, b } = banisterCoef(sex); return wakeMinutes * quietHrr * c * Math.exp(b * quietHrr); }
/** OpenStrap day strain from a whole day's TRIMP ("lump" form). */
export const openStrapDayStrain = (dayTrimp, wakeMinutes, quietHrr = 0.2, sex = "M", opts) => strainOpenStrap(dayTrimp - openStrapBaselineTrimp(wakeMinutes, quietHrr, sex), opts);

/** 1-D golden-section minimiser on [a,b]. */
function golden(f, a, b, iters = 50) {
  const g = (Math.sqrt(5) - 1) / 2; let c = b - g * (b - a), d = a + g * (b - a), fc = f(c), fd = f(d);
  for (let i = 0; i < iters; i++) { if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); } }
  return (a + b) / 2;
}

/**
 * Least-squares calibration of a 0-21 strain map to WHOOP's own strain (generalises geniemax calibrateTau
 * from one anchor to many). model(trimp, p) with one parameter searched on [lo,hi] in log space.
 */
export function fitStrainParam(pairs, model, lo, hi) {
  const ok = pairs.filter((p) => isNum(p.trimp) && isNum(p.strain));
  if (ok.length < 5) return null;
  const sse = (lp) => ok.reduce((s, p) => s + (model(p.trimp, Math.exp(lp)) - p.strain) ** 2, 0);
  return Math.exp(golden(sse, Math.log(lo), Math.log(hi)));
}

/** Day strain with an everyday-living offset: 21·(1−e^(−(T+b)/τ)); golden search over b ∈ [0,400] with τ re-fitted inside. */
export function fitDayStrain(pairs) {
  const ok = pairs.filter((p) => isNum(p.trimp) && isNum(p.strain));
  if (ok.length < 10) return null;
  const tauFor = (b) => fitStrainParam(ok.map((p) => ({ trimp: p.trimp + b, strain: p.strain })), strainGenie, 10, 3000);
  const sse = (b) => { const tau = tauFor(b); return ok.reduce((s, p) => s + (strainGenie(p.trimp + b, tau) - p.strain) ** 2, 0); };
  const b = golden(sse, 0, 400, 40);
  return { offset: Math.round(b), tau: tauFor(b) };
}

// ========================================================================= Performance Manager (CTL/ATL/TSB)

/**
 * Performance Manager Chart, GoldenCheetah/geniemax recurrence: k = e^(−1/τ),
 * CTL_t = CTL_{t−1}·k_c + L_t·(1−k_c), ATL likewise with τ = 7, seeded at 0.
 * tsb = CTL − ATL of the same day (geniemax); tsbNext = yesterday's CTL − ATL (GoldenCheetah default display).
 * ramp = CTL_t − CTL_{t−7}.
 * @param {number[]} loads daily loads, rest days = 0
 */
export function pmc(loads, { ctlDays = 42, atlDays = 7 } = {}) {
  const kc = Math.exp(-1 / ctlDays), ka = Math.exp(-1 / atlDays);
  const ctl = [], atl = [], tsb = [], tsbNext = [], ramp = [];
  let c = 0, a = 0;
  loads.forEach((L, i) => {
    const l = isNum(L) ? L : 0;
    tsbNext.push(i ? ctl[i - 1] - atl[i - 1] : 0);
    c = c * kc + l * (1 - kc); a = a * ka + l * (1 - ka);
    ctl.push(c); atl.push(a); tsb.push(c - a); ramp.push(i >= 7 ? c - ctl[i - 7] : null);
  });
  return { ctl, atl, tsb, tsbNext, ramp };
}

/** TrainingPeaks / intervals.icu form: CTL_t = CTL_{t−1} + (L_t − CTL_{t−1})/τ (≈ same curve, 1/τ instead of 1−e^(−1/τ)). */
export function pmcTrainingPeaks(loads, { ctlDays = 42, atlDays = 7 } = {}) {
  let c = 0, a = 0; const ctl = [], atl = [];
  for (const L of loads) { const l = isNum(L) ? L : 0; c += (l - c) / ctlDays; a += (l - a) / atlDays; ctl.push(c); atl.push(a); }
  return { ctl, atl, tsb: ctl.map((x, i) => x - atl[i]) };
}

/** Right-aligned rolling mean with NA fill (zoo::rollmean(k, fill=NA, align="right")). */
export function rollmeanRight(x, k) { const out = new Array(x.length).fill(null); let s = 0; for (let i = 0; i < x.length; i++) { s += x[i]; if (i >= k) s -= x[i - k]; if (i >= k - 1) out[i] = s / k; } return out; }

/** Athlytics calculate_acwr: rolling acute/chronic means (7/28 d), acwr = acute/chronic when chronic > 0.01, smoothed 7 d. */
export function acwrRolling(loads, { acute = 7, chronic = 28, smooth = 7 } = {}) {
  const L = loads.map((x) => (isNum(x) ? x : 0));
  const a = rollmeanRight(L, acute), c = rollmeanRight(L, chronic);
  const acwr = a.map((x, i) => (x !== null && c[i] !== null && c[i] > 0.01 ? x / c[i] : null));
  return { acute: a, chronic: c, acwr, acwrSmooth: rollmeanNA(acwr, smooth) };
}
function rollmeanNA(x, k) { const out = new Array(x.length).fill(null); for (let i = k - 1; i < x.length; i++) { let s = 0, ok = true; for (let j = i - k + 1; j <= i; j++) { if (x[j] === null) { ok = false; break; } s += x[j]; } if (ok) out[i] = s / k; } return out; }

/** Athlytics calculate_ewma_loads: α = 1 − e^(−ln2/half-life); seeded with the first non-missing load. */
export function acwrEwma(loads, { halfLifeAcute = 3.5, halfLifeChronic = 14, smooth = 7 } = {}) {
  const aa = 1 - Math.exp(-Math.LN2 / halfLifeAcute), ac = 1 - Math.exp(-Math.LN2 / halfLifeChronic);
  const acute = [], chronic = []; let la = null, lc = null;
  for (const L of loads) {
    if (!isNum(L)) { acute.push(null); chronic.push(null); continue; }
    if (la === null || lc === null) { la = L; lc = L; } else { la = aa * L + (1 - aa) * la; lc = ac * L + (1 - ac) * lc; }
    acute.push(la); chronic.push(lc);
  }
  const acwr = acute.map((x, i) => (x !== null && chronic[i] !== null && chronic[i] > 0.01 ? x / chronic[i] : null));
  return { acute, chronic, acwr, acwrSmooth: rollmeanNA(acwr, smooth) };
}

// ================================================================ Banister impulse-response model (fitted)

/**
 * Fitness/fatigue impulses (GoldenCheetah Banister.cpp form): g_t = g_{t−1}·e^(−1/τ1) + w_t, h likewise with τ2.
 * With lag = 1 the performance of morning t sees loads up to day t−1 (a WHOOP recovery precedes that day's strain).
 */
export function banisterImpulses(loads, tau1, tau2, lag = 1) {
  const n = loads.length, g = new Float64Array(n), h = new Float64Array(n), e1 = Math.exp(-1 / tau1), e2 = Math.exp(-1 / tau2);
  let G = 0, H = 0; const gl = [], hl = [];
  for (let i = 0; i < n; i++) { const w = isNum(loads[i]) ? loads[i] : 0; G = G * e1 + w; H = H * e2 + w; g[i] = G; h[i] = H; }
  for (let i = 0; i < n; i++) { gl.push(i - lag >= 0 ? g[i - lag] : 0); hl.push(i - lag >= 0 ? h[i - lag] : 0); }
  return { g: gl, h: hl };
}
/** Model prediction p0 + k1·g − k2·h. */
export function banisterPredict(loads, { p0, k1, k2, tau1, tau2 }, lag = 1) { const { g, h } = banisterImpulses(loads, tau1, tau2, lag); return g.map((x, i) => p0 + k1 * x - k2 * h[i]); }

/** Solve the normal equations G·β = c (small k, Gaussian elimination with pivoting); null if singular. */
function solveNormal(G, c) {
  const k = c.length, A = G.map((row, i) => [...row, c[i]]);
  for (let col = 0; col < k; col++) {
    let p = col; for (let r = col + 1; r < k; r++) if (Math.abs(A[r][col]) > Math.abs(A[p][col])) p = r;
    [A[col], A[p]] = [A[p], A[col]]; if (Math.abs(A[col][col]) < 1e-12) return null;
    for (let r = 0; r < k; r++) if (r !== col) { const f = A[r][col] / A[col][col]; for (let j = col; j <= k; j++) A[r][j] -= f * A[col][j]; }
  }
  return A.map((row, i) => row[k] / A[i][i]);
}

/**
 * Fit the Banister model to a performance proxy. For each (τ1, τ2) on a grid (τ1 > τ2) p0, k1, k2 are solved by
 * least squares with k1, k2 ≥ 0 (a gain is dropped when OLS makes it negative), then the best grid cell is
 * refined on a finer local grid. GoldenCheetah fits only k1, k2, p0 with τ fixed at 50/11; this searches τ too.
 * @param {number[]} loads daily load (0 on rest days)
 * @param {(number|null)[]} perf performance proxy aligned to loads (null = no measurement)
 * @param {{idx?:number[], lag?:number, tau1Range?:number[], tau2Range?:number[]}} [opts] idx: indices used for fitting
 */
export function fitBanister(loads, perf, { idx, lag = 1, tau1Range = [2, 80], tau2Range = [1, 20] } = {}) {
  const use = (idx || perf.map((_, i) => i)).filter((i) => isNum(perf[i]));
  if (use.length < 20) return null;
  const evalCell = (t1, t2) => {
    const { g, h } = banisterImpulses(loads, t1, t2, lag);
    // sufficient statistics of the design [1, g, −h] and y
    let n = 0, sg = 0, sh = 0, sgg = 0, shh = 0, sgh = 0, sy = 0, sgy = 0, shy = 0, syy = 0;
    for (const i of use) { const a = g[i], b = -h[i], y = perf[i]; n++; sg += a; sh += b; sgg += a * a; shh += b * b; sgh += a * b; sy += y; sgy += a * y; shy += b * y; syy += y * y; }
    const full = { G: [[n, sg, sh], [sg, sgg, sgh], [sh, sgh, shh]], c: [sy, sgy, shy] };
    let best = null;
    for (const keep of [[0, 1, 2], [0, 1], [0, 2], [0]]) {
      const G = keep.map((r) => keep.map((q) => full.G[r][q])), c = keep.map((r) => full.c[r]);
      const beta = solveNormal(G, c); if (!beta) continue;
      const k1 = keep.includes(1) ? beta[keep.indexOf(1)] : 0, k2 = keep.includes(2) ? beta[keep.indexOf(2)] : 0;
      if (k1 < 0 || k2 < 0) continue;
      let bc = 0, bGb = 0; for (let r = 0; r < keep.length; r++) { bc += beta[r] * c[r]; for (let q = 0; q < keep.length; q++) bGb += beta[r] * G[r][q] * beta[q]; }
      const sse = Math.max(0, syy - 2 * bc + bGb);
      if (!best || sse < best.sse) best = { p0: beta[0], k1, k2, tau1: t1, tau2: t2, sse };
    }
    return best;
  };
  let best = null;
  for (let t1 = tau1Range[0]; t1 <= tau1Range[1]; t1 += t1 < 20 ? 1 : 5)
    for (let t2 = tau2Range[0]; t2 <= Math.min(tau2Range[1], t1 - 0.5); t2 += t2 < 3 ? 0.5 : 1) { const c = evalCell(t1, t2); if (c && (!best || c.sse < best.sse)) best = c; }
  if (!best) return null;
  const c0 = { ...best };
  for (let d1 = -2; d1 <= 2; d1 += 0.25) for (let d2 = -0.75; d2 <= 0.75; d2 += 0.25) {
    const t1 = c0.tau1 + d1, t2 = c0.tau2 + d2; if (t2 < 0.5 || t1 <= t2) continue;
    const c = evalCell(t1, t2); if (c && c.sse < best.sse) best = c;
  }
  return { ...best, n: use.length, rmse: Math.sqrt(best.sse / use.length) };
}

/**
 * Chronological out-of-sample test: fit on the first `trainFrac` of measured days, predict the rest, and
 * compare against naive forecasts — the training mean (what a model with no load information predicts),
 * persistence (yesterday's value) and a trailing 7-day mean.
 */
export function evaluateBanister(loads, perf, { trainFrac = 0.7, lag = 1 } = {}) {
  const measured = perf.map((v, i) => (isNum(v) ? i : -1)).filter((i) => i >= 0);
  if (measured.length < 40) return null;
  const cut = measured[Math.floor(measured.length * trainFrac)];
  const train = measured.filter((i) => i < cut), test = measured.filter((i) => i >= cut);
  const fit = fitBanister(loads, perf, { idx: train, lag });
  if (!fit) return null;
  const pred = banisterPredict(loads, fit, lag);
  const m = mean(train.map((i) => perf[i]));
  const obs = test.map((i) => perf[i]);
  const persist = test.map((i) => (isNum(perf[i - 1]) ? perf[i - 1] : m));
  const roll7 = test.map((i) => { const w = []; for (let j = i - 7; j < i; j++) if (j >= 0 && isNum(perf[j])) w.push(perf[j]); return w.length ? mean(w) : m; });
  const res = {
    params: { p0: r3(fit.p0), k1: r3(fit.k1 * 1000) / 1000, k2: r3(fit.k2 * 1000) / 1000, tau1: r1(fit.tau1), tau2: r1(fit.tau2) },
    nTrain: train.length, nTest: test.length, trainRmse: r3(fit.rmse),
    testRmse: r3(rmse(test.map((i) => pred[i]), obs)), naiveMeanRmse: r3(rmse(test.map(() => m), obs)),
    persistenceRmse: r3(rmse(persist, obs)), rolling7Rmse: r3(rmse(roll7, obs)),
    testR: r3(pearson(test.map((i) => pred[i]), obs)),
  };
  // "beats" requires a ≥2 % lower out-of-sample RMSE, so a rounding-level edge is not reported as skill
  res.skillVsMean = r3(1 - res.testRmse / res.naiveMeanRmse);
  res.beatsNaiveMean = res.testRmse < 0.98 * res.naiveMeanRmse;
  res.beatsAllNaive = res.testRmse < 0.98 * Math.min(res.naiveMeanRmse, res.persistenceRmse, res.rolling7Rmse);
  return res;
}

// ================================================================================== recovery / readiness

/** geniemax-core RollingBaseline: EWMA mean + EWMA variance (West), z only after ≥7 observations and sd > 0. */
export class RollingBaseline {
  constructor(alpha = 0.25) { this.alpha = alpha; this.n = 0; this.mean = 0; this.variance = 0; }
  get sd() { return Math.sqrt(this.variance); }
  get ready() { return this.n >= 7; }
  update(x) { this.n += 1; if (this.n === 1) { this.mean = x; this.variance = 0; return; } const d = x - this.mean; this.mean += this.alpha * d; this.variance = (1 - this.alpha) * (this.variance + this.alpha * d * d); }
  z(x) { return this.ready && this.sd > 0 ? (x - this.mean) / this.sd : null; }
}

/** geniemax-core Scores.recovery: 100·Φ(w0·zHRV − w1·zRHR − w2·zRR + w3·zSleep), default weights [0.55, 0.20, 0.10, 0.15]. */
export const recoveryGenie = (zHRV, zRHR, zRR, zSleep, w = [0.55, 0.2, 0.1, 0.15]) => 100 * phi(w[0] * zHRV - w[1] * zRHR - w[2] * zRR + w[3] * zSleep);

/** Sleep score input for geniemax: WHOOP sleep performance, else asleep/need (need defaults to 480 min). */
const sleepScoreOf = (n) => (isNum(n.sleepPerf) ? n.sleepPerf : isNum(n.asleep) ? Math.min(100, (100 * n.asleep) / (isNum(n.need) && n.need > 0 ? n.need : 480)) : null);

/**
 * geniemax-core RecoveryEngine.process over a night sequence. z's are taken against the baselines BEFORE tonight
 * is folded in; baselines restart when the device changes (WHOOP and Fitbit HRV are not on the same scale).
 * @param {{d:string,src:string,hrv:number|null,rhr:number|null,resp:number|null}[]} nights sorted by date
 * @returns {(number|null)[]}
 */
export function recoverySeriesGenie(nights) {
  let st = null, src = null; const out = [];
  for (const n of nights) {
    if (n.src !== src) { src = n.src; st = { hrv: new RollingBaseline(0.25), rhr: new RollingBaseline(0.0645), resp: new RollingBaseline(0.0645), sleep: new RollingBaseline(0.0645) }; }
    if (!isNum(n.hrv) || !isNum(n.rhr)) { out.push(null); continue; }
    const ln = Math.log(Math.max(n.hrv, 1)), ss = sleepScoreOf(n);
    const zH = st.hrv.z(ln), zR = st.rhr.z(n.rhr), zRR = isNum(n.resp) ? st.resp.z(n.resp) : null, zS = isNum(ss) ? st.sleep.z(ss) : null;
    st.hrv.update(ln); st.rhr.update(n.rhr); if (isNum(n.resp)) st.resp.update(n.resp); if (isNum(ss)) st.sleep.update(ss);
    out.push(zH === null || zR === null ? null : recoveryGenie(zH, zR, zRR ?? 0, zS ?? 0));
  }
  return out;
}

/** Robust z: (x − median)/(1.4826·MAD); null when MAD = 0 or < 2 values. */
export function robustZ(x, sample) {
  if (sample.length < 2) return null; const m = median(sample), mad = median(sample.map((v) => Math.abs(v - m)));
  return mad > 0 ? (x - m) / (1.4826 * mad) : null;
}
function belowQuantum(base, q) { let on = 0; for (const v of base) if (Math.abs(v / q - Math.round(v / q)) <= 1e-9) on++; if (on * 2 < base.length) return false; const s = sdSample(base); return !isNum(s) || s < q; }

/**
 * OpenStrap composite of sign-oriented z's ({hrv, rhr, resp, temp}, + = good): HRV and RHR form one autonomic input
 * (mean of their z's, weight 0.40+0.30), RR 0.20, temp 0.10; renormalised over the weight present.
 * Returns null unless ≥2 inputs and ≥0.5 weight are present (upstream's minimum-inputs rule).
 */
export function readinessCompositeOpenStrap(oz) {
  const W = { hrv: 0.4, rhr: 0.3, resp: 0.2, temp: 0.1 };
  const auto = ["hrv", "rhr"].filter((k) => isNum(oz[k])), others = ["resp", "temp"].filter((k) => isNum(oz[k]));
  const wsum = (auto.length ? W.hrv + W.rhr : 0) + others.reduce((s, k) => s + W[k], 0);
  if (auto.length + others.length < 2 || wsum < 0.5) return null;
  const z = ((auto.length ? ((W.hrv + W.rhr) * auto.reduce((s, k) => s + oz[k], 0)) / auto.length : 0) + others.reduce((s, k) => s + W[k] * oz[k], 0)) / wsum;
  return { z, weightSum: wsum };
}

/** OpenStrap calibrated score: with ≥14 prior composite z's, 100/(1+e^(−0.65·(z−ĉ)/σ̂)), σ̂ = max(0.3, 1.4826·MAD),
 *  ĉ = median clamped to ±0.5; otherwise the uncalibrated 100/(1+e^(−z)). */
export function readinessScoreOpenStrap(z, zHistory = []) {
  if (zHistory.length >= 14) {
    const c = median(zHistory), sig = Math.max(0.3, 1.4826 * median(zHistory.map((v) => Math.abs(v - c))));
    return { score: 100 / (1 + Math.exp((-0.65 * (z - clamp(c, -0.5, 0.5))) / sig)), calibrated: true, sigma: sig, centre: clamp(c, -0.5, 0.5) };
  }
  return { score: 100 / (1 + Math.exp(-z)), calibrated: false, sigma: null, centre: null };
}

/**
 * OpenStrap-style readiness (re-implemented from documentation). Inputs per night: ln-HRV (+), RHR (−, whole-bpm
 * quantum guard), RR (−), optional skin temp (−). Each robust-z'd against the trailing `window` nights of the same
 * device (≥14 needed), then combined (readinessCompositeOpenStrap) and calibrated (readinessScoreOpenStrap) against
 * the trailing `window` composite z's.
 * @returns {{score:number|null,z:number|null,calibrated:boolean}[]}
 */
export function readinessSeriesOpenStrap(nights, { window = 28, minBaseline = 14, useTemp = false } = {}) {
  const out = []; let hist = { hrv: [], rhr: [], resp: [], temp: [], z: [] }, src = null;
  const SIGN = { hrv: 1, rhr: -1, resp: -1, temp: -1 };
  for (const n of nights) {
    if (n.src !== src) { src = n.src; hist = { hrv: [], rhr: [], resp: [], temp: [], z: [] }; }
    const val = { hrv: isNum(n.hrv) && n.hrv > 0 ? Math.log(n.hrv) : null, rhr: n.rhr, resp: n.resp, temp: useTemp ? n.temp : null };
    const oz = {};
    for (const k of ["hrv", "rhr", "resp", "temp"]) {
      const v = val[k], base = hist[k].slice(-window);
      if (!isNum(v) || base.length < minBaseline) continue;
      if (k === "rhr" && belowQuantum(base, 1)) continue;
      let z = robustZ(v, base);
      if (z === null) { const s = sdSample(base); z = isNum(s) && s > 0 ? (v - mean(base)) / s : null; }
      if (z !== null) oz[k] = SIGN[k] * z;
    }
    const comp = readinessCompositeOpenStrap(oz);
    if (comp) { const sc = readinessScoreOpenStrap(comp.z, hist.z.slice(-window)); out.push({ score: sc.score, z: comp.z, calibrated: sc.calibrated }); hist.z.push(comp.z); }
    else out.push({ score: null, z: null, calibrated: false });
    for (const k of ["hrv", "rhr", "resp", "temp"]) if (isNum(val[k])) hist[k].push(val[k]);
  }
  return out;
}

/**
 * Plews/Kiviniemi HRV status: tonight's lnRMSSD z vs the prior `baselineDays` nights (≥14), the 7-day rolling
 * lnRMSSD mean vs the smallest-worthwhile-change band (baseline mean ± 0.5 SD), and geniemax's overreaching flag
 * (z < −0.5 and 7-day RMSSD CV > 1.15 × the previous week's). Score = 100·Φ(z).
 */
export function hrvStatusSeries(nights, { baselineDays = 60, minNights = 14 } = {}) {
  const out = []; let hist = [], src = null;
  for (const n of nights) {
    if (n.src !== src) { src = n.src; hist = []; }
    if (!isNum(n.hrv) || n.hrv <= 0) { out.push({ score: null }); continue; }
    const ln = Math.log(n.hrv), base = hist.slice(-baselineDays);
    let r = { score: null };
    if (base.length >= minNights) {
      const m = mean(base), s = sdPop(base);
      if (s > 0) {
        const z = (ln - m) / s, wk = [...hist.slice(-6), ln], wkMean = mean(wk);
        const band = wkMean < m - 0.5 * s ? "below" : wkMean > m + 0.5 * s ? "above" : "within";
        const cv = (a) => { const e = a.map(Math.exp), mm = mean(e); return mm > 0 ? sdPop(e) / mm : 0; };
        const last7 = [...hist.slice(-6), ln], prior7 = hist.slice(-13, -6);
        const overreaching = hist.length >= 13 && z < -0.5 && prior7.length === 7 && cv(last7) > cv(prior7) * 1.15;
        r = { score: 100 * phi(z), z, week: wkMean - m, swc: 0.5 * s, band, overreaching };
      }
    }
    out.push(r); hist.push(ln);
  }
  return out;
}

// ============================================================================================= pipeline

/** Daily load series from workouts, contiguous from the first to the last wearable day (rest days = 0). */
export function dailyLoads(workouts, nights, params, variant = "banister") {
  const days = [...workouts.map((w) => w.d), ...nights.map((n) => n.d)].filter(Boolean).sort();
  if (!days.length) return { dates: [], loads: [] };
  const d0 = dayNum(days[0]), d1 = dayNum(days[days.length - 1]);
  const loads = new Array(d1 - d0 + 1).fill(0), dates = loads.map((_, i) => dayStr(d0 + i));
  for (const w of workouts) { const t = workoutTrimp(w, params)[variant]; if (isNum(t)) loads[dayNum(w.d) - d0] += t; }
  return { dates, loads };
}

/**
 * Full analysis (series included) — used by summarize() and by the validation script.
 * @param {{bundle?:any, workouts?:any[], nights?:any[], profile?:{birthDate?:string,sex?:string}}} input
 * @param {{hrMax?:number, rest?:number, sex?:"M"|"F", zoneHrMax?:{whoop?:number,fitbit?:number}}} [opts]
 */
export function analyze(input = {}, opts = {}) {
  const bundle = input.bundle || (Array.isArray(input.days) ? input : null);
  const workouts = (input.workouts || (bundle ? workoutsFromBundle(bundle) : [])).slice().sort((a, b) => (a.d < b.d ? -1 : 1));
  const nights = (input.nights || (bundle ? nightsFromBundle(bundle) : [])).slice().sort((a, b) => (a.d < b.d ? -1 : 1));
  if (!workouts.length && !nights.length) return { ok: false, reason: "no workouts or nights" };
  const profile = input.profile || bundle?.profile || {};
  const lastDay = [workouts.at(-1)?.d, nights.at(-1)?.d].filter(Boolean).sort().at(-1);
  const age = ageAt(profile.birthDate, lastDay), sex = opts.sex || (profile.sex === "F" ? "F" : "M");
  const hm = opts.hrMax ? { hrMax: opts.hrMax, source: "provided" } : estimateHrMax(workouts, age);
  const rhrs = nights.slice(-90).map((n) => n.rhr).filter(isNum);
  const rest = opts.rest ?? (rhrs.length ? median(rhrs) : 60);
  const params = { hrMax: hm.hrMax, rest, sex, zoneHrMax: opts.zoneHrMax || null };

  // --- per-workout TRIMP + strain calibration against WHOOP's activity strain (chronological 70/30 split)
  const wk = workouts.map((w) => ({ ...w, trimp: workoutTrimp(w, params) }));
  const whoopW = wk.filter((w) => w.src === "whoop" && isNum(w.strain) && isNum(w.trimp.banister));
  const split = Math.floor(whoopW.length * 0.7), trW = whoopW.slice(0, split), teW = whoopW.slice(split);
  const tauW = fitStrainParam(trW.map((w) => ({ trimp: w.trimp.banister, strain: w.strain })), strainGenie, 5, 5000);
  const maxNetW = fitStrainParam(trW.map((w) => ({ trimp: w.trimp.banister, strain: w.strain })), (t, p) => strainOpenStrap(t, { maxNet: p }), 20, 20000);
  const evalMap = (f) => ({ r: r3(pearson(teW.map((w) => f(w.trimp.banister)), teW.map((w) => w.strain))), mae: r2(mae(teW.map((w) => f(w.trimp.banister)), teW.map((w) => w.strain))) });
  const workoutStrain = whoopW.length >= 10 ? {
    n: whoopW.length, nTest: teW.length,
    trimpVsWhoopSpearman: { banister: r3(spearman(whoopW.map((w) => w.trimp.banister), whoopW.map((w) => w.strain))), edwards: r3(spearman(whoopW.map((w) => w.trimp.edwards), whoopW.map((w) => w.strain))), lucia: r3(spearman(whoopW.map((w) => w.trimp.lucia), whoopW.map((w) => w.strain))) },
    genieDefault: { tau: 100, ...evalMap((t) => strainGenie(t, 100)) },
    genieCalibrated: { tau: r1(tauW), ...evalMap((t) => strainGenie(t, tauW)) },
    openStrapDefault: { maxNet: 400, ...evalMap((t) => strainOpenStrap(t)) },
    openStrapCalibrated: { maxNet: r1(maxNetW), ...evalMap((t) => strainOpenStrap(t, { maxNet: maxNetW })) },
  } : null;

  // --- daily loads, PMC, ACWR
  const { dates, loads } = dailyLoads(workouts, nights, params, "banister");
  const P = pmc(loads), acR = acwrRolling(loads), acE = acwrEwma(loads);

  // --- day strain (workout TRIMP + everyday-living offset) vs WHOOP day strain
  const dIdx = new Map(dates.map((d, i) => [d, i]));
  const whoopDays = nights.filter((n) => n.src === "whoop" && isNum(n.strain) && dIdx.has(n.d)).map((n) => ({ d: n.d, trimp: loads[dIdx.get(n.d)], strain: n.strain }));
  const ds = Math.floor(whoopDays.length * 0.7), dayFit = fitDayStrain(whoopDays.slice(0, ds));
  const dayTest = whoopDays.slice(ds);
  const dayStrain = dayFit ? { ...dayFit, tau: r1(dayFit.tau), n: whoopDays.length, nTest: dayTest.length,
    r: r3(pearson(dayTest.map((p) => strainGenie(p.trimp + dayFit.offset, dayFit.tau)), dayTest.map((p) => p.strain))),
    mae: r2(mae(dayTest.map((p) => strainGenie(p.trimp + dayFit.offset, dayFit.tau)), dayTest.map((p) => p.strain))) } : null;

  // --- recovery ensemble
  const gen = recoverySeriesGenie(nights), osr = readinessSeriesOpenStrap(nights), hs = hrvStatusSeries(nights);
  const ens = nights.map((_, i) => { const v = [gen[i], osr[i].score, hs[i].score].filter(isNum); return v.length >= 2 ? mean(v) : null; });
  const wIdx = nights.map((n, i) => (n.src === "whoop" && isNum(n.rec) ? i : -1)).filter((i) => i >= 0);
  const agree = (s) => { const x = wIdx.map((i) => s[i]), y = wIdx.map((i) => nights[i].rec), n = x.filter(isNum).length; return n >= 10 ? { n, r: r3(pearson(x, y)), rho: r3(spearman(x, y)), mae: r1(mae(x, y)) } : null; };
  const recovery = { genie: agree(gen), openstrap: agree(osr.map((o) => o.score)), hrvStatus: agree(hs.map((o) => o.score)), ensemble: agree(ens) };

  // --- Banister fitted model on the WHOOP era (performance proxies: WHOOP recovery, lnHRV z)
  const recPerf = dates.map(() => null), hrvPerf = dates.map(() => null);
  for (const n of nights) { if (n.src !== "whoop" || !dIdx.has(n.d)) continue; const i = dIdx.get(n.d); if (isNum(n.rec)) recPerf[i] = n.rec; if (isNum(n.hrv) && n.hrv > 0) hrvPerf[i] = Math.log(n.hrv); }
  const hv = hrvPerf.filter(isNum), hm0 = mean(hv), hs0 = sdPop(hv); const hrvZ = hrvPerf.map((v) => (isNum(v) && hs0 > 0 ? (v - hm0) / hs0 : null));
  // all-day load alternative: WHOOP day strain converted back to TRIMP-equivalents (inverse of the geniemax map, τ=100)
  const dayLoad = dates.map(() => 0);
  for (const n of nights) if (n.src === "whoop" && isNum(n.strain) && dIdx.has(n.d)) dayLoad[dIdx.get(n.d)] = -100 * Math.log(1 - Math.min(n.strain, 20.9) / 21);
  const banister = { whoopRecovery: evaluateBanister(loads, recPerf), lnHrvZ: evaluateBanister(loads, hrvZ), whoopRecoveryAllDayLoad: evaluateBanister(dayLoad, recPerf) };

  return { ok: true, params: { ...params, hrMaxSource: hm.source, age: r1(age) }, workouts: wk, nights, dates, loads, pmc: P, acwrRolling: acR, acwrEwma: acE,
    workoutStrain, dayStrain, recovery, series: { genie: gen, openstrap: osr, hrvStatus: hs, ensemble: ens }, banister };
}

/**
 * Compact, UI-ready summary. Input: { bundle } (the Pulse history bundle) or { workouts, nights, profile }.
 * @returns {object} JSON-serialisable
 */
export function summarize(input = {}, opts = {}) {
  const A = analyze(input, opts);
  if (!A.ok) return { ok: false, reason: A.reason, sources: SOURCES.map((s) => s.repo) };
  const i = A.dates.length - 1, P = A.pmc;
  const lastN = A.nights.length - 1, ln = A.nights[lastN] || {};
  const n0 = Math.max(0, A.dates.length - 28);
  const last28 = A.dates.slice(n0).map((d, k) => ({ d, load: r1(A.loads[n0 + k]), ctl: r1(P.ctl[n0 + k]), atl: r1(P.atl[n0 + k]) }));
  const g = A.series.genie[lastN], o = A.series.openstrap[lastN], h = A.series.hrvStatus[lastN], e = A.series.ensemble[lastN];
  const tsb = P.tsbNext[i], ctl = P.ctl[i], atl = P.atl[i], acwr = A.acwrEwma.acwr[i];
  const ws = A.workoutStrain, B = A.banister;
  const bestStrain = ws ? (ws.genieCalibrated.mae <= ws.openStrapCalibrated.mae ? { model: "geniemax 21·(1−e^(−TRIMP/τ))", tau: ws.genieCalibrated.tau, ...ws.genieCalibrated } : { model: "OpenStrap log curve", ...ws.openStrapCalibrated }) : null;
  const lastW = A.workouts.at(-1);
  const mapBest = (t) => (bestStrain.maxNet ? strainOpenStrap(t, { maxNet: bestStrain.maxNet }) : strainGenie(t, bestStrain.tau));
  const strainOfLast = lastW && isNum(lastW.trimp.banister) && ws ? r1(mapBest(lastW.trimp.banister)) : null;
  const ban = (x, name) => x && { ...x, verdict: x.beatsAllNaive ? `The fitted fitness-fatigue model predicts ${name} ≥2% better than every naive forecast on the held-out last 30%.` : x.beatsNaiveMean ? `Beats a flat average but not a trailing 7-day mean or "same as yesterday" — training load explains little of your ${name}.` : `No out-of-sample skill (${Math.round(100 * x.skillVsMean)}% vs a flat average): your training load does not predict your ${name}.` };
  return {
    ok: true, asOf: A.dates[i],
    params: { hrMax: r1(A.params.hrMax), hrMaxSource: A.params.hrMaxSource, restingHr: r1(A.params.rest), sex: A.params.sex, zoneDefs: ZONES },
    load: {
      ctl: r1(ctl), atl: r1(atl), tsb: r1(tsb), rampPerWeek: r1(P.ramp[i]), acwr: r2(acwr), acwrRolling: r2(A.acwrRolling.acwr[i]),
      today: r1(A.loads[i]), last28,
      explain: [
        `Fitness (42-day load) ${r1(ctl)}, fatigue (7-day load) ${r1(atl)}, form ${r1(tsb)} — Banister TRIMP units.`,
        isNum(tsb) ? (tsb < -10 ? "Form is negative: you've loaded more than you're used to lately." : tsb > 10 ? "Form is positive: fresh, load has dropped below your usual." : "Form is near zero: recent load matches what you're adapted to.") : "",
        isNum(acwr) ? `Acute:chronic ratio ${r2(acwr)} (EWMA); shown as a trend only — it is not a validated injury predictor.` : "",
      ].filter(Boolean),
    },
    strain: {
      lastWorkout: lastW ? { d: lastW.d, type: lastW.type, src: lastW.src, trimp: r1(lastW.trimp.banister), edwards: r1(lastW.trimp.edwards), lucia: r1(lastW.trimp.lucia), whoopEquivalentStrain: strainOfLast, whoopStrain: lastW.strain ?? null } : null,
      calibration: ws, best: bestStrain, day: A.dayStrain,
      explain: ws ? [`Workout TRIMP maps to WHOOP's 0-21 strain with r=${bestStrain.r} and ±${bestStrain.mae} mean error on unseen workouts.`,
        A.dayStrain ? `Whole-day strain from workouts + a ${A.dayStrain.offset}-TRIMP everyday-living offset tracks WHOOP day strain with r=${A.dayStrain.r}.` : ""].filter(Boolean) : ["Not enough WHOOP workouts to calibrate strain."],
    },
    recovery: {
      latest: { d: ln.d, src: ln.src, genie: r1(g), openstrap: r1(o?.score), openstrapCalibrated: !!o?.calibrated, hrvStatus: r1(h?.score), hrvWeekBand: h?.band ?? null, overreaching: h?.overreaching ?? null, ensemble: r1(e), whoop: ln.rec ?? null },
      vsWhoop: A.recovery,
      explain: [
        A.recovery.ensemble ? `On ${A.recovery.ensemble.n} WHOOP nights the open-source ensemble tracks WHOOP recovery with r=${A.recovery.ensemble.r} (mean gap ${A.recovery.ensemble.mae} points).` : "",
        isNum(e) ? `Latest open-source recovery estimate: ${r1(e)}/100 from ${ln.src === "fitbit" ? "Fitbit" : "WHOOP"} night data.` : "",
        h?.band ? `7-day HRV trend is ${h.band} your normal range (Plews smallest-worthwhile-change band).` : "",
      ].filter(Boolean),
    },
    banister: { whoopRecovery: ban(B.whoopRecovery, "recovery"), lnHrvZ: ban(B.lnHrvZ, "HRV"), whoopRecoveryAllDayLoad: ban(B.whoopRecoveryAllDayLoad, "recovery (all-day WHOOP load)") },
    caveats: [
      "TRIMP is built from per-workout heart-rate-zone minutes with HR assumed uniform inside each zone; everyday activity outside logged workouts is not counted.",
      "WHOOP zones are %HRmax (50-100 in 10% steps); against raw WHOOP heart rate they matched best with HRmax ≈ 212 bpm, above any recorded max — absolute TRIMP depends on HRmax.",
      "Fitbit/Google Health zones (light/moderate/vigorous/peak) are not published; bands of 30/50/65/85% HRmax were fitted to this user's raw Google Health HR.",
      "Fitbit HRV/RHR are not on WHOOP's scale; every baseline restarts when the device changes, so the first 2-3 weeks after a switch are calibrating.",
      "Lucia TRIMP uses VT1≈75% / VT2≈87% HRmax instead of lab ventilatory thresholds.",
      "No beat-to-beat RR or raw PPG exists, so HRV is the device's own nightly RMSSD.",
    ],
    sources: SOURCES.map((s) => `${s.repo} (${s.stars}★, ${s.license.split(" ")[0]})`),
  };
}
