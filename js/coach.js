// Pulse Coach: n-of-1 path analysis + "what should I do".
//
// Methods (all on YOUR data, time-ordered, behaviour on day t -> outcome the morning of t+1):
//  * Path analysis / mediation: a small recursive structural model (Bedtime -> Sleep -> Deep sleep
//    -> HRV z -> Readiness, Load -> RHR z -> Readiness, Alcohol -> HRV), fitted equation by
//    equation with OLS on variables standardised *within device*. Indirect effects are products
//    of coefficients along paths (Baron & Kenny / Sobel-style "product of coefficients"); their
//    uncertainty comes from a moving-block bootstrap (blocks of 7 days keep autocorrelation
//    intact, Kunsch 1989), seeded so results are reproducible.
//  * Counterfactual simulator in the spirit of model-twin randomisation (Daza & Schneider 2022):
//    a ridge regression of next-morning readiness / HRV z / RHR z on bedtime, sleep, load, steps
//    and the previous morning's value (autoregressive control), queried with changed inputs.
//  * Walk-forward backtest (train on transitions before t, predict t) vs naive baselines, and a
//    leave-one-lever-out ablation: an effect is only claimed when its bootstrap CI excludes 0
//    AND removing it makes out-of-sample predictions worse.
// Everything here is pure except renderCoach().

const DAY = 864e5;
const isNum = (x) => typeof x === "number" && isFinite(x);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const sdv = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const median = (a) => {
  const v = a.filter(isNum);
  if (!v.length) return NaN;
  const s = [...v].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quant = (a, p) => {
  const s = a.filter(isNum).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = (x, n = 1) => (isNum(x) ? Math.round(x * 10 ** n) / 10 ** n : null);
const dstr = (ms) => new Date(ms).toISOString().slice(0, 10); // date arithmetic on local-noon stamps only
const p2 = (n) => String(n).padStart(2, "0");
const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};
/** The local "plan day": before 05:00 you are still in the previous evening. */
export const planDay = (now = Date.now()) => localDate(now - 5 * 3600e3);

/**
 * Tonight's bedtime as it should read right now: once the target has passed (between it and
 * 05:00) it becomes "Now" with a short note instead of a time that is already gone.
 */
export function bedtimeNow(tonight, now = Date.now()) {
  const tgt = tonight && tonight.bedAfterNoon;
  if (!isNum(tgt)) return { label: (tonight && tonight.bedtime) || "–", passed: false, note: "" };
  const d = new Date(now), an = (d.getHours() * 60 + d.getMinutes() + 720) % 1440;
  const passed = an >= tgt && an < 1020; // after the target, before 05:00
  return passed
    ? { label: "Now", passed: true, note: `Your ${tonight.bedtime} target has passed: get to bed as soon as you can.` }
    : { label: tonight.bedtime, passed: false, note: "" };
}
const tOf = (d) => Date.parse(d + "T12:00:00");
const minOfDay = (s) => {
  if (!s) return null;
  const m = String(s).match(/(\d{2}):(\d{2})/);
  return m ? +m[1] * 60 + +m[2] : null;
};
// minutes after noon: 23:30 -> 690, 01:30 -> 810, so averages work across midnight
const afterNoon = (s) => {
  const m = minOfDay(s);
  return m == null ? null : (m + 720) % 1440;
};
export const clockStr = (an) => {
  if (!isNum(an)) return "–";
  const x = ((Math.round(an + 720) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};

/** Deterministic PRNG (mulberry32). */
export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ linear algebra

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-10) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/**
 * Ridge / OLS with an intercept. X: rows of predictors (no intercept column). Predictors are
 * standardised internally so lambda means the same thing for every lever; coefficients are
 * returned in raw units. lambda = 0 -> plain OLS.
 */
export function fitLinear(X, y, lambda = 0) {
  const n = X.length, k = X[0] ? X[0].length : 0;
  if (n < k + 3) return null;
  const mu = [], sg = [];
  for (let j = 0; j < k; j++) {
    const col = X.map((r) => r[j]);
    mu[j] = mean(col);
    sg[j] = sdv(col) || 1;
  }
  const my = mean(y);
  const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sg[j]));
  const yc = y.map((v) => v - my);
  const A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => {
    let s = 0;
    for (let r = 0; r < n; r++) s += Z[r][i] * Z[r][j];
    return s + (i === j ? lambda : 0);
  }));
  const b = Array.from({ length: k }, (_, i) => {
    let s = 0;
    for (let r = 0; r < n; r++) s += Z[r][i] * yc[r];
    return s;
  });
  const bz = k ? solve(A, b) : [];
  if (!bz) return null;
  const coef = bz.map((v, j) => v / sg[j]);
  const intercept = my - coef.reduce((s, c, j) => s + c * mu[j], 0);
  const predict = (row) => intercept + row.reduce((s, v, j) => s + coef[j] * v, 0);
  let sse = 0, sst = 0;
  for (let r = 0; r < n; r++) {
    sse += (y[r] - predict(X[r])) ** 2;
    sst += (y[r] - my) ** 2;
  }
  return { coef, intercept, predict, r2: sst ? 1 - sse / sst : 0, n, sdY: sdv(y), sdX: sg };
}

/** Moving-block bootstrap indices (circular), block length L. */
function blockSample(n, L, rand) {
  const idx = [];
  while (idx.length < n) {
    const s = Math.floor(rand() * n);
    for (let j = 0; j < L && idx.length < n; j++) idx.push((s + j) % n);
  }
  return idx;
}

const ci95 = (arr) => {
  const v = arr.filter(isNum);
  return v.length >= 20 ? [quant(v, 0.025), quant(v, 0.975)] : [NaN, NaN];
};
const excludes0 = (ci) => isNum(ci[0]) && isNum(ci[1]) && (ci[0] > 0 || ci[1] < 0);

// ------------------------------------------------------------------ transitions (t -> t+1)

const ALCOHOL_Q = /alcohol/i;

/**
 * One row per pair of consecutive calendar days (behaviour on day t, outcome on the morning
 * of t+1). bedDev = how much later than your usual (median of the previous 28 nights) you went
 * to bed on the night ending on t+1, in minutes.
 */
export function buildRows(H) {
  const rows = [];
  if (!Array.isArray(H) || H.length < 2) return rows;
  const byD = new Map(H.map((h) => [h.d, h]));
  const onsets = []; // rolling history of bedtimes for "usual"
  const sorted = [...H].sort((a, b) => (a.d < b.d ? -1 : 1));
  const usualBed = new Map();
  for (const h of sorted) {
    const recent = onsets.filter((o) => tOf(h.d) - o.t <= 28 * DAY && tOf(h.d) - o.t > 0).map((o) => o.v);
    if (recent.length >= 7) usualBed.set(h.d, median(recent));
    const b = afterNoon(h.on);
    if (isNum(b) && b > 240 && b < 1140) onsets.push({ t: tOf(h.d), v: b }); // 16:00..07:00 = plausible bedtime
    if (onsets.length > 60) onsets.shift();
  }
  for (const h of sorted) {
    const n = byD.get(dstr(tOf(h.d) + DAY));
    if (!n) continue;
    const bed = afterNoon(n.on);
    const usual = usualBed.get(n.d);
    const alc = h.journal ? Object.keys(h.journal).find((k) => ALCOHOL_Q.test(k)) : null;
    rows.push({
      d: n.d, t: tOf(n.d), device: n.device,
      bed: isNum(bed) && bed > 240 && bed < 1140 ? bed : null,
      bedDev: isNum(bed) && isNum(usual) && bed > 240 && bed < 1140 ? bed - usual : null,
      sleep: isNum(n.asleep) && n.asleep > 120 ? n.asleep : null,
      deep: isNum(n.deep) ? n.deep : null,
      load: isNum(h.load) ? h.load : null,
      steps: isNum(h.steps) ? h.steps : null,
      alcohol: alc != null ? (h.journal[alc] ? 1 : 0) : null,
      hrvZ: isNum(n.hrvZ) ? n.hrvZ : null,
      rhrZ: isNum(n.rhrZ) ? n.rhrZ : null,
      ready: isNum(n.readiness) ? n.readiness : null,
      prevHrvZ: isNum(h.hrvZ) ? h.hrvZ : null,
      prevRhrZ: isNum(h.rhrZ) ? h.rhrZ : null,
      prevReady: isNum(h.readiness) ? h.readiness : null,
      hrvSd: isNum(n.hrvSd) ? n.hrvSd : null,
      on: n.on, off: n.off,
    });
  }
  return rows;
}

/** z-score a field within each device (so WHOOP and Fitbit levels never get compared). */
function zWithinDevice(rows, key) {
  const by = {};
  for (const r of rows) if (isNum(r[key])) (by[r.device] ||= []).push(r[key]);
  const st = {};
  for (const [dev, v] of Object.entries(by)) st[dev] = { m: mean(v), s: sdv(v) || 1 };
  return rows.map((r) => (isNum(r[key]) && st[r.device] ? (r[key] - st[r.device].m) / st[r.device].s : null));
}

// ------------------------------------------------------------------ path analysis

const PATH_NODES = [
  { id: "bed", label: "Bedtime (later)" },
  { id: "sleep", label: "Sleep duration" },
  { id: "deep", label: "Deep sleep" },
  { id: "load", label: "Training load" },
  { id: "hrv", label: "HRV (z)" },
  { id: "rhr", label: "Resting HR (z)" },
  { id: "ready", label: "Readiness" },
];
// each equation: outcome <- predictors (controls are fitted but not drawn)
const EQUATIONS = [
  { y: "sleep", x: ["bed"] },
  { y: "deep", x: ["sleep", "bed"] },
  { y: "hrv", x: ["deep", "sleep", "bed", "load"], ctrl: ["prevHrv"] },
  { y: "rhr", x: ["sleep", "bed", "load"], ctrl: ["prevRhr"] },
  { y: "ready", x: ["hrv", "rhr", "sleep", "load"] },
];
const TOPO = ["bed", "load", "sleep", "deep", "hrv", "rhr", "ready"];

function pathData(rows) {
  const z = {
    bed: zWithinDevice(rows, "bedDev"), sleep: zWithinDevice(rows, "sleep"), deep: zWithinDevice(rows, "deep"),
    load: zWithinDevice(rows, "load"), hrv: zWithinDevice(rows, "hrvZ"), rhr: zWithinDevice(rows, "rhrZ"),
    ready: zWithinDevice(rows, "ready"), prevHrv: zWithinDevice(rows, "prevHrvZ"), prevRhr: zWithinDevice(rows, "prevRhrZ"),
  };
  const keys = Object.keys(z);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const o = {};
    let ok = true;
    for (const k of keys) {
      o[k] = z[k][i];
      if (!isNum(o[k])) {
        if (k === "prevHrv" || k === "prevRhr") o[k] = 0; // missing control -> baseline
        else ok = false;
      }
    }
    if (ok) out.push(o);
  }
  return out;
}

function fitPaths(D) {
  const coefs = {}; // "from>to" -> beta
  for (const eq of EQUATIONS) {
    const xs = [...eq.x, ...(eq.ctrl || [])];
    const f = fitLinear(D.map((r) => xs.map((k) => r[k])), D.map((r) => r[eq.y]), 0);
    if (!f) return null;
    // variables are already z-scored, so raw coef ~= standardised beta
    eq.x.forEach((k, j) => (coefs[k + ">" + eq.y] = f.coef[j]));
  }
  return coefs;
}

/** Total effect of `from` on `to` through the recursive model (sum over all paths). */
function totalEffect(coefs, from, to) {
  const eff = { [from]: 1 };
  for (const node of TOPO) {
    if (node === from) continue;
    let s = 0, any = false;
    for (const [k, c] of Object.entries(coefs)) {
      const [a, b] = k.split(">");
      if (b === node && isNum(eff[a])) {
        s += eff[a] * c;
        any = true;
      }
    }
    if (any) eff[node] = s;
  }
  return eff[to] ?? 0;
}

function alcoholModel(rows, B, seed) {
  const R = rows.filter((r) => isNum(r.alcohol) && isNum(r.hrvZ));
  const yes = R.filter((r) => r.alcohol === 1).length;
  if (R.length < 20 || yes < 5 || R.length - yes < 5) return { n: R.length, yes, coef: null, ci: [NaN, NaN] };
  const X = R.map((r) => [r.alcohol, isNum(r.prevHrvZ) ? r.prevHrvZ : 0]);
  const y = R.map((r) => r.hrvZ);
  const f = fitLinear(X, y, 0);
  const rand = rng(seed), boots = [];
  for (let b = 0; b < B; b++) {
    const idx = blockSample(R.length, 3, rand);
    const g = fitLinear(idx.map((i) => X[i]), idx.map((i) => y[i]), 0);
    if (g && sdv(idx.map((i) => X[i][0])) > 0) boots.push(g.coef[0]);
  }
  return { n: R.length, yes, coef: f ? f.coef[0] : null, ci: ci95(boots) };
}

export function pathAnalysis(rows, { B = 300, seed = 7 } = {}) {
  const D = pathData(rows);
  const nodes = PATH_NODES.map((n) => ({ ...n }));
  if (D.length < 40) return { nodes, edges: [], effects: [], n: D.length, ok: false };
  const base = fitPaths(D);
  if (!base) return { nodes, edges: [], effects: [], n: D.length, ok: false };
  const rand = rng(seed);
  const boot = {};
  const effKeys = [["bed", "hrv"], ["bed", "ready"], ["sleep", "hrv"], ["sleep", "ready"], ["load", "hrv"], ["load", "ready"], ["deep", "ready"]];
  const effBoot = {};
  for (let b = 0; b < B; b++) {
    const idx = blockSample(D.length, 7, rand);
    const c = fitPaths(idx.map((i) => D[i]));
    if (!c) continue;
    for (const [k, v] of Object.entries(c)) (boot[k] ||= []).push(v);
    for (const [a, z] of effKeys) {
      const tot = totalEffect(c, a, z), dir = c[a + ">" + z] ?? 0;
      (effBoot[a + ">" + z] ||= { tot: [], ind: [] }).tot.push(tot);
      effBoot[a + ">" + z].ind.push(tot - dir);
    }
  }
  const edges = Object.entries(base).map(([k, coef]) => {
    const [from, to] = k.split(">");
    const ci = ci95(boot[k] || []);
    return { from, to, coef: r1(coef, 2), ci: ci.map((v) => r1(v, 2)), sig: excludes0(ci), label: `${coef >= 0 ? "+" : ""}${coef.toFixed(2)}${excludes0(ci) ? "" : "?"}` };
  });
  const effects = effKeys.map(([a, z]) => {
    const tot = totalEffect(base, a, z), dir = base[a + ">" + z] ?? 0;
    const eb = effBoot[a + ">" + z] || { tot: [], ind: [] };
    const ciT = ci95(eb.tot), ciI = ci95(eb.ind);
    return {
      from: a, to: z, total: r1(tot, 2), direct: r1(dir, 2), indirect: r1(tot - dir, 2),
      ciTotal: ciT.map((v) => r1(v, 2)), ciIndirect: ciI.map((v) => r1(v, 2)),
      share: Math.abs(tot) > 0.02 ? r1((tot - dir) / tot, 2) : null, sig: excludes0(ciT),
    };
  });
  const alc = alcoholModel(rows, B, seed + 1);
  if (isNum(alc.coef)) {
    nodes.unshift({ id: "alcohol", label: "Alcohol (journal)" });
    edges.push({ from: "alcohol", to: "hrv", coef: r1(alc.coef, 2), ci: alc.ci.map((v) => r1(v, 2)), sig: excludes0(alc.ci), label: `${alc.coef >= 0 ? "+" : ""}${alc.coef.toFixed(2)}${excludes0(alc.ci) ? "" : "?"}`, n: alc.n, unstandardised: true });
  }
  return { nodes, edges, effects, n: D.length, ok: true, alcohol: alc };
}

// ------------------------------------------------------------------ simulator model

// features: bed deviation (min), sleep (min), load (strain 0-21), steps, previous value, Fitbit flag
const LEVERS = ["bedDev", "sleep", "load", "steps"];
const featRow = (r, prevKey, levers = LEVERS) => [...levers.map((k) => r[k]), isNum(r[prevKey]) ? r[prevKey] : null, r.device === "fitbit" ? 1 : 0];
const TARGETS = { ready: "prevReady", hrvZ: "prevHrvZ", rhrZ: "prevRhrZ" };
const LAMBDA = 3;

function usable(r, target, levers = LEVERS) {
  return isNum(r[target]) && levers.every((k) => isNum(r[k])) && isNum(r[TARGETS[target]]);
}

function fitTarget(rows, target, levers = LEVERS) {
  const R = rows.filter((r) => usable(r, target, levers));
  if (R.length < 30) return null;
  const X = R.map((r) => featRow(r, TARGETS[target], levers));
  // drop the device flag column if constant
  const hasFit = X.some((x) => x[x.length - 1] === 1) && X.some((x) => x[x.length - 1] === 0);
  const XX = hasFit ? X : X.map((x) => x.slice(0, -1));
  const f = fitLinear(XX, R.map((r) => r[target]), LAMBDA);
  if (!f) return null;
  return { ...f, levers, hasFit, predictRow: (r) => f.predict(hasFit ? featRow(r, TARGETS[target], levers) : featRow(r, TARGETS[target], levers).slice(0, -1)) };
}

/** Walk-forward backtest: refit on transitions strictly before t, predict t. */
export function backtest(rows, { minTrain = 60, step = 3 } = {}) {
  const out = {};
  for (const target of ["hrvZ", "ready"]) {
    const R = rows.filter((r) => usable(r, target));
    if (R.length < minTrain + 20) {
      out[target] = { n: 0, note: "not enough history" };
      continue;
    }
    const err = { model: [], persist: [], roll7: [], baseline: [] };
    const abl = Object.fromEntries(LEVERS.map((k) => [k, []]));
    let fits = null, ablFits = {};
    const allRows = rows.filter((r) => isNum(r[target]));
    for (let i = minTrain; i < R.length; i++) {
      const train = R.slice(0, i), test = R[i];
      if ((i - minTrain) % step === 0 || !fits) {
        fits = fitTarget(train, target);
        for (const k of LEVERS) ablFits[k] = fitTarget(train, target, LEVERS.filter((x) => x !== k));
      }
      if (!fits) continue;
      const y = test[target];
      err.model.push(Math.abs(fits.predictRow(test) - y));
      for (const k of LEVERS) if (ablFits[k]) abl[k].push(Math.abs(ablFits[k].predictRow(test) - y));
      err.persist.push(Math.abs(test[TARGETS[target]] - y));
      const prev7 = allRows.filter((r) => r.t < test.t && test.t - r.t <= 7 * DAY).map((r) => r[target]);
      err.roll7.push(Math.abs((prev7.length ? mean(prev7) : test[TARGETS[target]]) - y));
      const base = target === "hrvZ" ? 0 : mean(train.map((r) => r.ready));
      err.baseline.push(Math.abs(base - y));
    }
    const mae = Object.fromEntries(Object.entries(err).map(([k, v]) => [k, r1(mean(v), 3)]));
    const bestNaive = Math.min(mae.persist, mae.roll7, mae.baseline);
    out[target] = {
      n: err.model.length, mae,
      skill: r1(1 - mae.model / bestNaive, 3), // >0 = beats the best naive forecast
      ablation: Object.fromEntries(LEVERS.map((k) => [k, r1(mean(abl[k]) - mean(err.model), 4)])), // >0 = lever helps
      ablationRel: Object.fromEntries(LEVERS.map((k) => [k, r1((mean(abl[k]) - mean(err.model)) / mean(err.model), 4)])), // share of MAE
    };
  }
  return out;
}

// ------------------------------------------------------------------ levers

const LEVER_DEFS = {
  bedDev: { name: "Bedtime", unit: "30 min earlier", per: -30, fmtCur: (v) => clockStr(v) },
  sleep: { name: "Sleep duration", unit: "+30 min asleep", per: 30, fmtCur: (v) => `${Math.floor(v / 60)}h${String(Math.round(v % 60)).padStart(2, "0")}` },
  load: { name: "Training load", unit: "+3 strain", per: 3, fmtCur: (v) => v.toFixed(1) },
  steps: { name: "Steps", unit: "+2,000 steps", per: 2000, fmtCur: (v) => Math.round(v).toLocaleString() },
};

function bootLevers(rows, B, seed) {
  // sleep ~ bedDev slope (min of sleep per min later bedtime): bedtime's effect through sleep
  const SB = rows.filter((r) => isNum(r.bedDev) && isNum(r.sleep));
  const sb = (R) => {
    const f = R.length >= 20 ? fitLinear(R.map((r) => [r.bedDev, r.device === "fitbit" ? 1 : 0]), R.map((r) => r.sleep), 0) : null;
    return f ? f.coef[0] : 0;
  };
  const point = {}, boots = {};
  const fitAll = (R, Rsb) => {
    const res = {};
    const sbSlope = sb(Rsb);
    for (const tg of ["ready", "hrvZ", "rhrZ"]) {
      const f = fitTarget(R, tg);
      if (!f) continue;
      const c = Object.fromEntries(LEVERS.map((k, j) => [k, f.coef[j]]));
      // bedtime lever = direct effect + effect through the extra sleep it buys (wake time fixed)
      res[tg] = { ...c, bedTotal: c.bedDev + sbSlope * c.sleep, sbSlope };
    }
    return res;
  };
  Object.assign(point, fitAll(rows, SB));
  const rand = rng(seed);
  const ord = rows; // already time-ordered
  for (let b = 0; b < B; b++) {
    const idx = blockSample(ord.length, 7, rand);
    const R = idx.map((i) => ord[i]);
    const res = fitAll(R, R.filter((r) => isNum(r.bedDev) && isNum(r.sleep)));
    for (const [tg, c] of Object.entries(res)) for (const [k, v] of Object.entries(c)) ((boots[tg] ||= {})[k] ||= []).push(v);
  }
  return { point, boots };
}

// strong: CI excludes 0, n >= 100 and dropping the lever worsens walk-forward error by >= 1%;
// moderate: CI excludes 0 and it helps at all out of sample; otherwise weak.
function confidenceOf(ci, relGain, nEff) {
  const sig = excludes0(ci);
  if (sig && isNum(relGain) && relGain >= 0.01 && nEff >= 100) return "strong";
  if (sig && isNum(relGain) && relGain > 0) return "moderate";
  return "weak";
}

// ------------------------------------------------------------------ plan

function recentNights(H, n = 28) {
  return H.filter((h) => h.on && h.off).slice(-n);
}

function makePlan(H, levers, simulate, ctxNums) {
  const last = [...H].reverse().find((h) => isNum(h.readiness) || isNum(h.hrvZ)) || H[H.length - 1] || {};
  const nights = recentNights(H, 28);
  const beds = nights.map((h) => afterNoon(h.on)).filter((v) => isNum(v) && v > 240 && v < 1140);
  const wakes = nights.map((h) => afterNoon(h.off)).filter(isNum);
  const usualBed = median(beds), usualWake = median(wakes);
  const eff = median(nights.map((h) => (isNum(h.asleep) && isNum(h.inBed) && h.inBed > 0 ? h.asleep / h.inBed : null))) || 0.9;
  const avgSleep = median(nights.slice(-7).map((h) => h.asleep));
  const targetSleep = Math.max(480, isNum(avgSleep) ? Math.min(avgSleep + 30, 540) : 480);
  let tonight;
  if (isNum(usualBed) && isNum(usualWake)) {
    const inBedNeeded = targetSleep / clamp(eff, 0.75, 1);
    let wakeT = usualWake < usualBed ? usualWake + 1440 : usualWake;
    let bed = wakeT - inBedNeeded;
    bed = clamp(bed, usualBed - 45, usualBed); // shift gradually: at most 45 min earlier than usual
    const shift = Math.round((bed - usualBed) / 5) * 5;
    const sim = simulate({ bedtimeShiftMin: shift });
    const bedLever = levers.find((l) => l.key === "bedDev");
    tonight = {
      bedtime: clockStr(usualBed + shift), bedAfterNoon: usualBed + shift, wake: clockStr(usualWake), shiftMin: shift,
      usualBedtime: clockStr(usualBed), targetSleepMin: Math.round(targetSleep),
      why: shift < 0
        ? `In bed by ${clockStr(usualBed + shift)}, ${-shift} min before your usual ${clockStr(usualBed)}, to get ~${Math.floor(targetSleep / 60)}h${String(Math.round(targetSleep % 60)).padStart(2, "0")} asleep before your usual ${clockStr(usualWake)} wake-up.` +
          (bedLever && bedLever.confidence !== "weak" && isNum(sim.readinessDelta) ? ` Your data says that's worth about ${sim.readinessDelta >= 0 ? "+" : ""}${sim.readinessDelta.toFixed(0)} readiness tomorrow.` : "")
        : `Keep your usual ${clockStr(usualBed)} bedtime; consistency is the lever here.`,
    };
  } else tonight = { bedtime: "–", wake: "–", why: "Not enough recent nights with bed/wake times yet." };

  // training
  const loads = H.slice(-120).map((h) => h.load).filter(isNum);
  const q = (p) => quant(loads, p);
  const ready = last.readiness, hz = last.hrvZ, acwr = last.acwr, sig = last.nightSignal;
  const reasons = [];
  let training = "maintain";
  if (sig === "red" || (isNum(hz) && hz < -1.5) || (isNum(ready) && ready < 34) || (isNum(acwr) && acwr > 1.5)) {
    training = "recover";
    if (sig) reasons.push(`NightSignal ${sig}`);
    if (isNum(hz) && hz < -1.5) reasons.push(`HRV ${hz.toFixed(1)} SD below baseline`);
    if (isNum(ready) && ready < 34) reasons.push(`readiness ${ready}`);
    if (isNum(acwr) && acwr > 1.5) reasons.push(`load spike ${acwr.toFixed(2)}×`);
  } else if (isNum(ready) && ready >= 67 && (!isNum(acwr) || acwr < 1.3) && sig !== "yellow" && (!isNum(hz) || hz > -0.5)) {
    training = "push";
    reasons.push(`readiness ${ready}`, isNum(acwr) ? `load ratio ${acwr.toFixed(2)}× (room to build)` : "fresh");
  } else {
    if (isNum(ready)) reasons.push(`readiness ${ready}`);
    if (isNum(acwr)) reasons.push(`load ratio ${acwr.toFixed(2)}×`);
    if (sig === "yellow") reasons.push("NightSignal yellow");
  }
  const band = { recover: [q(0.1), q(0.35)], maintain: [q(0.35), q(0.65)], push: [q(0.65), q(0.9)] };
  let targetLoad = band[training].map((v) => r1(v, 1));
  // cap so the 7-day acute load stays under 1.3x chronic
  if (isNum(last.acute) && isNum(last.chronic) && last.chronic > 1) {
    const cap = (1.3 * last.chronic - last.acute * (1 - 2 / 8)) / (2 / 8);
    if (isNum(cap) && cap < targetLoad[1]) targetLoad = [r1(Math.min(targetLoad[0], Math.max(0, cap)), 1), r1(Math.max(0, cap), 1)];
  }
  const loadLever = levers.find((l) => l.key === "load");
  const today = {
    training, targetLoad,
    why: `${training === "push" ? "Green light" : training === "recover" ? "Back off" : "Steady"}: ${reasons.join(", ") || "no strong signal either way"}.` +
      (loadLever && loadLever.confidence !== "weak" ? ` Each +3 strain moves your next-morning readiness by ${loadLever.effectOnReadiness >= 0 ? "+" : ""}${loadLever.effectOnReadiness.toFixed(1)}.` : ""),
  };

  // week: project acute/chronic EWMA forward with the midpoint of each day's band
  const week = [];
  let a = isNum(last.acute) ? last.acute : median(loads.slice(-7)) || 8;
  let c = isNum(last.chronic) ? last.chronic : median(loads) || 8;
  let streak = 0;
  const la = 2 / 8, lc = 2 / 29;
  // the plan is for the real today even if the newest data row is a day old (no sync yet this morning)
  const start = Math.max(tOf(last.d || planDay()), tOf(planDay()));
  for (let k = 0; k < 7; k++) {
    let type;
    if (k === 0) type = training;
    else {
      const prev = week[k - 1].training;
      const projAcwr = c > 0.5 ? a / c : 1;
      if (projAcwr > 1.35 || streak >= 2) type = "recover";
      else if (prev === "recover" || projAcwr < 0.95) type = "push";
      else type = prev === "push" ? "maintain" : "push";
    }
    streak = type === "recover" ? 0 : streak + (type === "push" ? 1 : 0);
    const bnd = band[type];
    const mid = isNum(bnd[0]) && isNum(bnd[1]) ? (bnd[0] + bnd[1]) / 2 : 8;
    a += la * (mid - a);
    c += lc * (mid - c);
    const dt = new Date(start + k * DAY);
    week.push({
      d: dstr(start + k * DAY), dow: dt.toLocaleDateString("en-GB", { weekday: "short" }),
      training: type, targetLoad: bnd.map((v) => r1(v, 1)), bedtime: tonight.bedtime,
      note: k === 0 ? "today" : type === "push" ? "hard session (squash / heavy lift)" : type === "maintain" ? "moderate: technique, zone 2, long walk" : "easy: walk, mobility, sleep early",
      projectedAcwr: r1(c > 0.5 ? a / c : null, 2),
    });
  }
  return { tonight, today, week, basis: { usualBed: clockStr(usualBed), usualWake: clockStr(usualWake), sleepEfficiency: r1(eff, 2), ...ctxNums } };
}

// ------------------------------------------------------------------ distributed lags (does load echo for days?)

function loadLags(H, B, seed) {
  const byD = new Map(H.map((h) => [h.d, h]));
  const X = [], y = [];
  for (const h of H) {
    if (!isNum(h.hrvZ)) continue;
    const l = [1, 2, 3].map((k) => byD.get(dstr(tOf(h.d) - k * DAY)));
    if (l.some((x) => !x || !isNum(x.load) || x.device !== h.device)) continue;
    const p = byD.get(dstr(tOf(h.d) - DAY));
    X.push([...l.map((x) => x.load), isNum(p.hrvZ) ? p.hrvZ : 0]);
    y.push(h.hrvZ);
  }
  if (X.length < 60) return null;
  const f = fitLinear(X, y, 0);
  const rand = rng(seed), bs = [[], [], []];
  for (let b = 0; b < B; b++) {
    const idx = blockSample(X.length, 7, rand);
    const g = fitLinear(idx.map((i) => X[i]), idx.map((i) => y[i]), 0);
    if (g) for (let k = 0; k < 3; k++) bs[k].push(g.coef[k] * 3);
  }
  return { n: X.length, lags: [1, 2, 3].map((k, j) => ({ lag: k, perStrain3: r1(f.coef[j] * 3, 3), ci: ci95(bs[j]).map((v) => r1(v, 3)), sig: excludes0(ci95(bs[j])) })) };
}

// ------------------------------------------------------------------ main

/**
 * analyzeCoach(H) -> { levers, paths, plan, simulate, backtest, lags, n }.
 * H: engine output after addBaselines + addLoad + addReadiness (readiness optional).
 */
export function analyzeCoach(H, { B = 300, seed = 2026 } = {}) {
  H = Array.isArray(H) ? [...H].filter((h) => h && h.d).sort((a, b) => (a.d < b.d ? -1 : 1)) : [];
  const rows = buildRows(H);
  const paths = pathAnalysis(rows, { B, seed });
  const bt = backtest(rows);
  const { point, boots } = bootLevers(rows, Math.max(100, Math.round(B * 0.7)), seed + 3);
  const nReady = rows.filter((r) => usable(r, "ready")).length;
  const nHrv = rows.filter((r) => usable(r, "hrvZ")).length;

  // current state for the simulator: tomorrow morning given typical inputs
  const lastH = [...H].reverse().find((h) => isNum(h.readiness) || isNum(h.hrvZ)) || {};
  const recent = rows.slice(-28);
  const orNull = (v) => (isNum(v) ? v : null); // median([]) is NaN; keep NaN out of the UI
  const typical = {
    bedDev: 0,
    sleep: orNull(median(recent.map((r) => r.sleep))),
    load: orNull(median(H.slice(-28).map((h) => h.load))),
    steps: orNull(median(H.slice(-28).map((h) => h.steps))),
  };
  const usualBed = median(recentNights(H, 28).map((h) => afterNoon(h.on)).filter((v) => isNum(v) && v > 240 && v < 1140));
  // slider ranges: about the 5th-95th percentile of your own data (beyond that is extrapolation)
  const pr = (key, lo, hi) => {
    const v = H.map((h) => h[key]).filter(isNum);
    return v.length >= 20 ? [quant(v, lo), quant(v, hi)] : [null, null];
  };
  const ranges = { sleep: pr("asleep", 0.05, 0.95), load: pr("load", 0, 0.95), steps: pr("steps", 0, 0.95) };
  const hrvSd = isNum(lastH.hrvSd) ? lastH.hrvSd : median(rows.slice(-60).map((r) => r.hrvSd)) || 0.25;
  const pt = (tg, k) => (point[tg] && isNum(point[tg][k]) ? point[tg][k] : 0);
  const sbSlope = point.ready ? point.ready.sbSlope : 0;

  // fitted once: simulate() runs on every slider move
  const fr0 = fitTarget(rows, "ready"), fh0 = fitTarget(rows, "hrvZ");
  const simulate = (changes = {}) => {
    const ch = changes || {};
    const shift = isNum(ch.bedtimeShiftMin) ? ch.bedtimeShiftMin : 0;
    const sleep0 = isNum(typical.sleep) ? typical.sleep : 450;
    // if only bedtime moves, assume the alarm stays put: sleep changes by the learned slope
    const sleep = isNum(ch.sleepMin) ? ch.sleepMin : sleep0 + shift * (sbSlope || -0.8);
    const load = isNum(ch.load) ? ch.load : isNum(typical.load) ? typical.load : 8;
    const steps = isNum(ch.steps) ? ch.steps : isNum(typical.steps) ? typical.steps : 8000;
    const load0 = isNum(typical.load) ? typical.load : load, steps0 = isNum(typical.steps) ? typical.steps : steps;
    const delta = (tg) => pt(tg, "bedDev") * shift + pt(tg, "sleep") * (sleep - sleep0) + pt(tg, "load") * (load - load0) + pt(tg, "steps") * (steps - steps0);
    const dR = delta("ready"), dZ = delta("hrvZ"), dRhr = delta("rhrZ");
    // baseline forecast for tomorrow from the fitted model at typical inputs
    const fr = fr0, fh = fh0;
    const baseRow = { ...typical, bedDev: 0, sleep: sleep0, device: lastH.device, prevReady: lastH.readiness, prevHrvZ: lastH.hrvZ };
    const baseReady = fr && isNum(lastH.readiness) ? fr.predictRow(baseRow) : isNum(lastH.readiness) ? lastH.readiness : 60;
    const baseZ = fh && isNum(lastH.hrvZ) ? fh.predictRow(baseRow) : 0;
    return {
      readiness: Math.round(clamp(baseReady + dR, 1, 99)), readinessDelta: r1(dR, 1), baseReadiness: Math.round(clamp(baseReady, 1, 99)),
      hrvPct: r1((Math.exp((baseZ + dZ) * hrvSd) - 1) * 100, 1), hrvPctDelta: r1((Math.exp(dZ * hrvSd) - 1) * 100, 1),
      rhrZDelta: r1(dRhr, 2), sleepMin: Math.round(sleep), load: r1(load, 1), steps: Math.round(steps),
      bedtime: isNum(usualBed) ? clockStr(usualBed + shift) : null,
    };
  };

  const formulaW = readinessSleepWeight(H); // readiness points per 1 SD of sleep duration
  const asleepSd = median(H.slice(-120).map((h) => h.asleepSd)) || 60;
  const levers = [];
  for (const key of LEVERS) {
    const def = LEVER_DEFS[key];
    const coefKey = key === "bedDev" ? "bedTotal" : key;
    const eR = pt("ready", coefKey) * def.per;
    const eZ = pt("hrvZ", coefKey) * def.per;
    const ciR = ci95(((boots.ready || {})[coefKey] || []).map((v) => v * def.per)).sort((a, b) => a - b);
    const ciZ = ci95(((boots.hrvZ || {})[coefKey] || []).map((v) => v * def.per)).sort((a, b) => a - b);
    const ciRhr = ci95(((boots.rhrZ || {})[coefKey] || []).map((v) => v * def.per)).sort((a, b) => a - b);
    if (!point.ready || !point.hrvZ) continue; // no model yet -> no claims
    // Confidence rests on the physiological outcomes (HRV z, resting HR z) only: readiness itself
    // contains sleep duration, so a sleep/bedtime "effect" on readiness is partly true by definition.
    const abl = bt.hrvZ?.ablationRel?.[key] ?? -1;
    const conf = confidenceOf(excludes0(ciZ) ? ciZ : ciRhr, abl, nHrv);
    // the by-construction part: readiness weight on sleep z x the sleep change this lever implies
    const dSleep = key === "sleep" ? def.per : key === "bedDev" ? sbSlope * def.per : 0;
    const formula = isNum(formulaW) && dSleep ? (formulaW * dSleep) / asleepSd : 0;
    let cur = key === "bedDev" ? usualBed : typical[key];
    let rec = null;
    if (key === "bedDev" && isNum(usualBed)) rec = eR > 0 ? usualBed - 30 : usualBed;
    if (key === "sleep" && isNum(cur)) rec = eR > 0 ? Math.max(cur + 30, 480) : cur;
    if (key === "load" && isNum(cur)) rec = cur; // load is periodised in the plan, not maximised
    if (key === "steps" && isNum(cur)) rec = eR > 0 ? Math.max(cur, 10000) : cur;
    const hrvPct = (Math.exp(eZ * hrvSd) - 1) * 100;
    const sign = (v, n = 1) => `${v >= 0 ? "+" : ""}${v.toFixed(n)}`;
    levers.push({
      key, name: def.name, unit: def.unit, effectPer: def.per,
      effectOnReadiness: r1(eR, 2), effectOnHrvPct: r1(hrvPct, 1), effectOnHrvZ: r1(eZ, 3),
      effectOnReadinessFormula: r1(formula, 2), effectOnReadinessPhysio: r1(eR - formula, 2),
      ci: ciR.map((v) => r1(v, 2)), ciHrvZ: ciZ.map((v) => r1(v, 3)), ciRhrZ: ciRhr.map((v) => r1(v, 3)), n: nHrv,
      ablationGain: r1(abl, 4), confidence: conf, // relative walk-forward MAE gain from including this lever
      currentValue: isNum(cur) ? r1(cur, 1) : null, currentLabel: isNum(cur) ? def.fmtCur(cur) : "–",
      recommendedValue: isNum(rec) ? r1(rec, 1) : null, recommendedLabel: isNum(rec) ? def.fmtCur(rec) : "–",
      text: `${def.unit}: ${sign(eR)} readiness, ${sign(hrvPct)}% HRV next morning` +
        (isNum(ciR[0]) ? ` (95% CI ${sign(ciR[0])} to ${sign(ciR[1])})` : "") +
        (Math.abs(formula) >= 0.1 ? `. About ${sign(formula)} of the readiness part is by definition (readiness counts sleep duration); the rest, ${sign(eR - formula)}, is what your body did` : "") +
        (conf === "weak" ? ". Could be chance." : conf === "moderate" ? ". Probably real (judged on HRV and resting HR)." : ". Robust in your data (judged on HRV and resting HR)."),
    });
  }
  // alcohol as a binary lever (journal, WHOOP era only)
  const alc = paths.alcohol;
  if (alc && isNum(alc.coef)) {
    const pct = (Math.exp(alc.coef * hrvSd) - 1) * 100;
    const w = model0Weights(H);
    const eR = isNum(w) ? alc.coef * w : null;
    levers.push({
      key: "alcohol", name: "Alcohol", unit: "drinking vs not", effectPer: 1,
      effectOnReadiness: r1(eR, 2), effectOnHrvPct: r1(pct, 1), effectOnHrvZ: r1(alc.coef, 3),
      ci: isNum(w) ? alc.ci.map((v) => r1(v * w, 2)) : [null, null], ciHrvZ: alc.ci.map((v) => r1(v, 3)), n: alc.n,
      confidence: excludes0(alc.ci) && alc.yes >= 10 ? "moderate" : "weak",
      currentValue: alc.yes, currentLabel: `${alc.yes} of ${alc.n} logged days`, recommendedValue: 0, recommendedLabel: "none before key days",
      text: `Drinking days: ${pct >= 0 ? "+" : ""}${pct.toFixed(0)}% HRV next morning (n=${alc.n}, ${alc.yes} yes)${excludes0(alc.ci) ? "" : ". Could be chance."}`,
    });
  }
  const rank = { strong: 0, moderate: 1, weak: 2 };
  levers.sort((a, b) => rank[a.confidence] - rank[b.confidence] || Math.abs(b.effectOnReadiness ?? 0) - Math.abs(a.effectOnReadiness ?? 0));

  const plan = makePlan(H, levers, simulate, { readiness: lastH.readiness ?? null, hrvZ: r1(lastH.hrvZ, 2), acwr: r1(lastH.acwr, 2), asOf: lastH.d || null });
  const bedL = levers.find((l) => l.key === "bedDev");
  if (bedL && isNum(plan.tonight.shiftMin) && isNum(usualBed) && bedL.effectOnReadiness > 0) {
    bedL.recommendedValue = usualBed + plan.tonight.shiftMin;
    bedL.recommendedLabel = plan.tonight.shiftMin < 0 ? `${plan.tonight.bedtime} (${-plan.tonight.shiftMin} min earlier)` : plan.tonight.bedtime;
  }
  return {
    levers, paths: { nodes: paths.nodes, edges: paths.edges, effects: paths.effects, n: paths.n, ok: paths.ok },
    plan, simulate, typical: { ...typical, usualBed: isNum(usualBed) ? usualBed : null }, ranges, backtest: bt,
    lags: loadLags(H, Math.max(100, Math.round(B * 0.5)), seed + 9), n: { rows: rows.length, ready: nReady, hrv: nHrv }, hrvSd,
  };
}

// readiness points per 1 SD of sleep duration (asleepZ) in the readiness formula, recovered by
// regressing readiness on its own inputs (it is a deterministic score, so the fit is near exact)
function readinessSleepWeight(H) {
  const R = H.filter((h) => isNum(h.readiness) && isNum(h.asleepZ) && isNum(h.hrvZ) && !h.readinessCalibrating);
  if (R.length < 30) return null;
  const f = fitLinear(R.map((h) => [h.hrvZ, isNum(h.rhrZ) ? h.rhrZ : 0, h.asleepZ, isNum(h.respZ) ? h.respZ : 0]), R.map((h) => h.readiness), 0);
  return f && f.r2 > 0.8 ? f.coef[2] : null;
}

// readiness points per 1 SD of HRV z, learned from data (for translating alcohol's HRV effect)
function model0Weights(H) {
  const R = H.filter((h) => isNum(h.readiness) && isNum(h.hrvZ) && isNum(h.rhrZ));
  if (R.length < 30) return null;
  const f = fitLinear(R.map((h) => [h.hrvZ, h.rhrZ]), R.map((h) => h.readiness), 0);
  return f ? f.coef[0] : null;
}

// ------------------------------------------------------------------ UI

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const node = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
const hm = (m) => (isNum(m) ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}` : "–");
const confPill = (c) => `<span class="pill ${c === "strong" ? "good" : c === "moderate" ? "ok" : ""}">${c}</span>`;
const TRAIN_LABEL = { push: "Push", maintain: "Maintain", recover: "Recover" };

let CACHE = { key: null, H: null, res: null };

/** Memoised analyzeCoach(H, {B: 200}): one run per data version (H array identity + length + last day). */
export function coachFor(H) {
  H = Array.isArray(H) ? H : [];
  const key = H.length + ":" + (H[H.length - 1]?.d || "");
  if (CACHE.key !== key || CACHE.H !== H) CACHE = { key, H, res: analyzeCoach(H, { B: 200 }) };
  return CACHE.res;
}

export function renderCoach(root, ctx) {
  const H = ctx && Array.isArray(ctx.H) ? ctx.H : [];
  const C = coachFor(H);
  const wrap = node("div", "coach");
  root.appendChild(wrap);

  if (!C.n.ready && !C.n.hrv) {
    wrap.appendChild(node("div", "card", `<h3>Coach needs more nights</h3><p class="note">The coach learns from nights with HRV or recovery data (a WHOOP or Fitbit worn to sleep). Once there are ~60 of them it can tell you which habits move your mornings.</p>`));
    return wrap;
  }

  // ---- today's plan
  const P = C.plan;
  const tr = P.today.training;
  const bedNow = bedtimeNow(P.tonight);
  const planCard = node("div", `card coach-plan ${tr}`);
  planCard.innerHTML = `
    <div class="coach-plan-top">
      <div><div class="coach-kicker">Today</div><div class="coach-call ${tr}">${TRAIN_LABEL[tr]}</div></div>
      <div class="coach-target"><div class="coach-kicker">Target load</div><b>${isNum(P.today.targetLoad[0]) ? `${P.today.targetLoad[0]}–${P.today.targetLoad[1]}` : "–"}</b><small>strain</small></div>
    </div>
    <p class="note">${esc(P.today.why)}</p>
    <div class="coach-tonight">
      <div><div class="coach-kicker">${bedNow.passed ? "Tonight: in bed" : "Tonight: in bed by"}</div><div class="coach-time">${esc(bedNow.label)}</div></div>
      <div><div class="coach-kicker">Wake</div><div class="coach-time muted">${esc(P.tonight.wake)}</div></div>
    </div>
    <p class="note">${esc(bedNow.passed ? bedNow.note : P.tonight.why)}</p>`;
  wrap.appendChild(planCard);

  // ---- week
  const wk = node("div", "card tight coach-week");
  wk.innerHTML = `<div class="row"><h3>Next 7 days</h3><small class="muted">re-planned every morning</small></div>
    <div class="coach-week-strip">${P.week.map((d) => `<button class="coach-day ${d.training}" data-d="${d.d}" aria-label="${esc(d.dow)} ${esc(TRAIN_LABEL[d.training])}"><span>${esc(d.dow)}</span><i></i><b>${TRAIN_LABEL[d.training][0]}</b></button>`).join("")}</div>
    <p class="note coach-day-detail">Tap a day.</p>`;
  const det = wk.querySelector(".coach-day-detail");
  const showDay = (d) => {
    wk.querySelectorAll(".coach-day").forEach((b) => b.classList.toggle("on", b.dataset.d === d.d));
    det.innerHTML = `<b>${esc(d.dow)} · ${esc(TRAIN_LABEL[d.training])}</b>: ${esc(d.note)}. Load ${isNum(d.targetLoad[0]) ? `${d.targetLoad[0]}–${d.targetLoad[1]}` : "–"}, bed by ${esc(d.bedtime)}${isNum(d.projectedAcwr) ? `, projected load ratio ${d.projectedAcwr}×` : ""}.`;
  };
  wk.querySelectorAll(".coach-day").forEach((b, i) => (b.onclick = () => showDay(P.week[i])));
  if (P.week[0]) showDay(P.week[0]);
  wrap.appendChild(wk);

  // ---- levers
  wrap.appendChild(node("h2", null, "Your levers"));
  wrap.appendChild(node("p", "note coach-sub", "What changes your next morning, estimated from your own nights. Tap a lever for details."));
  const maxEff = Math.max(2, ...C.levers.map((l) => Math.abs(l.effectOnReadiness ?? 0)), ...C.levers.flatMap((l) => (l.ci || []).filter(isNum).map(Math.abs)));
  for (const l of C.levers) {
    const c = node("button", `card coach-lever ${l.confidence}`);
    c.type = "button";
    const e = l.effectOnReadiness;
    const X = (v) => 50 + (v / maxEff) * 48;
    const bar = isNum(e) ? `<div class="coach-effect"><div class="mid"></div>${isNum(l.ci[0]) ? `<div class="ci" style="left:${X(Math.min(l.ci[0], l.ci[1]))}%;width:${Math.abs(X(l.ci[1]) - X(l.ci[0]))}%"></div>` : ""}<div class="pt ${e >= 0 ? "pos" : "neg"}" style="left:${X(e)}%"></div></div>` : "";
    c.innerHTML = `<div class="row"><div><b>${esc(l.name)}</b> <small class="muted">${esc(l.unit)}</small></div>${confPill(l.confidence)}</div>
      <div class="coach-lever-nums"><span class="${(e ?? 0) >= 0 ? "up" : "down"}">${isNum(e) ? (e >= 0 ? "+" : "") + e.toFixed(1) : "–"}</span><small>readiness</small>
      <span class="${(l.effectOnHrvPct ?? 0) >= 0 ? "up" : "down"}">${isNum(l.effectOnHrvPct) ? (l.effectOnHrvPct >= 0 ? "+" : "") + l.effectOnHrvPct.toFixed(1) + "%" : "–"}</span><small>HRV</small></div>
      ${bar}
      <div class="coach-lever-more"><p class="note">${esc(l.text)}</p>
        <div class="list-row"><span class="l">Now (typical)</span><span class="r">${esc(l.currentLabel)}</span></div>
        <div class="list-row"><span class="l">Suggested</span><span class="r">${esc(l.recommendedLabel)}</span></div>
        <div class="list-row"><span class="l">Nights used</span><span class="r">${l.n}</span></div>
        ${isNum(l.ablationGain) ? `<div class="list-row"><span class="l">Improves forecasts?</span><span class="r">${l.ablationGain > 0 ? `yes, ${Math.max(0.1, l.ablationGain * 100).toFixed(1)}% less error` : "no"} <small class="muted">(walk-forward)</small></span></div>` : ""}
      </div>`;
    c.setAttribute("aria-expanded", "false");
    c.onclick = () => c.setAttribute("aria-expanded", String(c.classList.toggle("open")));
    wrap.appendChild(c);
  }

  // ---- what-if simulator
  wrap.appendChild(node("h2", null, "What if…"));
  const sim = node("div", "card coach-sim");
  const T = C.typical, RG = C.ranges || {};
  const cap = (r, i, fb, stepv, lo, hi) => (isNum(r && r[i]) ? clamp(Math.round(r[i] / stepv) * stepv, lo, hi) : fb);
  const sMin = cap(RG.sleep, 0, 300, 15, 240, 420), sMax = Math.max(sMin + 120, cap(RG.sleep, 1, 600, 15, 420, 660));
  const lMax = Math.max(6, cap(RG.load, 1, 21, 0.5, 6, 21)), stMax = Math.max(8000, cap(RG.steps, 1, 30000, 1000, 8000, 40000));
  const inR = (v, lo, hi) => clamp(v, lo, hi);
  const sliders = [
    { id: "bedtimeShiftMin", label: "Bedtime", min: -90, max: 90, step: 15, val: 0, show: (v) => `${isNum(T.usualBed) ? clockStr(T.usualBed + v) : ""} <small>${v === 0 ? "usual" : (v > 0 ? "+" : "") + v + " min"}</small>` },
    { id: "sleepMin", label: "Sleep", min: sMin, max: sMax, step: 15, val: inR(Math.round((isNum(T.sleep) ? T.sleep : 450) / 15) * 15, sMin, sMax), show: (v) => hm(v) },
    { id: "load", label: "Today's load", min: 0, max: lMax, step: 0.5, val: inR(Math.round((isNum(T.load) ? T.load : 8) * 2) / 2, 0, lMax), show: (v) => `${v.toFixed(1)} <small>strain</small>` },
    { id: "steps", label: "Steps", min: 0, max: stMax, step: 1000, val: inR(Math.round((isNum(T.steps) ? T.steps : 8000) / 1000) * 1000, 0, stMax), show: (v) => Math.round(v).toLocaleString() },
  ];
  sim.innerHTML = `<div class="coach-sim-out"><div><div class="coach-kicker">Tomorrow's readiness</div><div class="coach-sim-big" data-o="r">–</div><div class="coach-sim-d" data-o="rd"></div></div>
    <div><div class="coach-kicker">HRV vs baseline</div><div class="coach-sim-big" data-o="h">–</div><div class="coach-sim-d" data-o="hd"></div></div></div>
    ${sliders.map((s) => `<label class="coach-slider"><div class="row"><span>${s.label}</span><span class="v" data-v="${s.id}"></span></div>
      <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.val}" data-s="${s.id}" aria-label="${s.label}"></label>`).join("")}
    <label class="coach-link"><input type="checkbox" data-link checked> Moving bedtime changes sleep (alarm fixed)</label>
    <button class="btn secondary small" data-reset type="button">Reset</button>
    <p class="note">Model: ridge regression on ${C.n.ready} nights, controlling for yesterday's readiness. Sliders stop at about your own 95th percentile; beyond that would be extrapolation. This is the coach's what-if model, so its typical-day number can differ a little from the Forecast card.</p>`;
  const inputs = Object.fromEntries([...sim.querySelectorAll("input[type=range]")].map((i) => [i.dataset.s, i]));
  const link = sim.querySelector("[data-link]");
  const sleep0 = +inputs.sleepMin.value;
  const sb = C.typical && isNum(C.simulate({ bedtimeShiftMin: 60 }).sleepMin) ? (C.simulate({ bedtimeShiftMin: 60 }).sleepMin - C.simulate({}).sleepMin) / 60 : -0.8;
  const update = (src) => {
    if (src === "bedtimeShiftMin" && link.checked) inputs.sleepMin.value = Math.round((sleep0 + +inputs.bedtimeShiftMin.value * sb) / 15) * 15;
    const ch = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, +i.value]));
    for (const s of sliders) sim.querySelector(`[data-v="${s.id}"]`).innerHTML = s.show(ch[s.id]);
    const out = C.simulate(ch);
    const zero = C.simulate({ sleepMin: sleep0, load: sliders[2].val, steps: sliders[3].val, bedtimeShiftMin: 0 });
    const rEl = sim.querySelector('[data-o="r"]');
    rEl.textContent = out.readiness;
    rEl.style.color = out.readiness >= 67 ? "var(--good)" : out.readiness >= 34 ? "var(--ok)" : "var(--bad)";
    const dR = out.readiness - zero.readiness;
    sim.querySelector('[data-o="rd"]').innerHTML = `<span class="${dR >= 0 ? "up" : "down"}">${dR >= 0 ? "+" : ""}${dR}</span> vs a typical day`;
    sim.querySelector('[data-o="h"]').textContent = `${out.hrvPct >= 0 ? "+" : ""}${out.hrvPct.toFixed(0)}%`;
    sim.querySelector('[data-o="hd"]').innerHTML = `typical day: <span class="${zero.hrvPct >= 0 ? "up" : "down"}">${zero.hrvPct >= 0 ? "+" : ""}${zero.hrvPct.toFixed(0)}%</span>`;
  };
  Object.entries(inputs).forEach(([k, i]) => i.addEventListener("input", () => update(k)));
  sim.querySelector("[data-reset]").onclick = () => {
    sliders.forEach((s) => (inputs[s.id].value = s.val));
    link.checked = true;
    update();
  };
  update();
  wrap.appendChild(sim);

  // ---- path diagram
  wrap.appendChild(node("h2", null, "How it connects"));
  const pc = node("div", "card coach-paths");
  if (!C.paths.ok) pc.innerHTML = `<p class="note">Not enough complete nights (${C.paths.n}) for the path model yet.</p>`;
  else {
    pc.appendChild(node("p", "note", `Arrows are standardised effects (in SDs) from ${C.paths.n} nights; thicker = stronger, green = raises, red = lowers, “?” = could be chance.`));
    const viz = ctx && ctx.viz;
    if (viz && typeof viz.pathDiagram === "function") {
      try {
        pc.appendChild(viz.pathDiagram({ nodes: C.paths.nodes, edges: C.paths.edges }));
      } catch (_) {
        pc.appendChild(edgeList(C.paths));
      }
    } else pc.appendChild(edgeList(C.paths));
    const name = Object.fromEntries(C.paths.nodes.map((n) => [n.id, n.label]));
    const eff = C.paths.effects.filter((e) => ["bed>ready", "sleep>ready", "load>ready", "bed>hrv", "deep>ready"].includes(e.from + ">" + e.to));
    pc.appendChild(node("div", "coach-effects", `<h3 style="margin-top:12px">Direct vs through other things</h3>` + eff.map((e) => `<div class="list-row"><span class="l">${esc(name[e.from])} → ${esc(name[e.to])}<br><small>${e.sig ? "" : "weak · "}total ${fmtS(e.total)} [${fmtS(e.ciTotal[0])}, ${fmtS(e.ciTotal[1])}]</small></span><span class="r">${fmtS(e.direct)} <small class="muted">direct</small><br>${fmtS(e.indirect)} <small class="muted">indirect</small></span></div>`).join("") +
      `<p class="note">“Indirect” = the part that flows through the middle steps (e.g. a late bedtime costs sleep, and lost sleep costs HRV).</p>`));
  }
  wrap.appendChild(pc);

  // ---- load echo (distributed lag)
  if (C.lags) {
    const lc = node("div", "card tight");
    lc.innerHTML = `<h3>How long a hard day echoes</h3><p class="note">Effect of +3 strain on HRV (SD) 1, 2 and 3 mornings later, holding the others fixed (n=${C.lags.n}).</p>` +
      C.lags.lags.map((l) => `<div class="list-row"><span class="l">${l.lag} day${l.lag > 1 ? "s" : ""} later</span><span class="r ${l.perStrain3 >= 0 ? "up" : "down"}">${fmtS(l.perStrain3, 2)} <small class="muted">[${fmtS(l.ci[0], 2)}, ${fmtS(l.ci[1], 2)}]${l.sig ? "" : " weak"}</small></span></div>`).join("");
    wrap.appendChild(lc);
  }

  // ---- honesty: backtest + method
  const bt = C.backtest;
  const btRow = (label, b, unit) => (b && b.n ? `<div class="list-row"><span class="l">${label}<br><small>${b.n} days, walk-forward, given that night's actual sleep</small></span><span class="r">${b.mae.model} <small class="muted">${unit}</small><br><small class="muted">best guess without that night: ${Math.min(b.mae.persist, b.mae.roll7, b.mae.baseline)}</small></span></div>` : "");
  const m = node("div", "card tight coach-method");
  m.innerHTML = `<h3>How much to trust this</h3><p class="note">How well the what-if model explains the next morning once the night's actual bedtime and sleep are known. That is model fit, not forecast skill: for a true forecast made the evening before, see the Forecast card.</p>${btRow("Readiness model error", bt.ready, "pts")}${btRow("HRV model error", bt.hrvZ, "SD")}
    <details><summary>Method</summary><p class="note">Each row pairs what you did on day t (load, steps, bedtime, sleep) with your numbers the next morning. HRV and resting HR are compared only with the same device's baseline, so the WHOOP → Fitbit switch never creates a fake trend. Effects are ridge-regression coefficients with 95% intervals from a 7-day block bootstrap (fixed seed, so results don't jump around). A lever is “strong” only if its interval excludes zero and adding it improves out-of-sample forecasts made with only past data. Path arrows are a structural model fitted equation by equation; indirect effects multiply the arrows along each route. This is observational: things you do together (late nights and drinks) can't be fully separated, so treat it as a guide. Readiness itself is partly built from sleep and HRV, so part of their effect on it is by definition. Test it: try the suggested bedtime for two weeks and see if your numbers follow.</p></details>`;
  wrap.appendChild(m);
  return wrap;
}

const fmtS = (v, n = 2) => (isNum(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(n)}` : "–");

function edgeList(paths) {
  const name = Object.fromEntries(paths.nodes.map((n) => [n.id, n.label]));
  const d = node("div", "coach-edges");
  d.innerHTML = paths.edges.map((e) => `<div class="list-row"><span class="l">${esc(name[e.from])} → ${esc(name[e.to])}</span><span class="r ${e.coef >= 0 ? "up" : "down"}">${esc(e.label)}</span></div>`).join("");
  return d;
}
