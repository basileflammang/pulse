/**
 * Pulse / js/algos/sleep.js
 * Sleep-science metrics ported from the most credible open-source reference code.
 * Dependency-free ES module (browser + node >= 18). No DOM access.
 *
 * WHAT IS PORTED (and from where)
 * ------------------------------------------------------------------------------
 * 1. Sleep Regularity Index (SRI), Phillips et al. 2017, Sci Rep 7:3216.
 *    - sriGGIR(): line-by-line translation of R/CalcSleepRegularityIndex.R and the
 *      SRI2 summary in R/g.part6.R of wadpac/GGIR (Apache-2.0; translated with
 *      attribution, Copyright the GGIR authors). Per calendar-day-pair SRI,
 *      fraction-valid weighting, includecrit.part6 = 2/3, short-WASO (<= 30 min)
 *      relabelled as sleep exactly like GGIR's "SleepRegularityIndex2".
 *    - sriPooled(): mengelhard/sri calculate_sri() (MIT), i.e. 200*P(same state
 *      24 h apart) - 100 pooled over all valid pairs. Unlike the original (which
 *      compares NaN==NaN as "different"), pairs with a missing minute are skipped,
 *      as in Phillips 2017 / GGIR. pyActigraphy's sri() (GPL-3.0) is NOT copied;
 *      it is only run in tools/validate/sleep.py as an independent check.
 *    - sleepMidpoint(): mengelhard/sri calculate_midpoint() (MIT), circular mean.
 * 2. MCTQ chronotype & social jetlag, Roenneberg et al. 2003/2012, Jankowski 2017.
 *    - msl, sdu, sdWeek, msfSc, sjl, sjlRel, sjlSc, shorterInterval: translated from
 *      ropensci/mctq R/ (MIT, Copyright Daniel Vartanian; rOpenSci peer-reviewed).
 * 3. Composite Phase Deviation (CPD), Fischer, Vetter & Roenneberg 2016,
 *    Sci Rep 6:38601. Formula follows chronopsychiatry/AMBIENT-BD-nocturn
 *    composite_phase_deviation() (MIT): CPD = mean_i sqrt(mistiming_i^2 +
 *    irregularity_i^2), mistiming = chronotype - MS_i, irregularity = MS_i - MS_{i-1}.
 *    Differences are wrapped to [-12 h, 12 h) (nocturn does not wrap; identical
 *    whenever mid-sleep does not cross midnight). Matheus-NOG/CPD-calculator
 *    (GPL-3.0) was read for documentation only; no code copied.
 * 4. AASM sleep statistics & transitions from a hypnogram: translation of
 *    Hypnogram.sleep_statistics() and _transition_matrix() in raphaelvallat/yasa
 *    (BSD-3-Clause, Copyright Raphael Vallat), Vallat & Walker 2021 eLife 10:e70092.
 *    Extras on top (documented below): AASM REM latency (Lat_REM - SOL), share of
 *    deep sleep in the first third of the sleep period, awakenings > 5 min
 *    (Ohayon 2017), stage-shift index (stage changes per hour of TST).
 * 5. Sleep-health score: transparent composite of the wearable-measurable
 *    dimensions of Buysse 2014 "Sleep health" (RU-SATED) with thresholds from the
 *    NSF duration (Hirshkowitz 2015) and sleep-quality (Ohayon 2017) consensus.
 *    Not a copy of any proprietary score; every component is returned.
 *
 * NOT POSSIBLE WITH THIS DATA: actigraphy sleep/wake scoring (Cole-Kripke,
 * van Hees HDCZA/HASIB, Roenneberg) needs raw accelerometry; cardiopulmonary
 * coupling / HRV-based staging needs beat-to-beat RR. We use device-scored sleep.
 *
 * Time convention: every timestamp is UTC epoch ms + the local UTC offset (min).
 * "Local minutes" = ms/60000 + off, i.e. wall-clock minutes since 1970-01-01.
 */

export const SOURCES = [
  { repo: 'wadpac/GGIR', url: 'https://github.com/wadpac/GGIR', stars: 151, license: 'Apache-2.0',
    paper: 'Phillips AJK et al. 2017 Sci Rep 7:3216 (SRI); Migueles JH et al. 2019 J Meas Phys Behav (GGIR)',
    what: 'Sleep Regularity Index per day-pair + frac-valid weighted mean, short-WASO rule (SRI2) - translated' },
  { repo: 'mengelhard/sri', url: 'https://github.com/mengelhard/sri', stars: 10, license: 'MIT',
    paper: 'Lunsford-Avery JR, Engelhard MM et al. 2018 Sci Rep 8:14158',
    what: 'Pooled minute-level SRI and circular sleep midpoint - translated (NaN handling fixed)' },
  { repo: 'ghammad/pyActigraphy', url: 'https://github.com/ghammad/pyActigraphy', stars: 170, license: 'GPL-3.0',
    paper: 'Hammad G et al. 2021 PLoS Comput Biol 17:e1009514',
    what: 'Independent SRI reference used only in validation (no code copied)' },
  { repo: 'ropensci/mctq', url: 'https://github.com/ropensci/mctq', stars: 15, license: 'MIT',
    paper: 'Roenneberg T et al. 2003 J Biol Rhythms 18:80; Roenneberg 2012 Curr Biol 22:939; Jankowski KS 2017 Chronobiol Int 34:1',
    what: 'MSFsc chronotype, social jetlag (relative, absolute, sleep-corrected), weekly sleep duration - translated' },
  { repo: 'chronopsychiatry/AMBIENT-BD-nocturn', url: 'https://github.com/chronopsychiatry/AMBIENT-BD-nocturn', stars: 0, license: 'MIT',
    paper: 'Fischer D, Vetter C, Roenneberg T 2016 Sci Rep 6:38601',
    what: 'Composite Phase Deviation formula (mistiming + irregularity) - translated, midnight wrap added' },
  { repo: 'raphaelvallat/yasa', url: 'https://github.com/raphaelvallat/yasa', stars: 604, license: 'BSD-3-Clause',
    paper: 'Vallat R, Walker MP 2021 eLife 10:e70092; AASM scoring manual (Iber 2007)',
    what: 'AASM sleep statistics (TIB, SPT, WASO, TST, SE, SME, SFI, SOL, SOL_5min, REM latency, stage %) and transition matrix - translated' },
  { repo: '(consensus papers)', url: 'https://doi.org/10.5665/sleep.3298', stars: 0, license: 'n/a',
    paper: 'Buysse DJ 2014 Sleep 37:9; Hirshkowitz M et al. 2015 Sleep Health 1:40; Ohayon M et al. 2017 Sleep Health 3:6; Windred DP et al. 2024 Sleep 47:zsad253',
    what: 'Thresholds of the sleep-health score components (documented in sleepHealthScore)' },
];

const DAY = 1440;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (a) => { const v = a.filter(isNum); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN; };
const sd = (a) => { const v = a.filter(isNum); if (v.length < 2) return NaN; const m = mean(v); return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)); };
const r1 = (x, k = 1) => (isNum(x) ? Math.round(x * 10 ** k) / 10 ** k : null);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
/** wrap a difference in hours to [-12, 12) */
const wrap12 = (h) => ((((h + 12) % 24) + 24) % 24) - 12;
/** wrap to [0, 24) */
const mod24 = (h) => ((h % 24) + 24) % 24;

// ---------------------------------------------------------------------------
// Time & CSV preprocessing helpers
// ---------------------------------------------------------------------------

/**
 * Parse a timestamp into { ms (UTC epoch ms), off (UTC offset, minutes) }.
 * Accepts "YYYY-MM-DD HH:MM:SS +0100", ISO "…T…+01:00", ISO "…Z" and naive
 * "YYYY-MM-DD HH:MM:SS" (interpreted as local wall clock at offset `defOff`).
 * @param {string} str
 * @param {number} [defOff=60] offset (min) used for naive or Z strings
 * @returns {{ms:number, off:number}|null}
 */
export function parseTs(str, defOff = 60) {
  if (!str || typeof str !== 'string') return null;
  const m = str.trim().match(/^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?\s*(Z|[+-]\d\d:?\d\d|UTC[+-]\d\d:?\d\d)?$/);
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0), m[7] ? +(m[7] + '00').slice(0, 3) : 0);
  const tz = m[8];
  if (tz === 'Z') return { ms: naive, off: defOff };
  if (tz) {
    const t = tz.replace('UTC', '');
    const sign = t[0] === '-' ? -1 : 1;
    const digits = t.slice(1).replace(':', '');
    const off = sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4));
    return { ms: naive - off * 60000, off };
  }
  return { ms: naive - defOff * 60000, off: defOff };
}

/** UTC offset string "UTC+01:00" / "+0100" -> minutes (NaN if unparseable). */
export function parseOffset(s) {
  const m = String(s || '').match(/([+-])(\d\d):?(\d\d)/);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : NaN;
}

/** Local wall-clock minutes since 1970-01-01 for an instant. */
export const localMin = (ms, off) => ms / 60000 + off;
/** 'YYYY-MM-DD' of a local-minute value. */
export const localDate = (lm) => new Date(Math.floor(lm) * 60000).toISOString().slice(0, 10);
/** Day of week (0 = Sunday) of a local-minute value. */
export const localDow = (lm) => new Date(Math.floor(lm) * 60000).getUTCDay();
/** Clock hour [0,24) of a local-minute value. */
export const clockH = (lm) => mod24(lm / 60);
/** Format clock hours as HH:MM. */
export const fmtClock = (h) => { if (!isNum(h)) return null; const t = Math.round(mod24(h) * 60) % DAY; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

/**
 * Minimal RFC-4180 CSV parser -> array of objects keyed by the header row.
 * @param {string} text
 * @returns {Object[]}
 */
export function parseCsv(text) {
  if (!text) return [];
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])));
}

const STAGE_MAP = {
  inbed: 'inbed', asleepunspecified: 'asleep', asleep: 'asleep', awake: 'awake', wake: 'awake',
  asleepcore: 'light', core: 'light', light: 'light', asleepdeep: 'deep', deep: 'deep', asleeprem: 'rem', rem: 'rem',
};
/** Normalise a stage label (Apple HK value, bundle label) to awake|asleep|light|deep|rem|inbed. */
export const normStage = (v) => STAGE_MAP[String(v || '').replace(/^HKCategoryValueSleepAnalysis/, '').toLowerCase()] || null;
/** Canonical device name for a raw source string. */
export const normSource = (s) => (/whoop/i.test(s) ? 'WHOOP' : /google|fitbit/i.test(s) ? 'Fitbit' : /iphone|horloge|clock/i.test(s) ? 'iPhone' : String(s || 'unknown'));

/**
 * Apple Health sleep_analysis.csv (start,end,value,unit,source) -> stage segments.
 * For a source that has real stage rows, its "InBed" rows are dropped.
 * @param {string} text CSV text
 * @returns {{s:number,e:number,off:number,stage:string,src:string}[]} sorted by start
 */
export function segmentsFromAppleSleepCsv(text) {
  const segs = [];
  for (const r of parseCsv(text)) {
    const a = parseTs(r.start), b = parseTs(r.end), st = normStage(r.value);
    if (!a || !b || !st || b.ms <= a.ms) continue;
    segs.push({ s: a.ms, e: b.ms, off: a.off, stage: st, src: normSource(r.source) });
  }
  const staged = new Set(segs.filter((x) => x.stage !== 'inbed').map((x) => x.src));
  return segs.filter((x) => x.stage !== 'inbed' || !staged.has(x.src)).sort((x, y) => x.s - y.s);
}

/**
 * Group stage segments of one source into sleep episodes (gap > gapMin splits).
 * @param {{s:number,e:number,off:number,stage:string,src:string}[]} segs
 * @param {{gapMin?:number}} [o]
 * @returns {Episode[]}
 */
export function episodesFromSegments(segs, o = {}) {
  const gap = (o.gapMin ?? 60) * 60000;
  const bySrc = {};
  for (const x of segs) (bySrc[x.src] ||= []).push(x);
  const out = [];
  for (const [src, list] of Object.entries(bySrc)) {
    list.sort((a, b) => a.s - b.s);
    let cur = null;
    for (const x of list) {
      if (cur && x.s - cur.wake <= gap) { cur.segs.push(x); cur.wake = Math.max(cur.wake, x.e); }
      else { if (cur) out.push(cur); cur = { src, onset: x.s, wake: x.e, off: x.off, segs: [x] }; }
    }
    if (cur) out.push(cur);
  }
  return finalizeEpisodes(out);
}

/**
 * @typedef {Object} Episode
 * @property {string} src  'WHOOP' | 'Fitbit' | 'iPhone' | …
 * @property {number} onset UTC ms (in-bed / recording start)
 * @property {number} wake  UTC ms (recording end)
 * @property {number} off   local UTC offset (min)
 * @property {{s:number,e:number,stage:string}[]} [segs] stage segments
 * @property {string} date  local date of wake (the "night of" key used by the app)
 * @property {boolean} nap  short daytime episode
 * @property {Object} [summary] device summary numbers (asleep, deep, rem, light, awake min)
 */
function finalizeEpisodes(eps) {
  for (const ep of eps) {
    if (ep.segs) ep.segs = ep.segs.map(({ s, e, stage }) => ({ s, e, stage })).filter((x) => x.stage !== 'inbed' || ep.segs.every((y) => y.stage === 'inbed'));
    if (ep.segs && ep.segs.every((x) => x.stage === 'inbed')) ep.segs = null;
    const wl = localMin(ep.wake, ep.off), ol = localMin(ep.onset, ep.off);
    ep.date = localDate(wl);
    const durH = (ep.wake - ep.onset) / 3600000;
    const midClock = clockH((ol + wl) / 2);
    if (ep.nap === undefined) ep.nap = durH < 3 && midClock >= 9 && midClock <= 20;
  }
  return demoteSecondary(eps).sort((a, b) => a.onset - b.onset);
}

/**
 * At most one main sleep per (source, wake date): the longest non-nap episode
 * stays main, other non-nap episodes of that date (night-time fragments split by
 * a > 60 min gap, duplicate in-bed records) are flagged nap = true so they still
 * count as sleep in the SRI but do not enter per-night TST/MCTQ/CPD twice.
 * Mutates and returns `eps`.
 */
function demoteSecondary(eps) {
  const best = new Map();
  for (const e of eps) if (!e.nap) { const k = `${e.src}|${e.date}`, b = best.get(k); if (!b || e.wake - e.onset > b.wake - b.onset) best.set(k, e); }
  for (const e of eps) if (!e.nap && best.get(`${e.src}|${e.date}`) !== e) e.nap = true;
  return eps;
}

/**
 * WHOOP export sleeps.csv -> episodes (main sleeps and naps, no stage timing).
 * @param {string} text
 * @returns {Episode[]}
 */
export function episodesFromWhoopSleepsCsv(text) {
  const out = [];
  for (const r of parseCsv(text)) {
    const off = parseOffset(r['Cycle timezone']);
    const a = parseTs(r['Sleep onset'], isNum(off) ? off : 60), b = parseTs(r['Wake onset'], isNum(off) ? off : 60);
    if (!a || !b || b.ms <= a.ms) continue;
    const n = (k) => (r[k] === '' || r[k] == null ? null : +r[k]);
    out.push({ src: 'WHOOP', onset: a.ms, wake: b.ms, off: a.off, segs: null, nap: String(r.Nap).toLowerCase() === 'true',
      summary: { asleep: n('Asleep duration (min)'), inBed: n('In bed duration (min)'), light: n('Light sleep duration (min)'),
        deep: n('Deep (SWS) duration (min)'), rem: n('REM duration (min)'), awake: n('Awake duration (min)'), eff: n('Sleep efficiency %') } });
  }
  return finalizeEpisodes(out);
}

/**
 * Pulse bundle (pulse_history.json) -> main-sleep episodes, one per day that has
 * device sleep. Uses day.stages (with offsets) when present, else w.on/w.off
 * (naive local) or f.on/f.off (UTC). Summary minutes come from day.w / day.f.
 * @param {{days:Object[]}} bundle
 * @param {{defaultOffsetMin?:number}} [o]
 * @returns {Episode[]}
 */
export function episodesFromBundle(bundle, o = {}) {
  const days = (bundle && bundle.days) || [];
  let lastOff = o.defaultOffsetMin ?? 60;
  const out = [];
  for (const d of days) {
    const src = d.stages && d.stages.length ? normSource(d.sleepSrc || (d.w ? 'WHOOP' : 'Fitbit')) : d.w && d.w.on ? 'WHOOP' : d.f && d.f.on ? 'Fitbit' : null;
    if (!src) continue;
    const w = d.w || {}, f = d.f || {};
    const summary = src === 'WHOOP'
      ? { asleep: w.asleep ?? null, inBed: w.inBed ?? null, light: w.light ?? null, deep: w.deep ?? null, rem: w.rem ?? null, awake: w.awake ?? null, eff: w.eff ?? null, consistency: w.consistency ?? null }
      : { asleep: d.sleepA ?? f.asleep ?? null, inBed: d.inBedA ?? f.inBed ?? null, light: null, deep: d.deepA ?? null, rem: d.remA ?? null, awake: d.awakeA ?? f.awake ?? null };
    if (d.stages && d.stages.length) {
      const segs = [];
      for (const [a, b, lab] of d.stages) {
        const pa = parseTs(a, lastOff), pb = parseTs(b, lastOff), st = normStage(lab);
        if (pa && pb && st && pb.ms > pa.ms) segs.push({ s: pa.ms, e: pb.ms, off: pa.off, stage: st, src });
      }
      if (!segs.length) continue;
      lastOff = segs[0].off;
      // split into episodes (a nap could share the day); keep each, flag the longest as main
      const eps = episodesFromSegments(segs, { gapMin: 60 });
      eps.sort((x, y) => (y.wake - y.onset) - (x.wake - x.onset));
      eps.forEach((ep, i) => { if (i === 0) { ep.summary = summary; ep.nap = false; } out.push(ep); });
    } else {
      const on = src === 'WHOOP' ? w.on : f.on, off = src === 'WHOOP' ? w.off : f.off;
      const a = parseTs(on, lastOff), b = parseTs(off, lastOff);
      if (!a || !b || b.ms <= a.ms) continue;
      out.push({ src, onset: a.ms, wake: b.ms, off: a.off, segs: null, nap: false, summary });
    }
  }
  return finalizeEpisodes(out);
}

/**
 * Add the episodes of `extra` that do not overlap an episode of the same source in
 * `base`; then keep one main sleep per (source, date) (others flagged nap).
 */
export function mergeEpisodes(base, extra) {
  const res = base.slice();
  for (const x of extra) if (!base.some((b) => b.src === x.src && b.onset < x.wake && x.onset < b.wake)) res.push(x);
  return demoteSecondary(res).sort((a, b) => a.onset - b.onset);
}

// ---------------------------------------------------------------------------
// Hypnogram + YASA sleep statistics (BSD-3, raphaelvallat/yasa)
// ---------------------------------------------------------------------------

const YASA_SLEEP = new Set(['SLEEP', 'N1', 'N2', 'N3', 'NREM', 'REM', 'LIGHT', 'DEEP']);
const YASA_NONSLEEP = new Set(['WAKE', 'ART', 'UNS']);
const YASA_ORDER = { WAKE: 0, SLEEP: 1, N1: 1, LIGHT: 2, N2: 2, NREM: 2, N3: 3, DEEP: 3, REM: 4, ART: -1, UNS: -2 };
const HYP_LABEL = { awake: 'WAKE', asleep: 'SLEEP', light: 'LIGHT', deep: 'DEEP', rem: 'REM', inbed: 'SLEEP' };

/**
 * Build a YASA-style hypnogram (array of WAKE/SLEEP/LIGHT/DEEP/REM/UNS) for an
 * episode with stage segments: one label per `epochSec` epoch from onset to wake,
 * label = segment covering the epoch midpoint, 'UNS' if none.
 * @param {Episode} ep
 * @param {number} [epochSec=30]
 * @returns {string[]|null}
 */
export function hypnogramFromEpisode(ep, epochSec = 30) {
  if (!ep || !ep.segs || !ep.segs.length) return null;
  const n = Math.round((ep.wake - ep.onset) / (epochSec * 1000));
  if (n < 2) return null;
  const segs = ep.segs.slice().sort((a, b) => a.s - b.s);
  const out = new Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = ep.onset + (k + 0.5) * epochSec * 1000;
    while (j < segs.length && segs[j].e <= t) j++;
    let lab = 'UNS';
    for (let q = j; q < segs.length && segs[q].s <= t; q++) if (segs[q].e > t) { lab = HYP_LABEL[segs[q].stage] || 'UNS'; break; }
    out[k] = lab;
  }
  return out;
}

function runs(arr) {
  const v = [], st = [], len = [];
  for (let i = 0; i < arr.length; i++) {
    if (i === 0 || arr[i] !== arr[i - 1]) { v.push(arr[i]); st.push(i); len.push(1); } else len[len.length - 1]++;
  }
  return { v, st, len };
}

/**
 * Port of yasa.Hypnogram.sleep_statistics() (yasa 0.8.1). Durations in minutes,
 * SE/SME in %, SFI per hour of TST. 2-stage (WAKE/SLEEP) or 4-stage
 * (WAKE/LIGHT/DEEP/REM) hypnograms. Values are NOT rounded (YASA rounds to 4 dp).
 * @param {string[]} hypno labels
 * @param {number} [epochSec=30]
 * @returns {Object<string,number>}
 */
export function sleepStatistics(hypno, epochSec = 30) {
  const n = hypno.length;
  const epm = 60 / epochSec;
  const isSleep = hypno.map((h) => YASA_SLEEP.has(h));
  const stats = {};
  stats.TIB = n / epm;
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) if (!YASA_NONSLEEP.has(hypno[i])) { if (first < 0) first = i; last = i; }
  const has = first >= 0;
  if (!has) { first = 0; last = n; }
  stats.SPT = has ? (last + 1 - first) / epm : 0;
  let waso = 0, tst = 0;
  for (let i = first; i < Math.min(last + 1, n); i++) { if (hypno[i] === 'WAKE') waso++; if (isSleep[i]) tst++; }
  stats.WASO = has ? waso / epm : NaN;
  stats.TST = tst / epm;
  stats.SE = (100 * stats.TST) / stats.TIB;
  if (stats.SPT === 0) { stats.SME = NaN; stats.SFI = NaN; }
  else {
    stats.SME = (100 * stats.TST) / stats.SPT;
    let tw = 0; for (let i = 0; i < n - 1; i++) if (isSleep[i] && hypno[i + 1] === 'WAKE') tw++;
    stats.SFI = tw / (stats.TST / 60);
  }
  stats.SOL = stats.TST > 0 ? first / epm : NaN;
  const minEp = Math.ceil(5 * epm - 1e-9);
  const R = runs(isSleep);
  let sol5 = NaN;
  for (let r = 0; r < R.v.length; r++) if (R.v[r] && R.len[r] >= minEp) { sol5 = R.st[r] / epm; break; }
  stats.SOL_5min = sol5;
  const labels = hypno.some((h) => h === 'LIGHT' || h === 'DEEP' || h === 'REM') ? ['WAKE', 'LIGHT', 'DEEP', 'REM', 'ART', 'UNS'] : ['WAKE', 'SLEEP', 'ART', 'UNS'];
  if (labels.includes('REM')) { const i = hypno.indexOf('REM'); stats.Lat_REM = i >= 0 ? i / epm : NaN; }
  const cnt = {}; for (const h of hypno) cnt[h] = (cnt[h] || 0) + 1;
  for (const st of labels) {
    if (st === 'SLEEP' || ((st === 'ART' || st === 'UNS') && !cnt[st])) continue;
    stats[st] = (cnt[st] || 0) / epm;
  }
  for (const st of YASA_SLEEP) if (st in stats) stats[`%${st}`] = stats.TST > 0 ? (100 * stats[st]) / stats.TST : NaN;
  return stats;
}

/**
 * Port of yasa _transition_matrix / Hypnogram.transition_matrix(): counts and
 * row-normalised probabilities between the stages present (YASA stage order).
 * @param {string[]} hypno
 * @returns {{stages:string[], counts:number[][], probs:number[][]}}
 */
export function transitionMatrix(hypno) {
  const stages = [...new Set(hypno)].sort((a, b) => (YASA_ORDER[a] ?? 9) - (YASA_ORDER[b] ?? 9));
  const idx = Object.fromEntries(stages.map((s, i) => [s, i]));
  const counts = stages.map(() => stages.map(() => 0));
  for (let i = 0; i < hypno.length - 1; i++) counts[idx[hypno[i]]][idx[hypno[i + 1]]]++;
  const probs = counts.map((row) => { const s = row.reduce((a, b) => a + b, 0); return row.map((c) => (s ? c / s : NaN)); });
  return { stages, counts, probs };
}

/**
 * Extra stage-architecture metrics (not in YASA; definitions documented here):
 *  - remLatencyAasm: Lat_REM - SOL (AASM definition, minutes from sleep onset)
 *  - deepFirstThirdPct: % of all DEEP epochs that fall in the first third of the
 *    sleep period (SPT); slow-wave sleep is expected to be front-loaded.
 *  - awakenings5: number of WAKE runs >= 5 min inside SPT (Ohayon 2017 item)
 *  - stageShiftIndex: number of epoch-to-epoch changes between different stages
 *    inside SPT (off-diagonal of the transition matrix) per hour of TST.
 *  - sleepStability: mean diagonal of the transition probability matrix over the
 *    sleep stages (YASA docstring example metric).
 * @param {string[]} hypno
 * @param {number} [epochSec=30]
 */
export function stageMetrics(hypno, epochSec = 30, stats = null) {
  const st = stats || sleepStatistics(hypno, epochSec);
  const epm = 60 / epochSec;
  let first = -1, last = -1;
  for (let i = 0; i < hypno.length; i++) if (!YASA_NONSLEEP.has(hypno[i])) { if (first < 0) first = i; last = i; }
  const out = { remLatencyAasm: NaN, deepFirstThirdPct: NaN, awakenings5: NaN, stageShiftIndex: NaN, sleepStability: NaN };
  if (first < 0) return out;
  const spt = hypno.slice(first, last + 1);
  out.remLatencyAasm = isNum(st.Lat_REM) ? st.Lat_REM - st.SOL : NaN;
  const deep = spt.reduce((a, h, i) => { if (h === 'DEEP') { a.t++; if (i < spt.length / 3) a.f++; } return a; }, { t: 0, f: 0 });
  out.deepFirstThirdPct = deep.t ? (100 * deep.f) / deep.t : NaN;
  const R = runs(spt);
  out.awakenings5 = R.v.reduce((a, v, i) => a + (v === 'WAKE' && R.len[i] >= 5 * epm ? 1 : 0), 0);
  let shifts = 0; for (let i = 1; i < spt.length; i++) if (spt[i] !== spt[i - 1]) shifts++;
  out.stageShiftIndex = st.TST > 0 ? shifts / (st.TST / 60) : NaN;
  const tm = transitionMatrix(spt);
  const diag = tm.stages.map((s, i) => (YASA_SLEEP.has(s) ? tm.probs[i][i] : NaN)).filter(isNum);
  out.sleepStability = diag.length ? mean(diag) : NaN;
  return out;
}

/**
 * Per-night summary for one episode: YASA stats when stages exist, else device
 * summary minutes. Sleep onset/offset (first/last sleep epoch) feed MCTQ/CPD.
 * Results are cached per episode object (treat the returned object as read-only).
 * @param {Episode} ep
 * @returns {Object}
 */
const NIGHT_CACHE = new WeakMap();
export function nightMetrics(ep) {
  if (NIGHT_CACHE.has(ep)) return NIGHT_CACHE.get(ep);
  const o = nightMetricsRaw(ep);
  NIGHT_CACHE.set(ep, o);
  return o;
}
function nightMetricsRaw(ep) {
  const hyp = hypnogramFromEpisode(ep, 30);
  const o = { date: ep.date, src: ep.src, nap: !!ep.nap, staged: false, hasHyp: !!hyp };
  const ol = localMin(ep.onset, ep.off), wl = localMin(ep.wake, ep.off);
  let soL = ol, seL = wl;
  if (hyp) {
    const s = sleepStatistics(hyp, 30);
    const x = stageMetrics(hyp, 30, s);
    if (s.TST > 0) { soL = ol + s.SOL; seL = ol + s.SOL + s.SPT; }
    Object.assign(o, { tib: s.TIB, spt: s.SPT, tst: s.TST, waso: s.WASO, se: s.SE, sme: s.SME, sfi: s.SFI, sol: s.SOL, sol5: s.SOL_5min,
      latRem: s.Lat_REM ?? NaN, deep: s.DEEP ?? NaN, rem: s.REM ?? NaN, light: s.LIGHT ?? NaN, ...x, staged: 'LIGHT' in s });
  } else {
    const m = ep.summary || {};
    const tib = (ep.wake - ep.onset) / 60000;
    const tst = isNum(m.asleep) ? m.asleep : tib;
    // in-bed-only sources (iPhone Bedtime) have no asleep minutes: efficiency unknown
    Object.assign(o, { tib, spt: tib, tst, inBedOnly: !isNum(m.asleep), waso: isNum(m.awake) ? m.awake : NaN, se: isNum(m.asleep) ? (100 * tst) / tib : NaN, sme: NaN, sfi: NaN, sol: NaN, sol5: NaN,
      latRem: NaN, deep: NaN, rem: NaN, light: NaN, remLatencyAasm: NaN, deepFirstThirdPct: NaN, awakenings5: NaN, stageShiftIndex: NaN, sleepStability: NaN });
  }
  // device summary stage minutes (WHOOP gives totals without timing)
  const m = ep.summary || {};
  for (const k of ['deep', 'rem', 'light']) if (!isNum(o[k]) && isNum(m[k])) o[k] = m[k];
  o.soL = soL; o.seL = seL; o.sd = seL - soL;
  o.msL = (soL + seL) / 2;
  o.msClockH = clockH(o.msL);
  o.onsetClockH = clockH(soL); o.wakeClockH = clockH(seL);
  return o;
}

// ---------------------------------------------------------------------------
// Minute-level sleep/wake series + Sleep Regularity Index
// ---------------------------------------------------------------------------

/**
 * Rasterise episodes into a local-time minute series starting at local midnight.
 * state: 1 = sleep, 0 = wake, -1 = missing. A minute is missing unless it lies in
 * a "covered" noon-to-noon window (12:00 on D-1 to 12:00 on D) for a night D that
 * the device recorded. Within an episode with stage segments, sleep = SPT minus
 * wake bouts longer than `wakeBoutMaxMin` (GGIR SRI2 rule, default 30 min); wake
 * before the first / after the last sleep segment is wake. Without segments the
 * whole episode is sleep. A minute is sleep when >= 30 s of it is sleep.
 * @param {Episode[]} episodes (any sources; caller filters)
 * @param {{wakeBoutMaxMin?:number, fromDate?:string, toDate?:string}} [o]
 * @returns {{day0:string, state:Int8Array, nDays:number}}
 */
export function minuteSeries(episodes, o = {}) {
  const wb = o.wakeBoutMaxMin ?? 30;
  const eps = episodes.filter((e) => (!o.fromDate || e.date >= o.fromDate) && (!o.toDate || e.date <= o.toDate));
  if (!eps.length) return { day0: null, state: new Int8Array(0), nDays: 0 };
  const lo = Math.min(...eps.map((e) => Math.floor(localMin(e.onset, e.off) / DAY))) ;
  const nightDays = new Set(eps.filter((e) => !e.nap).map((e) => Math.floor(Date.parse(e.date + 'T00:00:00Z') / 86400000)));
  const hi = Math.max(...eps.map((e) => Math.floor(localMin(e.wake, e.off) / DAY)));
  const nDays = hi - lo + 1;
  const N = nDays * DAY;
  const sec = new Float32Array(N); // sleep seconds per minute
  const valid = new Uint8Array(N);
  for (const d of nightDays) {
    const a = (d - lo) * DAY - 720, b = (d - lo) * DAY + 720;
    for (let i = Math.max(0, a); i < Math.min(N, b); i++) valid[i] = 1;
  }
  const addSleep = (l0, l1) => { // local minutes, fractional
    const base = lo * DAY;
    let x = l0 - base; const y = l1 - base;
    while (x < y) {
      const m = Math.floor(x); if (m >= N) break;
      const nx = Math.min(y, m + 1);
      if (m >= 0) sec[m] += (nx - x) * 60;
      x = nx;
    }
  };
  for (const e of eps) {
    const ol = localMin(e.onset, e.off);
    if (!e.segs || !e.segs.length) { addSleep(ol, localMin(e.wake, e.off)); continue; }
    const segs = e.segs.slice().sort((a, b) => a.s - b.s);
    const isS = (s) => s.stage !== 'awake';
    const fi = segs.findIndex(isS); if (fi < 0) continue;
    let li = segs.length - 1; while (!isS(segs[li])) li--;
    // runs of wake inside SPT
    let i = fi;
    while (i <= li) {
      const sg = segs[i];
      if (isS(sg)) { addSleep(localMin(sg.s, e.off), localMin(sg.e, e.off)); i++; continue; }
      let j = i; while (j <= li && !isS(segs[j])) j++;
      const ws = segs[i].s, we = segs[j - 1].e;
      if ((we - ws) / 60000 <= wb) addSleep(localMin(ws, e.off), localMin(we, e.off));
      i = j;
    }
  }
  const state = new Int8Array(N);
  for (let k = 0; k < N; k++) state[k] = valid[k] ? (sec[k] >= 30 ? 1 : 0) : -1;
  return { day0: new Date(lo * 86400000).toISOString().slice(0, 10), state, nDays };
}

/**
 * Pooled SRI (Phillips 2017; mengelhard/sri calculate_sri): -100 + 200 * share of
 * valid minute pairs 24 h apart in the same state. Missing minutes (-1/NaN) skip.
 * @param {ArrayLike<number>} state 1 sleep, 0 wake, -1/NaN missing
 * @param {number} [epd=1440] epochs per day
 * @returns {{sri:number, nPairs:number}}
 */
export function sriPooled(state, epd = DAY) {
  let n = 0, same = 0;
  for (let i = 0; i + epd < state.length; i++) {
    const a = state[i], b = state[i + epd];
    if (!(a >= 0) || !(b >= 0)) continue;
    n++; if (a === b) same++;
  }
  return { sri: n ? (200 * same) / n - 100 : NaN, nPairs: n };
}

/**
 * R >= 4.0 round(x, digits): the closer of the two decimal candidates, ties to
 * even (src/nmath/fround.c). Needed to reproduce GGIR's rounded outputs exactly.
 * @param {number} x
 * @param {number} d digits
 */
export function rRound(x, d) {
  if (!isNum(x)) return x;
  const sgn = x < 0 ? -1 : 1, ax = Math.abs(x), p = 10 ** d;
  const x10 = ax * p, i10 = Math.floor(x10);
  const xd = i10 / p, xu = Math.ceil(x10) / p;
  const du = xu - ax, dd = ax - xd;
  return sgn * (du < dd || (du === dd && i10 % 2 === 1) ? xu : xd);
}

/**
 * GGIR SRI (CalcSleepRegularityIndex + g.part6 summary, Apache-2.0). The series
 * must start at local midnight; each consecutive calendar-day pair gets
 * SRI_i = round(-100 + 200/(M - skipped) * same, 3) and
 * frac_valid_i = round((M - skipped)/M, 4); the summary is the frac_valid-weighted
 * mean over pairs with frac_valid > includeCrit (GGIR default 2/3).
 * GGIR returns NA when there are fewer than 3 days (NR <= 1).
 * @param {ArrayLike<number>} state
 * @param {{epd?:number, includeCrit?:number, day0?:string}} [o]
 * @returns {{sri:number, nDayPairs:number, perDay:{date:string|null, sri:number, fracValid:number}[]}}
 */
export function sriGGIR(state, o = {}) {
  const M = o.epd ?? DAY, crit = o.includeCrit ?? 2 / 3;
  const nDays = Math.ceil(state.length / M), NR = nDays - 1;
  const perDay = [];
  if (!(NR > 1)) return { sri: NaN, nDayPairs: 0, perDay };
  const d0 = o.day0 ? Date.parse(o.day0 + 'T00:00:00Z') : null;
  const rnd = rRound;
  for (let i = 0; i < NR; i++) {
    let same = 0, skip = 0;
    for (let k = 0; k < M; k++) {
      const a = state[i * M + k], b = state[(i + 1) * M + k];
      if (!(a >= 0) || !(b >= 0)) { skip++; continue; }
      if (a === b) same++;
    }
    const frac = rnd((M - skip) / M, 4);
    const s = M !== skip ? rnd(-100 + (200 / (M - skip)) * same, 3) : 0;
    perDay.push({ date: d0 != null ? new Date(d0 + i * 86400000).toISOString().slice(0, 10) : null, sri: s, fracValid: frac });
  }
  const inc = perDay.filter((p) => p.fracValid > crit);
  const wsum = inc.reduce((a, p) => a + p.fracValid, 0);
  return { sri: inc.length ? inc.reduce((a, p) => a + p.sri * p.fracValid, 0) / wsum : NaN, nDayPairs: inc.length, perDay };
}

/**
 * mengelhard/sri calculate_midpoint(): circular mean sleep epoch over full days.
 * Missing values are ignored (nansum). Returns clock hours [0,24).
 * @param {ArrayLike<number>} state
 * @param {number} [epd=1440]
 */
export function sleepMidpoint(state, epd = DAY) {
  let S = 0, C = 0;
  const n = Math.floor(state.length / epd) * epd;
  for (let i = 0; i < n; i++) {
    const v = state[i]; if (!(v > 0)) continue;
    const ang = ((i % epd) * 2 * Math.PI) / epd;
    S += Math.sin(ang) * v; C += Math.cos(ang) * v;
  }
  const tm = Math.floor((epd * Math.atan2(S, C)) / (2 * Math.PI)); // floor-division like numpy //
  return (((tm % epd) + epd) % epd) * (24 / epd);
}

// ---------------------------------------------------------------------------
// MCTQ (ropensci/mctq, MIT) - all times in seconds of the day [0, 86400)
// ---------------------------------------------------------------------------
const D_S = 86400;
const cyc = (x) => { const s = Math.sign(x); const r = Math.abs(x) % D_S; return s < 0 ? D_S - r : r; }; // cycle_time(reverse=TRUE)

/** mctq::sdu - sleep duration from onset `so` to end `se` (s), cycled over 24 h. */
export const sdu = (so, se) => cyc(se - so);
/** mctq::msl - local mid-sleep = so + sd/2 (s, cycled). */
export const msl = (so, sdur) => cyc(so + sdur / 2);
/** mctq::sd_week - weekly mean sleep duration with `wd` workdays. */
export const sdWeek = (sdW, sdF, wd = 5) => (sdW * wd + sdF * (7 - wd)) / 7;
/** mctq::sd_overall */
export const sdOverall = (sdW, sdF, nW, nF) => (sdW * nW + sdF * nF) / (nW + nF);
/**
 * mctq::msf_sc - chronotype (MSF corrected for oversleep on free days).
 * @returns {number} seconds of day, NaN if alarm used on free days.
 */
export function msfSc(msf, sdW, sdF, sdWk, alarmF = false) {
  if (alarmF) return NaN;
  if (sdF <= sdW) return msf;
  const sc = cyc(sdF - sdWk) / 2;
  return cyc(msf - sc);
}
/**
 * mctq::shorter_int - shorter clock interval between two times of day.
 * @returns {{start:number, len:number}} seconds
 */
export function shorterInterval(x, y) {
  let a = x, b = y; if (a > b) [a, b] = [b, a];
  if (a === b) return { start: a, len: 0 };
  const i1 = b - a, i2 = a + D_S - b;
  return i1 <= i2 ? { start: a, len: i1 } : { start: b, len: i2 };
}
/** mctq::sjl (method "shorter"); abs=false gives sjl_rel (positive = later on free days). */
export function sjl(msw, msf, abs = true) {
  const it = shorterInterval(msw, msf);
  const out = msw === msf ? it.len : it.start === msw ? it.len : -it.len;
  return abs ? Math.abs(out) : out;
}
/** mctq::sjl_sc - Jankowski (2017) sleep-corrected social jetlag. */
export function sjlSc(soW, seW, soF, seF, abs = true) {
  const sdW = sdu(soW, seW), sdF = sdu(soF, seF);
  const diff = sjl(seW, seF, false);
  return sdW > sdF && diff >= 0 ? sjl(seW, seF, abs) : sjl(soW, soF, abs);
}

/** Circular mean of clock times (seconds of day). */
export function circMeanSec(xs) {
  let S = 0, C = 0, n = 0;
  for (const x of xs) if (isNum(x)) { const a = (2 * Math.PI * x) / D_S; S += Math.sin(a); C += Math.cos(a); n++; }
  return n ? cyc((Math.atan2(S, C) * D_S) / (2 * Math.PI)) : NaN;
}

/**
 * MCTQ-style chronotype & social jetlag from measured nights.
 * Work night = night whose wake day is Mon-Fri (sleep before a workday), free =
 * wake on Sat/Sun, unless `isWorkNight(night)` is given. Typical onset/offset are
 * circular means; durations arithmetic means; then the mctq formulas apply.
 * @param {Object[]} nights nightMetrics() outputs (main sleeps)
 * @param {{wd?:number, alarmF?:boolean, isWorkNight?:(n:Object)=>boolean}} [o]
 */
export function mctqFromNights(nights, o = {}) {
  const wd = o.wd ?? 5;
  const isW = o.isWorkNight || ((n) => { const dow = new Date(n.date + 'T00:00:00Z').getUTCDay(); return dow >= 1 && dow <= 5; });
  const W = nights.filter((n) => !n.nap && isW(n)), F = nights.filter((n) => !n.nap && !isW(n));
  if (W.length < 2 || F.length < 1) return null;
  const agg = (L) => ({ so: circMeanSec(L.map((n) => mod24(n.soL / 60) * 3600)), se: circMeanSec(L.map((n) => mod24(n.seL / 60) * 3600)), sd: mean(L.map((n) => n.sd * 60)) });
  const w = agg(W), f = agg(F);
  const msw = msl(w.so, w.sd), msf = msl(f.so, f.sd);
  const sdWk = sdWeek(w.sd, f.sd, wd);
  return {
    nWork: W.length, nFree: F.length, soW: w.so, seW: w.se, sdW: w.sd, soF: f.so, seF: f.se, sdF: f.sd,
    msw, msf, sdWeek: sdWk, msfSc: msfSc(msf, w.sd, f.sd, sdWk, !!o.alarmF),
    sjlRel: sjl(msw, msf, false), sjl: sjl(msw, msf, true), sjlScRel: sjlSc(w.so, w.se, f.so, f.se, false), sjlSc: sjlSc(w.so, w.se, f.so, f.se, true),
  };
}

// ---------------------------------------------------------------------------
// Composite Phase Deviation (Fischer 2016; nocturn formula, MIT)
// ---------------------------------------------------------------------------

/**
 * CPD = mean over nights of sqrt(mistiming^2 + irregularity^2) (hours), with
 * mistiming = reference - MS_i and irregularity = MS_i - MS_{i-1} (both wrapped to
 * +/-12 h). The first night (no predecessor) is excluded, as in nocturn
 * (na.rm). With requireConsecutive, a night whose predecessor is not the previous
 * calendar night is also excluded.
 * @param {{date:string, msClockH:number}[]} nights sorted or not
 * @param {{reference:number, requireConsecutive?:boolean}} o reference = chronotype clock hours (e.g. MSFsc)
 */
export function cpd(nights, o) {
  const L = nights.filter((n) => isNum(n.msClockH)).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  const rc = o.requireConsecutive ?? true;
  const per = [];
  for (let i = 0; i < L.length; i++) {
    const x = wrap12(o.reference - L[i].msClockH);
    let y = NaN;
    if (i > 0 && (!rc || Date.parse(L[i].date) - Date.parse(L[i - 1].date) === 86400000)) y = wrap12(L[i].msClockH - L[i - 1].msClockH);
    per.push({ date: L[i].date, mistiming: x, irregularity: y, cpd: isNum(y) ? Math.sqrt(x * x + y * y) : NaN });
  }
  const ok = per.filter((p) => isNum(p.cpd));
  return { cpd: ok.length ? mean(ok.map((p) => p.cpd)) : NaN, mistiming: mean(ok.map((p) => Math.abs(p.mistiming))), irregularity: mean(ok.map((p) => Math.abs(p.irregularity))), n: ok.length, perNight: per };
}

// ---------------------------------------------------------------------------
// Sleep-health score (documented composite)
// ---------------------------------------------------------------------------

const lin = (x, x0, x1) => clamp01((x - x0) / (x1 - x0));
/**
 * Sleep-health score 0-100 = equal-weight mean of the available components
 * (Buysse 2014: sleep health is multidimensional; RU-SATED sums dimensions equally).
 * Each component is 0..1:
 *  - duration (TST h): 1 within NSF "recommended" 7-9 h (Hirshkowitz 2015, ages
 *    18-64); 0.5 at the edge of "may be appropriate" (6 h low; 11 h if age < 26,
 *    else 10 h); 0 one hour beyond that; linear in between.
 *  - efficiency (SE %): 1 at >= 85 %, 0 at <= 74 % (Ohayon 2017 good/poor cut-offs).
 *  - continuity: mean of WASO (1 at <= 20 min, 0 at >= 50 min) and awakenings
 *    > 5 min (1 at <= 1, 0 at >= 4) (Ohayon 2017; WASO cut-off approximate).
 *  - timing: mid-sleep within 02:00-04:00 = 1 (Buysse 2014 RU-SATED), linear to 0
 *    two hours outside that window.
 *  - regularity: SRI, 0 at <= 60, 1 at >= 87 (approx. least- vs most-regular
 *    quintiles of UK Biobank, Windred 2024).
 * @param {{tstH?:number, se?:number, waso?:number, awakenings5?:number, msClockH?:number, sri?:number, ageY?:number}} m
 * @returns {{score:number|null, components:Object<string,number|null>}}
 */
export function sleepHealthScore(m) {
  const hiMay = (m.ageY ?? 30) < 26 ? 11 : 10;
  const c = {};
  if (isNum(m.tstH)) { const h = m.tstH; c.duration = h < 7 ? (h >= 6 ? 0.5 + 0.5 * (h - 6) : clamp01(0.5 * (h - 5))) : h <= 9 ? 1 : h <= hiMay ? 1 - (0.5 * (h - 9)) / (hiMay - 9) : clamp01(0.5 - 0.5 * (h - hiMay)); }
  if (isNum(m.se)) c.efficiency = lin(m.se, 74, 85);
  const cont = [isNum(m.waso) ? 1 - lin(m.waso, 20, 50) : NaN, isNum(m.awakenings5) ? 1 - lin(m.awakenings5, 1, 4) : NaN].filter(isNum);
  if (cont.length) c.continuity = mean(cont);
  if (isNum(m.msClockH)) { const h = wrap12(m.msClockH); const dist = h < 2 ? 2 - h : h > 4 ? h - 4 : 0; c.timing = clamp01(1 - dist / 2); }
  if (isNum(m.sri)) c.regularity = lin(m.sri, 60, 87);
  const v = Object.values(c);
  return { score: v.length ? Math.round(100 * mean(v)) : null, components: Object.fromEntries(Object.entries(c).map(([k, x]) => [k, r1(x, 2)])) };
}

// ---------------------------------------------------------------------------
// summarize()
// ---------------------------------------------------------------------------

const CAVEATS = {
  WHOOP: 'WHOOP (wrist PPG + accelerometer): sleep vs wake is reliable, wake detection and stage timing less so; the Apple Health export only carries asleep/awake, so REM latency and deep-in-first-third are unavailable and stage minutes are WHOOP totals.',
  Fitbit: 'Fitbit via Google Health: 4-stage hypnogram (light/deep/rem/awake) from accelerometer + heart-rate variability; consumer devices agree only moderately with polysomnography on stages (Chinoy 2021) and tend to under-count wake.',
  iPhone: 'iPhone "In bed" comes from the Bedtime schedule / phone use, not physiology: regularity reflects the schedule, not measured sleep.',
};

function periodBlock(src, eps, ageY, windowDays, endDate) {
  const from = new Date(Date.parse(endDate) - (windowDays - 1) * 86400000).toISOString().slice(0, 10);
  const inWin = eps.filter((e) => e.date >= from && e.date <= endDate);
  const mains = inWin.filter((e) => !e.nap);
  if (mains.length < 3) return null;
  const nights = mains.map(nightMetrics);
  const ms = minuteSeries(inWin, { wakeBoutMaxMin: 30 });
  const g = sriGGIR(ms.state, { day0: ms.day0 });
  const p = sriPooled(ms.state);
  const mc = mctqFromNights(nights);
  const ref = mc && isNum(mc.msfSc) ? mc.msfSc / 3600 : circMeanSec(nights.map((n) => n.msClockH * 3600)) / 3600;
  const c = cpd(nights, { reference: ref, requireConsecutive: true });
  const tstH = mean(nights.map((n) => n.tst)) / 60;
  const staged = nights.filter((n) => n.staged), withHyp = nights.filter((n) => n.hasHyp);
  const avg = (k) => mean(nights.map((n) => n[k]));
  const avgS = (k) => mean(staged.map((n) => n[k]));
  const avgH = (k) => mean(withHyp.map((n) => n[k]));
  const score = sleepHealthScore({ tstH, se: avg('se'), waso: avg('waso'), awakenings5: avgH('awakenings5'), msClockH: circMeanSec(nights.map((n) => n.msClockH * 3600)) / 3600, sri: g.sri, ageY });
  return {
    // SRI needs >= ~7 consecutive days to be stable (Phillips 2017 used 30; GGIR reports n day-pairs)
    from, to: endDate, nights: nights.length, sri: r1(g.sri), sriPooled: r1(p.sri), sriDayPairs: g.nDayPairs, sriReliable: g.nDayPairs >= 6,
    cpdH: r1(c.cpd, 2), cpdMistimingH: r1(c.mistiming, 2), cpdIrregularityH: r1(c.irregularity, 2), cpdReference: mc && isNum(mc.msfSc) ? 'MSFsc' : 'mean mid-sleep',
    midsleep: fmtClock(circMeanSec(nights.map((n) => n.msClockH * 3600)) / 3600), midsleepSdH: r1(sd(nights.map((n) => wrap12(n.msClockH - ref))), 2),
    mctq: mc ? { nWork: mc.nWork, nFree: mc.nFree, msw: fmtClock(mc.msw / 3600), msf: fmtClock(mc.msf / 3600), msfSc: fmtClock(mc.msfSc / 3600),
      sdWorkH: r1(mc.sdW / 3600, 2), sdFreeH: r1(mc.sdF / 3600, 2), sdWeekH: r1(mc.sdWeek / 3600, 2), sjlRelH: r1(mc.sjlRel / 3600, 2), sjlScH: r1(mc.sjlScRel / 3600, 2) } : null,
    tstH: r1(tstH, 2), inBedOnly: nights.every((n) => n.inBedOnly), se: r1(avg('se')), waso: r1(avg('waso')), sol: r1(avgH('sol')), sfi: r1(avgH('sfi'), 2),
    deepMin: r1(avg('deep')), remMin: r1(avg('rem')), remLatencyAasm: r1(avgS('remLatencyAasm')), deepFirstThirdPct: r1(avgS('deepFirstThirdPct')),
    awakenings5: r1(avgH('awakenings5'), 2), stageShiftIndex: r1(avgS('stageShiftIndex'), 1), stagedNights: staged.length,
    score: score.score, scoreComponents: score.components,
  };
}

/**
 * Compact, JSON-serialisable sleep summary for the UI.
 * @param {{bundle?:Object, episodes?:Episode[], appleSleepCsv?:string, whoopSleepsCsv?:string,
 *          windowDays?:number, recentNights?:number, ageY?:number}} input
 */
export function summarize(input = {}) {
  try {
    let eps = Array.isArray(input.episodes) ? input.episodes.slice() : [];
    if (input.bundle) eps = mergeEpisodes(eps, episodesFromBundle(input.bundle));
    if (input.appleSleepCsv) eps = mergeEpisodes(eps, episodesFromSegments(segmentsFromAppleSleepCsv(input.appleSleepCsv)));
    if (input.whoopSleepsCsv) eps = mergeEpisodes(eps, episodesFromWhoopSleepsCsv(input.whoopSleepsCsv));
    const bd = input.bundle && input.bundle.profile && input.bundle.profile.birthDate;
    const ageY = input.ageY ?? (bd ? (Date.now() - Date.parse(bd)) / (365.25 * 86400000) : undefined);
    const windowDays = input.windowDays ?? 28;
    if (!eps.length) return { ok: false, reason: 'no sleep episodes', sources: SOURCES.map((s) => s.repo) };
    const bySrc = {};
    for (const e of eps) (bySrc[e.src] ||= []).push(e);
    const sources = {};
    for (const [src, list] of Object.entries(bySrc)) {
      const mains = list.filter((e) => !e.nap);
      if (mains.length < 3) continue;
      const last = mains[mains.length - 1].date, first = mains[0].date;
      const allDays = Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1;
      sources[src] = {
        firstNight: first, lastNight: last, nightsTotal: mains.length,
        recent: periodBlock(src, list, ageY, windowDays, last),
        allTime: periodBlock(src, list, ageY, allDays, last),
        caveat: CAVEATS[src] || '',
      };
    }
    const order = Object.entries(sources).sort((a, b) => (a[1].lastNight < b[1].lastNight ? 1 : -1));
    if (!order.length) return { ok: false, reason: 'fewer than 3 nights per device', sources: SOURCES.map((s) => s.repo) };
    const [hs, H] = order[0];
    const R = H.recent || H.allTime;
    // nightly list (headline device, last N nights) with nightly score (regularity = trailing 7-day SRI)
    const hl = bySrc[hs];
    const mains = hl.filter((e) => !e.nap);
    const recentN = mains.slice(-(input.recentNights ?? 14));
    const recent = recentN.map((ep) => {
      const n = nightMetrics(ep);
      const from7 = new Date(Date.parse(n.date) - 6 * 86400000).toISOString().slice(0, 10);
      const ms7 = minuteSeries(hl, { fromDate: from7, toDate: n.date });
      const s7 = sriGGIR(ms7.state, { day0: ms7.day0 }).sri;
      const sc = sleepHealthScore({ tstH: n.tst / 60, se: n.se, waso: n.waso, awakenings5: n.awakenings5, msClockH: n.msClockH, sri: s7, ageY });
      return { d: n.date, src: n.src, tstH: r1(n.tst / 60, 2), se: r1(n.se), waso: r1(n.waso), sol: r1(n.sol), onset: fmtClock(n.onsetClockH), wake: fmtClock(n.wakeClockH),
        midsleep: fmtClock(n.msClockH), deepMin: r1(n.deep), remMin: r1(n.rem), remLatencyAasm: r1(n.remLatencyAasm), deepFirstThirdPct: r1(n.deepFirstThirdPct),
        awakenings5: isNum(n.awakenings5) ? n.awakenings5 : null, sri7: r1(s7), score: sc.score };
    });
    const sjlH = R.mctq ? R.mctq.sjlRelH : null;
    const explain = [
      `Sleep Regularity Index ${R.sri ?? 'n/a'} / 100 over ${R.from}..${R.to} (${hs}): chance of being in the same sleep/wake state at any minute 24 h apart (100 = identical days, ~81 is the UK Biobank median).`,
      R.cpdH != null ? `Composite Phase Deviation ${R.cpdH} h: average distance of each night's mid-sleep from your chronotype and from the previous night (lower = steadier rhythm).` : null,
      R.mctq ? `Chronotype (MSFsc) ${R.mctq.msfSc}; social jetlag ${sjlH} h (free-day mid-sleep minus workday mid-sleep; weekends assumed free).` : null,
      `Typical mid-sleep ${R.midsleep}, ${R.tstH} h asleep, efficiency ${R.se}%.`,
      R.score != null ? `Sleep-health score ${R.score}/100 = equal mix of duration, efficiency, continuity, timing and regularity (Buysse 2014; NSF thresholds).` : null,
    ].filter(Boolean);
    return {
      ok: true, headlineSource: hs, windowDays,
      headline: { score: R.score, sri: R.sri, cpdH: R.cpdH, sjlH, msfSc: R.mctq ? R.mctq.msfSc : null, midsleep: R.midsleep, tstH: R.tstH, se: R.se, components: R.scoreComponents },
      explain, sources, recent,
      caveats: [
        'Device-scored sleep, not polysomnography; work/free days inferred from weekday (Mon-Fri wake = workday).',
        'Daytime naps are counted as wake unless the device logged them (WHOOP naps only via sleeps.csv).',
        ...order.map(([s]) => CAVEATS[s]).filter(Boolean),
      ],
      refs: SOURCES.map((s) => ({ repo: s.repo, url: s.url, license: s.license })),
    };
  } catch (err) {
    return { ok: false, reason: String(err && err.message || err) };
  }
}
