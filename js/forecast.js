// Pulse forecasting: tomorrow's readiness / HRV / resting HR from what is known by tonight.
//
// Model: ridge regression (closed form, standardised features, lambda picked on a
// time-ordered hold-out) with autoregressive terms + exogenous features (today's load,
// steps, workout, bedtime habits, day of week, device).
// Evaluation: strict walk-forward, expanding window, retrained every 7 days. A row for
// "evening of day t -> morning of day t+1" is only ever trained on rows whose target was
// observed by day t, so no future information leaks into a prediction.
// Intervals: Adaptive Conformal Inference (Gibbs & Candès 2021) on the model's own past
// out-of-sample residuals, so the 80 % band is calibrated empirically, not assumed Gaussian.
// Tonight's bedtime is unknown in the evening, so at prediction time we assume your typical
// bedtime ("bedDev" = 0). The model still learns how much a later bedtime costs, which we
// expose as a lever ("each hour later = -x readiness").

import * as charts from "./charts.js";

const DAY = 864e5;
const isNum = (x) => typeof x === "number" && isFinite(x);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const quantile = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const idx = clamp(p, 0, 1) * (s.length - 1), lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// minutes after noon (23:30 -> 690, 01:30 -> 810) so medians work across midnight
const bedMin = (s) => {
  if (typeof s !== "string") return null;
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? ((+m[1] * 60 + +m[2] + 720) % 1440) : null;
};
const clockAfterNoon = (m) => {
  if (!isNum(m)) return "–";
  const x = ((Math.round(m + 720) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};

// ---------------------------------------------------------------- feature engineering

export const FEATURES = [
  { key: "y0", label: "Today's value", why: "where you are this morning" },
  { key: "y3", label: "3-day average", why: "short-term momentum" },
  { key: "y7", label: "7-day average", why: "where you usually sit lately" },
  { key: "hrvZ", label: "Today's HRV", why: "this morning's HRV vs your normal" },
  { key: "rhrZ", label: "Today's resting HR", why: "this morning's resting HR vs normal" },
  { key: "sleepZ", label: "Last night's sleep", why: "sleep duration vs your normal" },
  { key: "load", label: "Today's strain", why: "training + activity load today" },
  { key: "acute", label: "7-day load", why: "how hard the last week was" },
  { key: "tsb", label: "Form", why: "fitness minus fatigue (Banister)" },
  { key: "steps", label: "Steps today", why: "general activity" },
  { key: "wk", label: "Worked out today", why: "any logged workout" },
  { key: "lateLast", label: "Last night's bedtime", why: "hours later than your usual" },
  { key: "bedDrift", label: "Bedtime drift", why: "last week's bedtimes vs last month" },
  { key: "dow", label: "Same weekday", why: "your average on this weekday lately" },
  { key: "weekend", label: "Weekend morning", why: "tomorrow is Sat/Sun" },
  { key: "goingOut", label: "Fri/Sat night", why: "tonight is Friday or Saturday" },
  { key: "fitbit", label: "Fitbit era", why: "device offset" },
  { key: "bedDev", label: "Tonight's bedtime", why: "assumed typical; see lever" },
];
const FKEYS = FEATURES.map((f) => f.key);
const LABEL = Object.fromEntries(FEATURES.map((f) => [f.key, f]));

export const TARGETS = {
  readiness: { label: "Readiness", get: (h) => (isNum(h.readiness) ? h.readiness : null), unit: "", lo: 1, hi: 99 },
  hrvZ: { label: "HRV z-score", get: (h) => (isNum(h.hrvZ) ? h.hrvZ : null), unit: "z", lo: -3, hi: 3 },
  // resting HR as deviation from the per-device rolling baseline (baseline for day t+1 only
  // uses nights up to day t, so it is known the evening before)
  rhr: { label: "Resting HR", get: (h) => (isNum(h.rhr) && isNum(h.rhrBase) ? h.rhr - h.rhrBase : null), unit: "bpm", lo: -20, hi: 20 },
};

/**
 * Causal per-day context: rolling stats that only use days <= i (same device).
 * Returns ctxs[i] = { typicalBed, bed7, bed28, ... }.
 */
function dailyContext(H) {
  const out = new Array(H.length);
  for (let i = 0; i < H.length; i++) {
    const h = H[i], beds28 = [], beds7 = [], bedsPrev = [];
    for (let j = i; j >= 0 && h.t - H[j].t < 28 * DAY; j--) {
      if (H[j].device !== h.device) continue;
      const b = bedMin(H[j].on);
      if (!isNum(b)) continue;
      beds28.push(b);
      if (h.t - H[j].t < 7 * DAY) beds7.push(b);
      if (j < i) bedsPrev.push(b);
    }
    out[i] = {
      typicalBed: beds28.length >= 5 ? median(beds28) : null,
      prevTypicalBed: bedsPrev.length >= 5 ? median(bedsPrev) : null,
      bedDrift: beds7.length >= 3 && beds28.length >= 10 ? (median(beds7) - median(beds28)) / 60 : null,
    };
  }
  return out;
}

function targetHistory(H, i, tget, n) {
  const v = [];
  for (let j = i; j >= 0 && H[i].t - H[j].t < n * DAY; j--) {
    if (H[j].device !== H[i].device) continue;
    const y = tget(H[j]);
    if (isNum(y)) v.push(y);
  }
  return v;
}

/** Feature row for "evening of day i" (bedDev uses day i+1's actual bedtime when given). */
function featureRow(H, i, ctx, tget, withBedtime) {
  const h = H[i], c = ctx[i];
  const y0 = tget(h);
  const h3 = targetHistory(H, i, tget, 3), h7 = targetHistory(H, i, tget, 7);
  const tomorrow = new Date(h.t + DAY).getDay(), tonight = new Date(h.t).getDay();
  const bLast = bedMin(h.on);
  let bedDev = 0;
  if (withBedtime && H[i + 1] && isNum(c.typicalBed)) {
    const b = bedMin(H[i + 1].on);
    if (isNum(b)) bedDev = clamp((b - c.typicalBed) / 60, -4, 4);
  }
  // same weekday as tomorrow over the last 8 weeks (days i-6, i-13, ...), same device
  const dowVals = [];
  for (let j = i - 6; j >= 0 && h.t - H[j].t < 56 * DAY; j -= 7) {
    if (H[j].device !== h.device) continue;
    const y = tget(H[j]);
    if (isNum(y)) dowVals.push(y);
  }
  const worked = (h.wk || 0) > 0 || (h.wkMin || 0) > 0 || (Array.isArray(h.workouts) && h.workouts.length > 0);
  return {
    y0: isNum(y0) ? y0 : null,
    y3: h3.length ? mean(h3) : null,
    y7: h7.length >= 3 ? mean(h7) : null,
    hrvZ: isNum(h.hrvZ) ? h.hrvZ : null,
    rhrZ: isNum(h.rhrZ) ? h.rhrZ : null,
    sleepZ: isNum(h.asleepZ) ? h.asleepZ : null,
    load: isNum(h.load) ? h.load : null,
    acute: isNum(h.acute) ? h.acute : null,
    tsb: isNum(h.tsb) ? h.tsb : null,
    steps: isNum(h.steps) ? h.steps / 1000 : null,
    wk: worked ? 1 : 0,
    lateLast: isNum(bLast) && isNum(c.prevTypicalBed) ? clamp((bLast - c.prevTypicalBed) / 60, -4, 4) : null,
    bedDrift: c.bedDrift,
    dow: dowVals.length >= 2 ? mean(dowVals) : null,
    weekend: tomorrow === 0 || tomorrow === 6 ? 1 : 0,
    goingOut: tonight === 5 || tonight === 6 ? 1 : 0,
    fitbit: h.device === "fitbit" ? 1 : 0,
    bedDev,
  };
}

/** All supervised rows (day i -> day i+1, consecutive, same wearable device). */
function buildRows(H, ctx, tget) {
  const rows = [];
  for (let i = 0; i + 1 < H.length; i++) {
    const h = H[i], n = H[i + 1];
    if (h.device === "phone" || n.device !== h.device || n.t - h.t !== DAY) continue;
    const y = tget(n);
    if (!isNum(y)) continue;
    rows.push({
      i, d: n.d, t: n.t, device: n.device, y,
      x: featureRow(H, i, ctx, tget, true),
      xPlan: featureRow(H, i, ctx, tget, false), // what we'd actually know that evening
    });
  }
  return rows;
}

// ---------------------------------------------------------------- ridge regression

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Standardisation stats + standardised design matrix (missing -> training mean, z = 0). */
function prepare(rows, keys) {
  const mu = keys.map((key) => {
    const v = rows.map((r) => r.x[key]).filter(isNum);
    return v.length ? mean(v) : 0;
  });
  const sdv = keys.map((key, j) => {
    const v = rows.map((r) => r.x[key]).filter(isNum);
    if (v.length < 2) return 0;
    const s = Math.sqrt(v.reduce((a, x) => a + (x - mu[j]) ** 2, 0) / (v.length - 1));
    return s > 1e-9 ? s : 0;
  });
  const Z = rows.map((r) => keys.map((key, j) => (sdv[j] && isNum(r.x[key]) ? (r.x[key] - mu[j]) / sdv[j] : 0)));
  return { mu, sd: sdv, Z };
}

/** Gram matrix and X'y over rows [0, n) with y centred on its mean. */
function gram(Z, rows, n, k) {
  const ym = mean(rows.slice(0, n).map((r) => r.y));
  const A = Array.from({ length: k }, () => new Array(k).fill(0)), bv = new Array(k).fill(0);
  for (let q = 0; q < n; q++) {
    const z = Z[q], dy = rows[q].y - ym;
    for (let a = 0; a < k; a++) {
      bv[a] += z[a] * dy;
      for (let c = a; c < k; c++) A[a][c] += z[a] * z[c];
    }
  }
  for (let a = 0; a < k; a++) for (let c = 0; c < a; c++) A[a][c] = A[c][a];
  return { A, bv, ym };
}

function ridgeSolve(G, lambda) {
  const k = G.bv.length;
  const A = G.A.map((r, a) => r.map((v, c) => v + (a === c ? lambda : 0)));
  return solve(A, G.bv) || new Array(k).fill(0);
}

function standardise(model, x) {
  return model.keys.map((key, j) => (model.sd[j] && isNum(x[key]) ? (x[key] - model.mu[j]) / model.sd[j] : 0));
}
function predictRaw(model, x) {
  const z = standardise(model, x);
  return model.b0 + z.reduce((s, v, j) => s + v * model.beta[j], 0);
}

const LAMBDAS = [0.3, 1, 3, 10, 30, 100, 300];

/**
 * Ridge with lambda picked on the last 25 % of the (time-ordered) training rows, then refit
 * on all of them. The intercept is the (unpenalised) training mean.
 */
function trainRidge(rows, keys) {
  const k = keys.length, P = prepare(rows, keys);
  let best = 10;
  if (rows.length >= 40) {
    const cut = Math.floor(rows.length * 0.75);
    const G = gram(P.Z, rows, cut, k);
    let bestErr = Infinity;
    for (const lam of LAMBDAS) {
      const beta = ridgeSolve(G, lam);
      let err = 0;
      for (let q = cut; q < rows.length; q++) err += Math.abs(rows[q].y - (G.ym + P.Z[q].reduce((s, v, j) => s + v * beta[j], 0)));
      if (err < bestErr) {
        bestErr = err;
        best = lam;
      }
    }
  }
  const G = gram(P.Z, rows, rows.length, k);
  const beta = ridgeSolve(G, best);
  const model = { keys, mu: P.mu, sd: P.sd, beta, b0: G.ym, lambda: best, n: rows.length };
  model.resid = rows.map((r, q) => r.y - (G.ym + P.Z[q].reduce((s, v, j) => s + v * beta[j], 0)));
  return model;
}

// ---------------------------------------------------------------- walk-forward backtest

const MIN_TRAIN = 60, RETRAIN_DAYS = 7, ALPHA = 0.2, ACI_GAMMA = 0.01, RESID_WINDOW = 120;

function metrics(pts) {
  const p = pts.filter((q) => isNum(q.pred) && isNum(q.actual));
  if (!p.length) return null;
  const err = p.map((q) => q.actual - q.pred);
  const pers = p.filter((q) => isNum(q.persistence)), m7 = p.filter((q) => isNum(q.mean7));
  const mae = mean(err.map(Math.abs));
  const maeP = pers.length ? mean(pers.map((q) => Math.abs(q.actual - q.persistence))) : null;
  const maeM = m7.length ? mean(m7.map((q) => Math.abs(q.actual - q.mean7))) : null;
  const bestBase = Math.min(...[maeP, maeM].filter(isNum));
  const withBand = p.filter((q) => isNum(q.lo) && isNum(q.hi));
  return {
    n: p.length, mae, rmse: Math.sqrt(mean(err.map((e) => e * e))), bias: mean(err),
    coverage80: withBand.length ? withBand.filter((q) => q.actual >= q.lo && q.actual <= q.hi).length / withBand.length : null,
    width80: withBand.length ? mean(withBand.map((q) => q.hi - q.lo)) : null,
    baselines: { persistence: maeP, mean7: maeM },
    // skill vs the better of the two naive forecasts (positive = model beats naive)
    skill: isFinite(bestBase) && bestBase > 0 ? 1 - mae / bestBase : null,
    r: corr(p.map((q) => q.pred), p.map((q) => q.actual)),
  };
}
function corr(a, b) {
  if (a.length < 5) return null;
  const ma = mean(a), mb = mean(b);
  let n = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    n += (a[i] - ma) * (b[i] - mb);
    x += (a[i] - ma) ** 2;
    y += (b[i] - mb) ** 2;
  }
  return x && y ? n / Math.sqrt(x * y) : null;
}

/**
 * Walk-forward for one target. Rows are time ordered; row r's target is the morning of
 * day i+1, so it may train predictions made on evening j only when i+1 <= j.
 */
function walkForward(H, rows, keys, spec, { oracleBedtime = false } = {}) {
  const pts = [];
  let model = null, lastTrainT = -Infinity, alpha = ALPHA;
  const oos = []; // past OOS residuals (scaled by the device's spread) with availability time
  const perf = []; // past abs errors of each candidate forecast, for the combination weights
  for (const r of rows) {
    const evening = H[r.i].t; // prediction made on the evening of day i
    const train = rows.filter((q) => q.t <= evening);
    if (train.length < MIN_TRAIN) continue;
    if (!model || evening - lastTrainT >= RETRAIN_DAYS * DAY) {
      model = trainRidge(train, keys);
      lastTrainT = evening;
    }
    const x = oracleBedtime ? r.x : r.xPlan;
    const cand = candidates(H, r.i, spec, clamp(predictRaw(model, x), spec.lo, spec.hi));
    const w = comboWeights(perf.filter((p) => p.t <= evening), r.device);
    const pred = clamp(cand.ridge * w.ridge + cand.persistence * w.persistence + cand.mean7 * w.mean7, spec.lo, spec.hi);
    const scale = deviceScale(H, r.i, spec.get, train, r.device);
    // conformal band from scaled residuals whose targets were already observed by this evening
    const past = oos.filter((o) => o.t <= evening).slice(-RESID_WINDOW).map((o) => o.e * scale);
    const res = past.length >= 20 ? past : model.resid.map((e) => e * 1.15);
    const a = clamp(alpha, 0.02, 0.6);
    const lo = clamp(pred + quantile(res, a / 2), spec.lo, spec.hi);
    const hi = clamp(pred + quantile(res, 1 - a / 2), spec.lo, spec.hi);
    const miss = r.y < lo || r.y > hi ? 1 : 0;
    alpha += ACI_GAMMA * (ALPHA - miss); // ACI update once the outcome is known (next morning)
    oos.push({ t: r.t, e: (r.y - pred) / scale });
    perf.push({ t: r.t, device: r.device, y: r.y, c: { ridge: cand.ridge, persistence: cand.persistence, mean7: cand.mean7 } });
    pts.push({ t: r.t, d: r.d, device: r.device, actual: r.y, pred, ridge: cand.ridge, lo, hi, persistence: cand.rawPersistence, mean7: cand.rawMean7, w });
  }
  return { pts, alpha, oos, perf, model };
}

/** The three candidate forecasts: ridge, "same as today", 7-day mean (same device). */
function candidates(H, i, spec, ridge) {
  const h7 = targetHistory(H, i, spec.get, 7);
  let persistence = spec.get(H[i]);
  if (!isNum(persistence)) {
    const hist = targetHistory(H, i, spec.get, 4);
    persistence = hist.length ? hist[0] : null;
  }
  const mean7 = h7.length ? mean(h7) : null;
  return {
    ridge, rawPersistence: persistence, rawMean7: mean7,
    persistence: isNum(persistence) ? persistence : ridge, mean7: isNum(mean7) ? mean7 : ridge,
  };
}

/**
 * Forecast combination: the convex mix of {ridge, "same as today", 7-day mean} (weights on
 * a 0.25 grid) with the lowest MAE over the last 90 out-of-sample days on this device (all
 * devices while the current one has < 14 scored days). Only past errors are used, so a new
 * device falls back towards a naive guess until the regression has earned its keep there.
 */
const GRID = [];
for (let r = 0; r <= 4; r++) for (let p = 0; p <= 4 - r; p++) GRID.push({ ridge: r / 4, persistence: p / 4, mean7: (4 - r - p) / 4 });
function comboWeights(perf, device) {
  const own = perf.filter((p) => p.device === device);
  const pool = (own.length >= 14 ? own : perf).slice(-90);
  const RIDGE = { ridge: 1, persistence: 0, mean7: 0 };
  if (pool.length < 10) return RIDGE;
  let best = RIDGE, bestErr = Infinity, ridgeErr = 0;
  for (const p of pool) ridgeErr += Math.abs(p.y - p.c.ridge);
  for (const g of GRID) {
    let e = 0;
    for (const p of pool) e += Math.abs(p.y - (g.ridge * p.c.ridge + g.persistence * p.c.persistence + g.mean7 * p.c.mean7));
    // tiny preference for the regression on ties
    e -= g.ridge * 1e-9;
    if (e < bestErr) {
      bestErr = e;
      best = g;
    }
  }
  // only move away from the regression when the mix is clearly better (> 3 %) on past days
  return bestErr < ridgeErr * 0.97 ? { ...best } : RIDGE;
}

/** Robust spread of the target on this device over the last 60 days (known by day i). */
function deviceScale(H, i, tget, train, device) {
  const v = targetHistory(H, i, tget, 60);
  // new device without history yet: borrow the spread of the most recent training targets
  const src = v.length >= 10 ? v : train.map((q) => q.y).slice(-60);
  void device;
  if (src.length < 10) return 1;
  const m = median(src);
  const s = 1.4826 * median(src.map((x) => Math.abs(x - m)));
  return s > 1e-6 ? s : 1;
}

function evaluate(pts) {
  const all = metrics(pts);
  return {
    ...(all || { n: 0 }),
    byEra: { whoop: metrics(pts.filter((p) => p.device === "whoop")), fitbit: metrics(pts.filter((p) => p.device === "fitbit")) },
  };
}

// ---------------------------------------------------------------- sleep need

/**
 * Tonight's sleep need. Heuristic, labelled as such: 8 h base, plus strain cost learned from
 * how WHOOP's own sleep-need moved with your strain, plus paying back 1/4 of the 7-day debt.
 */
function sleepNeed(H, ctx) {
  const xs = [], ys = [];
  for (let i = 0; i + 1 < H.length; i++) {
    if (isNum(H[i + 1].need) && isNum(H[i].load) && H[i + 1].t - H[i].t === DAY) {
      xs.push(H[i].load);
      ys.push(H[i + 1].need);
    }
  }
  let slope = 4; // min per strain unit, fallback
  let learned = false;
  if (xs.length >= 30) {
    const mx = mean(xs), my = mean(ys);
    const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    if (sxx > 0) {
      slope = clamp(xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / sxx, 0, 15);
      learned = true;
    }
  }
  const last = H[H.length - 1];
  if (!last) return null;
  const loads = H.slice(-60).map((h) => h.load).filter(isNum);
  const typLoad = loads.length ? median(loads) : 8;
  const strainAdj = isNum(last.load) ? clamp(slope * (last.load - typLoad), -30, 60) : 0;
  const recent = H.slice(-7).map((h) => h.asleep).filter(isNum);
  const debt7 = recent.length ? recent.reduce((s, x) => s + (480 - x), 0) * (7 / recent.length) : 0;
  const debtAdj = clamp(debt7 / 4, 0, 60);
  const needMin = Math.round(480 + strainAdj + debtAdj);
  const wakes = H.slice(-14).map((h) => bedMin(h.off)).filter(isNum);
  const wake = wakes.length >= 3 ? median(wakes) : null;
  const typical = ctx[H.length - 1] ? ctx[H.length - 1].typicalBed : null;
  return {
    needMin, strainAdj: Math.round(strainAdj), debtAdj: Math.round(debtAdj), slope, learned, n: xs.length,
    typicalBed: typical, wake, asleepBy: isNum(wake) ? wake - needMin : null,
  };
}

const GROUPS = [
  { id: "morning", label: "How you woke up today", keys: ["y0", "hrvZ", "rhrZ", "sleepZ"], naive: "persistence" },
  { id: "trend", label: "Your recent trend", keys: ["y3", "y7"], naive: "mean7" },
  { id: "activity", label: "Today's activity", keys: ["load", "acute", "tsb", "steps", "wk"] },
  { id: "timing", label: "Bedtime pattern", keys: ["lateLast", "bedDrift"] },
  { id: "calendar", label: "Day of the week", keys: ["dow", "weekend", "goingOut"] },
  { id: "device", label: "Device", keys: ["fitbit"] },
];

/**
 * Exact additive split of (forecast - your average) into a few plain-language groups:
 * pred - b0 = w_r * sum(ridge contributions) + w_p * (today - b0) + w_m * (7d mean - b0).
 * Grouping also stops collinear features (strain vs steps vs workout) from showing
 * opposite-signed contributions that would be confusing on their own.
 */
function groupDrivers(fi, cand, w, b0) {
  const by = new Map(fi.map((f) => [f.key, f]));
  return GROUPS.map((g) => {
    const parts = g.keys.map((k) => by.get(k)).filter(Boolean);
    let c = parts.reduce((s, f) => s + (isNum(f.contribution) ? f.contribution : 0), 0);
    if (g.naive) c += w[g.naive] * (cand[g.naive] - b0);
    const main = parts.filter((f) => isNum(f.contribution)).sort((p, q) => Math.abs(q.contribution) - Math.abs(p.contribution))[0];
    return { id: g.id, label: g.label, contribution: c, parts, main };
  }).sort((p, q) => Math.abs(q.contribution) - Math.abs(p.contribution));
}

// ---------------------------------------------------------------- public API

const cache = new WeakMap();

/**
 * trainForecast(H) -> {
 *   tomorrow: { d, readiness:{mean,lo,hi}, hrvZ:{mean,lo,hi,ms,msLo,msHi}, rhr:{mean,lo,hi,dev}, sleepNeedMin, sleep },
 *   featureImportance: [{key,label,why,coef,contribution,value}],
 *   levers: { bedtimePerHour: { readiness, hrvZ, rhr } },
 *   backtest: { target, mae, rmse, coverage80, width80, baselines:{persistence,mean7}, nTest, skill, byEra, points, oracleBedtimeMae },
 *   backtests: { readiness, hrvZ, rhr }, ok, reason
 * }
 */
export function trainForecast(H, { oracleAll = false } = {}) {
  if (!Array.isArray(H) || !H.length) return { ok: false, reason: "No data yet." };
  if (cache.has(H) && (!oracleAll || cache.get(H).oracleAll)) return cache.get(H);
  const ctx = dailyContext(H);
  const out = { ok: false, oracleAll, tomorrow: null, featureImportance: [], levers: { bedtimePerHour: {} }, backtest: null, backtests: {} };
  const last = H.length - 1, lastDay = H[last];
  out.tomorrow = { d: new Date(lastDay.t + DAY).toISOString().slice(0, 10), basedOn: lastDay.d, device: lastDay.device };

  for (const [name, spec] of Object.entries(TARGETS)) {
    const rows = buildRows(H, ctx, spec.get);
    const keys = FKEYS.filter((k) => !(name === "hrvZ" && k === "hrvZ")); // y0 already is hrvZ
    if (rows.length < MIN_TRAIN + 10) {
      out.backtests[name] = { target: name, nTrain: rows.length, nTest: 0, insufficient: true };
      continue;
    }
    const wf = walkForward(H, rows, keys, spec);
    const ev = evaluate(wf.pts);
    // "what if bedtime were known" re-run (costly; the app only needs it for readiness)
    const oracle = name === "readiness" || oracleAll ? metrics(walkForward(H, rows, keys, spec, { oracleBedtime: true }).pts) : null;
    const bt = { target: name, nTrain: rows.length, nTest: ev.n, ...ev, oracleBedtimeMae: oracle ? oracle.mae : null, points: wf.pts };
    delete bt.n;
    out.backtests[name] = bt;

    // final model on everything observed so far, predicting from tonight (typical bedtime)
    const model = trainRidge(rows, keys);
    const x = featureRow(H, last, ctx, spec.get, false);
    const canPredict = lastDay.device !== "phone";
    const cand = candidates(H, last, spec, clamp(predictRaw(model, x), spec.lo, spec.hi));
    const w = comboWeights(wf.perf, lastDay.device);
    const pred = clamp(cand.ridge * w.ridge + cand.persistence * w.persistence + cand.mean7 * w.mean7, spec.lo, spec.hi);
    const scale = deviceScale(H, last, spec.get, rows, lastDay.device);
    const res = wf.oos.slice(-RESID_WINDOW).map((o) => o.e * scale);
    const a = clamp(wf.alpha, 0.02, 0.6);
    const lo = clamp(pred + quantile(res, a / 2), spec.lo, spec.hi), hi = clamp(pred + quantile(res, 1 - a / 2), spec.lo, spec.hi);
    const jb = keys.indexOf("bedDev");
    // bedtimePerHour: the model's association per hour later (unscaled, what the app states as
    // the lever). bedtimeWhatIfPerHour: the same lever as it moves the blended forecast (it acts
    // through the regression part only, so it is scaled by that part's combination weight).
    out.levers.bedtimePerHour[name] = jb >= 0 && model.sd[jb] ? model.beta[jb] / model.sd[jb] : null;
    (out.levers.bedtimeWhatIfPerHour ||= {})[name] = jb >= 0 && model.sd[jb] ? (w.ridge * model.beta[jb]) / model.sd[jb] : null;
    if (!canPredict) continue;
    const fc = { mean: pred, lo, hi, weights: w };
    if (name === "hrvZ") {
      const b = lastDay.hrvBase, s = lastDay.hrvSd; // ln-scale baseline -> ms
      if (isNum(b) && isNum(s)) Object.assign(fc, { ms: b * Math.exp(pred * s), msLo: b * Math.exp(lo * s), msHi: b * Math.exp(hi * s) });
    }
    if (name === "rhr") {
      // baseline for tomorrow ~ today's baseline (it moves < 0.1 bpm/day)
      const base = isNum(lastDay.rhrBase) ? lastDay.rhrBase : null;
      Object.assign(fc, { dev: pred, devLo: lo, devHi: hi, mean: base != null ? base + pred : null, lo: base != null ? base + lo : null, hi: base != null ? base + hi : null, base });
    }
    out.tomorrow[name] = fc;
    if (name === "readiness") {
      const z = standardise(model, x);
      out.featureImportance = keys.map((k, j) => ({
        key: k, label: LABEL[k].label, why: LABEL[k].why, coef: model.beta[j],
        contribution: w.ridge * z[j] * model.beta[j], value: x[k], z: z[j],
      })).filter((f) => f.key !== "bedDev").sort((p, q) => Math.abs(q.coef) - Math.abs(p.coef));
      out.drivers = groupDrivers(out.featureImportance, cand, w, model.b0);
      out.model = { lambda: model.lambda, n: model.n, intercept: model.b0, weights: w };
    }
  }
  const sn = sleepNeed(H, ctx);
  out.tomorrow.sleepNeedMin = sn ? sn.needMin : null;
  out.tomorrow.sleep = sn;
  if (out.backtests.readiness && !out.backtests.readiness.insufficient) {
    out.backtest = out.backtests.readiness;
    out.ok = !!out.tomorrow.readiness;
  }
  if (!out.ok) {
    const n = (out.backtests.readiness && out.backtests.readiness.nTrain) || 0;
    out.reason = lastDay.device === "phone"
      ? "No wearable data for the last night."
      : `Needs about ${MIN_TRAIN + 10} nights with a readiness score to learn from; you have ${n}.`;
  }
  cache.set(H, out);
  return out;
}

// ---------------------------------------------------------------- rendering

const zoneColor = (s) => (s >= 67 ? "var(--good)" : s >= 34 ? "var(--ok)" : "var(--bad)");
const f0 = (x) => (isNum(x) ? String(Math.round(x)) : "–");
const f1 = (x) => (isNum(x) ? (Math.round(x * 10) / 10).toFixed(1) : "–");
const sign = (x, dp = 1) => (isNum(x) ? `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x).toFixed(dp)}` : "–");
const hm = (min) => (isNum(min) ? `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, "0")}` : "–");
const pct = (x) => (isNum(x) ? `${Math.round(x * 100)}%` : "–");

/** Explain one driver in plain words with its raw value. */
function driverText(f) {
  const v = f.value;
  switch (f.key) {
    case "y0": return isNum(v) ? `scored ${Math.round(v * 10) / 10} this morning` : "no score this morning";
    case "y3": return isNum(v) ? `3-day average ${Math.round(v * 10) / 10}` : "";
    case "y7": return isNum(v) ? `7-day average ${Math.round(v * 10) / 10}` : "";
    case "hrvZ": return isNum(v) ? `HRV ${sign(v)} SD vs normal` : "no HRV reading";
    case "rhrZ": return isNum(v) ? `resting HR ${sign(v)} SD vs normal` : "no resting HR";
    case "sleepZ": return isNum(v) ? `sleep ${sign(v)} SD vs normal` : "no sleep data";
    case "load": return isNum(v) ? `strain ${f1(v)} / 21 today` : "no load data";
    case "acute": return isNum(v) ? `7-day load ${f1(v)} / day` : "";
    case "tsb": return isNum(v) ? `form ${sign(v)} (fitness − fatigue)` : "";
    case "steps": return isNum(v) ? `${Math.round(v * 1000).toLocaleString()} steps today` : "no step data";
    case "wk": return v ? "worked out today" : "no workout today";
    case "lateLast": return isNum(v) ? `last night's bedtime ${sign(v)} h vs usual` : "no bedtime data";
    case "bedDrift": return isNum(v) ? `bedtimes drifting ${sign(v)} h this week` : "";
    case "dow": return isNum(v) ? `averages ${Math.round(v)} on this weekday` : "";
    case "weekend": return v ? "weekend morning" : "weekday morning";
    case "goingOut": return v ? "Friday/Saturday night" : "weeknight";
    case "fitbit": return v ? "Fitbit" : "WHOOP";
    default: return "";
  }
}

/**
 * Forecast card. Training takes a few hundred ms, so the card shows a placeholder first and
 * fills in on the next tick (the result is cached per H array, so re-renders are instant).
 */
export function renderForecast(root, ctx = {}) {
  const H = ctx.H || [];
  const card = document.createElement("div");
  card.className = "card fc-card";
  root.appendChild(card);
  const run = () => {
    let fc;
    try {
      fc = ctx.forecast || trainForecast(H);
    } catch (e) {
      fc = { ok: false, reason: "Forecast unavailable: " + (e && e.message ? e.message : "error") };
    }
    fill(card, fc, ctx);
  };
  if (cache.has(H) || ctx.forecast) run();
  else {
    card.innerHTML = `<div class="fc-head"><h3>Tomorrow</h3><span class="pill">forecast</span></div><div class="fc-skel"></div><p class="note muted">Backtesting your forecast…</p>`;
    setTimeout(run, 30);
  }
  return card;
}

function fill(card, fc, ctx) {
  const C = ctx.charts || charts;
  const H = ctx.H || [];
  if (!fc.ok) {
    card.innerHTML = `<div class="fc-head"><h3>Tomorrow</h3><span class="pill">forecast</span></div>
      <p class="note muted">${esc(fc.reason || "Not enough data to forecast yet.")}</p>`;
    return;
  }
  const T = fc.tomorrow, R = T.readiness, bt = fc.backtest;
  // after midnight the "tomorrow" row (last data day + 1) is already today's date: it is the
  // morning after the sleep you are about to get, so don't call it tomorrow
  const wdName = new Date(Date.parse(T.d + "T12:00:00")).toLocaleDateString(undefined, { weekday: "long" });
  const nowD = new Date(), p2 = (n) => String(n).padStart(2, "0");
  const todayLocal = `${nowD.getFullYear()}-${p2(nowD.getMonth() + 1)}-${p2(nowD.getDate())}`;
  const tomorrowLabel = `${T.d <= todayLocal ? "Next wake-up" : "Tomorrow"} · ${wdName}`;
  const weak = !isNum(bt.skill) || bt.skill < 0.1;
  const conf = weak ? `<span class="pill ok">low confidence</span>` : bt.skill > 0.2 ? `<span class="pill good">skill ${pct(bt.skill)}</span>` : `<span class="pill">skill ${pct(bt.skill)}</span>`;
  const perH = fc.levers.bedtimePerHour.readiness;
  const whatIf = fc.levers.bedtimeWhatIfPerHour || {};
  const perHFc = isNum(whatIf.readiness) ? whatIf.readiness : perH; // moves the blended forecast
  const typ = T.sleep && isNum(T.sleep.typicalBed) ? T.sleep.typicalBed : null;
  const showLever = isNum(perH) && perH < -0.5;

  card.innerHTML = `
    <div class="fc-head"><h3>${esc(tomorrowLabel)}</h3>${conf}</div>
    <div class="fc-hero">
      <div class="fc-big"></div>
      <div class="fc-range">
        <div class="fc-scale" aria-hidden="true"><div class="fc-band"></div><div class="fc-dot"></div></div>
        <div class="fc-range-txt"></div>
        <small class="fc-cap"></small>
      </div>
    </div>
    ${showLever ? `<div class="fc-sec">If you fall asleep at…</div><div class="seg fc-seg" role="group" aria-label="Bedtime scenario"></div>` : ""}
    <div class="grid3 fc-mini"></div>
    <div class="fc-sec">What's driving it</div>
    <div class="fc-drivers"></div>
    <div class="fc-lever"></div>
    <details class="fc-details">
      <summary>How accurate is this?<small>${bt.nTest} days tested</small></summary>
      <div class="fc-bt"></div>
    </details>`;

  // ---- hero + bedtime what-if (lever learned by the model, applied on top of the forecast)
  const big = card.querySelector(".fc-big"), band = card.querySelector(".fc-band"), dot = card.querySelector(".fc-dot");
  const rtxt = card.querySelector(".fc-range-txt"), cap = card.querySelector(".fc-cap");
  const setHero = (shiftH) => {
    const d = showLever ? perHFc * shiftH : 0;
    const m = clamp(R.mean + d, 1, 99), lo = clamp(R.lo + d, 1, 99), hi = clamp(R.hi + d, 1, 99);
    big.textContent = f0(m);
    big.style.color = zoneColor(m);
    band.style.left = `${lo}%`;
    band.style.width = `${Math.max(1, hi - lo)}%`;
    dot.style.left = `${m}%`;
    dot.style.background = zoneColor(m);
    rtxt.innerHTML = `80% range <b>${f0(lo)}–${f0(hi)}</b>`;
    cap.textContent = shiftH === 0
      ? `Predicted readiness if you sleep at your usual time${isNum(typ) ? ` (${clockAfterNoon(typ)})` : ""}.`
      : `If you fall asleep ${Math.abs(shiftH)} h ${shiftH < 0 ? "earlier" : "later"} than usual: ${sign(d, 0)} points.`;
  };
  setHero(0);
  const seg = card.querySelector(".fc-seg");
  if (seg) {
    for (const sh of [-1, 0, 1, 2]) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = isNum(typ) ? clockAfterNoon(typ + sh * 60) : sh === 0 ? "usual" : `${sh > 0 ? "+" : ""}${sh} h`;
      b.setAttribute("aria-pressed", sh === 0 ? "true" : "false");
      if (sh === 0) b.className = "on";
      b.onclick = () => {
        seg.querySelectorAll("button").forEach((x) => {
          x.classList.toggle("on", x === b);
          x.setAttribute("aria-pressed", x === b ? "true" : "false");
        });
        setHero(sh);
      };
      seg.appendChild(b);
    }
  }

  // ---- mini metrics
  const mini = card.querySelector(".fc-mini");
  const addMini = (k, v, d) => {
    const m = document.createElement("div");
    m.className = "metric";
    m.innerHTML = `<div class="k">${k}</div><div class="v">${v}</div><div class="d muted">${d}</div>`;
    mini.appendChild(m);
  };
  const Hz = T.hrvZ;
  if (Hz && isNum(Hz.ms)) addMini("HRV", `${f0(Hz.ms)}<small> ms</small>`, `likely ${f0(Hz.msLo)}–${f0(Hz.msHi)}`);
  else if (Hz) addMini("HRV", `${sign(Hz.mean)}<small> z</small>`, "vs your normal");
  const Rh = T.rhr;
  if (Rh && isNum(Rh.mean)) addMini("Resting HR", `${f1(Rh.mean)}<small> bpm</small>`, `likely ${f0(Rh.lo)}–${f0(Rh.hi)}`);
  const sn = T.sleep;
  if (sn) addMini("Sleep need", hm(sn.needMin).replace(" ", ""), isNum(sn.asleepBy) ? `asleep by ${clockAfterNoon(sn.asleepBy)}` : "tonight");
  if (sn) mini.insertAdjacentHTML("afterend", `<p class="note muted fc-foot">Sleep need = 8 h + ${sn.strainAdj} min for today's strain + ${sn.debtAdj} min to repay ¼ of your 7-day sleep debt${isNum(sn.wake) ? `, timed to your usual wake-up (${clockAfterNoon(sn.wake)})` : ""}.</p>`);

  // ---- drivers, grouped (exact additive split of forecast − your average)
  const dv = card.querySelector(".fc-drivers");
  // the device offset is folded into "your average" rather than shown as a driver
  const devG = (fc.drivers || []).find((g) => g.id === "device");
  const avg = (fc.model ? fc.model.intercept : 0) + (devG && isNum(devG.contribution) ? devG.contribution : 0);
  const groups = (fc.drivers || []).filter((g) => g.id !== "device" && isNum(g.contribution));
  const shown = groups.filter((g) => Math.abs(g.contribution) >= 0.5).slice(0, 4);
  const maxC = Math.max(4, ...shown.map((g) => Math.abs(g.contribution)));
  if (!shown.length) dv.innerHTML = `<p class="note muted">Nothing stands out today: the forecast sits near your average.</p>`;
  for (const g of shown) {
    const row = document.createElement("div");
    row.className = "fc-drv";
    const w = Math.min(50, (Math.abs(g.contribution) / maxC) * 50);
    const sub = g.main ? driverText(g.main) : "";
    row.innerHTML = `<div class="fc-drv-l">${esc(g.label)}<small>${esc(sub)}</small></div>
      <div class="fc-drv-bar"><i class="${g.contribution < 0 ? "neg" : "pos"}" style="${g.contribution < 0 ? "right" : "left"}:50%;width:${w}%"></i></div>
      <div class="fc-drv-v ${g.contribution < 0 ? "down" : "up"}">${sign(g.contribution)}</div>`;
    dv.appendChild(row);
  }
  dv.insertAdjacentHTML("beforeend", `<p class="note muted fc-foot">Points added to or taken from your average of ${f0(avg)}${devG && Math.abs(devG.contribution) >= 0.5 ? " on this device" : ""}.</p>`);

  // ---- lever headline
  const lv = card.querySelector(".fc-lever");
  if (showLever) {
    const perHz = fc.levers.bedtimePerHour.hrvZ, sdl = H.length ? H[H.length - 1].hrvSd : null;
    const hrvPct = isNum(perHz) && isNum(sdl) ? (Math.exp(perHz * sdl) - 1) * 100 : null;
    const gain = isNum(bt.oracleBedtimeMae) && bt.mae > 0 ? 1 - bt.oracleBedtimeMae / bt.mae : null;
    lv.innerHTML = `<div class="fc-lever-in"><b>Tonight's bedtime is your biggest lever.</b> In your data, each hour later than usual goes with about <b>${f1(-perH)} fewer points</b>${isNum(hrvPct) && hrvPct < 0 ? ` and ${f0(-hrvPct)}% lower HRV` : ""} the next morning (an association, not proof).${isNum(gain) && gain > 0.05 ? ` Knowing your bedtime in advance would cut this forecast's error by ${pct(gain)}.` : ""}</div>`;
  } else if (isNum(perH)) {
    lv.innerHTML = `<p class="note muted">Bedtime shift effect on tomorrow: ${sign(perH)} points per hour later (weak).</p>`;
  }

  // ---- backtest
  const box = card.querySelector(".fc-bt");
  const pts = bt.points.slice(-120);
  if (pts.length >= 5) {
    const zones = [];
    for (let i = 1; i < pts.length; i++) if (pts[i].device !== pts[i - 1].device) zones.push({ from: pts[i].t, to: pts[pts.length - 1].t, label: pts[i].device === "fitbit" ? "Fitbit" : "WHOOP" });
    box.appendChild(C.lineChart({
      series: [
        { name: "Forecast", color: "var(--accent)", points: pts.map((p) => [p.t, p.pred]), width: 2 },
        { name: "Actual", color: "var(--text)", points: pts.map((p) => [p.t, p.actual]), dots: true, r: 2, opacity: 0.8 },
      ],
      band: { lo: pts.map((p) => [p.t, p.lo]), hi: pts.map((p) => [p.t, p.hi]) },
      zones, height: 180, yMin: 0, yMax: 100,
    }));
    box.insertAdjacentHTML("beforeend", `<p class="note muted fc-foot">Last ${pts.length} forecasts vs what happened. Shaded = 80% range.</p>`);
  }
  const rowsHtml = [
    ["Typical miss", `±${f1(bt.mae)} pts`, `average gap between forecast and real score`],
    ["Naive guesses miss", `±${f1(bt.baselines.persistence)} · ±${f1(bt.baselines.mean7)}`, `"same as today" · "7-day average"`],
    ["Skill", pct(bt.skill), `error cut vs the better naive guess${weak ? " · weak: day-to-day readiness is mostly noise" : ""}`],
    ["80% range hit rate", pct(bt.coverage80), "share of days inside the band (target 80%)"],
    ["If bedtime were known", `±${f1(bt.oracleBedtimeMae)} pts`, "same model fed your actual bedtime"],
  ];
  for (const [era, m] of Object.entries(bt.byEra || {})) {
    if (!m) continue;
    rowsHtml.push([`${era === "whoop" ? "WHOOP" : "Fitbit"} era`, `±${f1(m.mae)} · ${pct(m.coverage80)} hit`, `n=${m.n}, skill ${pct(m.skill)}${m.n < 30 ? " · small sample" : ""}`]);
  }
  for (const k of ["hrvZ", "rhr"]) {
    const b = fc.backtests[k];
    if (!b || b.insufficient) continue;
    rowsHtml.push([k === "hrvZ" ? "HRV forecast" : "Resting HR forecast", `±${k === "hrvZ" ? f1(b.mae) + " SD" : f1(b.mae) + " bpm"}`, `skill ${pct(b.skill)} · 80% range hit ${pct(b.coverage80)}`]);
  }
  box.insertAdjacentHTML("beforeend", `<div class="fc-rows">${rowsHtml.map(([l, r, s2]) => `<div class="list-row"><div class="l">${esc(l)}<small>${esc(s2)}</small></div><div class="r">${esc(r)}</div></div>`).join("")}</div>
    <p class="note muted fc-foot">Every past forecast used only data available that evening. Ridge regression retrained weekly (λ=${esc(String(fc.model ? fc.model.lambda : "–"))}); the band comes from its own past errors (adaptive conformal), so it widens when it has been wrong.</p>`);
}
