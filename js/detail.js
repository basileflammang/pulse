// Deep-dive pages: every metric on Today taps through to one of these.
// renderDetail(root, key, ctx) builds the whole page; the numbers come from the pure helpers
// exported below (metricRows, summarize, records, nextDayCorrelates, ...), which run in node.
//
// Ground rules (same as engine.js): never compare levels across the WHOOP -> Fitbit switch.
// Baselines, percentiles, records and streaks are computed per measuring source.

import * as EngineMod from "./engine.js";
import * as ChartsMod from "./charts.js";

const DAY = 864e5;
const isNum = (x) => typeof x === "number" && isFinite(x);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const sdev = (a) => {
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
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (x, n = 0) => (isNum(x) ? x.toLocaleString("en-US", { maximumFractionDigits: n, minimumFractionDigits: n }) : "–");
const hm = (min) => (isNum(min) ? `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, "0")}` : "–");
const signed = (x, n = 0) => (isNum(x) ? (x > 0 ? "+" : x < 0 ? "−" : "±") + num(Math.abs(x), n) : "–");
const dateLabel = (d) => {
  const dt = new Date(d + "T12:00:00");
  return dt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
};
const shortDate = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" });

/** Minutes after noon for "YYYY-MM-DD HH:MM:SS" (23:30 -> 690, 01:30 -> 810), so means work across midnight. */
export function afterNoon(s) {
  if (!s) return null;
  const m = String(s).match(/[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  return ((+m[1] * 60 + +m[2]) + 720) % 1440;
}

// ------------------------------------------------------------------ metric definitions

const SRC_LABEL = { whoop: "WHOOP", fitbit: "Fitbit", phone: "iPhone", est: "Fitbit (est.)" };
export const srcLabel = (s) => SRC_LABEL[s] || s;

/**
 * Public metadata for the integrator. higherIsBetter: true / false / null (null = neither,
 * e.g. training load, where both too little and too much are a problem).
 */
export const metricMeta = {
  readiness: { label: "Readiness", unit: "%", color: "var(--good)", higherIsBetter: true, explain: "How ready your body is today (1–99), from HRV, resting HR, sleep and breathing vs your own baseline." },
  hrv: { label: "HRV", unit: "ms", color: "var(--hrv)", higherIsBetter: true, explain: "Heart-rate variability (RMSSD) in deep sleep. Higher = calmer, better-recovered nervous system." },
  rhr: { label: "Resting HR", unit: "bpm", color: "var(--rhr)", higherIsBetter: false, explain: "Your lowest sustained heart rate overnight. Lower = fitter and more recovered." },
  sleep: { label: "Sleep", unit: "h", color: "var(--sleep)", higherIsBetter: true, explain: "Time actually asleep in your main sleep, not counting time awake in bed." },
  load: { label: "Load", unit: "/21", color: "var(--strain)", higherIsBetter: null, explain: "How hard the day was for your heart, on WHOOP's 0–21 strain scale (estimated from Fitbit zone minutes)." },
  steps: { label: "Steps", unit: "", color: "var(--good)", higherIsBetter: true, explain: "Steps per day: iPhone before November 2026, Fitbit after." },
  resp: { label: "Breathing", unit: "/min", color: "var(--accent)", higherIsBetter: false, explain: "Breaths per minute while asleep. Very stable night to night; a jump often means illness." },
  spo2: { label: "Blood oxygen", unit: "%", color: "var(--sleep)", higherIsBetter: true, explain: "Average blood-oxygen saturation while asleep. 95–100% is normal at sea level." },
  temp: { label: "Temperature", unit: "°C", color: "var(--ok)", higherIsBetter: false, explain: "Overnight skin temperature vs your own normal. +0.5 °C or more often comes before feeling ill." },
};

// Internal spec: how to read each metric off a harmonised day, and how to show it.
const SPEC = {
  readiness: { get: (h) => h.readiness, src: (h) => h.device, pooled: true, dp: 0, when: "morning", chart: (v) => v, fmt: (v) => num(v), axis: (v) => Math.round(v), yMin: 0, yMax: 100 },
  hrv: { get: (h) => h.hrv, src: (h) => h.device, log: true, dp: 0, when: "morning", chart: (v) => v, fmt: (v) => num(v), axis: (v) => Math.round(v) },
  rhr: { get: (h) => h.rhr, src: (h) => h.device, dp: 1, when: "morning", chart: (v) => v, fmt: (v) => num(v, v % 1 ? 1 : 0), axis: (v) => Math.round(v) },
  sleep: { get: (h) => h.asleep, src: (h) => h.device, dp: 0, when: "night", chart: (v) => v / 60, fmt: (v) => hm(v), axis: (v) => v.toFixed(1) + "h", deltaFmt: (d) => `${d < 0 ? "−" : "+"}${Math.round(Math.abs(d))} min` },
  load: { get: (h) => h.load, src: (h) => (h.loadEstimated ? "est" : "whoop"), pooled: true, dp: 1, when: "day", chart: (v) => v, fmt: (v) => num(v, 1), axis: (v) => v.toFixed(0), yMin: 0 },
  steps: { get: (h) => h.steps, src: (h) => (h.device === "fitbit" ? "fitbit" : "phone"), dp: 0, when: "day", chart: (v) => v, fmt: (v) => num(v), axis: (v) => (v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + "k" : Math.round(v)), yMin: 0 },
  resp: { get: (h) => h.resp, src: (h) => h.device, recNeutral: true, dp: 1, when: "morning", chart: (v) => v, fmt: (v) => num(v, 1), axis: (v) => v.toFixed(1) },
  spo2: { get: (h) => h.spo2, src: (h) => h.device, dp: 1, when: "morning", chart: (v) => v, fmt: (v) => num(v, 1), axis: (v) => v.toFixed(1) },
  temp: {
    // Fitbit gives a deviation vs its own baseline; on WHOOP we use skin temp minus Pulse's 60-day baseline.
    get: (h) => (isNum(h.tempDev) ? h.tempDev : isNum(h.skin) && isNum(h.skinBase) ? h.skin - h.skinBase : null),
    src: (h) => h.device, pooled: true, recNeutral: true, dp: 2, when: "morning", chart: (v) => v, fmt: (v) => signed(v, 2), axis: (v) => (v > 0 ? "+" : "") + v.toFixed(1),
  },
};
export const METRIC_KEYS = Object.keys(SPEC);
const NOUN = { morning: "nights", night: "nights", day: "days" };

// ------------------------------------------------------------------ pure helpers

/**
 * One row per day that has the metric: {i (index in H), d, t, src, v, base, sd, z, lo, hi}.
 * base/sd/z use the previous 60 days from the SAME source (min 14), robust median + 1.4826·MAD,
 * ln-scale for HRV. lo/hi = baseline ± 1 robust SD (where ~68% of your nights fall).
 */
const MEMO = new WeakMap();
export function metricRows(H, keyOrSpec, { win = 60, minN = 14 } = {}) {
  const S = typeof keyOrSpec === "string" ? SPEC[keyOrSpec] : keyOrSpec;
  if (!S || !Array.isArray(H)) return [];
  const memoKey = typeof keyOrSpec === "string" && win === 60 && minN === 14 ? keyOrSpec + ":" + H.length : null;
  if (memoKey) {
    const m = MEMO.get(H);
    if (m && m.has(memoKey)) return m.get(memoKey);
  }
  const rows = buildRows(H, S, win, minN);
  if (memoKey) {
    if (!MEMO.has(H)) MEMO.set(H, new Map());
    MEMO.get(H).set(memoKey, rows);
  }
  return rows;
}
function buildRows(H, S, win, minN) {
  const tf = S.log ? (v) => Math.log(v) : (v) => v;
  const inv = S.log ? (v) => Math.exp(v) : (v) => v;
  const rows = [];
  for (let i = 0; i < H.length; i++) {
    const h = H[i];
    if (!h) continue;
    const v = S.get(h);
    if (!isNum(v) || (S.log && v <= 0)) continue;
    rows.push({ i, d: h.d, t: h.t, src: S.src(h), v });
  }
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k], vals = [];
    for (let j = k - 1; j >= 0 && r.t - rows[j].t <= win * DAY; j--) if (rows[j].src === r.src) vals.push(tf(rows[j].v));
    if (vals.length < minN) continue;
    const m = median(vals);
    let s = 1.4826 * median(vals.map((x) => Math.abs(x - m)));
    if (!(s > 0)) s = sdev(vals);
    r.base = inv(m);
    r.sd = s;
    r.z = s > 0 ? clamp((tf(r.v) - m) / s, -4, 4) : 0;
    r.lo = inv(m - s);
    r.hi = inv(m + s);
  }
  return rows;
}

/** Share (0-100) of `values` below v, ties counted half. */
export function percentileOf(values, v) {
  const a = values.filter(isNum);
  if (!a.length || !isNum(v)) return null;
  let below = 0, eq = 0;
  for (const x of a) if (x < v) below++; else if (x === v) eq++;
  return (100 * (below + 0.5 * eq)) / a.length;
}

/** Ordinary least squares y = a + b·x with Pearson r. */
export function ols(points) {
  const p = points.filter((q) => isNum(q[0]) && isNum(q[1]));
  const n = p.length;
  if (n < 3) return null;
  const mx = mean(p.map((q) => q[0])), my = mean(p.map((q) => q[1]));
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of p) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  if (!sxx) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx, r: syy ? sxy / Math.sqrt(sxx * syy) : 0, n };
}

/** Weak = could easily be chance: |r| below ~2 standard errors (2/√n). */
export const isWeak = (r, n) => !isNum(r) || !(n > 3) || Math.abs(r) < 2 / Math.sqrt(n);

/** Headline numbers for the hero + tiles. Windows and percentiles use the current source only. */
export function summarize(rows, { pooled = false } = {}) {
  if (!rows || !rows.length) return null;
  const cur = rows[rows.length - 1];
  // pooled: the metric is already device-normalised (readiness, calibrated load, temp deviation)
  const same = pooled ? rows : rows.filter((r) => r.src === cur.src);
  const vals = same.map((r) => r.v);
  const win = (n, offset = 0) => {
    const a = same.filter((r) => r.t > cur.t - (n + offset) * DAY && r.t <= cur.t - offset * DAY).map((r) => r.v);
    return a.length ? { mean: mean(a), n: a.length } : null;
  };
  const last30 = same.filter((r) => r.t > cur.t - 30 * DAY);
  const fit = ols(last30.map((r) => [(r.t - cur.t) / (7 * DAY), r.v]));
  return {
    cur, src: cur.src, pooled, poolLabel: pooled && new Set(rows.map((r) => r.src)).size > 1 ? "all devices" : srcLabel(cur.src), n: same.length, sources: [...new Set(rows.map((r) => r.src))],
    pct: percentileOf(vals, cur.v),
    w7: win(7), w30: win(30), w90: win(90), prev30: win(30, 30),
    median: median(vals), min: Math.min(...vals), max: Math.max(...vals),
    trend: fit ? { perWeek: fit.slope, r: fit.r, n: fit.n, weak: isWeak(fit.r, fit.n) } : null,
    first: same[0].d,
  };
}

/** One plain-English line about where today's value sits vs your baseline. */
export function interpret(z, hib) {
  if (!isNum(z)) return "Still learning your baseline (needs 14 nights on this device).";
  const a = Math.abs(z);
  const where = a < 0.5 ? "right at your normal" : a < 1.5 ? (z > 0 ? "a bit above your normal" : "a bit below your normal") : z > 0 ? "well above your normal" : "well below your normal";
  if (a < 0.5 || hib == null) return where[0].toUpperCase() + where.slice(1) + ".";
  const good = hib ? z > 0 : z < 0;
  return where[0].toUpperCase() + where.slice(1) + (good ? (a < 1.5 ? ", a good sign." : ", a very good sign.") : a < 1.5 ? ", worth keeping an eye on." : ", your body is likely under strain.");
}

/** Best/worst days per source + longest streaks above/below baseline + the current streak. */
export function records(rows, hib = true, k = 3) {
  const bySrc = new Map();
  for (const r of rows) {
    if (!bySrc.has(r.src)) bySrc.set(r.src, []);
    bySrc.get(r.src).push(r);
  }
  const out = { sources: [] };
  for (const [src, a] of bySrc) {
    const sorted = [...a].sort((x, y) => y.v - x.v);
    const top = sorted.slice(0, k), bottom = sorted.slice(-k).reverse();
    out.sources.push({ src, n: a.length, best: hib === false ? bottom : top, worst: hib === false ? top : bottom, first: a[0].d, last: a[a.length - 1].d });
  }
  out.sources.sort((x, y) => (x.last < y.last ? 1 : -1)); // most recent source first
  // streaks: consecutive calendar days with z > 0 (above) / z < 0 (below); missing days break it
  const runs = { above: null, below: null };
  let cur = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const dir = !isNum(r.z) ? null : r.z > 0 ? "above" : r.z < 0 ? "below" : null;
    const contiguous = cur && i > 0 && r.t - rows[i - 1].t <= 1.5 * DAY && rows[i - 1].src === r.src;
    if (dir && cur && contiguous && cur.dir === dir) {
      cur.len++;
      cur.to = r.d;
    } else cur = dir ? { dir, len: 1, from: r.d, to: r.d, src: r.src } : null;
    if (cur && (!runs[cur.dir] || cur.len > runs[cur.dir].len)) runs[cur.dir] = { ...cur };
  }
  out.longestAbove = runs.above;
  out.longestBelow = runs.below;
  out.current = cur && rows.length && cur.to === rows[rows.length - 1].d ? cur : null;
  return out;
}

/** Longest run of consecutive days meeting `pred(row)`. */
export function longestRun(rows, pred) {
  let best = null, cur = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (pred(r)) {
      if (cur && r.t - rows[i - 1].t <= 1.5 * DAY) {
        cur.len++;
        cur.to = r.d;
      } else cur = { len: 1, from: r.d, to: r.d };
      if (!best || cur.len > best.len) best = { ...cur };
    } else cur = null;
  }
  return best;
}

/** Bedtime minus your median bedtime over the previous 30 recorded nights (min 7), in minutes. */
export function bedtimeLateness(H) {
  const out = new Map(), hist = [];
  for (const h of H) {
    const m = afterNoon(h && h.on);
    if (m == null) continue;
    if (hist.length >= 7) out.set(h.d, m - median(hist.slice(-30)));
    hist.push(m);
  }
  return out;
}

/** Mean z vs baseline per weekday (of the day the value belongs to). */
export function weekdayZ(rows) {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const b = names.map(() => []);
  for (const r of rows) if (isNum(r.z)) b[(new Date(r.d + "T12:00:00").getDay() + 6) % 7].push(r.z);
  return names.map((label, i) => ({ label, value: b[i].length ? mean(b[i]) : 0, n: b[i].length }));
}

/** Raw values grouped by calendar month (for the ridgeline), using one source only. */
export function monthGroups(rows, src, minN = 5) {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const b = names.map(() => []);
  for (const r of rows) if (r.src === src) b[+r.d.slice(5, 7) - 1].push(r.v);
  return names.map((label, i) => ({ label, values: b[i] })).filter((g) => g.values.length >= minN);
}

/** The source with the most rows (used where mixing devices would mislead). */
export function mainSource(rows) {
  const c = new Map();
  for (const r of rows) c.set(r.src, (c.get(r.src) || 0) + 1);
  let best = null;
  for (const [s, n] of c) if (!best || n > best[1]) best = [s, n];
  return best ? best[0] : null;
}

/**
 * What predicts this metric the next day? Pearson r between a candidate (day d, or the night
 * that ends on morning d+1) and the metric's z-score vs baseline on day d+1. Z-scores are per
 * source, so the device switch can't create a fake correlation. Correlation, not causation.
 */
export function nextDayCorrelates(H, key, { minN = 20, top = 8 } = {}) {
  if (!SPEC[key] || !H || H.length < 3) return [];
  const zmap = (spec) => {
    const m = new Map();
    for (const r of metricRows(H, spec)) if (isNum(r.z)) m.set(r.d, r.z);
    return m;
  };
  const Z = {
    target: zmap(key), hrv: zmap("hrv"), rhr: zmap("rhr"), resp: zmap("resp"), sleep: zmap("sleep"), steps: zmap("steps"), readiness: zmap("readiness"),
    deep: zmap({ get: (h) => h.deep, src: (h) => h.device }),
  };
  const late = bedtimeLateness(H);
  const byD = new Map(H.map((h) => [h.d, h]));
  const nextD = (d) => new Date(Date.parse(d + "T12:00:00Z") + DAY).toISOString().slice(0, 10);
  const L = metricMeta[key].label;
  const g = (m, d) => (m.has(d) ? m.get(d) : null);
  // x(hd, hn): hd = day d, hn = day d+1 (whose night ended on the morning of d+1)
  const cands = [
    { id: "self", label: `${L} the day before`, note: "carry-over", x: (hd) => g(Z.target, hd.d) },
    { id: "load", label: "Hard day (load)", note: "day before", x: (hd) => (isNum(hd.load) ? hd.load : null) },
    { id: "steps", label: "Steps", note: "day before, vs usual", x: (hd) => g(Z.steps, hd.d) },
    { id: "workout", label: "Worked out", note: "day before", x: (hd) => (hd.wk > 0 ? 1 : 0), binary: true },
    { id: "sleep", label: "Sleep duration", note: key === "sleep" ? "" : "night before, vs usual", x: (hd, hn) => g(Z.sleep, hn.d) },
    { id: "bed", label: "Late bedtime", note: key === "sleep" ? "same night, vs usual" : "night before, vs usual", x: (hd, hn) => (late.has(hn.d) ? late.get(hn.d) : null) },
    { id: "deep", label: "Deep sleep", note: "night before, vs usual", x: (hd, hn) => g(Z.deep, hn.d) },
    { id: "hrv", label: "HRV", note: "morning before", x: (hd) => g(Z.hrv, hd.d) },
    { id: "rhr", label: "Resting HR", note: "morning before", x: (hd) => g(Z.rhr, hd.d) },
    { id: "resp", label: "Breathing rate", note: "morning before", x: (hd) => g(Z.resp, hd.d) },
  ];
  if (SPEC[key].when === "day") {
    cands.push({ id: "readinessAM", label: "Readiness that morning", note: "same day", x: (hd, hn) => g(Z.readiness, hn.d) });
    cands.push({ id: "hrvAM", label: "HRV that morning", note: "same day", x: (hd, hn) => g(Z.hrv, hn.d) });
  }
  const skip = { hrv: ["hrv"], rhr: ["rhr"], resp: ["resp"], sleep: ["sleep", "deep"], steps: ["steps"], load: ["load"], readiness: [], spo2: [], temp: [] }[key] || [];
  const qs = new Map();
  for (const h of H) if (h && h.journal) for (const q of Object.keys(h.journal)) qs.set(q, (qs.get(q) || 0) + 1);
  for (const [q, n] of qs) if (n >= 15) cands.push({ id: "j:" + q, label: q.replace(/\?$/, ""), note: "journal, day before", x: (hd) => (hd.journal && q in hd.journal ? (hd.journal[q] ? 1 : 0) : null), binary: true });

  const out = [];
  for (const c of cands) {
    if (skip.includes(c.id)) continue;
    const xs = [], ys = [];
    for (const hd of H) {
      if (!hd) continue;
      const hn = byD.get(nextD(hd.d));
      if (!hn) continue;
      const y = g(Z.target, hn.d);
      if (!isNum(y)) continue;
      const x = c.x(hd, hn);
      if (!isNum(x)) continue;
      xs.push(x);
      ys.push(y);
    }
    if (xs.length < minN) continue;
    const fit = ols(xs.map((x, i) => [x, ys[i]]));
    if (!fit) continue;
    let effect = null;
    if (c.binary) {
      const yes = ys.filter((_, i) => xs[i] === 1), no = ys.filter((_, i) => xs[i] === 0);
      if (yes.length < 5 || no.length < 5) continue;
      effect = mean(yes) - mean(no); // in SDs of your normal day-to-day spread
    }
    out.push({ id: c.id, label: c.label, note: c.note, r: fit.r, n: xs.length, weak: isWeak(fit.r, xs.length), effect, binary: !!c.binary });
  }
  return out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, top);
}

/** Today's readiness split into the model's terms: base + weight × today's z-score per input. */
export function readinessBreakdown(H, model) {
  if (!H || !model || !Array.isArray(model.weights)) return null;
  let i = H.length - 1;
  while (i >= 0 && !isNum(H[i].readiness)) i--;
  if (i < 0) return null;
  const h = H[i], prev = H[i - 1], W = model.weights;
  const x = [1, h.hrvZ, h.rhrZ, h.asleepZ, h.respZ, prev && isNum(prev.load) ? prev.load / 21 : null];
  const names = ["Base", "HRV", "Resting HR", "Sleep", "Breathing", "Yesterday's load"];
  const items = names.slice(1).map((label, k) => ({
    label, input: x[k + 1], missing: !isNum(x[k + 1]), weight: W[k + 1], pts: (isNum(x[k + 1]) ? x[k + 1] : 0) * W[k + 1],
  }));
  const total = W[0] + items.reduce((s, it) => s + it.pts, 0);
  return { d: h.d, device: h.device, score: h.readiness, base: W[0], items, total, clamped: Math.round(total) !== h.readiness };
}

/** Workouts per type over the last `days` days (Fitbit sessions, or Apple daily summaries). */
export function workoutSummary(H, days = 90) {
  if (!H || !H.length) return { types: [], recent: [] };
  const end = H[H.length - 1].t;
  const types = new Map(), recent = [];
  const alias = { marche: "walking", musculation: "strength training", course: "running", "course à pied": "running", "vélo": "cycling", natation: "swimming", randonnée: "hiking", "marche sur tapis roulant": "walking", "treadmill walking": "walking", "course sur tapis roulant": "running", "sports de raquette": "racquet sports", squash: "squash", "functional strength training": "strength training" };
  const pretty = (s) => {
    let x = String(s || "workout").toLowerCase().replace(/_/g, " ").replace(/^traditional /, "").trim();
    x = alias[x] || x;
    return x.charAt(0).toUpperCase() + x.slice(1);
  };
  for (const h of H) {
    if (h.t <= end - days * DAY) continue;
    let list = [];
    if (Array.isArray(h.workouts) && h.workouts.length) list = h.workouts.map((w) => ({ type: pretty(w.type), min: isNum(w.min) ? w.min : 0, avgHr: w.avgHr, kcal: w.kcal }));
    else if (h.wk > 0) {
      const ts = String(h.wkTypes || "workout").split(" + ").filter(Boolean);
      const per = (h.wkMin || 0) / Math.max(1, ts.length);
      list = ts.map((t) => ({ type: pretty(t), min: per, approx: ts.length > 1 }));
    }
    for (const w of list) {
      const e = types.get(w.type) || { type: w.type, sessions: 0, minutes: 0, last: null };
      e.sessions++;
      e.minutes += w.min;
      e.last = h.d;
      types.set(w.type, e);
    }
    if (list.length) recent.push({ d: h.d, load: h.load, items: list, total: list.reduce((s, w) => s + w.min, 0) });
  }
  return { types: [...types.values()].sort((a, b) => b.minutes - a.minutes), recent: recent.reverse() };
}

const typeList = (items) => {
  const c = new Map();
  for (const i of items) c.set(i.type, (c.get(i.type) || 0) + 1);
  return [...c].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(" + ");
};

/** Sleep Regularity Index over rolling 30-day windows, sampled weekly. */
export function regularitySeries(H, E, { window = 30, step = 7, days = 365 } = {}) {
  const nights = H.filter((h) => h.on && h.off);
  if (nights.length < 7 || !E || !E.sleepRegularityIndex) return [];
  const end = nights[nights.length - 1].t, out = [];
  for (let t = Math.max(nights[0].t + window * DAY, end - days * DAY); t <= end + 1; t += step * DAY) {
    const win = nights.filter((h) => h.t > t - window * DAY && h.t <= t);
    if (win.length < 10) continue;
    const s = E.sleepRegularityIndex(win);
    if (isNum(s)) out.push([t, s]);
  }
  return out;
}

/** Days flagged by a simple rule, newest first. */
export function flaggedDays(H, key) {
  const out = [];
  for (const h of H) {
    let why = null;
    if (key === "resp" && isNum(h.respZ) && h.respZ > 1.5) why = `${num(h.resp, 1)}/min, ${num(h.resp - h.respBase, 1)} above usual`;
    if (key === "spo2" && isNum(h.spo2) && ((isNum(h.spo2Z) && h.spo2Z < -2) || h.spo2 < 93)) why = `${num(h.spo2, 1)}%${isNum(h.spo2Base) ? `, usual ${num(h.spo2Base, 1)}%` : ""}`;
    if (key === "temp") {
      if (isNum(h.tempDev) && h.tempDev >= 0.5) why = `${signed(h.tempDev, 2)} °C (Fitbit)`;
      else if (!isNum(h.tempDev) && isNum(h.skinZ) && h.skinZ > 1.5 && isNum(h.skinBase)) why = `${signed(h.skin - h.skinBase, 2)} °C skin (WHOOP)`;
    }
    if (key === "rhr" && h.nightSignal) why = `${h.nightSignal === "red" ? "Red" : "Yellow"}: ${num(h.rhr, 1)} bpm vs usual ${num(h.rhrMedian, 0)}`;
    if (why) out.push({ d: h.d, why, level: key === "rhr" && h.nightSignal === "red" ? "bad" : "ok" });
  }
  return out.reverse();
}

/** Coloured device periods for lineChart zones, from metric rows. */
export function sourceZones(rows) {
  const z = [];
  let cur = null;
  for (const r of rows) {
    if (!cur || cur.src !== r.src) {
      if (cur) cur.to = r.t;
      cur = { src: r.src, from: r.t, to: r.t };
      z.push(cur);
    } else cur.to = r.t;
  }
  if (z.length < 2) return [];
  const col = { whoop: "rgba(255,255,255,.03)", fitbit: "rgba(122,162,255,.07)", est: "rgba(122,162,255,.07)", phone: "rgba(255,255,255,.015)" };
  return z.map((x) => ({ from: x.from, to: x.to, label: srcLabel(x.src), color: col[x.src] || "var(--zone)" }));
}

/** Everything a page shows, computed without the DOM (used by the node tests). */
export function computeDetail(H, key, model) {
  const rows = metricRows(H, key);
  const meta = metricMeta[key];
  const sum = summarize(rows, { pooled: !!SPEC[key].pooled });
  return {
    key, rows, sum, meta,
    meaning: sum ? interpret(sum.cur.z, meta.higherIsBetter) : null,
    records: records(rows, SPEC[key].recNeutral ? null : meta.higherIsBetter),
    weekday: weekdayZ(rows),
    months: monthGroups(rows, mainSource(rows)),
    correlates: nextDayCorrelates(H, key),
    breakdown: key === "readiness" ? readinessBreakdown(H, model) : null,
  };
}

// ------------------------------------------------------------------ DOM helpers

const div = (cls, html) => {
  const e = document.createElement("div");
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
function placeholder(msg = "Not available yet") {
  return div("dt-ph", esc(msg));
}
/** Call ctx.viz[name] defensively: a missing or failing chart never breaks the page. */
function vz(ctx, name, ...args) {
  try {
    const f = ctx.viz && ctx.viz[name];
    if (typeof f !== "function") return placeholder("Chart coming soon");
    const el = f(...args);
    return el && typeof el === "object" && "nodeType" in el ? el : placeholder("Chart unavailable");
  } catch (e) {
    return placeholder("Chart unavailable");
  }
}
function section(root, title, sub) {
  const c = div("card dt-card");
  c.innerHTML = `<div class="dt-h"><h3>${esc(title)}</h3>${sub ? `<p class="note">${sub}</p>` : ""}</div>`;
  root.appendChild(c);
  return c;
}
/** Build one section; if anything throws, show a small note instead of killing the page. */
function safe(root, title, fn) {
  try {
    fn();
  } catch (e) {
    const c = div("card dt-card");
    c.innerHTML = `<h3>${esc(title)}</h3><p class="note">Couldn't build this section (${esc(e && e.message)}).</p>`;
    root.appendChild(c);
    if (typeof console !== "undefined") console.warn("detail:", title, e);
  }
}
const tile = (k, v, d) => `<div class="metric dt-tile"><div class="k">${k}</div><div class="v">${v}</div><div class="d muted">${d}</div></div>`;
const row = (l, r, sub) => `<div class="list-row"><span class="l">${l}${sub ? `<br><small>${sub}</small>` : ""}</span><span class="r">${r}</span></div>`;

let RANGE = 90; // remembered across pages while the app is open

// ------------------------------------------------------------------ page

/**
 * renderDetail(root, metricKey, ctx) -> appends the deep-dive page for one metric into root.
 * ctx = { H, days, model, profile, labs, E, charts, viz, nav }
 */
export function renderDetail(root, metricKey, ctx = {}) {
  const key = SPEC[metricKey] ? metricKey : "readiness";
  const E = ctx.E || EngineMod, C = ctx.charts || ChartsMod;
  const H = Array.isArray(ctx.H) ? ctx.H : [];
  const meta = metricMeta[key], S = SPEC[key];
  const page = div("dt fade-in");
  root.appendChild(page);
  const nav = (r) => {
    try {
      if (typeof ctx.nav === "function") ctx.nav(r);
    } catch (_) {}
  };

  // top bar: back + metric switcher
  const top = div("dt-top");
  top.innerHTML = `<button class="dt-back" aria-label="Back to Today">‹ Today</button>
    <div class="dt-chips">${METRIC_KEYS.map((k) => `<button class="dt-chip${k === key ? " on" : ""}" data-k="${k}">${esc(metricMeta[k].label)}</button>`).join("")}</div>`;
  top.addEventListener("click", (e) => {
    const b = e.target && e.target.closest ? e.target.closest("button") : null;
    if (!b) return;
    if (b.classList.contains("dt-back")) nav("today");
    else if (b.dataset.k && b.dataset.k !== key) nav("detail:" + b.dataset.k);
  });
  page.appendChild(top);

  const rows = metricRows(H, key);
  const sum = summarize(rows, { pooled: !!S.pooled });
  safe(page, meta.label, () => hero(page, key, rows, sum, ctx));
  if (!sum) {
    page.appendChild(div("card", `<p class="note">No ${esc(/^[A-Z]{2,}/.test(meta.label) ? meta.label : meta.label.toLowerCase())} data yet. ${key === "hrv" || key === "rhr" || key === "resp" || key === "spo2" || key === "temp" || key === "readiness" ? "These come from your WHOOP or Fitbit sleep data." : "Import your history or sync with Google."}</p>`));
    return page;
  }
  safe(page, "Averages", () => tiles(page, key, sum, H));
  safe(page, "History", () => history(page, key, rows, C));

  const extras = { readiness: extraReadiness, hrv: extraHrv, rhr: extraRhr, sleep: extraSleep, load: extraLoad, steps: extraSteps, resp: extraVital, spo2: extraVital, temp: extraVital }[key];
  extras(page, key, rows, sum, { ...ctx, E, charts: C, H });

  safe(page, "What moves it", () => correlates(page, key, H));
  safe(page, "Distribution", () => distribution(page, key, rows, sum, ctx));
  if (key !== "steps") safe(page, "Calendar", () => calendar(page, key, rows, ctx));
  safe(page, "Patterns", () => patterns(page, key, rows, ctx));
  safe(page, "Records", () => recordsCard(page, key, rows));
  page.appendChild(div("dt-foot note", `${esc(meta.explain)} Baselines are your previous 60 days on the same device (median, robust spread). Data from ${esc(rows[0].d)} to ${esc(rows[rows.length - 1].d)}.`));
  return page;
}

function hero(root, key, rows, sum, ctx) {
  const meta = metricMeta[key], S = SPEC[key];
  const c = div("card dt-hero");
  if (!sum) {
    c.innerHTML = `<div class="dt-label">${esc(meta.label)}</div><div class="dt-big">–</div><p class="dt-mean">${esc(meta.explain)}</p>`;
    root.appendChild(c);
    return;
  }
  const r = sum.cur, last = ctx.H && ctx.H.length ? ctx.H[ctx.H.length - 1] : null;
  const stale = last && last.d !== r.d;
  const delta = isNum(r.base) ? r.v - r.base : null;
  const dtxt = isNum(delta) ? (S.deltaFmt ? S.deltaFmt(delta) : `${signed(delta, S.dp)}${key === "temp" ? " °C" : meta.unit && meta.unit !== "/21" ? " " + meta.unit : ""}`) : null;
  const tone = !isNum(r.z) || Math.abs(r.z) < 0.5 || meta.higherIsBetter == null ? "" : (meta.higherIsBetter ? r.z > 0 : r.z < 0) ? "good" : "bad";
  const unit = key === "sleep" ? "" : key === "temp" ? "°C" : meta.unit;
  const pctTxt = isNum(sum.pct) ? `Higher than ${Math.round(sum.pct)}% of your ${num(sum.n)} ${sum.pooled ? "" : srcLabel(sum.src) + " "}${NOUN[S.when]}${sum.pooled && sum.sources.length > 1 ? " (all devices)" : ""}` : "";
  c.innerHTML = `<div class="dt-label">${esc(meta.label)} · ${esc(dateLabel(r.d))}${stale ? ` <span class="pill">latest</span>` : ""}</div>
    <div class="dt-bigrow"><div class="dt-big" style="color:${meta.color}">${S.fmt(r.v)}<small>${esc(unit)}</small></div>
      <div class="dt-src"><span class="pill">${esc(srcLabel(r.src))}</span></div></div>
    <p class="dt-mean">${esc(interpret(r.z, meta.higherIsBetter))}</p>
    <div class="dt-pills">
      ${dtxt ? `<span class="pill ${tone}">${esc(dtxt)} vs your ${S.fmt(r.base)}${key === "sleep" || key === "temp" ? "" : " " + esc(meta.unit)}</span>` : `<span class="pill">calibrating baseline</span>`}
      ${isNum(r.z) ? `<span class="pill">${signed(r.z, 1)} SD from usual</span>` : ""}
    </div>
    ${pctTxt ? `<div class="dt-pct"><div class="dt-pctbar"><i style="left:${clamp(sum.pct, 0, 100)}%"></i></div><small class="muted">${esc(pctTxt)}.</small></div>` : ""}
    <p class="note">${esc(meta.explain)}</p>`;
  root.appendChild(c);
}

function tiles(root, key, sum, H) {
  const S = SPEC[key], meta = metricMeta[key];
  const f = (w) => (w ? S.fmt(w.mean) : "–");
  // HRV: reuse the engine's 7-day value (log-scale average, same device) so this tile matches
  // the HRV status card here and on Today
  const h7 = key === "hrv" && Array.isArray(H) ? [...H].reverse().find((h) => isNum(h.hrv7)) : null;
  const w7Val = h7 ? S.fmt(h7.hrv7) : f(sum.w7);
  const w7Sub = h7 ? "log-average, same as HRV status" : `n=${sum.w7 ? sum.w7.n : 0} · smooths night-to-night noise`;
  const src = sum.poolLabel;
  const change = sum.w30 && sum.prev30 ? sum.w30.mean - sum.prev30.mean : null;
  const tr = sum.trend;
  const trTxt = tr ? (S.deltaFmt ? S.deltaFmt(tr.perWeek) : signed(tr.perWeek, S.dp + (Math.abs(tr.perWeek) < 1 ? 1 : 0))) + " /wk" : "–";
  const c = div("card tight");
  c.innerHTML = `<div class="grid2">
    ${tile("7-day avg", w7Val, w7Sub)}
    ${tile("30-day avg", f(sum.w30), change != null ? `${S.deltaFmt ? S.deltaFmt(change) : signed(change, S.dp)} vs the 30 days before` : `n=${sum.w30 ? sum.w30.n : 0} · last month`)}
    ${tile("90-day avg", f(sum.w90), `n=${sum.w90 ? sum.w90.n : 0} · your current level`)}
    ${tile(`Typical (${esc(src)})`, S.fmt(sum.median), `median of ${num(sum.n)} ${NOUN[S.when]} since ${shortDate(sum.first)}`)}
    ${tile("30-day trend", trTxt, tr ? `${tr.weak ? "weak, could be noise" : "clear trend"} · r=${num(tr.r, 2)}, n=${tr.n}` : "needs more days")}
    ${tile(`Range (${esc(src)})`, `${S.fmt(sum.min)}–${S.fmt(sum.max)}`, "your lowest and highest on this device")}
  </div>`;
  root.appendChild(c);
}

function history(root, key, rows, C) {
  const S = SPEC[key], meta = metricMeta[key];
  const c = section(root, "History", "Dots = each day, line = rolling average, shaded band = your typical range (baseline ± 1 SD, same device).");
  const seg = div("seg dt-seg");
  const opts = [[7, "7D"], [30, "30D"], [90, "90D"], [365, "1Y"], [0, "All"]];
  seg.innerHTML = opts.map(([v, l]) => `<button data-v="${v}" class="${RANGE === v ? "on" : ""}">${l}</button>`).join("");
  const holder = div("dt-chart");
  c.append(seg, holder);
  const draw = () => {
    holder.innerHTML = "";
    const end = rows[rows.length - 1].t;
    const sub = RANGE ? rows.filter((r) => r.t > end - RANGE * DAY) : rows;
    const long = !RANGE || RANGE > 365 || sub.length && end - sub[0].t > 400 * DAY;
    const roll = long ? 30 : 7;
    const pts = sub.map((r) => [r.t, S.chart(r.v)]);
    const rolling = [];
    for (let i = 0; i < sub.length; i++) {
      const v = [];
      for (let j = i; j >= 0 && sub[i].t - sub[j].t < roll * DAY; j--) if (sub[j].src === sub[i].src) v.push(sub[j].v);
      if (v.length >= Math.max(2, Math.ceil(roll / 3))) rolling.push([sub[i].t, S.chart(mean(v))]);
    }
    const withBand = sub.filter((r) => isNum(r.lo));
    holder.appendChild(C.lineChart({
      series: [
        { name: RANGE && RANGE <= 30 ? "Daily" : "Daily", color: meta.color, points: pts, dots: true, r: RANGE === 7 ? 3.5 : RANGE === 30 ? 2.4 : 1.6, opacity: RANGE && RANGE <= 30 ? 0.9 : 0.55 },
        { name: `${roll}-day`, color: "var(--text)", points: rolling, width: 2 },
      ],
      band: withBand.length > 1 && !(key === "steps" && long) ? { lo: withBand.map((r) => [r.t, S.chart(r.lo)]), hi: withBand.map((r) => [r.t, S.chart(r.hi)]) } : null,
      zones: sourceZones(sub), fmt: S.axis, height: 190, yMin: S.yMin, yMax: S.yMax,
    }));
  };
  seg.addEventListener("click", (e) => {
    const b = e.target && e.target.closest ? e.target.closest("button") : null;
    if (!b) return;
    RANGE = +b.dataset.v;
    for (const x of seg.children) x.classList.toggle("on", x === b);
    draw();
  });
  draw();
}

function correlates(root, key, H) {
  const meta = metricMeta[key];
  const list = nextDayCorrelates(H, key);
  const lower = meta.label.replace(/^([A-Z])([a-z])/, (m, a, b) => a.toLowerCase() + b);
  const c = section(root, `What predicts your ${lower} the next day`, `Correlation with ${esc(meta.label)} vs your baseline the following day. ${meta.higherIsBetter === false ? "Here lower is better, so red bars = helps." : ""} “weak” = could be chance. Correlation, not causation.`);
  if (!list.length) {
    c.appendChild(placeholder("Needs at least 20 pairs of consecutive days"));
    return;
  }
  const items = list.map((x) => ({
    label: esc(x.label),
    note: `${x.note ? esc(x.note) + " · " : ""}n=${x.n}${x.binary && isNum(x.effect) ? ` · ${signed(x.effect, 1)} SD when yes` : ""}${x.weak ? " · weak" : ""}`,
    value: x.r,
  }));
  const mx = Math.max(0.3, ...list.map((x) => Math.abs(x.r)));
  try {
    c.appendChild(ChartsMod.barList(items, { max: mx, fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(2) }));
  } catch (_) {
    c.insertAdjacentHTML("beforeend", items.map((it) => row(it.label, it.value.toFixed(2), it.note)).join(""));
  }
  const strong = list.find((x) => !x.weak && x.id !== "self");
  if (strong) c.insertAdjacentHTML("beforeend", `<p class="note">Strongest real signal: <b>${esc(strong.label.toLowerCase())}</b> (r=${num(strong.r, 2)}, n=${strong.n}). ${Math.abs(strong.r) >= 0.4 ? "That's a big effect for day-to-day physiology." : Math.abs(strong.r) >= 0.2 ? "A moderate effect." : "Small, but consistent enough to be real."}</p>`);
}

function distribution(root, key, rows, sum, ctx) {
  const S = SPEC[key], meta = metricMeta[key];
  const vals = (sum.pooled ? rows : rows.filter((r) => r.src === sum.src)).map((r) => S.chart(r.v));
  const c = section(root, "Distribution", `All your ${num(vals.length)} ${sum.pooled ? "" : srcLabel(sum.src) + " "}${NOUN[S.when]}${sum.pooled && sum.sources.length > 1 ? " (all devices)" : ""}. The marker is the latest value.`);
  c.appendChild(vz(ctx, "histogram", vals, { bins: Math.min(24, Math.max(8, Math.round(Math.sqrt(vals.length) * 1.3))), marker: S.chart(sum.cur.v), fmt: S.axis }));
}

function calendar(root, key, rows, ctx) {
  const S = SPEC[key], meta = metricMeta[key];
  const c = section(root, "Calendar", "Each square is a day; colour = how it ranks in your own history (tap a day).");
  const years = [...new Set(rows.map((r) => +r.d.slice(0, 4)))];
  c.appendChild(vz(ctx, "calendarHeatmap", rows.map((r) => ({ d: r.d, value: S.chart(r.v) })), { higherIsBetter: meta.higherIsBetter !== false, fmt: (v) => S.fmt(key === "sleep" ? v * 60 : v), title: meta.label, years }));
}

function patterns(root, key, rows, ctx) {
  const S = SPEC[key], meta = metricMeta[key];
  const wd = weekdayZ(rows);
  const c = section(root, "Your week", `Average ${esc(meta.label)} by day of the week, in SDs vs your baseline (so the device switch doesn't matter).${S.when === "day" ? "" : " Days are mornings: Sat = the night from Friday to Saturday."}`);
  if (wd.every((x) => x.n < 3)) c.appendChild(placeholder("Needs a few weeks with a baseline"));
  else {
    const mx = Math.max(0.3, ...wd.map((x) => Math.abs(x.value)));
    c.appendChild(ChartsMod.barList(wd.map((x) => ({ label: x.label, note: `n=${x.n}`, value: meta.higherIsBetter === false ? -x.value : x.value })), { max: mx, fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(2) }));
    const best = [...wd].filter((x) => x.n >= 4).sort((a, b) => (meta.higherIsBetter === false ? a.value - b.value : b.value - a.value));
    if (best.length >= 2) c.insertAdjacentHTML("beforeend", `<p class="note">${meta.higherIsBetter === false ? "Green = better (lower than usual). " : ""}Best: <b>${best[0].label}</b>, worst: <b>${best[best.length - 1].label}</b>. Differences under ~0.3 SD are mostly noise.</p>`);
  }
  const src = mainSource(rows);
  const groups = monthGroups(rows, src);
  const c2 = section(root, "By month of year", `${esc(meta.label)} distribution per calendar month, ${esc(srcLabel(src))} data only (n=${num(rows.filter((r) => r.src === src).length)}).`);
  if (groups.length < 3) c2.appendChild(placeholder("Needs at least 3 months of data on one device"));
  else c2.appendChild(vz(ctx, "ridgeline", groups.map((g) => ({ label: g.label, values: g.values.map(S.chart) })), { fmt: S.axis }));
}

function recordsCard(root, key, rows) {
  const S = SPEC[key], meta = metricMeta[key];
  const hib = S.recNeutral ? null : meta.higherIsBetter;
  const rec = records(rows, hib);
  const c = section(root, "Records", "Per device, because WHOOP and Fitbit read different absolute levels.");
  const good = hib === null ? "Highest" : "Best", bad = hib === null ? "Lowest" : "Worst";
  let html = "";
  for (const s of rec.sources.slice(0, 3)) {
    if (s.n < 5) continue;
    html += `<div class="dt-rec"><div class="dt-rec-h">${esc(srcLabel(s.src))} <small class="muted">n=${num(s.n)} · ${shortDate(s.first)} → ${shortDate(s.last)}</small></div>
      <div class="dt-rec-cols"><div><div class="k">${good}</div>${s.best.map((r) => `<div class="dt-rec-i"><b>${S.fmt(r.v)}</b> <small>${shortDate(r.d)}</small></div>`).join("")}</div>
      <div><div class="k">${bad}</div>${s.worst.map((r) => `<div class="dt-rec-i"><b>${S.fmt(r.v)}</b> <small>${shortDate(r.d)}</small></div>`).join("")}</div></div></div>`;
  }
  const up = hib === false ? "below" : "above";
  const st = (x) => (x ? `${x.len} day${x.len === 1 ? "" : "s"}` : "–");
  const span = (x) => (x ? `${shortDate(x.from)} → ${shortDate(x.to)}` : "");
  const goodRun = hib === false ? rec.longestBelow : rec.longestAbove, badRun = hib === false ? rec.longestAbove : rec.longestBelow;
  html += row(`Longest streak ${up} baseline`, st(goodRun), span(goodRun));
  html += row(`Longest streak ${up === "above" ? "below" : "above"} baseline`, st(badRun), span(badRun));
  if (rec.current) html += row("Current streak", `${rec.current.len} day${rec.current.len === 1 ? "" : "s"} ${rec.current.dir}`, `since ${shortDate(rec.current.from)}`);
  c.insertAdjacentHTML("beforeend", html);
}

// ------------------------------------------------------------------ metric-specific extras

function extraReadiness(root, key, rows, sum, ctx) {
  const { H, model } = ctx;
  safe(root, "Today's score", () => {
    const b = readinessBreakdown(H, model);
    const c = section(root, "Why today's score", b ? `Base ${num(b.base)} + each input's weight × how far it is from your baseline (${esc(shortDate(b.d))}).` : "");
    if (!b) return c.appendChild(placeholder("No readiness score yet"));
    const items = b.items.map((it) => ({
      label: esc(it.label),
      note: it.missing ? "no data, counted as normal" : it.label === "Yesterday's load" ? `${num(it.input * 21, 1)}/21 load` : `${signed(it.input, 1)} SD vs usual`,
      value: it.pts,
    }));
    const mx = Math.max(5, ...items.map((x) => Math.abs(x.value)));
    c.appendChild(ChartsMod.barList(items, { max: mx, fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(1) }));
    c.insertAdjacentHTML("beforeend", `<div class="dt-eq"><span>${num(b.base)}</span>${b.items.map((it) => `<span class="${it.pts >= 0 ? "up" : "down"}">${it.pts >= 0 ? "+" : "−"}${num(Math.abs(it.pts), 1)}</span>`).join("")}<span>= <b>${num(b.total, 0)}</b>${b.clamped ? ` → ${b.score}` : ""}</span></div>
      <p class="note">${model && model.learned ? `Weights learned from ${num(model.n)} WHOOP days (R² ${num(model.r2, 2)}: the model explains ${Math.round((model.r2 || 0) * 100)}% of WHOOP's recovery). Fitbit days use the same formula with Fitbit's own baselines.` : "Default weights until there's enough WHOOP history to learn from."}${b.clamped ? " Scores are capped to 1–99." : ""}</p>`);
  });
  safe(root, "Load vs readiness", () => {
    const pts = [];
    for (let i = 1; i < H.length; i++) {
      const h = H[i], p = H[i - 1];
      if (isNum(h.readiness) && isNum(p.load) && h.t - p.t <= 1.5 * DAY && h.t > H[H.length - 1].t - 90 * DAY) pts.push({ x: p.load, y: h.readiness, d: h.d });
    }
    const c = section(root, "Yesterday's load vs today's readiness", `Last 90 days (n=${pts.length}). Lines = your medians. Top-right = training hard and absorbing it.`);
    if (pts.length < 5) return c.appendChild(placeholder("Needs more days"));
    c.appendChild(vz(ctx, "quadrant", pts, {
      xLabel: "Load the day before (0–21)", yLabel: "Readiness", xMid: median(pts.map((p) => p.x)), yMid: median(pts.map((p) => p.y)),
      labels: ["Fresh: room to push", "Absorbing it well", "Run down: not the training", "Paying for it: ease off"],
    }));
  });
  safe(root, "Model check", () => {
    const pts = H.filter((h) => isNum(h.rec) && isNum(h.readiness)).map((h) => [h.rec, h.readiness]);
    const c = section(root, "Pulse score vs WHOOP's recovery", "Each dot is a WHOOP day: how closely Pulse's formula reproduces WHOOP's own number.");
    if (pts.length < 10) return c.appendChild(placeholder("Needs WHOOP history"));
    const f = ols(pts);
    c.appendChild(vz(ctx, "scatterFit", pts, { xLabel: "WHOOP recovery %", yLabel: "Pulse readiness", fmtX: (v) => Math.round(v), fmtY: (v) => Math.round(v) }));
    if (f) c.insertAdjacentHTML("beforeend", `<p class="note">r = ${num(f.r, 2)} over ${f.n} days. Typical gap ${num(mean(pts.map(([a, b]) => Math.abs(a - b))), 0)} points.</p>`);
  });
}

function extraHrv(root, key, rows, sum, ctx) {
  const { H, E, charts: C } = ctx;
  safe(root, "HRV status", () => {
    const last = [...H].reverse().find((h) => h.hrvStatus) || null;
    const recent = H.filter((h) => h.hrvStatus && h.t > H[H.length - 1].t - 90 * DAY);
    const cnt = { suppressed: 0, normal: 0, elevated: 0 };
    for (const h of recent) cnt[h.hrvStatus]++;
    const cls = { normal: "good", elevated: "good", suppressed: "bad" };
    const c = section(root, "HRV status (7-day)", "Your 7-day average vs a normal band = 60-day baseline ± 0.5 SD (Plews / HRV4Training). One bad night doesn't move it; a week of stress does.");
    c.insertAdjacentHTML("afterbegin", "");
    c.insertAdjacentHTML("beforeend", last ? `<div class="row" style="margin:6px 0 4px"><span class="pill ${cls[last.hrvStatus] || ""}">${esc(last.hrvStatus)}</span><small class="muted">7-day ${num(last.hrv7)} ms · band ${num(last.hrvNormLo)}–${num(last.hrvNormHi)} ms</small></div>` : `<p class="note">Calibrating (needs 21 nights on this device).</p>`);
    const sub = H.filter((h) => h.t > H[H.length - 1].t - 120 * DAY);
    c.appendChild(C.lineChart({
      series: [
        { name: "Nightly", color: "var(--hrv)", points: E.series(sub, "hrv"), dots: true },
        { name: "7-day", color: "var(--text)", points: E.series(sub, "hrv7"), width: 2.2 },
      ],
      band: { lo: E.series(sub, "hrvNormLo"), hi: E.series(sub, "hrvNormHi") }, zones: sourceZones(metricRows(sub, "hrv")), height: 170, fmt: (v) => Math.round(v),
    }));
    if (recent.length) c.insertAdjacentHTML("beforeend", `<div class="dt-stack">${["suppressed", "normal", "elevated"].map((k) => `<span class="${k}" style="flex:${cnt[k] || 0}"></span>`).join("")}</div>
      <p class="note">Last 90 days: ${cnt.normal} normal, ${cnt.elevated} elevated, ${cnt.suppressed} suppressed.</p>`);
  });
  safe(root, "Poincaré", () => {
    const src = sum.n >= 20 ? sum.src : mainSource(rows);
    const vals = rows.filter((r) => r.src === src).slice(-120).map((r) => r.v);
    const c = section(root, "Night-to-night stability", `Each dot = one night's HRV (x) vs the next night (y), last ${vals.length} ${srcLabel(src)} nights. A tight cloud on the diagonal = stable; a wide cloud = big swings. SD1 = short-term swing, SD2 = longer drift.`);
    c.appendChild(vz(ctx, "lagPlot", vals, { lag: 1, label: "HRV" }));
    const d = vals.slice(1).map((v, i) => Math.abs(v - vals[i]));
    if (d.length) c.insertAdjacentHTML("beforeend", `<p class="note">Typical change from one night to the next: <b>${num(median(d))} ms</b> (${num((median(d) / median(vals)) * 100)}% of your median).</p>`);
  });
  safe(root, "Bedtime", () => bedtimeScatter(root, H, ctx, "hrv"));
  safe(root, "WHOOP vs Fitbit", () => {
    const cmp = E.deviceComparison(H);
    const r = (name, s, unit) => (s ? row(name, `${num(s.mean)} <small class="muted">${unit} ± ${num(s.sd, 1)}</small>`, `n=${s.n} · avg night-to-night change ${num(s.dayChange, 1)}`) : "");
    const c = section(root, "Why WHOOP and Fitbit numbers differ", "");
    c.insertAdjacentHTML("beforeend", r("WHOOP (last deep-sleep window)", cmp.hrv.whoop, "ms") + r("Fitbit deep-sleep RMSSD (used here)", cmp.hrv.fitbitDeep, "ms") + r("Fitbit app number (whole night)", cmp.hrv.fitbitAvg, "ms") +
      `<p class="note">WHOOP measures the last slow-wave sleep period, which reacts strongly to alcohol, late meals and stress. Fitbit's app shows the median across the whole night, which irons out the swings. Pulse uses Fitbit's deep-sleep value (closest to WHOOP) and only ever compares each device with its own history, so levels before and after the switch are not directly comparable.</p>`);
  });
}

function bedtimeScatter(root, H, ctx, target) {
  const late = bedtimeLateness(H);
  const zKey = target === "hrv" ? "hrvZ" : "asleep";
  const pts = [];
  for (const h of H) if (late.has(h.d) && isNum(h[zKey])) pts.push([late.get(h.d) / 60, target === "hrv" ? h.hrvZ : h.asleep / 60]);
  const c = section(root, target === "hrv" ? "Bedtime vs next-morning HRV" : "Bedtime vs sleep duration", target === "hrv"
    ? "x = how much later (or earlier) than your usual bedtime you went to sleep; y = that night's HRV vs your baseline."
    : "x = bedtime vs your usual; y = hours asleep that night.");
  if (pts.length < 10) return c.appendChild(placeholder("Needs bedtimes from a wearable"));
  c.appendChild(vz(ctx, "scatterFit", pts, { xLabel: "Bedtime vs usual (h)", yLabel: target === "hrv" ? "HRV (SD vs baseline)" : "Asleep (h)", fmtX: (v) => (v > 0 ? "+" : "") + v.toFixed(1) + "h", fmtY: (v) => v.toFixed(1) }));
  const f = ols(pts);
  if (f) c.insertAdjacentHTML("beforeend", `<p class="note">${isWeak(f.r, f.n) ? "Weak relationship so far. " : ""}${target === "hrv" ? `Each hour later than usual ≈ ${signed(f.slope, 2)} SD of HRV, roughly ${signed((Math.exp(f.slope * 0.3) - 1) * 100, 0)}%.` : `Each hour later ≈ ${signed(f.slope * 60, 0)} min of sleep.`}</p>`);
}

function extraRhr(root, key, rows, sum, ctx) {
  const { H, charts: C } = ctx;
  safe(root, "NightSignal", () => {
    const flags = flaggedDays(H, "rhr");
    const end = H[H.length - 1].t;
    const sub = H.filter((h) => isNum(h.rhr) && isNum(h.rhrMedian) && h.t > end - 180 * DAY);
    const c = section(root, "NightSignal: early-warning check", "Overnight resting HR vs the median of all your previous nights on this device. Two nights in a row ≥ +3 bpm = yellow, ≥ +4 bpm = red (Alavi et al., Nature Medicine 2022: flagged infections days before symptoms).");
    if (sub.length > 1) {
      const line = (v) => sub.length ? [[sub[0].t, v], [sub[sub.length - 1].t, v]] : [];
      c.appendChild(C.lineChart({
        series: [
          { name: "vs usual", color: "var(--rhr)", points: sub.map((h) => [h.t, h.rhr - h.rhrMedian]), dots: true, r: 2 },
          { name: "+3 yellow", color: "var(--ok)", points: line(3), dash: "4 4", width: 1.2, connect: true },
          { name: "+4 red", color: "var(--bad)", points: line(4), dash: "4 4", width: 1.2, connect: true },
        ], zones: sourceZones(metricRows(sub, "rhr")), height: 160, fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(0),
      }));
    }
    const yr = flags.filter((f) => Date.parse(f.d) > end - 365 * DAY);
    c.insertAdjacentHTML("beforeend", `<p class="note">${yr.length} flagged night${yr.length === 1 ? "" : "s"} in the last year (${yr.filter((f) => f.level === "bad").length} red).</p>` +
      (flags.length ? flags.slice(0, 8).map((f) => row(esc(dateLabel(f.d)), `<span class="pill ${f.level}">${f.level === "bad" ? "red" : "yellow"}</span>`, esc(f.why))).join("") : `<p class="note">No flags yet.</p>`));
  });
  safe(root, "Raw vs Fitbit", () => {
    const both = H.filter((h) => isNum(h.rhr) && isNum(h.rhrDevice));
    const c = section(root, "Your raw overnight minimum vs Fitbit's number", "Pulse computes resting HR from raw overnight heart rate (lowest 5-minute average). Fitbit's app value is smoothed over several days, so it hides single bad nights.");
    if (both.length < 3) return c.appendChild(placeholder("Needs Fitbit nights with raw heart rate"));
    c.appendChild(C.lineChart({
      series: [
        { name: "Raw (Pulse)", color: "var(--rhr)", points: both.map((h) => [h.t, h.rhr]), width: 2 },
        { name: "Fitbit app", color: "var(--muted)", points: both.map((h) => [h.t, h.rhrDevice]), width: 2, dash: "4 3" },
      ], height: 150, fmt: (v) => Math.round(v),
    }));
    const dd = (a) => mean(a.slice(1).map((x, i) => Math.abs(x - a[i])));
    const raw = both.map((h) => h.rhr), app = both.map((h) => h.rhrDevice);
    c.insertAdjacentHTML("beforeend", row("Average gap", `${num(mean(app) - mean(raw), 1)} bpm`, `Fitbit reads higher on average (n=${both.length})`) +
      row("Night-to-night change", `${num(dd(raw), 1)} vs ${num(dd(app), 1)} bpm`, "raw vs Fitbit: raw moves more, so it catches bad nights"));
  });
}

function extraSleep(root, key, rows, sum, ctx) {
  const { H, E, charts: C } = ctx;
  const nights = H.filter((h) => h.on && h.off);
  safe(root, "Last night", () => {
    const last = [...H].reverse().find((h) => isNum(h.asleep));
    const c = section(root, "Last night", last ? `${esc(dateLabel(last.d))} · ${last.on ? esc(last.on.slice(11, 16)) : "–"} → ${last.off ? esc(last.off.slice(11, 16)) : "–"}` : "");
    if (!last) return;
    if (last.stages && last.stages.length) c.appendChild(vz(ctx, "hypnogram", last.stages));
    const tot = (last.deep || 0) + (last.rem || 0) + (last.light || 0) + (last.awake || 0);
    if (tot) {
      const pct = (x) => ((x || 0) / tot) * 100;
      c.insertAdjacentHTML("beforeend", `<div class="stage-bar"><span style="width:${pct(last.deep)}%;background:#3b5bdb"></span><span style="width:${pct(last.light)}%;background:#5ec8f2"></span><span style="width:${pct(last.rem)}%;background:#b18cff"></span><span style="width:${pct(last.awake)}%;background:#ff8a65"></span></div>
        <div class="legend"><span><i style="background:#3b5bdb"></i>Deep ${hm(last.deep)}</span><span><i style="background:#5ec8f2"></i>Light ${hm(last.light)}</span><span><i style="background:#b18cff"></i>REM ${hm(last.rem)}</span><span><i style="background:#ff8a65"></i>Awake ${hm(last.awake)}</span></div>`);
    }
    if (!(last.stages && last.stages.length)) c.insertAdjacentHTML("beforeend", `<p class="note">The minute-by-minute stage timeline (hypnogram) appears once it's synced for a night.</p>`);
  });
  safe(root, "Timing", () => {
    const st = E.sleepStats(H, 30);
    const c = section(root, "Timing & regularity (last 30 nights)", "");
    c.insertAdjacentHTML("beforeend", `<div class="grid2">
      ${tile("Regularity", `${num(st.regularity)}<small>/100</small>`, "Sleep Regularity Index: same sleep/wake clock every day = 100")}
      ${tile("Typical bedtime", E.clock(st.onset), `± ${num(st.onsetSd)} min night to night`)}
      ${tile("Typical wake", E.clock(st.wake), `± ${num(st.wakeSd)} min`)}
      ${tile("Social jet lag", `${st.socialJetLag != null ? num(Math.abs(st.socialJetLag)) : "–"}<small> min</small>`, "weekend vs weekday mid-sleep shift")}
    </div>`);
    const sri = regularitySeries(H, E);
    if (sri.length > 2) {
      c.appendChild(C.lineChart({ series: [{ name: "SRI (30-night)", color: "var(--sleep)", points: sri, width: 2.2 }], height: 130, fmt: (v) => Math.round(v), zones: sourceZones(metricRows(H.filter((h) => h.t >= sri[0][0] - 30 * DAY), "sleep")) }));
      c.insertAdjacentHTML("beforeend", `<p class="note">Rolling 30-night Sleep Regularity Index (Phillips 2017). Above ~80 is very regular; irregular timing is linked to worse health independent of duration (Windred 2024).</p>`);
    }
  });
  safe(root, "Actogram", () => {
    const c = section(root, "Last 60 nights", "One row per night on an evening-to-afternoon clock. Ragged edges = irregular timing.");
    c.appendChild(vz(ctx, "actogram", nights.slice(-60).map((h) => ({ d: h.d, on: h.on, off: h.off, stages: h.stages || undefined })), { days: 60 }));
  });
  safe(root, "Polar clock", () => {
    const c = section(root, "Your sleep window, around the clock", "Last 90 nights on a 24-hour dial; brighter = more recent. Markers = median bed and wake time.");
    c.appendChild(vz(ctx, "polarClock", nights.slice(-90).map((h) => ({ d: h.d, on: h.on, off: h.off })), { days: 90 }));
  });
  safe(root, "Stages", () => {
    const end = H.length ? H[H.length - 1].t : 0;
    const sub = H.filter((h) => h.t > end - 180 * DAY && isNum(h.deep) && isNum(h.rem) && isNum(h.light)).map((h) => {
      const tot = h.deep + h.rem + h.light;
      return tot > 0 ? { t: h.t, d: h.d, device: h.device, pDeep: (100 * h.deep) / tot, pRem: (100 * h.rem) / tot, pLight: (100 * h.light) / tot } : null;
    }).filter(Boolean);
    const c = section(root, "Stage composition (7-night average)", "Share of sleep in each stage, last 6 months. Deep 13–23% and REM 20–25% are typical for your age. Stage detection differs between devices, so compare within a shaded period.");
    if (sub.length < 7) return c.appendChild(placeholder("Needs stage data"));
    c.appendChild(C.lineChart({
      series: [
        { name: "Deep", color: "#3b5bdb", points: E.rolling(sub, "pDeep", 7), width: 2 },
        { name: "REM", color: "var(--hrv)", points: E.rolling(sub, "pRem", 7), width: 2 },
        { name: "Light", color: "var(--sleep)", points: E.rolling(sub, "pLight", 7), width: 2 },
      ], zones: sourceZones(sub.map((x) => ({ t: x.t, src: x.device }))), height: 160, yMin: 0, fmt: (v) => Math.round(v) + "%",
    }));
  });
  safe(root, "Bedtime", () => bedtimeScatter(root, H, ctx, "hrv"));
}

function extraLoad(root, key, rows, sum, ctx) {
  const { H, charts: C } = ctx;
  const last = [...H].reverse().find((h) => isNum(h.ctl)) || null;
  safe(root, "ACWR", () => {
    const c = section(root, "Acute : chronic workload", "Last 7 days of load vs your 4-week average (exponentially weighted). 0.8–1.3 = sweet spot; above 1.5 = spike linked to injury risk.");
    const a = last && isNum(last.acwr) ? last.acwr : null;
    if (!isNum(a)) return c.appendChild(placeholder("Needs a few weeks of load"));
    c.appendChild(vz(ctx, "gauge", a, { min: 0, max: 2, label: "ACWR", fmt: (v) => (+v).toFixed(v === 0 || v === 2 ? 0 : 2), zones: [{ to: 0.8, color: "var(--sleep)" }, { to: 1.3, color: "var(--good)" }, { to: 1.5, color: "var(--ok)" }, { to: 2, color: "var(--bad)" }] }));
    c.insertAdjacentHTML("beforeend", `<p class="note dt-center">${a < 0.8 ? "Below your usual: detraining territory if it lasts." : a <= 1.3 ? "In the sweet spot: building fitness without a spike." : a <= 1.5 ? "Ramping up: fine short-term, watch recovery." : "Spike: you've done much more than you're used to."}</p>`);
  });
  safe(root, "Fitness & fatigue", () => {
    const end = H[H.length - 1].t;
    const sub = H.filter((h) => h.t > end - 180 * DAY);
    const c = section(root, "Fitness, fatigue & form", "Fitness = 42-day load average (CTL), fatigue = 7-day (ATL), form = fitness − fatigue (TSB). Negative form = carrying fatigue; slightly positive = fresh.");
    c.insertAdjacentHTML("beforeend", `<div class="grid3">${tile("Fitness", num(last && last.ctl, 1), "what you're adapted to")}${tile("Fatigue", num(last && last.atl, 1), "last week's load")}${tile("Form", signed(last && last.tsb, 1), last && last.tsb < -3 ? "tired: ease off" : last && last.tsb > 3 ? "fresh" : "balanced")}</div>`);
    c.appendChild(C.lineChart({
      series: [
        { name: "Fitness", color: "var(--strain)", points: ctx.E.series(sub, "ctl"), width: 2.2 },
        { name: "Fatigue", color: "var(--rhr)", points: ctx.E.series(sub, "atl"), width: 1.8 },
        { name: "Form", color: "var(--muted)", points: ctx.E.series(sub, "tsb"), dash: "3 3" },
      ], zones: sourceZones(metricRows(sub, "load")), height: 170, fmt: (v) => v.toFixed(0),
    }));
    if (H.some((h) => h.loadEstimated)) c.insertAdjacentHTML("beforeend", `<p class="note">Fitbit days are estimated by matching your Active Zone Minutes to the same percentile of your WHOOP strain history.</p>`);
  });
  safe(root, "Workouts", () => {
    const w = workoutSummary(H, 90);
    const c = section(root, "Workouts, last 90 days", "");
    if (!w.types.length) return c.appendChild(placeholder("No workouts logged in the last 90 days"));
    const mx = Math.max(...w.types.map((t) => t.minutes));
    c.insertAdjacentHTML("beforeend", w.types.slice(0, 8).map((t) => `<div class="dt-wk"><div class="dt-wk-l">${esc(t.type)}<small>${t.sessions} session${t.sessions === 1 ? "" : "s"} · last ${esc(shortDate(t.last))}</small></div>
      <div class="dt-wk-bar"><i style="width:${(100 * t.minutes) / mx}%"></i></div><div class="dt-wk-v">${hm(t.minutes)}</div></div>`).join(""));
    c.insertAdjacentHTML("beforeend", `<h3 style="margin-top:14px">Recent</h3>` + w.recent.slice(0, 8).map((r) => row(esc(shortDate(r.d)), `${hm(r.total)}${isNum(r.load) ? ` <small class="muted">· load ${num(r.load, 1)}</small>` : ""}`, esc(typeList(r.items)))).join("") +
      (w.recent.some((r) => r.items.some((i) => i.approx)) ? `<p class="note">When several workout types share a day, minutes are split evenly.</p>` : ""));
  });
}

function extraSteps(root, key, rows, sum, ctx) {
  safe(root, "Calendar", () => {
    const years = [...new Set(rows.map((r) => +r.d.slice(0, 4)))];
    const c = section(root, `${years.length} years of steps`, "Every day since your first iPhone record. Tap a day to see it.");
    c.appendChild(vz(ctx, "calendarHeatmap", rows.map((r) => ({ d: r.d, value: r.v })), { higherIsBetter: true, fmt: (v) => num(v), title: "Steps", years }));
  });
  safe(root, "By year", () => {
    const by = new Map();
    for (const r of rows) {
      const y = r.d.slice(0, 4);
      if (!by.has(y)) by.set(y, []);
      by.get(y).push(r.v);
    }
    const ys = [...by.entries()].map(([y, v]) => ({ y, med: median(v), n: v.length, k10: (100 * v.filter((x) => x >= 10000).length) / v.length }));
    const mx = Math.max(...ys.map((x) => x.med));
    const c = section(root, "Year by year", "Median steps per day, and the share of days you hit 10,000.");
    c.insertAdjacentHTML("beforeend", ys.reverse().map((x) => `<div class="dt-wk"><div class="dt-wk-l">${esc(x.y)}<small>n=${x.n} days${x.n < 300 ? " (partial)" : ""}</small></div><div class="dt-wk-bar"><i style="width:${(100 * x.med) / mx}%"></i></div><div class="dt-wk-v">${num(x.med)}<small>${Math.round(x.k10)}% ≥10k</small></div></div>`).join(""));
    const run = longestRun(rows, (r) => r.v >= 10000);
    if (run) c.insertAdjacentHTML("beforeend", row("Longest 10k streak", `${run.len} days`, `${shortDate(run.from)} → ${shortDate(run.to)}`));
    c.insertAdjacentHTML("beforeend", `<p class="note">iPhone counts only steps taken while carrying it, so pre-Fitbit years read lower than a wrist device would.</p>`);
  });
  safe(root, "Monthly", () => {
    const c = section(root, "Monthly average, all time", "");
    const pts = ctx.E.monthly(rows.map((r) => ({ d: r.d, t: r.t, steps: r.v })), "steps");
    c.appendChild(ctx.charts.lineChart({ series: [{ name: "Steps", color: "var(--good)", points: pts, width: 2.2 }], height: 150, fmt: SPEC.steps.axis, yMin: 0, zones: sourceZones(rows) }));
  });
}

function extraVital(root, key, rows, sum, ctx) {
  const { H, charts: C } = ctx;
  const S = SPEC[key], meta = metricMeta[key];
  safe(root, "Deviation", () => {
    const end = rows[rows.length - 1].t;
    const sub = rows.filter((r) => r.t > end - 180 * DAY && isNum(r.base));
    const c = section(root, "Deviation from your normal", key === "temp"
      ? "Already relative to your baseline. Shaded = your usual night-to-night spread. Sustained +0.5 °C is a common early sign of infection (and follows hard training or alcohol)."
      : `${esc(meta.label)} minus your 60-day baseline, last 6 months. Shaded = ±1 SD of your usual spread.`);
    if (sub.length < 3) return c.appendChild(placeholder("Needs 14+ nights on this device for a baseline"));
    c.appendChild(C.lineChart({
      series: [{ name: "vs normal", color: meta.color, points: sub.map((r) => [r.t, r.v - r.base]), dots: true, r: 2 }],
      band: { lo: sub.map((r) => [r.t, r.lo - r.base]), hi: sub.map((r) => [r.t, r.hi - r.base]) },
      zones: sourceZones(sub), height: 160, fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(S.dp === 0 ? 0 : 1),
    }));
  });
  safe(root, "Alerts", () => {
    const flags = flaggedDays(H, key);
    const rule = { resp: "breathing more than 1.5 SD above your normal", spo2: "below 93% or 2 SD under your normal", temp: "+0.5 °C or more (Fitbit), or skin temp 1.5 SD above normal (WHOOP)" }[key];
    const c = section(root, "Flagged nights", `Nights ${esc(rule)}. One night is usually noise; clusters, especially together with high resting HR, are what matter.`);
    if (!flags.length) return c.insertAdjacentHTML("beforeend", `<p class="note">None so far.</p>`);
    const end = H[H.length - 1].t;
    c.insertAdjacentHTML("beforeend", `<p class="note">${flags.filter((f) => Date.parse(f.d) > end - 90 * DAY).length} in the last 90 days, ${flags.length} in total.</p>` + flags.slice(0, 8).map((f) => row(esc(dateLabel(f.d)), "", esc(f.why))).join(""));
  });
}
