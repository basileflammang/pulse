// Pulse analysis engine. Pure functions over the stored day objects:
//   { d: "YYYY-MM-DD", ...apple fields, w: {WHOOP}, f: {Fitbit}, j: {journal} }
// Every score here is computed against YOUR OWN rolling baselines, per device, so the
// WHOOP -> Fitbit switch doesn't break the trends.

export const DAY = 864e5;
export const t = (d) => Date.parse(d + "T12:00:00");
const isNum = (x) => typeof x === "number" && isFinite(x);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const sd = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const round = (x, n = 0) => (isNum(x) ? Math.round(x * 10 ** n) / 10 ** n : null);

/** Local calendar date "YYYY-MM-DD" (toISOString() is UTC, so it says "yesterday" after midnight in Europe). */
export function localDate(ms = Date.now()) {
  const dt = new Date(ms), p = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

export function ageOn(birthDate, d) {
  return (t(d) - Date.parse(birthDate + "T12:00:00")) / (365.2425 * DAY);
}

// ---------------------------------------------------------------- harmonised series

/** One normalised record per day, picking the best source for each metric. */
export function harmonise(days) {
  // one row per day, oldest first (later duplicates win), whatever order storage hands us
  const byD = new Map();
  for (const x of Array.isArray(days) ? days : []) if (x && typeof x.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.d)) byD.set(x.d, x);
  return [...byD.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).map((x) => {
    const w = obj(x.w), f = obj(x.f);
    const device = isNum(w.hrv) || isNum(w.rec) ? "whoop" : Object.keys(f).length ? "fitbit" : "phone";
    // HRV: WHOOP weights its RMSSD to the last deep-sleep period, so on Fitbit the closest
    // equivalent is the deep-sleep RMSSD, not the whole-night average (which is much flatter).
    const hrv = isNum(w.hrv) ? w.hrv : isNum(f.hrvDeep) ? f.hrvDeep : isNum(f.hrv) ? f.hrv : null;
    // RHR: Fitbit's daily RHR is a smoothed multi-day value. Prefer the raw lowest
    // 5-minute average during sleep when we have it.
    const rhr = isNum(w.rhr) ? w.rhr : isNum(f.rhrNight) ? f.rhrNight : isNum(f.rhr) ? f.rhr : isNum(x.rhrA) ? x.rhrA : null;
    const asleep = isNum(w.asleep) ? w.asleep : isNum(f.asleep) ? f.asleep : isNum(x.sleepA) ? x.sleepA : null;
    const deep = isNum(w.deep) ? w.deep : isNum(f.deep) ? f.deep : isNum(x.deepA) ? x.deepA : null;
    const rem = isNum(w.rem) ? w.rem : isNum(f.rem) ? f.rem : isNum(x.remA) ? x.remA : null;
    const light = isNum(w.light) ? w.light : isNum(f.light) ? f.light : null;
    const awake = isNum(w.awake) ? w.awake : isNum(f.awake) ? f.awake : null;
    const tempDev = isNum(f.temp) && isNum(f.tempBase) ? f.temp - f.tempBase : null;
    const azmPts = isNum(f.azmFat) ? f.azmFat + 2 * (f.azmCardio || 0) + 2 * (f.azmPeak || 0) : null;
    return {
      d: x.d, t: t(x.d), device,
      hrv, hrvAvg: isNum(f.hrv) ? f.hrv : null, rhr, rhrDevice: isNum(f.rhr) ? f.rhr : null,
      asleep, deep, rem, light, awake,
      inBed: isNum(w.inBed) ? w.inBed : isNum(f.inBed) ? f.inBed : num(x.inBedA),
      on: clockStr(w.on) || isoLocal(f.on), off: clockStr(w.off) || isoLocal(f.off),
      need: isNum(w.need) ? w.need : null,
      resp: isNum(w.resp) ? w.resp : isNum(f.resp) ? f.resp : num(x.respA),
      spo2: isNum(w.spo2) ? w.spo2 : isNum(f.spo2) ? f.spo2 : num(x.spo2A),
      skin: isNum(w.skin) ? w.skin : null, tempDev,
      rec: isNum(w.rec) ? w.rec : null, strain: isNum(w.strain) ? w.strain : null, azmPts,
      steps: isNum(f.steps) ? f.steps : isNum(x.steps) ? x.steps : null,
      kcalActive: num(x.akcal), km: num(x.km), flights: num(x.flights),
      walkSpeed: num(x.walkSpeed), stepLen: num(x.stepLen), asym: num(x.asym),
      wk: num(x.wk) ?? 0, wkMin: num(x.wkMin) ?? 0, wkTypes: typeof x.wkTypes === "string" ? x.wkTypes : "",
      weight: num(x.weight) ?? (isNum(f.weightG) ? f.weightG / 1000 : null),
      journal: x.j && typeof x.j === "object" ? x.j : null,
      hr24: Array.isArray(x.hr24) && x.hr24.length === 24 ? x.hr24 : null, // 24 hourly mean HR values (null where missing)
      stages: Array.isArray(x.stages) ? x.stages : null, // main-sleep segments [[startISO, endISO, stage]]
      // Fitbit (live sync) and WHOOP (history) workouts; same shape, `src` tells them apart
      workouts: Array.isArray(f.workouts) || Array.isArray(w.workouts) ? [...(Array.isArray(f.workouts) ? f.workouts : []), ...(Array.isArray(w.workouts) ? w.workouts : [])] : null,
    };
  });
}

const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const num = (v) => (isNum(v) ? v : null);
// WHOOP clock strings "YYYY-MM-DD HH:MM:SS" pass through; anything else is dropped
const clockStr = (s) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) ? s : null);

function isoLocal(z) {
  // "2026-11-20T01:50:00Z" -> local "YYYY-MM-DD HH:MM:SS" (null when missing or unparseable)
  if (typeof z !== "string" && typeof z !== "number") return null;
  const dt = new Date(z);
  if (!isFinite(dt.getTime())) return null;
  const p = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
}

// ---------------------------------------------------------------- baselines & z-scores

/**
 * Adds z-scores vs the previous `win` days *from the same device* (min `minN` points).
 * HRV is analysed on a log scale (ln RMSSD), as in HRV4Training / Plews et al.
 */
// smallest believable night-to-night spread per metric (units after the transform: ln ms for HRV)
const SD_FLOOR = { hrv: 0.05, rhr: 2, resp: 0.3, asleep: 20, skin: 0.15, spo2: 0.5 };

export function addBaselines(H, win = 60, minN = 14) {
  const keys = [
    ["hrv", (v) => Math.log(v)],
    ["rhr", (v) => v],
    ["resp", (v) => v],
    ["asleep", (v) => v],
    ["skin", (v) => v],
    ["spo2", (v) => v],
  ];
  for (let i = 0; i < H.length; i++) {
    const cur = H[i];
    for (const [k, tf] of keys) {
      if (!isNum(cur[k])) continue;
      const vals = [];
      for (let j = i - 1; j >= 0 && cur.t - H[j].t <= win * DAY; j--) {
        if (H[j].device === cur.device && isNum(H[j][k])) vals.push(tf(H[j][k]));
      }
      if (vals.length < minN) {
        cur.calibrating = true;
        continue;
      }
      // robust baseline: median and 1.4826*MAD, z clipped to ±3 (one bad night can't skew it).
      // The MAD collapses on whole-number metrics (WHOOP RHR: most nights within ±1 bpm), which
      // made a 5 bpm rise read as >3 SD, so the spread is floored at 0.6x the classic SD and at
      // a per-metric minimum day-to-day noise level.
      const m = median(vals);
      const s = Math.max(1.4826 * median(vals.map((v) => Math.abs(v - m))) || 0, 0.6 * (sd(vals) || 0), SD_FLOOR[k] || 0);
      cur[k + "Base"] = k === "hrv" ? Math.exp(m) : m;
      cur[k + "Sd"] = s;
      cur[k + "Z"] = s > 0 ? clamp((tf(cur[k]) - m) / s, -3, 3) : 0;
    }
    if (isNum(cur.tempDev)) cur.tempZ = cur.tempDev / 0.5; // Fitbit already gives deviation vs baseline
    else if (isNum(cur.skinZ)) cur.tempZ = cur.skinZ;
  }
  // HRV status (Plews 2012 / HRV4Training): 7-day rolling ln-RMSSD vs the previous 60 days,
  // with a normal band of ±0.5 SD (the "smallest worthwhile change").
  for (let i = 0; i < H.length; i++) {
    const h = H[i], v = [], base = [];
    for (let j = i; j >= 0 && h.t - H[j].t < 7 * DAY; j--) if (H[j].device === h.device && isNum(H[j].hrv)) v.push(Math.log(H[j].hrv));
    for (let j = i - 1; j >= 0 && h.t - H[j].t <= 60 * DAY; j--) if (H[j].device === h.device && isNum(H[j].hrv)) base.push(Math.log(H[j].hrv));
    if (v.length >= 3) h.hrv7 = Math.exp(mean(v));
    if (v.length >= 3 && base.length >= 21) {
      const m = mean(base), s = sd(base);
      h.hrvNormLo = Math.exp(m - 0.5 * s);
      h.hrvNormHi = Math.exp(m + 0.5 * s);
      h.hrvStatus = h.hrv7 < h.hrvNormLo ? "suppressed" : h.hrv7 > h.hrvNormHi ? "elevated" : "normal";
    }
  }
  nightSignal(H);
  return H;
}

/**
 * NightSignal (Alavi et al. 2022, Nature Medicine): nightly resting HR vs the expanding
 * median of all previous nights (per device). Yellow = +3 bpm two nights in a row,
 * red = +4 bpm two nights in a row.
 */
function nightSignal(H) {
  const hist = { whoop: [], fitbit: [], phone: [] };
  let prevOver = 0;
  for (const h of H) {
    if (!isNum(h.rhr)) {
      prevOver = 0;
      continue;
    }
    const arr = hist[h.device];
    if (arr.length >= 10) {
      const m = median(arr);
      const over = h.rhr - m;
      h.rhrMedian = m;
      h.nightSignal = over >= 4 && prevOver >= 4 ? "red" : over >= 3 && prevOver >= 3 ? "yellow" : null;
      prevOver = over;
    }
    arr.push(h.rhr);
    if (arr.length > 365) arr.shift();
  }
}

// ---------------------------------------------------------------- training load

/** Daily load on a 0-21 "strain-like" scale, + acute:chronic workload ratio (EWMA 7/28). */
export function addLoad(H) {
  // Calibrate Fitbit AZM points -> WHOOP strain by matching quantiles of the two periods.
  const strains = H.map((h) => h.strain).filter(isNum).sort((a, b) => a - b);
  const azm = H.map((h) => h.azmPts).filter(isNum).sort((a, b) => a - b);
  const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))))];
  for (const h of H) {
    if (isNum(h.strain)) h.load = h.strain;
    else if (isNum(h.azmPts) && strains.length > 30 && azm.length > 5) {
      // empirical CDF of today's AZM within the Fitbit period -> same quantile of WHOOP strain
      const rank = azm.findIndex((v) => v >= h.azmPts);
      const p = rank < 0 ? 1 : rank / Math.max(1, azm.length - 1);
      h.load = q(strains, p);
      h.loadEstimated = true;
    } else if (isNum(h.azmPts)) {
      h.load = 21 * (1 - Math.exp(-h.azmPts / 60));
      h.loadEstimated = true;
    }
  }
  // EWMAs start on the first day with real or estimated load: before that (phone-only era)
  // acute/chronic/ctl/atl/tsb stay null instead of a misleading flat zero. After it, a day
  // without load counts as a rest day (0).
  const first = H.findIndex((h) => isNum(h.load));
  let a = null, c = null;
  const la = 2 / (7 + 1), lc = 2 / (28 + 1);
  let ctl = 0, atl = 0;
  for (let i = 0; i < H.length; i++) {
    const h = H[i];
    if (first < 0 || i < first) {
      h.acute = h.chronic = h.acwr = h.ctl = h.atl = h.tsb = null;
      continue;
    }
    const x = isNum(h.load) ? h.load : 0;
    a = a == null ? x : a + la * (x - a);
    c = c == null ? x : c + lc * (x - c);
    h.acute = a;
    h.chronic = c;
    h.acwr = c > 0.5 ? a / c : null;
    // Banister fitness / fatigue / form (CTL 42 d, ATL 7 d, TSB = CTL - ATL)
    ctl += (x - ctl) / 42;
    atl += (x - atl) / 7;
    h.ctl = ctl;
    h.atl = atl;
    h.tsb = ctl - atl;
  }
  return H;
}

// ---------------------------------------------------------------- readiness / recovery

function solve(A, b) {
  // Gaussian elimination with partial pivoting (tiny systems only)
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-9) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

const features = (h, prev) => [
  1,
  isNum(h.hrvZ) ? h.hrvZ : 0,
  isNum(h.rhrZ) ? h.rhrZ : 0,
  isNum(h.asleepZ) ? h.asleepZ : 0,
  isNum(h.respZ) ? h.respZ : 0,
  prev && isNum(prev.load) ? prev.load / 21 : 0,
];

/**
 * Learns how WHOOP turned your HRV / RHR / sleep / breathing / yesterday's load into a
 * recovery %, then applies the same formula to Fitbit days. Ridge-regularised least squares.
 */
export function addReadiness(H) {
  const X = [], y = [];
  for (let i = 1; i < H.length; i++) {
    const h = H[i];
    if (isNum(h.rec) && isNum(h.hrvZ) && isNum(h.rhrZ)) {
      X.push(features(h, H[i - 1]));
      y.push(h.rec);
    }
  }
  let w = null, r2 = null;
  if (X.length >= 40) {
    const k = X[0].length, lambda = 2;
    const A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0) + (i === j && i > 0 ? lambda : 0)));
    const b = Array.from({ length: k }, (_, i) => X.reduce((s, r, n) => s + r[i] * y[n], 0));
    w = solve(A, b);
    if (w) {
      const pred = X.map((r) => r.reduce((s, x, i) => s + x * w[i], 0));
      const my = mean(y);
      r2 = 1 - pred.reduce((s, p, i) => s + (y[i] - p) ** 2, 0) / y.reduce((s, v) => s + (v - my) ** 2, 0);
    }
  }
  // Fallback weights shaped like published readiness scores (HRV-led).
  const W = w || [55, 14, -8, 5, -3, -6];
  // The first nights on a new device rest on a 14-21 night baseline whose spread is still
  // noisy, so they are flagged `readinessCalibrating` and pulled part-way to a typical day.
  const CAL = 7, scored = {};
  for (let i = 0; i < H.length; i++) {
    const h = H[i];
    delete h.readinessCalibrating;
    if (!isNum(h.hrvZ) && !isNum(h.rhrZ)) continue;
    let s = features(h, H[i - 1]).reduce((acc, x, j) => acc + x * W[j], 0);
    const k = (scored[h.device] = (scored[h.device] || 0) + 1) - 1;
    if (k < CAL) {
      s = W[0] + (s - W[0]) * (0.6 + (0.4 * k) / CAL);
      h.readinessCalibrating = true;
    }
    h.readiness = clamp(Math.round(s), 1, 99);
  }
  return { weights: W, r2, n: X.length, learned: !!w };
}

export const zoneColor = (score) => (score >= 67 ? "var(--good)" : score >= 34 ? "var(--ok)" : "var(--bad)");

// ---------------------------------------------------------------- sleep

const minutesOfDay = (s) => {
  if (!s) return null;
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? +m[1] * 60 + +m[2] : null;
};
// minutes after noon, so 23:30 -> 690 and 01:30 -> 810: averages work across midnight
const afterNoon = (m) => (m == null ? null : (m + 720) % 1440);

/**
 * Sleep Regularity Index (Phillips 2017): probability of being in the same state (asleep/awake)
 * at minutes 24 h apart, scaled to -100..100 (in practice 50-95). Built at 1-minute
 * resolution from main-sleep intervals; only pairs of days that both have a recorded night count.
 */
export function sleepRegularityIndex(H) {
  const nights = H.filter((h) => h.on && h.off);
  if (nights.length < 7) return null;
  const toMin = (s) => Date.parse(s.replace(" ", "T")) / 60000;
  const first = Math.floor(toMin(nights[0].on.slice(0, 10) + " 00:00:00"));
  const last = Math.ceil(toMin(nights[nights.length - 1].off.slice(0, 10) + " 00:00:00")) + 1440;
  const len = last - first;
  if (len <= 0 || len > 400 * 1440) return null;
  const asleep = new Uint8Array(len);
  const covered = new Uint8Array(Math.ceil(len / 1440));
  for (const h of nights) {
    const a = Math.max(0, Math.round(toMin(h.on) - first)), b = Math.min(len, Math.round(toMin(h.off) - first));
    for (let m = a; m < b; m++) asleep[m] = 1;
    const wakeDay = Math.floor(b / 1440);
    if (wakeDay < covered.length) covered[wakeDay] = 1;
  }
  let same = 0, total = 0;
  for (let d = 0; d + 1 < covered.length; d++) {
    if (!covered[d] || !covered[d + 1]) continue;
    for (let m = d * 1440; m < (d + 1) * 1440 && m + 1440 < len; m++) {
      total++;
      if (asleep[m] === asleep[m + 1440]) same++;
    }
  }
  return total >= 5 * 1440 ? -100 + (200 * same) / total : null;
}

/** Sleep timing stats over the last `n` days: regularity, midpoint, social jet lag, debt. */
export function sleepStats(H, n = 30) {
  const recent = H.filter((h) => h.on && h.off).slice(-n);
  const onsets = recent.map((h) => afterNoon(minutesOfDay(h.on))).filter(isNum);
  const wakes = recent.map((h) => afterNoon(minutesOfDay(h.off))).filter(isNum);
  const mids = recent.map((h) => {
    const a = afterNoon(minutesOfDay(h.on)), b = afterNoon(minutesOfDay(h.off));
    return isNum(a) && isNum(b) ? (a + (b >= a ? b : b + 1440)) / 2 : null;
  });
  const weekday = [], weekend = [];
  recent.forEach((h, i) => {
    if (!isNum(mids[i])) return;
    const dow = new Date(h.t).getDay(); // the morning you woke up
    (dow === 0 || dow === 6 ? weekend : weekday).push(mids[i]);
  });
  // Regularity score in the spirit of the Sleep Regularity Index: how much bed/wake times
  // move from one night to the next (100 = identical every night).
  const diffs = [];
  for (let i = 1; i < recent.length; i++) {
    const a = afterNoon(minutesOfDay(recent[i].on)), b = afterNoon(minutesOfDay(recent[i - 1].on));
    const c = afterNoon(minutesOfDay(recent[i].off)), d = afterNoon(minutesOfDay(recent[i - 1].off));
    if ([a, b, c, d].every(isNum)) diffs.push((Math.abs(a - b) + Math.abs(c - d)) / 2);
  }
  const sri = sleepRegularityIndex(recent);
  const regularity = isNum(sri) ? Math.round(sri) : diffs.length ? clamp(Math.round(100 - mean(diffs) / 1.8), 0, 100) : null;
  const asleep = H.slice(-7).map((h) => h.asleep).filter(isNum);
  // WHOOP's "sleep need" folds in debt and strain (median ~9 h for you), so use a fixed 8 h
  // target, the middle of the 7-9 h range linked with the lowest mortality.
  const need = 480;
  return {
    nights: recent.length,
    onset: median(onsets), wake: median(wakes), mid: median(mids.filter(isNum)),
    onsetSd: sd(onsets), wakeSd: sd(wakes),
    socialJetLag: weekday.length && weekend.length ? median(weekend) - median(weekday) : null,
    regularity, avg7: mean(asleep), need, debt7: asleep.length ? asleep.reduce((s, x) => s + (need - x), 0) : null,
  };
}

export const clock = (m) => {
  if (!isNum(m)) return "–";
  const x = Math.round(m + 720) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};

// ---------------------------------------------------------------- alerts

/** "Body under strain" check, in the spirit of Mishra et al. 2020 / Scripps DETECT. */
export function alerts(H) {
  const out = [];
  const last = H.slice(-3).filter((h) => isNum(h.rhrZ) || isNum(h.hrvZ));
  const h = last[last.length - 1];
  if (!h) return out;
  const signals = [];
  if (isNum(h.rhrZ) && h.rhrZ > 1.5) signals.push(`resting HR ${round(h.rhr)} bpm (${round(h.rhr - h.rhrBase, 1)} above normal)`);
  if (isNum(h.hrvZ) && h.hrvZ < -1.5) signals.push(`HRV ${round(h.hrv)} ms, well below your ${round(h.hrvBase)} ms baseline`);
  if (isNum(h.respZ) && h.respZ > 1.5) signals.push(`breathing rate up to ${round(h.resp, 1)}/min`);
  if (isNum(h.tempDev) && h.tempDev > 0.5) signals.push(`skin temperature +${round(h.tempDev, 1)}°C`);
  else if (isNum(h.skinZ) && h.skinZ > 1.5) signals.push(`skin temperature up`);
  const streak = last.filter((x) => (isNum(x.rhrZ) && x.rhrZ > 1) || (isNum(x.hrvZ) && x.hrvZ < -1)).length;
  if (h.nightSignal) {
    out.push({
      level: h.nightSignal === "red" ? "bad" : "warn",
      title: h.nightSignal === "red" ? "NightSignal: red" : "NightSignal: yellow",
      text: `Your overnight resting HR has been ${round(h.rhr - h.rhrMedian, 1)}+ bpm above your usual ${round(h.rhrMedian)} bpm for two nights. In the Stanford study this pattern flagged infections days before symptoms. It can also follow alcohol, travel or heavy training.`,
    });
  }
  if (signals.length >= 2 || (signals.length && streak >= 2)) {
    out.push({
      level: signals.length >= 3 ? "bad" : "warn",
      title: signals.length >= 3 ? "Your body is fighting something" : "Your body is under strain",
      text: `Last night: ${signals.join(", ")}. This pattern often shows up 1–2 days before you feel sick, or after alcohol, a late meal or a very hard day. Prioritise sleep and go easy today.`,
    });
  }
  const acwr = h.acwr;
  if (isNum(acwr) && acwr > 1.5) out.push({ level: "warn", title: "Training spike", text: `Your last 7 days of load are ${round(acwr, 1)}× your 4-week average. Spikes above 1.5× are linked with higher injury risk.` });
  return out;
}

// ---------------------------------------------------------------- insights

function pearson(a, b) {
  const n = a.length;
  if (n < 8) return null;
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : null;
}

/** What moves your next-morning HRV? Lagged correlations against your own z-scored HRV. */
export function drivers(H) {
  const byT = new Map(H.map((h) => [h.d, h]));
  const next = (h) => byT.get(new Date(h.t + DAY).toISOString().slice(0, 10));
  const tests = [
    { label: "Hard day (load)", f: (h) => h.load },
    { label: "Steps", f: (h) => h.steps },
    { label: "Sleep duration", note: "same night", f: (h, n) => n && n.asleep, same: true },
    { label: "Late bedtime", note: "later than usual", f: (h, n) => n && afterNoon(minutesOfDay(n.on)), same: true },
    { label: "Deep sleep", note: "same night", f: (h, n) => n && n.deep, same: true },
    { label: "Worked out", f: (h) => (h.wk ? 1 : 0) },
  ];
  // journal questions (WHOOP era)
  const qs = new Map();
  for (const h of H) if (h.journal) for (const q of Object.keys(h.journal)) qs.set(q, (qs.get(q) || 0) + 1);
  for (const [q, n] of qs) if (n >= 15) tests.push({ label: q.replace(/\?$/, ""), note: "journal", f: (h) => (h.journal && q in h.journal ? (h.journal[q] ? 1 : 0) : null) });

  const res = [];
  for (const tst of tests) {
    const xs = [], ys = [];
    for (const h of H) {
      const n = next(h);
      if (!n || !isNum(n.hrvZ)) continue;
      const x = tst.f(h, n);
      if (!isNum(x)) continue;
      xs.push(x);
      ys.push(n.hrvZ);
    }
    const r = pearson(xs, ys);
    if (r == null) continue;
    const sig = Math.abs(r) > 2 / Math.sqrt(xs.length);
    let effect = "";
    if (xs.every((x) => x === 0 || x === 1)) {
      // binary behaviour: % difference in next-morning HRV, yes vs no (needs >= 5 of each)
      const yes = ys.filter((_, i) => xs[i] === 1), no = ys.filter((_, i) => xs[i] === 0);
      if (yes.length < 5 || no.length < 5) continue;
      const sdHrv = 0.3; // typical ln-RMSSD SD, converts z back to ~%
      effect = ` · ${mean(yes) > mean(no) ? "+" : ""}${Math.round((Math.exp((mean(yes) - mean(no)) * sdHrv) - 1) * 100)}% HRV`;
    }
    res.push({ label: tst.label, note: `${tst.note ? tst.note + " · " : ""}n=${xs.length}${effect}${sig ? "" : " · weak"}`, value: r, sig, n: xs.length });
  }
  return res.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

/** Day-of-week pattern of a metric (mean z-score per weekday). */
export function weekdayPattern(H, key = "hrvZ") {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const b = names.map(() => []);
  for (const h of H) if (isNum(h[key])) b[new Date(h.t).getDay()].push(h[key]);
  return names.map((n, i) => ({ label: n, value: b[i].length >= 4 ? mean(b[i]) : 0, n: b[i].length }));
}

// ---------------------------------------------------------------- device comparison

export function deviceComparison(H) {
  const stat = (dev, k) => {
    const v = H.filter((h) => h.device === dev).slice(-90).map((h) => h[k]).filter(isNum);
    if (v.length < 5) return null;
    const dd = v.slice(1).map((x, i) => Math.abs(x - v[i]));
    return { n: v.length, mean: mean(v), sd: sd(v), dayChange: mean(dd) };
  };
  return {
    hrv: { whoop: stat("whoop", "hrv"), fitbitDeep: stat("fitbit", "hrv"), fitbitAvg: stat("fitbit", "hrvAvg") },
    rhr: { whoop: stat("whoop", "rhr"), fitbitRaw: stat("fitbit", "rhr"), fitbitApp: stat("fitbit", "rhrDevice") },
  };
}

// ---------------------------------------------------------------- rolling helpers for charts

export function series(H, key, { from = 0 } = {}) {
  return H.filter((h) => h.t >= from && isNum(h[key])).map((h) => [h.t, h[key]]);
}

export function rolling(H, key, days = 7, { from = 0, transform } = {}) {
  const out = [];
  for (let i = 0; i < H.length; i++) {
    if (H[i].t < from) continue;
    const v = [];
    for (let j = i; j >= 0 && H[i].t - H[j].t < days * DAY; j--) if (isNum(H[j][key])) v.push(transform ? transform(H[j][key]) : H[j][key]);
    if (v.length >= Math.max(2, Math.ceil(days / 3))) out.push([H[i].t, mean(v)]);
  }
  return out;
}

export function monthly(H, key) {
  const m = new Map();
  for (const h of H) if (isNum(h[key])) {
    const k = h.d.slice(0, 7);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(h[key]);
  }
  return [...m.entries()].filter(([, v]) => v.length >= 7).map(([k, v]) => [t(k + "-15"), mean(v)]);
}

export { mean, sd, median, isNum, clamp };
