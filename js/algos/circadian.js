/**
 * Pulse - circadian rhythm & rest-activity analysis (js/algos/circadian.js)
 * ==========================================================================
 * Dependency-free ES module. Aggregates four established open-source circadian
 * toolkits, ported to JavaScript and numerically validated against the original
 * libraries (see tools/validate/circadian.mjs + circadian.py, rerunnable).
 *
 * 1) ghammad/pyActigraphy  (GPL-3.0, https://github.com/ghammad/pyActigraphy)
 *    Non-parametric rest-activity metrics: IS, IV, L5, M10 (+ onset times), RA,
 *    and the Sleep Regularity Index (SRI). Because pyActigraphy is GPL-3.0, NO
 *    code was copied or translated: the functions below are re-implemented from
 *    the published definitions (Witting et al. 1990; Van Someren et al. 1997/99;
 *    Phillips et al. 2017) and from pyActigraphy's documented conventions
 *    (pandas var() with ddof=1 for IS, cyclic 24 h profile for L5/M10, SRI as the
 *    mean over clock-times of the probability that epochs 24 h apart agree).
 *    Paper: Hammad G. et al. (2021) "pyActigraphy: Open-source python package for
 *    actigraphy data visualization and analysis". PLoS Comput Biol 17(10):e1009514.
 *
 * 2) mmoskon/CosinorPy  (MIT, Copyright (c) 2020 Miha Moskon)
 *    Single-component cosinor with delta-method CIs (cosinor1.test_cosinor_single,
 *    amp_acr "corrected" acrophase as in cosinor2) and multi-component cosinor
 *    (cosinor.fit_me + evaluate_rhythm_params + calculate_statistics).
 *    Translated from the MIT-licensed Python source (attribution kept here; MIT
 *    permission notice: "Permission is hereby granted, free of charge, to any
 *    person obtaining a copy of this software ... The above copyright notice and
 *    this permission notice shall be included in all copies or substantial
 *    portions of the Software.").
 *    Paper: Moskon M. (2020) "CosinorPy: a python package for cosinor-based
 *    rhythmometry". BMC Bioinformatics 21:485. Cornelissen G. (2014) Theor Biol
 *    Med Model 11:16.
 *
 * 3) ropensci/mctq  (MIT, Copyright (c) 2025 Daniel Vartanian; rOpenSci peer-reviewed)
 *    Munich ChronoType Questionnaire computations: msl (mid-sleep), sd_week,
 *    msf_sc (chronotype = mid-sleep on free days corrected for sleep debt), sjl
 *    (social jetlag, "shorter" method). Translated from the MIT-licensed R source.
 *    Paper: Roenneberg T. et al. (2003) J Biol Rhythms 18:80-90; Roenneberg T. et
 *    al. (2012) Curr Biol 22:939-943 (social jetlag).
 *
 * 4) Arcascope/circadian  (MIT, Copyright (c) 2023 Kevin Hannay)
 *    Hannay19 single-population macroscopic circadian pacemaker model, RK4 solver
 *    and CBTmin/DLMO marker extraction (models.Hannay19.derv / integrate / cbt /
 *    dlmos). Translated from the MIT-licensed Python source. Steps-as-light input
 *    follows the package CLI (light = multiplier x steps per minute).
 *    Papers: Hannay K.M., Booth V., Forger D.B. (2019) "Macroscopic models for
 *    human circadian rhythms". J Biol Rhythms 34(6):658-671. Huang Y. et al.
 *    (2021) "Predicting circadian phase across populations: a comparison of
 *    mathematical models and wearable devices". Sleep 44(10):zsab126.
 *
 * Reviewed but not ported: wadpac/GGIR (Apache-2.0) works on raw accelerometry
 * (g-units, ENMO); its IS/IV/L5M5 follow the same definitions as above, so it adds
 * nothing for hourly step/HR data. Algorithms that need raw accelerometer or
 * beat-to-beat data (GGIR HDCZA sleep detection, pyActigraphy Cole-Kripke/Sadeh,
 * kRA/kAR fragmentation at 1-min) are out of scope: those inputs do not exist here.
 *
 * Time convention: every timestamp is converted to LOCAL WALL-CLOCK milliseconds
 * (wall time expressed as if it were UTC, "locMs"), so hour-of-day = clock time
 * and Date#getUTC* getters read local clock fields. Series always start at a
 * local midnight.
 * IMPORTANT: Apple Health exports print every record in the exporting phone's
 * current offset (all "+0100" here, even in summer and while living in Toronto).
 * Circadian clock times are only meaningful after re-localising with the time-zone
 * history (HKTimeZone metadata in export.xml + WHOOP "Cycle timezone"):
 * tzTimelineFromSamples() -> makeLocalizer() -> pass `localize` to the builders.
 *
 * Validation (tools/validate/circadian.mjs): 23 series x {IS, IV, L5, M10, onsets, RA,
 * 1- and 2-component cosinor}, 7 SRI series, 527 find_peaks indices, 2 Hannay19
 * trajectories (16k states, 130 DLMOs) and 61 MCTQ rows agree with the original
 * libraries to <= 5e-7 absolute (most <= 1e-12). Known non-reproducible corner: when
 * find_peaks(distance) meets exactly tied peak heights, numpy's unstable argsort picks
 * the survivor; this never happens on continuous model output.
 */

/* ------------------------------------------------------------------------ */
/* Provenance                                                                */
/* ------------------------------------------------------------------------ */

/** Upstream repositories this module ports (stars checked 2026-12-05 via gh api). */
export const SOURCES = [
  {
    repo: 'ghammad/pyActigraphy',
    url: 'https://github.com/ghammad/pyActigraphy',
    stars: 170,
    license: 'GPL-3.0 (re-implemented from paper/docs, no code copied)',
    paper: 'Hammad et al. 2021, PLoS Comput Biol 17:e1009514; Witting 1990; Van Someren 1999; Phillips 2017 (SRI)',
    what: 'IS, IV, L5/M10 + onsets, RA, Sleep Regularity Index',
  },
  {
    repo: 'mmoskon/CosinorPy',
    url: 'https://github.com/mmoskon/CosinorPy',
    stars: 26,
    license: 'MIT (translated, attribution kept)',
    paper: 'Moskon 2020, BMC Bioinformatics 21:485; Cornelissen 2014, Theor Biol Med Model 11:16',
    what: 'Cosinor MESOR/amplitude/acrophase with CIs and p-values; multi-component cosinor',
  },
  {
    repo: 'ropensci/mctq',
    url: 'https://github.com/ropensci/mctq',
    stars: 15,
    license: 'MIT (translated, attribution kept)',
    paper: 'Roenneberg et al. 2003, J Biol Rhythms 18:80; Roenneberg et al. 2012, Curr Biol 22:939',
    what: 'Chronotype MSFsc (mid-sleep on free days, sleep-debt corrected) and social jetlag',
  },
  {
    repo: 'Arcascope/circadian',
    url: 'https://github.com/Arcascope/circadian',
    stars: 18,
    license: 'MIT (translated, attribution kept)',
    paper: 'Hannay, Booth & Forger 2019, J Biol Rhythms 34:658; Huang et al. 2021, Sleep 44:zsab126',
    what: 'Hannay19 circadian pacemaker model driven by steps -> estimated DLMO / CBTmin',
  },
];

const HOUR = 3600000;
const DAY = 86400000;
const TWO_PI = 2 * Math.PI;

/* ------------------------------------------------------------------------ */
/* Preprocessing: timestamps, CSV, binning                                   */
/* ------------------------------------------------------------------------ */

/**
 * Parse a timestamp to local wall-clock ms ("locMs").
 * - "2025-09-12 16:22:58 +0100" (Apple Health export): wall clock fields kept.
 * - "2026-11-04 01:58:33" (no zone, e.g. WHOOP): taken as wall clock.
 * - "2026-12-04T00:37:00Z" / ISO with offset: converted to the device's local zone.
 * @param {string|number} s
 * @returns {number} locMs or NaN
 */
export function parseLocalTs(s) {
  if (typeof s === 'number') return s;
  if (!s) return NaN;
  const str = String(s).trim();
  // Fast path: "YYYY-MM-DD HH:MM:SS[ +ZZZZ]"
  if (str.length >= 19 && str[10] === ' ') {
    const y = +str.slice(0, 4), mo = +str.slice(5, 7), d = +str.slice(8, 10);
    const h = +str.slice(11, 13), mi = +str.slice(14, 16), se = +str.slice(17, 19);
    return Date.UTC(y, mo - 1, d, h, mi, se);
  }
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(str) && str.includes('T')) {
    const dt = new Date(str);
    if (isNaN(dt)) return NaN;
    return Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate(), dt.getHours(), dt.getMinutes(), dt.getSeconds());
  }
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?/.exec(str);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

/** @param {number} locMs @returns {string} 'YYYY-MM-DD' (local date) */
export function locDate(locMs) {
  return new Date(locMs).toISOString().slice(0, 10);
}

/**
 * Parse a timestamp that carries a zone ("... +0100", "...Z", "...+02:00") to UTC ms.
 * Returns NaN when the string has no zone information.
 * @param {string} s @returns {number}
 */
export function parseUtcTs(s) {
  if (typeof s !== 'string') return NaN;
  const str = s.trim();
  if (str.length >= 25 && str[10] === ' ' && (str[20] === '+' || str[20] === '-')) {
    const wall = parseLocalTs(str);
    const sign = str[20] === '-' ? -1 : 1;
    const off = sign * (+str.slice(21, 23) * 60 + +str.slice(23, 25));
    return wall - off * 60000;
  }
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(str) && str.includes('T')) return Date.parse(str);
  return NaN;
}

const fixedZoneRe = /^(?:UTC|GMT)\s*([+-])(\d{1,2}):?(\d{2})?$/i;
const fmtCache = new Map();
const offCache = new Map();
/**
 * Offset (minutes, local - UTC) of a zone at an instant. Zone = IANA name
 * ("America/Toronto"), fixed offset ("UTC+02:00", "GMT+0100") or "UTC"/"UTCZ".
 * @param {string} zone @param {number} utcMs @returns {number}
 */
export function zoneOffsetMinutes(zone, utcMs) {
  if (!zone || /^(UTC|GMT|UTCZ|Z)$/i.test(zone)) return 0;
  const m = fixedZoneRe.exec(zone);
  if (m) return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0));
  const key = zone + '|' + Math.floor(utcMs / HOUR);
  let off = offCache.get(key);
  if (off !== undefined) return off;
  let f = fmtCache.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { f = null; }
    fmtCache.set(zone, f);
  }
  if (!f) return 0;
  const t = Math.floor(utcMs / HOUR) * HOUR;
  const p = {};
  for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  off = Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - t) / 60000);
  if (offCache.size > 500000) offCache.clear();
  offCache.set(key, off);
  return off;
}

/**
 * Time-zone timeline from dated zone observations, e.g. Apple Health HKTimeZone
 * metadata ({t:'2022-03-01 23:10:00 +0100', zone:'America/Toronto'}) or WHOOP
 * "Cycle timezone". A switch is placed half-way between the last observation of
 * the old zone and the first of the new one.
 * @param {Array<{t:string|number, zone:string}>} samples
 * @returns {Array<[number,string]>} change points [utcMs, zone], sorted
 */
export function tzTimelineFromSamples(samples) {
  const s = (samples || []).map((x) => [typeof x.t === 'number' ? x.t : parseUtcTs(x.t), x.zone])
    .filter((x) => isFinite(x[0]) && x[1]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (!out.length) { out.push([-Infinity, s[i][1]]); continue; }
    if (out[out.length - 1][1] !== s[i][1]) out.push([(s[i - 1][0] + s[i][0]) / 2, s[i][1]]);
  }
  return out;
}

/**
 * Zone observations from WHOOP physiological_cycles.csv / sleeps.csv rows
 * ("Cycle start time" is local wall clock, "Cycle timezone" like "UTC+02:00").
 * @param {Array<Object<string,string>>} rows parsed CSV rows
 * @returns {Array<{t:number, zone:string}>}
 */
export function tzSamplesFromWhoop(rows) {
  const out = [];
  for (const r of rows || []) {
    const zone = r['Cycle timezone'], wall = parseLocalTs(r['Cycle start time']);
    if (!zone || !isFinite(wall) || /^UTCZ$/i.test(zone)) continue; // "UTCZ" = zone unknown
    out.push({ t: wall - zoneOffsetMinutes(zone, wall) * 60000, zone });
  }
  return out;
}

/**
 * Build a converter UTC ms -> local wall-clock ms ("locMs") from a timeline.
 * @param {Array<[number,string]>} [timeline] change points from tzTimelineFromSamples
 * @param {string} [defaultZone] used when the timeline is empty (default: device zone)
 * @returns {(utcMs:number)=>number}
 */
export function makeLocalizer(timeline, defaultZone) {
  const tl = timeline && timeline.length ? timeline : null;
  const dz = defaultZone || (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC');
  return (utc) => {
    let zone = dz;
    if (tl) {
      let lo = 0, hi = tl.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tl[mid][0] <= utc) lo = mid; else hi = mid - 1; }
      zone = tl[lo][1];
    }
    return utc + zoneOffsetMinutes(zone, utc) * 60000;
  };
}

/**
 * Timestamp -> locMs. With a localizer, zoned strings are converted to the true local
 * time of the place you were in; strings without zone are taken as wall clock.
 * @param {string|number} s @param {(utc:number)=>number} [localize]
 */
export function toLocMs(s, localize) {
  if (localize && typeof s === 'string') {
    const u = parseUtcTs(s);
    if (isFinite(u)) return localize(u);
  }
  return parseLocalTs(s);
}

/**
 * Minimal CSV parser for Apple Health record exports (start,end,value,unit,source).
 * Handles double-quoted fields. Returns objects keyed by header.
 * @param {string} text
 * @param {{filterSource?: (src:string)=>boolean}} [opts]
 * @returns {Array<Object<string,string>>}
 */
export function parseCsv(text, opts = {}) {
  const out = [];
  if (!text) return out;
  const lines = text.split(/\r?\n/);
  const header = splitCsvLine(lines[0]);
  const srcIdx = header.indexOf('source');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = line.indexOf('"') >= 0 ? splitCsvLine(line) : line.split(',');
    if (opts.filterSource && srcIdx >= 0 && !opts.filterSource(f[srcIdx])) continue;
    const o = {};
    for (let j = 0; j < header.length; j++) o[header[j]] = f[j];
    out.push(o);
  }
  return out;
}

function splitCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * @typedef {Object} Series
 * @property {number} t0          locMs of the first bin (a local midnight)
 * @property {number} binMinutes  bin width in minutes (divides 1440)
 * @property {Float64Array} values one value per bin, NaN = no data
 * @property {string} [kind]      'sum' | 'mean' | 'binary'
 * @property {Object<string,number>} [sourceBins] number of bins won by each source
 */

/**
 * Bin interval/sample records into a regular local-time series.
 * mode 'sum' (steps, energy): each record's value is spread over the bins its
 *   [start,end] overlaps, proportionally to overlap (as Arcascope readers.resample_df).
 *   Overlapping devices are de-duplicated by taking, per bin, the MAX of the
 *   per-source totals (phone + watch carried together would otherwise double count).
 * mode 'mean' (heart rate): each sample goes to the bin of its start time; per bin
 *   the mean of the source with the most samples in that bin is kept.
 * @param {Array<{start:string|number,end?:string|number,value:string|number,source?:string}>} records
 * Records longer than maxRecordMinutes (default 120) are skipped in 'sum' mode: e.g.
 * WHOOP writes one step record per ~24 h, which carries no time-of-day information and
 * would otherwise paint a flat 600 steps/h over the night.
 * @param {{binMinutes?:number, mode?:'sum'|'mean', localize?:(utc:number)=>number, maxRecordMinutes?:number}} [opts]
 *   localize: from makeLocalizer(); without it the export's printed wall clock is used.
 * @returns {Series|null}
 */
export function binRecords(records, opts = {}) {
  const binMinutes = opts.binMinutes || 60;
  const mode = opts.mode || 'sum';
  const maxRecMs = (opts.maxRecordMinutes ?? 120) * 60000;
  if (!records || !records.length) return null;
  const binMs = binMinutes * 60000;
  const n0 = records.length;
  const st = new Float64Array(n0), en = new Float64Array(n0), va = new Float64Array(n0);
  const srcId = new Int32Array(n0);
  const srcNames = [];
  const srcMap = new Map();
  let tmin = Infinity, tmax = -Infinity, k = 0;
  for (const r of records) {
    const s = toLocMs(r.start, opts.localize);
    const e = r.end != null && r.end !== '' ? toLocMs(r.end, opts.localize) : s;
    const v = +r.value;
    if (!isFinite(s) || !isFinite(v)) continue;
    if (mode === 'sum' && isFinite(e) && e - s > maxRecMs) continue;
    const src = r.source || '';
    let id = srcMap.get(src);
    if (id === undefined) { id = srcNames.length; srcMap.set(src, id); srcNames.push(src); }
    st[k] = s; en[k] = isFinite(e) && e > s ? e : s; va[k] = v; srcId[k] = id; k++;
    if (s < tmin) tmin = s;
    if (en[k - 1] > tmax) tmax = en[k - 1];
  }
  if (!k) return null;
  const t0 = Math.floor(tmin / DAY) * DAY;
  const tEnd = Math.ceil((tmax + 1) / DAY) * DAY;
  const nb = Math.round((tEnd - t0) / binMs);
  const ns = srcNames.length;
  const acc = new Float64Array(nb * ns);
  const cnt = new Float64Array(nb * ns);
  for (let i = 0; i < k; i++) {
    const s = st[i], e = en[i], v = va[i], sid = srcId[i];
    if (mode === 'mean' || e <= s) {
      const b = Math.floor((s - t0) / binMs);
      acc[b * ns + sid] += v; cnt[b * ns + sid] += 1;
      continue;
    }
    const dur = e - s;
    let b = Math.floor((s - t0) / binMs);
    const bLast = Math.min(nb - 1, Math.floor((e - 1 - t0) / binMs));
    for (; b <= bLast; b++) {
      const bs = t0 + b * binMs, be = bs + binMs;
      const ov = Math.min(e, be) - Math.max(s, bs);
      if (ov > 0) { acc[b * ns + sid] += v * ov / dur; cnt[b * ns + sid] += 1; }
    }
  }
  const values = new Float64Array(nb).fill(NaN);
  const won = new Float64Array(ns);
  for (let b = 0; b < nb; b++) {
    let best = -1, bestKey = -Infinity;
    for (let j = 0; j < ns; j++) {
      const c = cnt[b * ns + j];
      if (!c) continue;
      const key = mode === 'mean' ? c : acc[b * ns + j];
      if (key > bestKey) { bestKey = key; best = j; }
    }
    if (best < 0) continue;
    values[b] = mode === 'mean' ? acc[b * ns + best] / cnt[b * ns + best] : acc[b * ns + best];
    won[best]++;
  }
  const sourceBins = {};
  srcNames.forEach((nm, j) => { sourceBins[nm] = won[j]; });
  return { t0, binMinutes, values, kind: mode, sourceBins };
}

/**
 * Activity series (steps): inside a local day that has data, bins with no record mean
 * "0 steps"; days with no data or a daily total below minDailyTotal (phone left on a
 * desk / not worn) become all-NaN so they are excluded instead of counted as rest.
 * @param {Series} series
 * @param {{minDailyTotal?:number}} [opts]
 * @returns {Series}
 */
export function fillActivityGaps(series, opts = {}) {
  if (!series) return series;
  const minDailyTotal = opts.minDailyTotal ?? 500;
  const bpd = 1440 / series.binMinutes;
  const v = Float64Array.from(series.values);
  for (let d = 0; d * bpd < v.length; d++) {
    let tot = 0, any = false;
    const a = d * bpd, b = Math.min(v.length, a + bpd);
    for (let i = a; i < b; i++) if (!isNaN(v[i])) { tot += v[i]; any = true; }
    const keep = any && tot >= minDailyTotal;
    for (let i = a; i < b; i++) v[i] = keep ? (isNaN(v[i]) ? 0 : v[i]) : NaN;
  }
  return { ...series, values: v };
}

/**
 * Hourly (or finer) step series from step_count.csv text.
 * @param {string} csvText
 * @param {{binMinutes?:number,minDailyTotal?:number,localize?:(utc:number)=>number}} [opts]
 * @returns {Series|null}
 */
export function stepsSeriesFromCsv(csvText, opts = {}) {
  const s = binRecords(parseCsv(csvText), { binMinutes: opts.binMinutes || 60, mode: 'sum', localize: opts.localize });
  return s ? fillActivityGaps(s, opts) : null;
}

/**
 * Hourly mean heart-rate series from heart_rate.csv text (1.5M rows ~ 1-2 s in node).
 * @param {string} csvText
 * @param {{binMinutes?:number,localize?:(utc:number)=>number}} [opts]
 * @returns {Series|null}
 */
export function hrSeriesFromCsv(csvText, opts = {}) {
  return binRecords(parseCsv(csvText), { binMinutes: opts.binMinutes || 60, mode: 'mean', localize: opts.localize });
}

/**
 * Restrict a series to [fromLoc, toLoc) (both snapped to local midnights).
 * @param {Series} series @param {number} fromLoc @param {number} toLoc
 * @returns {Series|null}
 */
export function sliceSeries(series, fromLoc, toLoc) {
  if (!series) return null;
  const binMs = series.binMinutes * 60000;
  const a = Math.max(0, Math.round((Math.floor(fromLoc / DAY) * DAY - series.t0) / binMs));
  const b = Math.min(series.values.length, Math.round((Math.ceil(toLoc / DAY) * DAY - series.t0) / binMs));
  if (b <= a) return null;
  return { ...series, t0: series.t0 + a * binMs, values: series.values.subarray(a, b) };
}

/** Trim leading/trailing all-NaN days. @param {Series} s @returns {Series|null} */
export function trimSeries(s) {
  if (!s) return null;
  const v = s.values, bpd = 1440 / s.binMinutes;
  let a = 0, b = v.length - 1;
  while (a < v.length && isNaN(v[a])) a++;
  while (b >= 0 && isNaN(v[b])) b--;
  if (a > b) return null;
  a = Math.floor(a / bpd) * bpd;
  b = Math.min(v.length, (Math.floor(b / bpd) + 1) * bpd);
  return { ...s, t0: s.t0 + a * s.binMinutes * 60000, values: v.subarray(a, b) };
}

/* ------------------------------------------------------------------------ */
/* Sleep episodes                                                            */
/* ------------------------------------------------------------------------ */

/**
 * @typedef {Object} SleepEpisode
 * @property {number} on   locMs sleep onset
 * @property {number} off  locMs final awakening
 * @property {string} source
 */

/**
 * Build main-sleep episodes from sleep_analysis.csv rows. Asleep* stages are used
 * when a source has them; sources that only log InBed (iPhone Bedtime 2020-23,
 * "Horloge") fall back to InBed. Fragments of one source separated by <= gapMin are
 * merged; episodes shorter than minHours are dropped (naps). When devices overlap,
 * the earlier source in `priority` wins.
 * @param {Array<{start:string,end:string,value:string,source:string}>} rows
 * @param {{gapMin?:number,minHours?:number,priority?:string[],localize?:(utc:number)=>number}} [opts]
 * @returns {SleepEpisode[]}
 */
export function sleepEpisodesFromCsv(rows, opts = {}) {
  const gapMs = (opts.gapMin ?? 60) * 60000;
  const minMs = (opts.minHours ?? 3) * HOUR;
  const priority = opts.priority || ['WHOOP', 'Google Health', 'Fitbit'];
  const bySrc = new Map();
  for (const r of rows || []) {
    const val = String(r.value || '');
    if (!/^Asleep|^InBed/.test(val)) continue;
    const src = r.source || '';
    if (!bySrc.has(src)) bySrc.set(src, { asleep: [], inbed: [] });
    const on = toLocMs(r.start, opts.localize), off = toLocMs(r.end, opts.localize);
    if (!(off > on)) continue;
    bySrc.get(src)[val.startsWith('Asleep') ? 'asleep' : 'inbed'].push([on, off]);
  }
  let all = [];
  for (const [src, g] of bySrc) {
    const iv = (g.asleep.length ? g.asleep : g.inbed).sort((a, b) => a[0] - b[0]);
    let cur = null;
    for (const [a, b] of iv) {
      if (cur && a - cur[1] <= gapMs) cur[1] = Math.max(cur[1], b);
      else { if (cur) all.push({ on: cur[0], off: cur[1], source: src }); cur = [a, b]; }
    }
    if (cur) all.push({ on: cur[0], off: cur[1], source: src });
  }
  all = all.filter((e) => e.off - e.on >= minMs);
  return dedupeEpisodes(all, priority);
}

/**
 * Main-sleep episodes from the Pulse daily bundle (days[].w.on/off = WHOOP wall clock,
 * days[].f.on/off = Fitbit UTC ISO). WHOOP is preferred when both exist.
 * @param {Array<{d:string,w?:{on?:string,off?:string},f?:{on?:string,off?:string}}>} days
 * @param {{minHours?:number,localize?:(utc:number)=>number}} [opts] localize converts the
 *   Fitbit UTC strings (without it the device's zone is used); WHOOP strings are wall clock.
 * @returns {SleepEpisode[]}
 */
export function sleepEpisodesFromBundle(days, opts = {}) {
  const minMs = (opts.minHours ?? 3) * HOUR;
  const eps = [];
  for (const day of days || []) {
    for (const [key, src] of [['w', 'WHOOP'], ['f', 'Fitbit']]) {
      const o = day && day[key];
      if (!o || !o.on || !o.off) continue;
      const on = toLocMs(o.on, opts.localize), off = toLocMs(o.off, opts.localize);
      if (off - on >= minMs && off - on < 20 * HOUR) eps.push({ on, off, source: src });
    }
  }
  return dedupeEpisodes(eps, ['WHOOP', 'Fitbit']);
}

function dedupeEpisodes(eps, priority) {
  const rank = (s) => { const i = priority.indexOf(s); return i < 0 ? priority.length : i; };
  eps.sort((a, b) => rank(a.source) - rank(b.source) || a.on - b.on);
  const kept = [];
  for (const e of eps) {
    if (kept.some((k) => e.on < k.off && e.off > k.on)) continue;
    kept.push(e);
  }
  return kept.sort((a, b) => a.on - b.on);
}

/**
 * Binary sleep(1)/wake(0) series from episodes, NaN on days not covered by any
 * recording (a day counts as covered if an episode ends on it).
 * @param {SleepEpisode[]} eps @param {{binMinutes?:number}} [opts]
 * @returns {Series|null}
 */
export function sleepWakeSeries(eps, opts = {}) {
  const binMinutes = opts.binMinutes || 15;
  if (!eps || !eps.length) return null;
  const binMs = binMinutes * 60000;
  const t0 = Math.floor(eps[0].on / DAY) * DAY;
  const tEnd = Math.ceil((Math.max(...eps.map((e) => e.off)) + 1) / DAY) * DAY;
  const nb = Math.round((tEnd - t0) / binMs), bpd = 1440 / binMinutes;
  const v = new Float64Array(nb).fill(NaN);
  const covered = new Uint8Array(Math.ceil(nb / bpd));
  for (const e of eps) covered[Math.floor((e.off - t0) / DAY)] = 1;
  for (let d = 0; d < covered.length; d++) if (covered[d]) v.fill(0, d * bpd, Math.min(nb, (d + 1) * bpd));
  for (const e of eps) {
    const a = Math.round((e.on - t0) / binMs), b = Math.round((e.off - t0) / binMs);
    for (let i = Math.max(0, a); i < Math.min(nb, b); i++) v[i] = 1;
  }
  return { t0, binMinutes, values: v, kind: 'binary' };
}

/* ------------------------------------------------------------------------ */
/* Non-parametric rest-activity metrics (pyActigraphy definitions)           */
/* ------------------------------------------------------------------------ */

function nanVar(arr) {
  let n = 0, m = 0, m2 = 0;
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    if (isNaN(x)) continue;
    n++; const d = x - m; m += d / n; m2 += d * (x - m);
  }
  return n > 1 ? m2 / (n - 1) : NaN;
}

/**
 * Mean 24 h profile: mean (NaN-skipping) of each clock-time slot across days.
 * @param {ArrayLike<number>} values series starting at local midnight
 * @param {number} bpd bins per day
 * @returns {Float64Array} length bpd (NaN for empty slots)
 */
export function dailyProfile(values, bpd) {
  const s = new Float64Array(bpd), c = new Float64Array(bpd);
  for (let i = 0; i < values.length; i++) {
    const x = values[i];
    if (!isNaN(x)) { s[i % bpd] += x; c[i % bpd]++; }
  }
  for (let j = 0; j < bpd; j++) s[j] = c[j] ? s[j] / c[j] : NaN;
  return s;
}

/**
 * Interdaily stability, pyActigraphy convention: var(24 h profile) / var(data),
 * both with ddof = 1, NaN skipped. 0 = no day-to-day regularity, 1 = identical days.
 * @param {ArrayLike<number>} values @param {number} bpd
 * @returns {number}
 */
export function interdailyStability(values, bpd) {
  return nanVar(dailyProfile(values, bpd)) / nanVar(values);
}

/**
 * Intradaily variability: mean squared successive difference / var(data, ddof=1).
 * ~0 smooth sine, ~2 white noise; higher = more fragmented rhythm.
 * @param {ArrayLike<number>} values
 * @returns {number}
 */
export function intradailyVariability(values) {
  let s = 0, n = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (!isNaN(d)) { s += d * d; n++; }
  }
  return n ? (s / n) / nanVar(values) : NaN;
}

/**
 * Lowest / highest consecutive-hours window of the cyclic mean 24 h profile
 * (L5 / M10). Ties resolve to the earliest start (pandas idxmin/idxmax).
 * @param {ArrayLike<number>} values @param {number} bpd
 * @param {number} hours window length (5 for L5, 10 for M10)
 * @param {boolean} lowest
 * @returns {{start:number, value:number}} start in clock hours, value = mean per bin
 */
export function lmx(values, bpd, hours, lowest) {
  const prof = dailyProfile(values, bpd);
  const w = Math.round(hours * bpd / 24);
  let best = NaN, bestStart = -1;
  for (let s = 0; s < bpd; s++) {
    let sum = 0, cnt = 0;
    for (let k = 0; k < w; k++) { const x = prof[(s + k) % bpd]; if (!isNaN(x)) { sum += x; cnt++; } }
    // pandas rolling().sum() gives NaN for an all-NaN window and idxmin/idxmax skip it;
    // partial windows keep the sum of the available slots (still divided by w below).
    if (!cnt) continue;
    if (bestStart < 0 || (lowest ? sum < best : sum > best)) { best = sum; bestStart = s; }
  }
  return { start: bestStart < 0 ? NaN : bestStart * 24 / bpd, value: best / w };
}

/**
 * All non-parametric metrics at once, on the raw values at the series' own bin width.
 * This equals pyActigraphy IS/IV/L5/M10/RA(binarize=False, freq=bin width); note that
 * pyActigraphy's defaults binarize activity (threshold 4) first, which gives different
 * numbers, so published cut-offs computed that way are not directly comparable.
 * @param {Series} series
 * @returns {{IS:number,IV:number,L5:number,L5start:number,M10:number,M10start:number,RA:number}}
 */
export function nonParametric(series) {
  const bpd = 1440 / series.binMinutes, v = series.values;
  const l5 = lmx(v, bpd, 5, true), m10 = lmx(v, bpd, 10, false);
  return {
    IS: interdailyStability(v, bpd),
    IV: intradailyVariability(v),
    L5: l5.value, L5start: l5.start,
    M10: m10.value, M10start: m10.start,
    RA: (m10.value - l5.value) / (m10.value + l5.value),
  };
}

/**
 * Sleep Regularity Index (Phillips 2017, pyActigraphy sri()): for each clock-time
 * slot, the fraction of consecutive-day pairs in the same state; SRI = 200*mean-100.
 * Pairs touching a NaN are skipped (pyActigraphy would return NaN instead).
 * 100 = perfectly regular, 0 = random.
 * @param {ArrayLike<number>} binary 0/1/NaN series starting at local midnight
 * @param {number} bpd
 * @returns {number}
 */
export function sleepRegularityIndex(binary, bpd) {
  let tot = 0, slots = 0;
  for (let j = 0; j < bpd; j++) {
    let agree = 0, n = 0, prev = NaN;
    for (let i = j; i < binary.length; i += bpd) {
      const x = binary[i];
      if (!isNaN(prev) && !isNaN(x)) { agree += prev === x ? 1 : 0; n++; }
      prev = x;
    }
    if (n) { tot += agree / n; slots++; }
  }
  return slots ? 200 * (tot / slots) - 100 : NaN;
}

/* ------------------------------------------------------------------------ */
/* Statistics helpers (distribution functions)                               */
/* ------------------------------------------------------------------------ */

function lnGamma(z) {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(TWO_PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

// Continued fraction for the incomplete beta (modified Lentz).
function betaCf(a, b, x) {
  const tiny = 1e-300;
  let c = 1, d = 1 - (a + b) * x / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a,b). */
export function betaInc(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  if (x < (a + 1) / (a + b + 2)) return Math.exp(lbt) * betaCf(a, b, x) / a;
  return 1 - Math.exp(lbt) * betaCf(b, a, 1 - x) / b;
}

/** Upper tail of the F distribution, P(F > f). */
export function fSurvival(f, d1, d2) {
  if (!(f > 0)) return 1;
  return betaInc(d2 / (d2 + d1 * f), d2 / 2, d1 / 2);
}

// Regularized upper incomplete gamma Q(a, x).
function gammaQ(a, x) {
  if (x <= 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a, del = sum, ap = a;
    for (let n = 0; n < 1000; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-16) break; }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  const tiny = 1e-300;
  let b = x + 1 - a, c = 1 / tiny, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  return Math.exp(-x + a * Math.log(x) - gln) * h;
}

/** Standard normal CDF. */
export function normCdf(z) {
  const q = 0.5 * gammaQ(0.5, z * z / 2);
  return z < 0 ? q : 1 - q;
}

const ppfMemo = new Map();
/** Standard normal quantile (bisection on normCdf, |err| < 1e-12; memoised). */
export function normPpf(p) {
  if (ppfMemo.has(p)) return ppfMemo.get(p);
  const v = normPpfRaw(p);
  if (ppfMemo.size < 1000) ppfMemo.set(p, v);
  return v;
}
function normPpfRaw(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  let lo = -40, hi = 40;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (normCdf(mid) < p) lo = mid; else hi = mid; if (hi - lo < 1e-13) break; }
  return (lo + hi) / 2;
}

/** Student t quantile. */
export function tPpf(p, df) {
  const cdf = (t) => { const x = df / (df + t * t); const tail = 0.5 * betaInc(x, df / 2, 0.5); return t >= 0 ? 1 - tail : tail; };
  let lo = -1e3, hi = 1e3;
  for (let i = 0; i < 300; i++) { const mid = (lo + hi) / 2; if (cdf(mid) < p) lo = mid; else hi = mid; if (hi - lo < 1e-12) break; }
  return (lo + hi) / 2;
}

/* ------------------------------------------------------------------------ */
/* OLS + cosinor (CosinorPy port, MIT)                                       */
/* ------------------------------------------------------------------------ */

function invert(A) {
  const n = A.length, M = A.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const piv = M[c][c];
    for (let j = 0; j < 2 * n; j++) M[c][j] /= piv;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f) for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((r) => r.slice(n));
}

/**
 * OLS via normal equations; rows whose y is NaN are skipped (fitted = NaN there).
 * @returns {{beta:number[],cov:number[][],rss:number,tss:number,fitted:Float64Array,dfResid:number,n:number,ymean:number}|null}
 */
function ols(cols, y) {
  const k = cols.length, N = y.length;
  const XtX = Array.from({ length: k }, () => new Array(k).fill(0)), Xty = new Array(k).fill(0);
  let n = 0, ym = 0;
  for (let i = 0; i < N; i++) {
    if (isNaN(y[i])) continue;
    n++; ym += y[i];
    for (let a = 0; a < k; a++) {
      const xa = cols[a][i];
      Xty[a] += xa * y[i];
      for (let b = a; b < k; b++) XtX[a][b] += xa * cols[b][i];
    }
  }
  for (let a = 0; a < k; a++) for (let b = 0; b < a; b++) XtX[a][b] = XtX[b][a];
  if (n <= k) return null;
  const inv = invert(XtX);
  if (!inv) return null;
  const beta = inv.map((r) => r.reduce((s, v, j) => s + v * Xty[j], 0));
  const fitted = new Float64Array(N).fill(NaN);
  let rss = 0, tss = 0;
  ym /= n;
  for (let i = 0; i < N; i++) {
    if (isNaN(y[i])) continue;
    let f = 0;
    for (let a = 0; a < k; a++) f += beta[a] * cols[a][i];
    fitted[i] = f;
    rss += (y[i] - f) ** 2; tss += (y[i] - ym) ** 2;
  }
  const s2 = rss / (n - k);
  return { beta, cov: inv.map((r) => r.map((v) => v * s2)), rss, tss, fitted, dfResid: n - k, ymean: ym, n };
}

const basisCache = new WeakMap();
/** Cached design columns for a time vector: [1, cos, sin] (kind 'c1') or CosinorPy fit_me order [1, sin1, cos1, sin2, cos2, ...]. */
function basis(t, kind, nc, period) {
  let m = basisCache.get(t);
  if (!m) { m = new Map(); if (typeof t === 'object') basisCache.set(t, m); }
  const key = kind + '|' + nc + '|' + period;
  let cols = m.get(key);
  if (cols) return cols;
  cols = [new Float64Array(t.length).fill(1)];
  if (kind === 'c1') {
    cols.push(Float64Array.from(t, (x) => Math.cos(TWO_PI * x / period)));
    cols.push(Float64Array.from(t, (x) => Math.sin(TWO_PI * x / period)));
  } else {
    for (let c = 1; c <= nc; c++) {
      cols.push(Float64Array.from(t, (x) => Math.sin((x / (period / c)) * Math.PI * 2)));
      cols.push(Float64Array.from(t, (x) => Math.cos((x / (period / c)) * Math.PI * 2)));
    }
  }
  m.set(key, cols);
  return cols;
}

/** CosinorPy project_acr: wrap to [-pi, pi]. */
export function projectAcr(acr) {
  acr = ((acr % TWO_PI) + TWO_PI) % TWO_PI;
  if (acr > Math.PI) acr -= TWO_PI;
  return acr;
}

/** CosinorPy acrophase_to_hours. */
export function acrophaseToHours(acr, period = 24) {
  acr = projectAcr(acr);
  let h = -period * acr / TWO_PI;
  if (h < 0) h += period;
  return h;
}

/** CosinorPy cosinor1.amp_acr (corrected = True, cosinor2 convention). */
export function ampAcr(betaS, betaR) {
  const amp = Math.sqrt(betaS * betaS + betaR * betaR);
  const at = Math.atan(Math.abs(betaS / betaR));
  let acr;
  if (betaR > 0 && betaS > 0) acr = -at;
  else if (betaR > 0 && betaS < 0) acr = -TWO_PI + at;
  else if (betaR < 0 && betaS > 0) acr = -Math.PI + at;
  else acr = -Math.PI - at;
  return { amp, acr };
}

/**
 * Single-component cosinor y = M + A cos(2 pi t / T + acr) (CosinorPy
 * cosinor1.test_cosinor_single): OLS on [1, cos, sin], delta-method SEs, normal
 * 95 % CIs, F-test p-value (statsmodels f_pvalue).
 * NaN y values are dropped.
 * @param {ArrayLike<number>} t time in hours (t=0 at a local midnight)
 * @param {ArrayLike<number>} y
 * @param {{period?:number, alpha?:number}} [opts]
 * @returns {null|{n:number,mesor:number,amplitude:number,acrophase:number,acrophaseHours:number,
 *   se:{mesor:number,amplitude:number,acrophase:number}, ci:{mesor:number[],amplitude:number[],acrophase:number[],acrophaseHours:number[]},
 *   pValues:{mesor:number,amplitude:number,acrophase:number}, p:number, r2:number, rss:number}}
 */
export function cosinorFit(t, y, opts = {}) {
  const period = opts.period || 24, alpha = opts.alpha ?? 0.05;
  const fit = ols(basis(t, 'c1', 1, period), y);
  if (!fit || fit.n < 6) return null;
  const [mesor, betaR, betaS] = fit.beta;
  const { amp } = ampAcr(betaS, betaR);
  const acr = projectAcr(ampAcr(betaS, betaR).acr);
  const V = [[fit.cov[1][1], fit.cov[1][2]], [fit.cov[2][1], fit.cov[2][2]]];
  const r2s = betaR * betaR + betaS * betaS;
  const aR = Math.pow(r2s, -0.5) * betaR, aS = Math.pow(r2s, -0.5) * betaS;
  let bR = (1 / (1 + (betaS * betaS) / (betaR * betaR))) * (-betaS / (betaR * betaR));
  let bS = (1 / (1 + (betaS * betaS) / (betaR * betaR))) * (1 / betaR);
  bR = -bR; bS = -bS; // corrected = True
  const J = [[aR, aS], [bR, bS]];
  const JV = [[J[0][0] * V[0][0] + J[0][1] * V[1][0], J[0][0] * V[0][1] + J[0][1] * V[1][1]],
    [J[1][0] * V[0][0] + J[1][1] * V[1][0], J[1][0] * V[0][1] + J[1][1] * V[1][1]]];
  const seAmp = Math.sqrt(JV[0][0] * J[0][0] + JV[0][1] * J[0][1]);
  const seAcr = Math.sqrt(JV[1][0] * J[1][0] + JV[1][1] * J[1][1]);
  const seMes = Math.sqrt(fit.cov[0][0]);
  const z = Math.abs(normPpf((1 - (1 - alpha)) / 2));
  const pz = (c, s) => 2 * normCdf(-Math.abs(c / s));
  const ess = fit.tss - fit.rss;
  const F = (ess / 2) / (fit.rss / fit.dfResid);
  const hrs = acrophaseToHours(acr, period);
  const dh = z * seAcr * period / TWO_PI;
  return {
    n: fit.n, mesor, amplitude: amp, acrophase: acr, acrophaseHours: hrs,
    se: { mesor: seMes, amplitude: seAmp, acrophase: seAcr },
    ci: {
      mesor: [mesor - z * seMes, mesor + z * seMes],
      amplitude: [amp - z * seAmp, amp + z * seAmp],
      acrophase: [acr - z * seAcr, acr + z * seAcr],
      acrophaseHours: [hrs - dh, hrs + dh],
    },
    pValues: { mesor: pz(mesor, seMes), amplitude: pz(amp, seAmp), acrophase: pz(acr, seAcr) },
    p: fSurvival(F, 2, fit.dfResid),
    r2: fit.tss > 0 ? 1 - fit.rss / fit.tss : NaN,
    rss: fit.rss,
  };
}

/**
 * scipy.signal.find_peaks subset: local maxima (plateau midpoints), optional
 * minimum height and minimum distance (highest peaks kept first).
 * @param {ArrayLike<number>} x
 * @param {{height?:number, distance?:number}} [opts]
 * @returns {number[]} peak indices
 */
export function findPeaks(x, opts = {}) {
  let peaks = [];
  const n = x.length;
  let i = 1;
  while (i < n - 1) {
    if (x[i - 1] < x[i]) {
      let ia = i + 1;
      while (ia < n - 1 && x[ia] === x[i]) ia++;
      if (x[ia] < x[i]) { peaks.push(((i + ia - 1) / 2) | 0); i = ia; }
    }
    i++;
  }
  if (opts.height != null) peaks = peaks.filter((p) => x[p] >= opts.height);
  if (opts.distance != null && opts.distance >= 1 && peaks.length > 1) {
    const dist = Math.ceil(opts.distance), m = peaks.length;
    const keep = new Uint8Array(m).fill(1);
    const order = [...peaks.keys()].sort((a, b) => x[peaks[a]] - x[peaks[b]] || a - b);
    for (let o = m - 1; o >= 0; o--) {
      const j = order[o];
      if (!keep[j]) continue;
      for (let k = j - 1; k >= 0 && peaks[j] - peaks[k] < dist; k--) keep[k] = 0;
      for (let k = j + 1; k < m && peaks[k] - peaks[j] < dist; k++) keep[k] = 0;
    }
    peaks = peaks.filter((_, k) => keep[k]);
  }
  return peaks;
}

const gridCache = new Map();
/**
 * Multi-component cosinor (CosinorPy cosinor.fit_me, model_type 'lin', no linear
 * component): OLS on [1, sin(2pi t n/T), cos(2pi t n/T)...], then rhythm parameters
 * read from the fitted curve on linspace(0, 2T, 1000) (evaluate_rhythm_params):
 * amplitude = (max-min)/2, MESOR = midpoint, acrophase = first peak >= 99 % of max.
 * Statistics as calculate_statistics (F-test p, lack-of-fit p_reject, SNR, resid SE, ME).
 * @param {ArrayLike<number>} t hours from local midnight
 * @param {ArrayLike<number>} y NaN dropped
 * @param {{nComponents?:number, period?:number, stats?:boolean}} [opts] stats:false skips
 *   lack-of-fit / SNR / ME (used by rolling windows for speed).
 */
export function cosinorMulti(t, y, opts = {}) {
  const nc = opts.nComponents ?? 2, period = opts.period || 24;
  const nParams = 2 * nc + 1;
  const fit = ols(basis(t, 'm', nc, period), y);
  if (!fit || fit.n < nParams + 3) return null;
  // evaluate_rhythm_params on the dense grid
  const G = 1000, gk = nc + '|' + period;
  if (!gridCache.has(gk)) {
    const Xg = new Float64Array(G);
    for (let g = 0; g < G; g++) Xg[g] = (2 * period) * g / (G - 1);
    gridCache.set(gk, { Xt: Xg, dc: basis(Xg, 'm', nc, period) });
  }
  const { Xt, dc } = gridCache.get(gk);
  const Yt = new Float64Array(G);
  for (let g = 0; g < G; g++) { let f = 0; for (let a = 0; a < dc.length; a++) f += fit.beta[a] * dc[a][g]; Yt[g] = f; }
  let m = Infinity, M = -Infinity;
  for (let g = 0; g < G; g++) { if (Yt[g] < m) m = Yt[g]; if (Yt[g] > M) M = Yt[g]; }
  const A = M - m, mesor = m + A / 2, amplitude = Math.abs(A / 2);
  const H = M >= 0 ? M - 0.01 * M : M + 0.01 * M;
  const pk = findPeaks(Yt, { height: H });
  const phase = pk.length ? Xt[pk[0]] : 0;
  let acr = (((-(phase / period) * TWO_PI) % TWO_PI) + TWO_PI) % TWO_PI;
  if (acr > 0) acr -= TWO_PI;
  acr = projectAcr(acr);
  const peaksAll = findPeaks(Yt, { height: mesor }).filter((p) => Xt[p] <= period).map((p) => Xt[p]);
  const inv = Float64Array.from(Yt, (v) => M - v);
  const troughs = findPeaks(inv, { height: mesor - m }).filter((p) => Xt[p] <= period).map((p) => Xt[p]);
  // calculate_statistics
  const N = fit.n, RSS = fit.rss;
  let MSS = 0;
  for (let i = 0; i < y.length; i++) if (!isNaN(y[i])) MSS += (fit.fitted[i] - fit.ymean) ** 2;
  const F = (MSS / (nParams - 1)) / (RSS / (N - nParams));
  const p = fSurvival(F, nParams - 1, N - nParams);
  const base = { n: N, nComponents: nc, mesor, amplitude, acrophase: acr, acrophaseHours: phase, peaks: peaksAll, troughs, p, RSS, r2: fit.tss > 0 ? 1 - RSS / fit.tss : NaN };
  if (opts.stats === false) return base;
  const groups = new Map();
  for (let i = 0; i < y.length; i++) {
    if (isNaN(y[i])) continue;
    const key = Math.round(((t[i] % period) + period) % period * 100) / 100;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(y[i]);
  }
  let SSPE = 0;
  for (const arr of groups.values()) { const mu = arr.reduce((s, v) => s + v, 0) / arr.length; for (const v of arr) SSPE += (v - mu) ** 2; }
  const nT = groups.size, SSLOF = RSS - SSPE, d1 = nT - 1 - 2 * nc, d2 = N - nT;
  const pReject = d1 > 0 && d2 > 0 && SSPE > 0 ? fSurvival((SSLOF / d1) / (SSPE / d2), d1, d2) : NaN;
  const sd = (arr) => Math.sqrt(nanVar(arr));
  const DoF = N - nParams, residSE = Math.sqrt(RSS / DoF);
  return { ...base, pReject, SNR: sd(fit.fitted) / sd(y), residSE, ME: tPpf(0.975, DoF) * residSE };
}

/**
 * Cosinor on a Series (t measured from the series' first local midnight, bin centre
 * not used: CosinorPy/pyActigraphy both time-stamp bins by their start).
 * @param {Series} series @param {{nComponents?:number}} [opts]
 */
export function cosinorSeries(series, opts = {}) {
  const h = series.binMinutes / 60;
  const t = Float64Array.from(series.values, (_, i) => i * h);
  const nc = opts.nComponents ?? 1;
  return nc === 1 ? cosinorFit(t, series.values, opts) : cosinorMulti(t, series.values, opts);
}

/* ------------------------------------------------------------------------ */
/* Rolling windows (trends)                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Rolling-window rhythm metrics (IS, IV, RA, L5/M10, 1-component cosinor and the
 * 2-harmonic peak time) every strideDays over windowDays.
 * @param {Series} series
 * @param {{windowDays?:number,strideDays?:number,minCoverage?:number}} [opts]
 * @returns {Array<Object>}
 */
export function rollingRhythm(series, opts = {}) {
  const out = [];
  if (!series) return out;
  const windowDays = opts.windowDays || 14, stride = opts.strideDays || 7, minCov = opts.minCoverage ?? 0.6;
  const bpd = 1440 / series.binMinutes, nd = Math.floor(series.values.length / bpd);
  if (nd < windowDays) return out;
  const h = series.binMinutes / 60;
  const tw = Float64Array.from({ length: windowDays * bpd }, (_, i) => i * h);
  // anchor windows on the most recent day so the last window is "now"
  for (let endDay = nd; endDay - windowDays >= 0; endDay -= stride) {
    const a = (endDay - windowDays) * bpd;
    const v = series.values.subarray(a, endDay * bpd);
    let ok = 0;
    for (let i = 0; i < v.length; i++) if (!isNaN(v[i])) ok++;
    const coverage = ok / v.length;
    if (coverage < minCov) continue;
    const np = nonParametric({ ...series, values: v });
    const c1 = cosinorFit(tw, v);
    const c2 = cosinorMulti(tw, v, { nComponents: 2, stats: false });
    out.push({
      start: locDate(series.t0 + a * series.binMinutes * 60000),
      end: locDate(series.t0 + (endDay * bpd - 1) * series.binMinutes * 60000),
      coverage, ...np,
      mesor: c1 && c1.mesor, amplitude: c1 && c1.amplitude, acrophaseH: c1 && c1.acrophaseHours,
      acrophaseCI: c1 && c1.ci.acrophaseHours, p: c1 && c1.p, r2: c1 && c1.r2,
      peakH: c2 && c2.acrophaseHours, amp2: c2 && c2.amplitude,
    });
  }
  out.reverse();
  flagTimezoneSuspects(out, opts.suspectHours ?? 5);
  return out;
}

/**
 * Flag windows whose quiet period (L5 onset) sits far from your usual one. A jump of
 * 5+ hours that lasts for weeks is almost always an uncorrected time-zone change
 * (travel, or export metadata missing), not biology; the UI should grey these out.
 * Sets row.tzSuspect = true|false and returns the reference L5 onset (circular median).
 * @param {Array<{L5start:number}>} rows @param {number} [thresholdH]
 * @returns {number} reference L5 onset in clock hours
 */
export function flagTimezoneSuspects(rows, thresholdH = 5) {
  const cd = (a, b) => { const d = Math.abs(wrap24(a - b)); return Math.min(d, 24 - d); };
  const hs = rows.map((r) => r.L5start).filter((x) => isFinite(x));
  if (!hs.length) return NaN;
  let ref = 0, best = Infinity;
  for (let c = 0; c < 24; c += 0.25) { const sc = hs.reduce((acc, h) => acc + cd(h, c), 0); if (sc < best) { best = sc; ref = c; } }
  for (const r of rows) r.tzSuspect = isFinite(r.L5start) ? cd(r.L5start, ref) > thresholdH : false;
  return ref;
}

/* ------------------------------------------------------------------------ */
/* MCTQ chronotype (ropensci/mctq port, MIT)                                 */
/* ------------------------------------------------------------------------ */

const wrap24 = (h) => ((h % 24) + 24) % 24;

/** mctq::msl - mid-sleep = so + sd/2 on a 24 h cycle. */
export function msl(so, sd) { return wrap24(so + sd / 2); }

/** mctq::sd_week - weekly mean sleep duration. */
export function sdWeek(sdW, sdF, wd = 5) { return (sdW * wd + sdF * (7 - wd)) / 7; }

/** mctq::msf_sc - chronotype: MSF corrected for oversleep on free days. */
export function msfSc(msf, sdW, sdF, sdWk, alarmF = false) {
  if (alarmF) return NaN;
  if (sdF <= sdW) return msf;
  const sc = wrap24(sdF - sdWk) / 2; // vct_sum_time(sd_f, -sd_week, cycle = 1 day) / 2
  return wrap24(msf - sc);
}

/** mctq::sjl(method = "shorter", abs = FALSE): signed social jetlag in hours (+ = later on free days). */
export function sjlRel(msw, msf) {
  let d = wrap24(msf - msw);
  if (d > 12) d -= 24;
  return d;
}

/** Circular mean of clock hours. */
export function circMeanHours(hs) {
  let s = 0, c = 0;
  for (const h of hs) { s += Math.sin(h / 24 * TWO_PI); c += Math.cos(h / 24 * TWO_PI); }
  if (!hs.length) return NaN;
  return wrap24(Math.atan2(s, c) / TWO_PI * 24);
}

/** Descriptive chronotype band for MSFsc (1-h bands, Roenneberg-style wording). */
export function chronotypeLabel(msfscH) {
  if (!isFinite(msfscH)) return null;
  const h = msfscH < 12 ? msfscH : msfscH - 24;
  if (h < 2) return 'extreme early';
  if (h < 3) return 'moderate early';
  if (h < 4) return 'slight early';
  if (h < 5) return 'intermediate';
  if (h < 6) return 'slight late';
  if (h < 7) return 'moderate late';
  return 'extreme late';
}

/**
 * Wearable adaptation of the MCTQ: nights are workdays/free days by the weekday of
 * the wake-up date (Sat/Sun wake = free day, i.e. Fri & Sat nights) unless
 * isFreeDay(dateStr) is supplied. SO uses the circular mean, SD the arithmetic mean,
 * then mctq's msl / sd_week / msf_sc / sjl are applied.
 * @param {SleepEpisode[]} eps
 * @param {{isFreeDay?:(d:string)=>boolean, wd?:number}} [opts]
 */
export function mctqFromEpisodes(eps, opts = {}) {
  const isFree = opts.isFreeDay || ((d) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 || w === 6; });
  const W = { so: [], sd: [] }, F = { so: [], sd: [] };
  for (const e of eps || []) {
    const so = (e.on % DAY) / HOUR, sd = (e.off - e.on) / HOUR;
    const g = isFree(locDate(e.off)) ? F : W;
    g.so.push(so); g.sd.push(sd);
  }
  if (W.sd.length < 2 || F.sd.length < 2) return { nW: W.sd.length, nF: F.sd.length, msfSc: null };
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const soW = circMeanHours(W.so), sdW = mean(W.sd), soF = circMeanHours(F.so), sdF = mean(F.sd);
  const msw = msl(soW, sdW), msf = msl(soF, sdF), sdWk = sdWeek(sdW, sdF, opts.wd ?? 5);
  const sc = msfSc(msf, sdW, sdF, sdWk);
  const rel = sjlRel(msw, msf);
  return { nW: W.sd.length, nF: F.sd.length, soW, sdW, msw, soF, sdF, msf, sdWeek: sdWk, msfSc: sc, sjl: Math.abs(rel), sjlRel: rel, label: chronotypeLabel(sc) };
}

/**
 * Rolling chronotype (MSFsc) and social jetlag.
 * @param {SleepEpisode[]} eps @param {{windowDays?:number,strideDays?:number}} [opts]
 */
export function rollingMctq(eps, opts = {}) {
  const out = [];
  if (!eps || !eps.length) return out;
  const win = (opts.windowDays || 56) * DAY, stride = (opts.strideDays || 28) * DAY;
  const last = Math.ceil(eps[eps.length - 1].off / DAY) * DAY;
  for (let end = last; end - win >= eps[0].on - stride; end -= stride) {
    const sub = eps.filter((e) => e.off >= end - win && e.off < end);
    const r = mctqFromEpisodes(sub, opts);
    if (r.msfSc != null && r.nW >= 5 && r.nF >= 3) out.push({ end: locDate(end - 1), ...r });
  }
  return out.reverse();
}

/* ------------------------------------------------------------------------ */
/* Hannay19 pacemaker model (Arcascope/circadian port, MIT)                  */
/* ------------------------------------------------------------------------ */

/** Default Hannay19 parameters (Arcascope circadian 1.0.3). */
export const HANNAY19_PARAMS = Object.freeze({
  tau: 23.84, K: 0.06358, gamma: 0.024, Beta1: -0.09318, A1: 0.3855, A2: 0.1977,
  BetaL1: -0.0026, BetaL2: -0.957756, sigma: 0.0400692, G: 33.75, alpha_0: 0.05,
  delta: 0.0075, p: 1.5, I0: 9325.0, cbt_to_dlmo: 7.0,
});
/** State [R, Psi, n] at midnight on a 16L:8D schedule (package default). */
export const HANNAY19_IC = Object.freeze([0.82041911, 1.71383697, 0.52318122]);

function hannayDerv(R, Psi, n, light, P, out) {
  const lp = Math.pow(light, P.p);
  const alpha = P.alpha_0 * lp / (lp + P.I0);
  const Bhat = P.G * (1.0 - n) * alpha;
  const A1amp = P.A1 * 0.5 * Bhat * (1.0 - Math.pow(R, 4.0)) * Math.cos(Psi + P.BetaL1);
  const A2amp = P.A2 * 0.5 * Bhat * R * (1.0 - Math.pow(R, 8.0)) * Math.cos(2.0 * Psi + P.BetaL2);
  const A1ph = P.A1 * Bhat * 0.5 * (Math.pow(R, 3.0) + 1.0 / R) * Math.sin(Psi + P.BetaL1);
  const A2ph = P.A2 * Bhat * 0.5 * (1.0 + Math.pow(R, 8.0)) * Math.sin(2.0 * Psi + P.BetaL2);
  out[0] = -1.0 * P.gamma * R + P.K * Math.cos(P.Beta1) / 2.0 * R * (1.0 - Math.pow(R, 4.0)) + (A1amp + A2amp);
  out[1] = TWO_PI / P.tau + P.K / 2.0 * Math.sin(P.Beta1) * (1 + Math.pow(R, 4.0)) + (P.sigma * Bhat - A1ph - A2ph);
  out[2] = 60.0 * (alpha * (1.0 - n) - P.delta * n);
}

/**
 * Integrate Hannay19 with fixed-step RK4 exactly like CircadianModel.integrate:
 * state[idx] = rk4(state[idx-1], input[idx], time[idx]-time[idx-1]).
 * @param {ArrayLike<number>} time hours
 * @param {ArrayLike<number>} light lux-equivalent input per time point
 * @param {{params?:Object, initialCondition?:number[]}} [opts]
 * @returns {{R:Float64Array, Psi:Float64Array, n:Float64Array}}
 */
export function hannay19Integrate(time, light, opts = {}) {
  const P = { ...HANNAY19_PARAMS, ...(opts.params || {}) };
  const ic = opts.initialCondition || HANNAY19_IC;
  const N = time.length;
  const R = new Float64Array(N), Psi = new Float64Array(N), nn = new Float64Array(N);
  let r = ic[0], ps = ic[1], n = ic[2];
  R[0] = r; Psi[0] = ps; nn[0] = n;
  const k1 = [0, 0, 0], k2 = [0, 0, 0], k3 = [0, 0, 0], k4 = [0, 0, 0];
  for (let i = 1; i < N; i++) {
    const dt = time[i] - time[i - 1], L = light[i];
    hannayDerv(r, ps, n, L, P, k1);
    hannayDerv(r + k1[0] * dt / 2, ps + k1[1] * dt / 2, n + k1[2] * dt / 2, L, P, k2);
    hannayDerv(r + k2[0] * dt / 2, ps + k2[1] * dt / 2, n + k2[2] * dt / 2, L, P, k3);
    hannayDerv(r + k3[0] * dt, ps + k3[1] * dt, n + k3[2] * dt, L, P, k4);
    r += (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    ps += (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    n += (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    R[i] = r; Psi[i] = ps; nn[i] = n;
  }
  return { R, Psi, n: nn };
}

/**
 * Hannay19 CBTmin markers: peaks of -cos(Psi) at least 13 h apart; DLMO = CBTmin - 7 h.
 * @param {ArrayLike<number>} time @param {ArrayLike<number>} Psi
 * @returns {{cbtmin:number[], dlmo:number[]}} times in the same units as `time`
 */
export function hannay19Markers(time, Psi, cbtToDlmo = HANNAY19_PARAMS.cbt_to_dlmo) {
  const dt = time[1] - time[0];
  const inv = Float64Array.from(Psi, (p) => -Math.cos(p));
  const idx = findPeaks(inv, { distance: Math.ceil(13.0 / dt) });
  const cbtmin = idx.map((i) => time[i]);
  return { cbtmin, dlmo: cbtmin.map((c) => c - cbtToDlmo) };
}

/**
 * Build the model light input from a step Series: steps per minute x multiplier
 * (Arcascope CLI convention "light = multiplier * steps"), held constant within each
 * bin and sampled every dtHours. Missing bins are imputed with the mean clock-time
 * profile so gaps do not act as darkness. time[0] = 0 = the series' first local midnight.
 *
 * Multiplier: the CLI default (1) assumes per-minute Apple-Watch steps (100+ steps/min
 * while walking). Hourly-binned steps average only ~10-20 steps/min when active, which
 * with multiplier 1 leaves the model free-running (it lost entrainment on real data).
 * Default 30 maps an active hour to ~300-600 "lux" (typical indoor/mixed daylight).
 * On 1,391 real nights (2020-2026) this gave a median sleep-onset - DLMO gap of 2.4 h
 * (IQR 1.3-3.5), close to the ~2 h phase angle reported in the DLMO literature;
 * multipliers 10-100 gave 2.0-2.4 h, while 1 free-ran (median -1.5 h, IQR 7.5 h).
 * This calibration is ours, not the package's.
 * @param {Series} steps
 * @param {{multiplier?:number, dtHours?:number}} [opts]
 * @returns {{time:Float64Array, light:Float64Array}}
 */
export function stepsToLight(steps, opts = {}) {
  const mult = opts.multiplier ?? 30, dtH = opts.dtHours || 0.25;
  const bpd = 1440 / steps.binMinutes, prof = dailyProfile(steps.values, bpd);
  const binH = steps.binMinutes / 60, sub = Math.max(1, Math.round(binH / dtH));
  const nb = steps.values.length, N = nb * sub + 1;
  const time = new Float64Array(N), light = new Float64Array(N);
  for (let k = 0; k < N; k++) time[k] = k * (binH / sub);
  for (let k = 1; k < N; k++) {
    const b = Math.floor((k - 1) / sub);
    let v = steps.values[b];
    if (isNaN(v)) v = prof[b % bpd];
    light[k] = (isNaN(v) ? 0 : v) / steps.binMinutes * mult;
  }
  return { time, light };
}

/**
 * Estimated circadian phase from steps (Hannay19 driven by steps-as-light).
 * Spin-up: the first 7 days are looped `spinUpLoops` times from the default IC
 * (CircadianModel.equilibrate), then the whole record is integrated.
 * @param {Series} steps
 * @param {{multiplier?:number, dtHours?:number, spinUpLoops?:number, params?:Object}} [opts]
 * @returns {null|{days:Array<{d:string,dlmo:number,cbtmin:number}>, time:Float64Array, light:Float64Array, initialCondition:number[]}}
 */
export function estimateDlmo(steps, opts = {}) {
  if (!steps || steps.values.length < 1440 / steps.binMinutes * 7) return null;
  const { time, light } = stepsToLight(steps, opts);
  const per = Math.round(24 * 7 / (time[1] - time[0])) + 1;
  let ic = [...HANNAY19_IC];
  const tw = time.subarray(0, per), lw = light.subarray(0, per);
  for (let l = 0; l < (opts.spinUpLoops ?? 3); l++) {
    const s = hannay19Integrate(tw, lw, { params: opts.params, initialCondition: ic });
    ic = [s.R[per - 1], s.Psi[per - 1], s.n[per - 1]];
  }
  const sol = hannay19Integrate(time, light, { params: opts.params, initialCondition: ic });
  const { cbtmin } = hannay19Markers(time, sol.Psi, ({ ...HANNAY19_PARAMS, ...(opts.params || {}) }).cbt_to_dlmo);
  const c2d = ({ ...HANNAY19_PARAMS, ...(opts.params || {}) }).cbt_to_dlmo;
  const days = cbtmin.map((c) => {
    const dl = c - c2d;
    // DLMO belongs to the evening before the CBTmin night: label by the DLMO's date
    return { d: locDate(steps.t0 + dl * HOUR), dlmo: wrap24(dl), cbtmin: wrap24(c) };
  });
  return { days, time, light, initialCondition: ic, R: sol.R, Psi: sol.Psi };
}

/* ------------------------------------------------------------------------ */
/* UI summary                                                                */
/* ------------------------------------------------------------------------ */

const r2 = (x, d = 2) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const fmtClock = (h) => {
  if (h == null || !isFinite(h)) return '?';
  const m = Math.round(wrap24(h) * 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

function lastDays(series, days) {
  if (!series) return null;
  const s = trimSeries(series);
  if (!s) return null;
  const end = s.t0 + s.values.length * s.binMinutes * 60000;
  return trimSeries(sliceSeries(s, end - days * DAY, end));
}

function rhythmBlock(series, label, unit) {
  if (!series) return null;
  const bpd = 1440 / series.binMinutes;
  let ok = 0;
  for (const x of series.values) if (!isNaN(x)) ok++;
  if (ok < bpd * 5) return null;
  const np = nonParametric(series);
  const c1 = cosinorSeries(series, { nComponents: 1 });
  const c2 = cosinorSeries(series, { nComponents: 2, stats: false });
  return {
    days: Math.round(series.values.length / bpd), coverage: r2(ok / series.values.length),
    IS: r2(np.IS), IV: r2(np.IV), RA: r2(np.RA),
    L5: r2(np.L5, 1), L5start: np.L5start, M10: r2(np.M10, 1), M10start: np.M10start,
    cosinor: c1 && {
      mesor: r2(c1.mesor, 1), amplitude: r2(c1.amplitude, 1), acrophaseH: r2(c1.acrophaseHours),
      acrophaseCI: c1.ci.acrophaseHours.map((x) => r2(x)), p: c1.p < 1e-4 ? '<0.0001' : r2(c1.p, 4), r2: r2(c1.r2),
    },
    peakH: c2 && r2(c2.acrophaseHours), amplitude2: c2 && r2(c2.amplitude, 1),
    explain: {
      IS: `Interdaily stability ${r2(np.IS)} (0-1): how similar your ${label} pattern is from one day to the next.`,
      IV: `Intradaily variability ${r2(np.IV)} (0-2): how fragmented the ${label} rhythm is within a day (lower = more consolidated).`,
      RA: `Relative amplitude ${r2(np.RA)}: contrast between your busiest 10 h (from ${fmtClock(np.M10start)}) and quietest 5 h (from ${fmtClock(np.L5start)}).`,
      cosinor: c1 ? `Best-fit 24 h wave: ${label} peaks around ${fmtClock(c1.acrophaseHours)} (95% CI ${fmtClock(c1.ci.acrophaseHours[0])}-${fmtClock(c1.ci.acrophaseHours[1])}), swinging +/-${r2(c1.amplitude, 0)} ${unit} around ${r2(c1.mesor, 0)}; the 2-harmonic fit puts the real peak at ${c2 ? fmtClock(c2.acrophaseHours) : '?'}.` : null,
    },
  };
}

function compactTrend(rows) {
  if (!rows || !rows.length) return null;
  const pick = (k, d = 2) => rows.map((r) => r2(r[k], d));
  return {
    end: rows.map((r) => r.end), amplitude: pick('amplitude', 1), acrophaseH: pick('acrophaseH'),
    peakH: pick('peakH'), mesor: pick('mesor', 1), IS: pick('IS'), IV: pick('IV'), RA: pick('RA'),
    L5start: pick('L5start', 1), M10start: pick('M10start', 1), tzSuspect: rows.map((r) => (r.tzSuspect ? 1 : 0)),
  };
}

function suspectRanges(rows) {
  const out = [];
  let cur = null;
  for (const r of rows) {
    if (r.tzSuspect) { if (!cur) cur = [r.start, r.end]; else cur[1] = r.end; }
    else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter((x) => (Date.parse(x[1]) - Date.parse(x[0])) / DAY >= 20);
}

/**
 * One-call summary for the UI. All series should be built with a localizer
 * (makeLocalizer + tzTimelineFromSamples) so clock times are true local times.
 * @param {{steps?:Series, hr?:Series, sleepEpisodes?:SleepEpisode[], recentDays?:number,
 *   windowDays?:number, strideDays?:number, dlmo?:boolean, dlmoDays?:number, dlmoMultiplier?:number}} input
 * @returns {Object} compact JSON-serialisable result
 */
export function summarize(input = {}) {
  const recentDays = input.recentDays || 28;
  const steps = trimSeries(input.steps || null);
  const hr = trimSeries(input.hr || null);
  const eps = input.sleepEpisodes || [];
  const roll = { windowDays: input.windowDays || 14, strideDays: input.strideDays || 7 };
  const res = { sources: SOURCES.map((s) => `${s.repo} (${s.license.split(' ')[0]}, ${s.stars} stars)`), caveats: [] };

  // ---- steps rhythm
  let stepRows = [];
  if (steps) {
    stepRows = rollingRhythm(steps, roll);
    res.steps = {
      range: [locDate(steps.t0), locDate(steps.t0 + steps.values.length * steps.binMinutes * 60000 - 1)],
      recent: rhythmBlock(lastDays(steps, recentDays), 'activity', 'steps/h'),
      lastYear: rhythmBlock(lastDays(steps, 365), 'activity', 'steps/h'),
      trend: compactTrend(stepRows),
      tzSuspectRanges: suspectRanges(stepRows),
    };
  } else res.steps = null;

  // ---- heart-rate rhythm
  if (hr) {
    const rec = rhythmBlock(lastDays(hr, recentDays), 'heart-rate', 'bpm');
    const hrRows = rollingRhythm(hr, roll);
    res.hr = {
      range: [locDate(hr.t0), locDate(hr.t0 + hr.values.length * hr.binMinutes * 60000 - 1)],
      recent: rec, lastYear: rhythmBlock(lastDays(hr, 365), 'heart-rate', 'bpm'),
      trend: compactTrend(hrRows), tzSuspectRanges: suspectRanges(hrRows),
      nadir: rec && { L5bpm: rec.L5, L5start: rec.L5start, explain: `Your lowest 5 h of heart rate (${rec.L5} bpm) start around ${fmtClock(rec.L5start)}: the timing of your nightly physiological low.` },
    };
  } else res.hr = null;

  // ---- chronotype + SRI
  if (eps.length) {
    const lastOff = eps[eps.length - 1].off;
    const m = mctqFromEpisodes(eps.filter((e) => e.off > lastOff - 90 * DAY));
    const trend = rollingMctq(eps);
    const sw = sleepWakeSeries(eps.filter((e) => e.off > lastOff - recentDays * DAY));
    const sri = sw ? sleepRegularityIndex(sw.values, 1440 / sw.binMinutes) : NaN;
    res.chronotype = {
      window: '90 days', nWorkNights: m.nW, nFreeNights: m.nF,
      msfSc: r2(m.msfSc), msfScClock: m.msfSc != null ? fmtClock(m.msfSc) : null, label: m.label || null,
      msw: r2(m.msw), msf: r2(m.msf), sdW: r2(m.sdW), sdF: r2(m.sdF), sjl: r2(m.sjl), sjlRel: r2(m.sjlRel),
      explain: m.msfSc != null
        ? `Chronotype (MCTQ MSFsc): mid-sleep on free days ${fmtClock(m.msfSc)} after correcting for catch-up sleep, a ${m.label} type; social jetlag ${r2(m.sjl, 1)} h (${m.sjlRel >= 0 ? 'later' : 'earlier'} on weekends).`
        : 'Not enough weekday and weekend nights to estimate chronotype.',
      trend: trend.length ? { end: trend.map((t) => t.end), msfSc: trend.map((t) => r2(t.msfSc)), sjl: trend.map((t) => r2(t.sjl)) } : null,
      sri: r2(sri, 1),
      sriExplain: isFinite(sri) ? `Sleep Regularity Index ${r2(sri, 0)}/100 over the last ${recentDays} days: chance you are in the same sleep/wake state at the same clock time 24 h apart (higher = more regular).` : null,
    };
  } else res.chronotype = null;

  // ---- model-estimated DLMO (last dlmoDays, default 365, to stay fast)
  res.dlmo = null;
  if (steps && input.dlmo !== false) {
    const sDl = lastDays(steps, input.dlmoDays || 365);
    const est = estimateDlmo(sDl, { multiplier: input.dlmoMultiplier });
    if (est && est.days.length) {
      const last = est.days.slice(-14);
      const dl = circMeanHours(last.map((d) => d.dlmo)), cb = circMeanHours(last.map((d) => d.cbtmin));
      const monthly = new Map();
      for (const d of est.days) { const k = d.d.slice(0, 7); if (!monthly.has(k)) monthly.set(k, []); monthly.get(k).push(d.dlmo); }
      res.dlmo = {
        recentDlmoH: r2(dl), recentDlmoClock: fmtClock(dl), recentCbtminClock: fmtClock(cb),
        monthly: { month: [...monthly.keys()], dlmoH: [...monthly.values()].map((a) => r2(circMeanHours(a))) },
        explain: `Model estimate (Hannay 2019 pacemaker driven by your steps): melatonin likely starts rising around ${fmtClock(dl)} and your core-temperature low is near ${fmtClock(cb)}; dim lights from about then.`,
      };
    }
  }

  // ---- caveats
  const sb = (s) => (s && s.sourceBins ? Object.keys(s.sourceBins).filter((k) => s.sourceBins[k] > 0) : []);
  const stepSrc = sb(input.steps), hrSrc = sb(input.hr);
  if (steps) res.caveats.push('Steps only exist when a device was carried: nights read as rest even if the phone sat on a desk; days under 500 steps are dropped as "not carried".');
  if (stepSrc.length > 1)
    res.caveats.push(`Step sources changed over time (${stepSrc.join(', ')}); a wrist device counts more steps than a pocketed phone, so amplitude/MESOR jumps at a device switch are not physiological.`);
  if (res.steps && res.steps.tzSuspectRanges.length)
    res.caveats.push(`Quiet hours jump by 5+ h in ${res.steps.tzSuspectRanges.map((r) => r.join(' to ')).join(', ')}: almost certainly a time zone the export did not record (travel), not a body-clock change; those windows are flagged (tzSuspect).`);
  if (hr) res.caveats.push(`Heart-rate rhythm mixes sleep, exercise and stress; sources: ${hrSrc.join(', ') || 'unknown'}. WHOOP writes sparse samples to Apple Health, so hours with dense Bluetooth/Fitbit data dominate when present.`);
  if (eps.length) res.caveats.push('Chronotype treats Fri/Sat nights as free days without alarm; iPhone "InBed" records (2020-23) are the Bedtime schedule, not measured sleep.');
  if (res.dlmo) res.caveats.push('DLMO is a model estimate with steps standing in for light (no light sensor); published step-based predictions are off by ~1-2 h, so read the trend, not the minute.');
  return res;
}
