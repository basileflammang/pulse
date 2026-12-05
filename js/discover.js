// Pulse DISCOVER: automatically mined, ranked insights you never thought to ask about.
//
// Methods (all dependency-free, run on-device):
//  - Changepoints: binary segmentation on weekly means (Scott & Knott 1974 / ruptures "Binseg"),
//    penalty scaled by the long-run (autocorrelation-inflated) noise variance; each split's p-value
//    comes from AR(1) surrogates run through the same split search (selection-aware).
//  - Season (STL-lite): month-instance means minus each year's mean, grouped by month-of-year,
//    one-way ANOVA across months.
//  - Weekday effects: one-way ANOVA with an autocorrelation design effect.
//  - Associations: Pearson r with effective n (Bartlett: n·(1-ρxρy)/(1+ρxρy)),
//    Welch t-tests for behaviours; every test goes into ONE Benjamini-Hochberg pool (q < 0.1).
//  - Anomalies: robust z (median / 1.4826·MAD) per device, multi-signal nights, NightSignal clusters.
//  - Records & streaks: descriptive, no test, ranked by recency.
// WHOOP and Fitbit never get compared on level: HRV/RHR use per-device z-scores or per-device runs.

const DAY = 864e5;
const isNum = (x) => typeof x === "number" && isFinite(x);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const variance = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
};
const sd = (a) => Math.sqrt(variance(a));
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (a, p) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i);
  return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo);
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOWL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const tOf = (d) => Date.parse(d + "T12:00:00");
const addDays = (d, k) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + k)).toISOString().slice(0, 10);
};
const dow = (d) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
};
const monthName = (ym) => `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const dateName = (d) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtInt = (x) => (isNum(x) ? Math.round(x).toLocaleString("en-US") : "–");
const fmt1 = (x) => (isNum(x) ? (Math.round(x * 10) / 10).toString() : "–");
const pct = (x) => (isNum(x) ? `${x >= 0 ? "+" : "−"}${Math.abs(Math.round(x * 100))}%` : "–");
const signed = (x, n = 0, unit = "") => (isNum(x) ? `${x >= 0 ? "+" : "−"}${Math.abs(+x.toFixed(n))}${unit}` : "–");
const hm = (min) => (isNum(min) ? `${Math.floor(Math.abs(min) / 60)}h ${String(Math.round(Math.abs(min) % 60)).padStart(2, "0")}` : "–");
const mins = (m) => `${Math.round(Math.abs(m))} min`;
// minutes after noon (23:30 -> 690, 01:30 -> 810) so averages work across midnight
const afterNoon = (s) => {
  if (!s) return null;
  const m = /(\d{2}):(\d{2})/.exec(s);
  return m ? ((+m[1] * 60 + +m[2]) + 720) % 1440 : null;
};
const clock = (m) => {
  if (!isNum(m)) return "–";
  const x = ((Math.round(m + 720) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- distributions

function lgamma(x) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const c of g) ser += c / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betacf(a, b, x) {
  let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < 1e-30) d = 1e-30;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-12) break;
  }
  return h;
}
function ibeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
/** two-sided p for Student t */
export function pT(tv, df) {
  if (!isNum(tv) || !(df > 0)) return 1;
  return clamp(ibeta(df / (df + tv * tv), df / 2, 0.5), 0, 1);
}
/** upper-tail p for F(d1, d2) */
export function pF(F, d1, d2) {
  if (!isNum(F) || F <= 0 || !(d1 > 0) || !(d2 > 0)) return 1;
  return clamp(ibeta(d2 / (d2 + d1 * F), d2 / 2, d1 / 2), 0, 1);
}
/** p for a Pearson r on (effective) n */
export function pR(r, n) {
  if (!isNum(r) || n < 4) return 1;
  const rr = clamp(r, -0.999999, 0.999999);
  return pT(rr * Math.sqrt((n - 2) / (1 - rr * rr)), n - 2);
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = mean(xs), my = mean(ys);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : null;
}

/** Welch t-test with an optional design effect (deff >= 1 shrinks both n's for autocorrelation). */
export function welch(a, b, deff = 1) {
  if (a.length < 2 || b.length < 2) return null;
  const na = a.length / deff, nb = b.length / deff;
  const va = variance(a), vb = variance(b);
  const se = Math.sqrt(va / Math.max(1.01, na) + vb / Math.max(1.01, nb));
  if (!(se > 0)) return null;
  const diff = mean(a) - mean(b);
  const tv = diff / se;
  const df = (va / na + vb / nb) ** 2 / ((va / na) ** 2 / Math.max(1, na - 1) + (vb / nb) ** 2 / Math.max(1, nb - 1));
  const pooled = Math.sqrt(((a.length - 1) * va + (b.length - 1) * vb) / (a.length + b.length - 2));
  return { diff, t: tv, df, p: pT(tv, df), d: pooled > 0 ? diff / pooled : 0, ma: mean(a), mb: mean(b) };
}

/** One-way ANOVA; returns F, p, eta². deff shrinks the error df for autocorrelation. */
export function anova(groups, deff = 1) {
  const g = groups.filter((x) => x.length >= 2);
  if (g.length < 2) return null;
  const all = g.flat(), N = all.length, k = g.length, gm = mean(all);
  let ssb = 0, ssw = 0;
  for (const x of g) {
    const m = mean(x);
    ssb += x.length * (m - gm) ** 2;
    for (const v of x) ssw += (v - m) ** 2;
  }
  const dfw = Math.max(1, N / deff - k);
  if (!(ssw > 0)) return null;
  const F = ssb / (k - 1) / (ssw / (N - k)) / deff;
  return { F, p: pF(F, k - 1, dfw), eta2: ssb / (ssb + ssw), n: N };
}

/** Benjamini-Hochberg q-values (in place: sets .q on each test object with .p). */
export function bh(tests) {
  const s = tests.filter((x) => isNum(x.p)).sort((a, b) => a.p - b.p);
  const m = s.length;
  let prev = 1;
  for (let i = m - 1; i >= 0; i--) {
    prev = Math.min(prev, (s[i].p * m) / (i + 1));
    s[i].q = clamp(prev, 0, 1);
  }
  return tests;
}

/** lag-1 autocorrelation of a daily series given as Map d -> value */
function acf1(map) {
  const xs = [], ys = [];
  for (const [d, v] of map) {
    const n = map.get(addDays(d, 1));
    if (isNum(v) && isNum(n)) { xs.push(v); ys.push(n); }
  }
  const r = pearson(xs, ys);
  return isNum(r) ? clamp(r, 0, 0.95) : 0;
}
const deffOf = (rho) => (1 + rho) / (1 - rho);

// ---------------------------------------------------------------- changepoints

/**
 * Binary segmentation for mean shifts. Returns sorted indices where a new segment starts.
 * The penalty is scaled by the LONG-RUN noise variance: residual variance within segments x
 * (1+rho)/(1-rho), with rho the lag-1 autocorrelation of those residuals, re-estimated after each
 * pass. Weekly health series are autocorrelated, and a white-noise scale (e.g. from first
 * differences) makes slow wander look like shifts. Pass opts.sig2 to fix the scale.
 */
export function binseg(x, { minSeg = 6, maxCp = 3, pen, sig2: sig2In, longRun = true } = {}) {
  const n = x.length;
  if (n < 2 * minSeg) return [];
  const cs = [0], cs2 = [0];
  for (const v of x) { cs.push(cs.at(-1) + v); cs2.push(cs2.at(-1) + v * v); }
  const cost = (a, b) => { const s = cs[b] - cs[a], s2 = cs2[b] - cs2[a]; return s2 - (s * s) / (b - a); };
  const P = pen ?? 3 * Math.log(n);
  const run = (sig2) => {
    const cps = [];
    const segs = [[0, n]];
    while (cps.length < maxCp && segs.length) {
      let best = null;
      for (const [a, b] of segs) {
        if (b - a < 2 * minSeg) continue;
        const c0 = cost(a, b);
        for (let k = a + minSeg; k <= b - minSeg; k++) {
          const gain = c0 - cost(a, k) - cost(k, b);
          if (!best || gain > best.gain) best = { gain, k, a, b };
        }
      }
      if (!best || best.gain / sig2 < P) break;
      cps.push(best.k);
      segs.splice(segs.findIndex((s) => s[0] === best.a && s[1] === best.b), 1, [best.a, best.k], [best.k, best.b]);
    }
    return cps.sort((a, b) => a - b);
  };
  if (sig2In > 0) return run(sig2In);
  // starting scale from first differences (robust to the shifts we look for)
  const dif = x.slice(1).map((v, i) => v - x[i]);
  const md = median(dif);
  let sig2 = ((1.4826 * median(dif.map((v) => Math.abs(v - md)))) ** 2) / 2;
  if (!(sig2 > 0)) sig2 = variance(x) || 1;
  let cps = run(sig2);
  if (!longRun) return cps;
  for (let it = 0; it < 4; it++) {
    const { v, rho } = residAR1(x, cps);
    const lr = v * (1 + rho) / (1 - rho);
    if (!(lr > 0)) break;
    const next = run(lr);
    if (next.length === cps.length && next.every((k, i) => k === cps[i])) break;
    cps = next;
  }
  return cps;
}

/** residual variance and lag-1 autocorrelation (clamped to [0, 0.9]) within segments */
export function residAR1(x, cps) {
  const bounds = [0, ...cps, x.length];
  let ss = 0, cnt = 0, num = 0, den = 0;
  for (let i = 0; i + 1 < bounds.length; i++) {
    const seg = x.slice(bounds[i], bounds[i + 1]);
    const m = mean(seg);
    const r = seg.map((v) => v - m);
    for (let t = 0; t < r.length; t++) {
      ss += r[t] * r[t];
      cnt++;
      den += r[t] * r[t];
      if (t + 1 < r.length) num += r[t] * r[t + 1];
    }
  }
  const v = cnt > cps.length + 1 ? ss / (cnt - cps.length - 1) : NaN;
  return { v, rho: den > 0 ? clamp(num / den, 0, 0.9) : 0 };
}

/** best single-split share of variance explained, over splits leaving >= minSeg on each side */
function maxSplitShare(x, minSeg) {
  const n = x.length;
  if (n < 2 * minSeg) return 0;
  let s = 0, s2 = 0;
  for (const v of x) { s += v; s2 += v * v; }
  const sst = s2 - (s * s) / n;
  if (!(sst > 0)) return 0;
  let best = 0, left = 0;
  for (let k = 1; k < n - minSeg + 1; k++) {
    left += x[k - 1];
    if (k < minSeg) continue;
    // gain of splitting at k = n/(k(n-k)) * (left - k*mean)^2
    const d = left - (k * s) / n;
    const gain = (n * d * d) / (k * (n - k));
    if (gain > best) best = gain;
  }
  return best / sst;
}

/**
 * p-value for a changepoint that was CHOSEN to maximise the gap: the observed best-split share
 * of variance in its local window is compared with the same statistic on AR(1) surrogates with
 * the series' own residual autocorrelation (parametric bootstrap, seeded, B draws).
 */
export function cpPValue(seg, { minSeg = 6, rho = 0, B = 499, seed = 1 } = {}) {
  const n = seg.length;
  const obs = maxSplitShare(seg, minSeg);
  if (!(obs > 0)) return 1;
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const r = clamp(rho, 0, 0.95), sInit = 1 / Math.sqrt(1 - r * r);
  const y = new Array(n);
  let hits = 0;
  for (let b = 0; b < B; b++) {
    y[0] = gauss() * sInit;
    for (let t = 1; t < n; t++) y[t] = r * y[t - 1] + gauss();
    if (maxSplitShare(y, minSeg) >= obs) hits++;
  }
  return (1 + hits) / (B + 1);
}

/** weekly means (Monday-anchored) of a getter over rows, keeping weeks with >= minDays values */
function weekly(rows, get, minDays = 4) {
  const m = new Map();
  for (const h of rows) {
    const v = get(h);
    if (!isNum(v)) continue;
    const wk = addDays(h.d, -((dow(h.d) + 6) % 7));
    if (!m.has(wk)) m.set(wk, []);
    m.get(wk).push(v);
  }
  return [...m.entries()].filter(([, v]) => v.length >= minDays).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, v]) => ({ d, t: tOf(d), v: mean(v), n: v.length }));
}

function monthlyMeans(rows, get, minDays = 10) {
  const m = new Map();
  for (const h of rows) {
    const v = get(h);
    if (!isNum(v)) continue;
    const k = h.d.slice(0, 7);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(v);
  }
  return [...m.entries()].filter(([, v]) => v.length >= minDays).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([ym, v]) => ({ ym, t: tOf(ym + "-15"), v: mean(v), n: v.length }));
}

// ---------------------------------------------------------------- metric catalogue

const minutesAsleep = (h) => h.asleep;
/** metrics used for mining / the matrix. family = trivially-related group (not surfaced as surprises) */
const dz = (v) => signed(v, 2, " SD");
const dmin = (v) => signed(v, 0, " min");
export const METRICS = [
  { key: "steps", when: "day", label: "Steps", noun: "steps", up: "more", down: "fewer", short: "Steps", get: (h) => h.steps, fam: "act", fmt: fmtInt, dfmt: (v) => signed(v, 0, " steps") },
  { key: "load", when: "day", label: "Strain / load", noun: "strain", up: "higher", down: "lower", short: "Load", get: (h) => h.load, fam: "act", fmt: fmt1, dfmt: (v) => signed(v, 1) },
  { key: "flights", when: "day", label: "Flights climbed", noun: "flights climbed", up: "more", down: "fewer", short: "Flights", get: (h) => h.flights, fam: "act", fmt: fmtInt, dfmt: (v) => signed(v, 1, " flights") },
  { key: "walkSpeed", when: "day", label: "Walking speed", noun: "walking speed", up: "faster", down: "slower", short: "Walk spd", get: (h) => h.walkSpeed, fam: "gait", fmt: (v) => `${fmt1(v)} km/h`, dfmt: (v) => signed(v, 2, " km/h") },
  { key: "headphoneDb", when: "day", label: "Headphone volume", noun: "headphone volume", up: "louder", down: "quieter", short: "Headph dB", get: (h) => h.headphoneDb, fam: "audio", fmt: (v) => `${fmt1(v)} dB`, dfmt: (v) => signed(v, 1, " dB") },
  { key: "bedtime", when: "night", label: "Bedtime", noun: "bedtime", up: "later", down: "earlier", short: "Bedtime", get: (h) => afterNoon(h.on), fam: "timing", fmt: clock, dfmt: dmin },
  { key: "wake", when: "night", label: "Wake time", noun: "wake time", up: "later", down: "earlier", short: "Wake", get: (h) => afterNoon(h.off), fam: "timing", fmt: clock, dfmt: dmin },
  { key: "asleep", when: "night", label: "Sleep duration", noun: "sleep", up: "more", down: "less", short: "Sleep", get: minutesAsleep, fam: "sleep", fmt: hm, dfmt: dmin },
  { key: "deep", when: "night", label: "Deep sleep", noun: "deep sleep", up: "more", down: "less", short: "Deep", get: (h) => h.deep, fam: "sleep", fmt: hm, dfmt: dmin },
  { key: "rem", when: "night", label: "REM sleep", noun: "REM sleep", up: "more", down: "less", short: "REM", get: (h) => h.rem, fam: "sleep", fmt: hm, dfmt: dmin },
  { key: "hrvZ", when: "night", label: "HRV (vs baseline)", noun: "HRV", up: "higher", down: "lower", short: "HRV z", get: (h) => h.hrvZ, fam: "ans", fmt: (v) => `${signed(v, 1)} SD`, dfmt: dz },
  { key: "rhrZ", when: "night", label: "Resting HR (vs baseline)", noun: "resting HR", up: "higher", down: "lower", short: "RHR z", get: (h) => h.rhrZ, fam: "ans", fmt: (v) => `${signed(v, 1)} SD`, dfmt: dz },
  { key: "respZ", when: "night", label: "Breathing rate (vs baseline)", noun: "breathing rate", up: "faster", down: "slower", short: "Resp z", get: (h) => h.respZ, fam: "ans", fmt: (v) => `${signed(v, 1)} SD`, dfmt: dz },
  { key: "readiness", when: "night", label: "Readiness", noun: "readiness", up: "higher", down: "lower", short: "Ready", get: (h) => h.readiness, fam: "ans", fmt: fmtInt, dfmt: (v) => signed(v, 0, " pts") },
];
// Timing: a row stamped d holds the DAY d's activity (when: "day") but the NIGHT before d and the
// morning of d (when: "night": bedtime, sleep, HRV, RHR...). Everything is re-keyed to an
// "episode day" e = a day plus the night that follows it, so night metrics stamped d belong to
// episode d-1. Lag 0 = today and tonight / the next morning; lag 1 = one episode later.
const episodeDay = (m, d) => (m.when === "night" ? addDays(d, -1) : d);
// pairs inside these families (lag 0) are "obvious" and never surfaced as discoveries
const SAME = (a, b) => a.fam === b.fam || (a.fam === "act" && b.fam === "gait") || (a.key === "bedtime" && (b.key === "asleep" || b.fam === "sleep")) || (b.key === "bedtime" && (a.key === "asleep" || a.fam === "sleep")) || (a.key === "wake" && b.fam === "sleep") || (b.key === "wake" && a.fam === "sleep");

function prep(H, days) {
  const raw = new Map((days || []).map((x) => [x.d, x]));
  const rows = H.filter((h) => h && typeof h.d === "string").slice().sort((a, b) => (a.d < b.d ? -1 : 1));
  for (const h of rows) {
    const x = raw.get(h.d);
    if (x && h.headphoneDb == null && isNum(x.headphoneDb)) h.headphoneDb = x.headphoneDb;
  }
  const byD = new Map(rows.map((h) => [h.d, h]));
  return { rows, byD, next: (h) => byD.get(addDays(h.d, 1)) };
}

// ---------------------------------------------------------------- correlation matrix

/**
 * Pairwise Pearson r between daily metrics, aligned by episode day (see episodeDay): lag 0 =
 * today's activity with tonight's sleep and the next morning's HRV/RHR; lag 1 = row metric in
 * one episode vs column metric in the next. Returns {labels, keys, matrix, n, p, series}.
 * Needs >= minN overlapping days per cell.
 */
export function correlationMatrix(H, { lag = 0, days, metrics = METRICS, minN = 20 } = {}) {
  const { rows, byD } = prep(H || [], days);
  const ms = metrics.filter((m) => rows.filter((h) => isNum(m.get(h))).length >= minN);
  const series = ms.map((m) => new Map(rows.map((h) => [episodeDay(m, h.d), m.get(h)]).filter(([, v]) => isNum(v))));
  const rho = series.map(acf1);
  const k = ms.length;
  const matrix = Array.from({ length: k }, () => Array(k).fill(null));
  const n = Array.from({ length: k }, () => Array(k).fill(0));
  const p = Array.from({ length: k }, () => Array(k).fill(null));
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
    if (lag === 0 && i === j) { matrix[i][j] = 1; n[i][j] = series[i].size; continue; }
    const xs = [], ys = [];
    for (const [d, v] of series[i]) {
      const w = series[j].get(lag ? addDays(d, lag) : d);
      if (isNum(w)) { xs.push(v); ys.push(w); }
    }
    if (xs.length < minN) continue;
    const r = pearson(xs, ys);
    if (!isNum(r)) continue;
    const nEff = Math.max(4, (xs.length * (1 - rho[i] * rho[j])) / (1 + rho[i] * rho[j]));
    matrix[i][j] = r;
    n[i][j] = xs.length;
    p[i][j] = pR(r, nEff);
  }
  void byD;
  return { labels: ms.map((m) => m.short), keys: ms.map((m) => m.key), metrics: ms, matrix, n, p, rho, series };
}

// ---------------------------------------------------------------- discoveries

/**
 * Mine the history. Returns ranked cards:
 * [{id, kind, title, text, score, metric, evidence:{n, effect, p?, q?}, chart:{type, data}}]
 * `days` (raw stored day objects) is optional and only adds headphone volume.
 */
export function discoveries(H, days) {
  const none = () => Object.assign([], { meta: { tests: 0, survived: 0, days: 0 } });
  if (!Array.isArray(H) || !H.length) return none();
  const { rows, byD, next } = prep(H, days);
  if (!rows.length) return none();
  const lastT = tOf(rows.at(-1).d);
  const recency = (d) => (d ? Math.exp(-Math.max(0, lastT - tOf(d)) / (240 * DAY)) : 0.5);
  const tests = []; // every hypothesis test, for one global BH pass
  const cands = []; // {card, test?}
  const add = (card, test) => {
    if (test) { test.card = card; tests.push(test); }
    cands.push({ card, test });
  };
  const safe = (fn) => { try { fn(); } catch (e) { if (typeof console !== "undefined") console.warn("discover:", e && e.message); } };
  const hrvSdMean = mean(rows.map((h) => h.hrvSd).filter(isNum)) || 0.2;
  const zToPct = (z) => Math.exp(z * hrvSdMean) - 1;
  const eras = ["whoop", "fitbit"].map((dev) => ({ dev, name: dev === "whoop" ? "WHOOP" : "Fitbit", rows: rows.filter((h) => h.device === dev) })).filter((e) => e.rows.length);
  const switchZones = () => {
    const f = rows.find((h) => h.device === "fitbit");
    return f ? [{ from: f.t ?? tOf(f.d), to: lastT, label: "Fitbit" }] : [];
  };

  // ---------- 1. changepoints (life changes) ----------
  const cpSeries = [
    { key: "steps", label: "daily steps", rows: rows, get: (h) => h.steps, minSeg: 12, color: "var(--good)", fmt: fmtInt, rel: true, scope: "" },
    { key: "walkSpeed", label: "walking speed", rows: rows, get: (h) => h.walkSpeed, minSeg: 12, color: "var(--accent)", fmt: (v) => `${fmt1(v)} km/h`, rel: true, scope: "" },
    { key: "bedtime", label: "bedtime", rows: rows, get: (h) => afterNoon(h.on), minSeg: 6, color: "var(--sleep)", fmt: clock, rel: false, scope: "", minutes: true },
    ...eras.flatMap((e) => [
      { key: "hrv", label: "HRV", rows: e.rows, get: (h) => (isNum(h.hrv) ? Math.log(h.hrv) : null), back: Math.exp, minSeg: 6, color: "var(--hrv)", fmt: (v) => `${Math.round(v)} ms`, rel: true, scope: e.name },
      { key: "rhr", label: "resting HR", rows: e.rows, get: (h) => h.rhr, minSeg: 6, color: "var(--rhr)", fmt: (v) => `${fmt1(v)} bpm`, rel: false, scope: e.name, unit: " bpm" },
      { key: "asleep", label: "sleep duration", rows: e.rows, get: (h) => h.asleep, minSeg: 6, color: "var(--sleep)", fmt: hm, rel: false, scope: e.name, minutes: true },
    ]),
  ];
  for (const s of cpSeries) safe(() => {
    const wk = weekly(s.rows, s.get, s.key === "bedtime" || s.key === "hrv" || s.key === "rhr" || s.key === "asleep" ? 3 : 4);
    if (wk.length < 2 * s.minSeg) return;
    const x = wk.map((w) => w.v);
    const cps = binseg(x, { minSeg: s.minSeg, maxCp: 3 });
    const bounds = [0, ...cps, x.length];
    const segMeans = [];
    for (let i = 0; i + 1 < bounds.length; i++) segMeans.push(mean(x.slice(bounds[i], bounds[i + 1])));
    const back = s.back || ((v) => v);
    // autocorrelation of the residuals within segments (what is left after the shifts)
    const { rho } = residAR1(x, cps);
    cps.forEach((k, ci) => {
      const a = x.slice(bounds[ci], k), b = x.slice(k, bounds[ci + 2]);
      // effect size only: the split was chosen to maximise this gap, so a t-test on it is biased
      const w = welch(b, a, deffOf(rho));
      if (!w) return;
      // p from AR(1) surrogates of the local window, with the same search over split points
      const pCal = cpPValue(x.slice(bounds[ci], bounds[ci + 2]), { minSeg: s.minSeg, rho, B: 499, seed: 1000 + k * 7 + ci });
      const before = back(mean(a)), after = back(mean(b));
      const when = wk[k].d;
      const delta = after - before;
      const rel = before ? delta / before : 0;
      const effTxt = s.rel ? `${pct(rel)} (${s.fmt(before)} → ${s.fmt(after)})` : s.minutes ? `${signed(delta, 0, " min")} (${s.fmt(before)} → ${s.fmt(after)})` : `${signed(delta, 1, s.unit || "")} (${s.fmt(before)} → ${s.fmt(after)})`;
      const dir = s.key === "bedtime" ? (delta > 0 ? "got later" : "got earlier") : delta > 0 ? "jumped up" : "dropped";
      const lineBack = (v) => (s.key === "hrv" ? Math.exp(v) : v);
      const segLine = [];
      for (let i = 0; i + 1 < bounds.length; i++) {
        segLine.push([wk[bounds[i]].t, lineBack(segMeans[i])], [wk[bounds[i + 1] - 1].t, lineBack(segMeans[i])]);
      }
      add({
        id: `cp-${s.key}-${s.scope || "all"}-${when}`,
        kind: "changepoint",
        metric: s.key,
        date: when,
        title: `Your ${s.label} ${dir} around ${monthName(when.slice(0, 7))}`,
        text: `${s.scope ? s.scope + " era: a" : "A"} lasting shift, not a blip: ${effTxt}, comparing ${a.length} weeks before with ${b.length} weeks after${s.key === "steps" ? ". Something in your routine changed then (move, job, season of life?)" : ""}.`,
        evidence: { n: a.length + b.length, effect: effTxt, d: w.d, rho: Math.round(rho * 100) / 100 },
        effectSize: Math.abs(w.d),
        chart: {
          type: "line",
          data: {
            series: [
              { name: "Weekly avg", color: s.color, points: wk.map((r) => [r.t, lineBack(r.v)]), width: 1.4, connect: true },
              { name: "Regime", color: "var(--text)", points: segLine, width: 1.4, dash: "4 3", connect: true },
            ],
            fmt: s.key === "bedtime" ? clock : s.key === "asleep" ? (v) => hm(v) : s.key === "steps" ? (v) => `${Math.round(v / 100) / 10}k` : (v) => fmt1(v),
            zones: [{ from: wk[k].t, to: wk[Math.min(wk.length - 1, bounds[ci + 2] - 1)].t, color: "rgba(122,162,255,0.07)" }],
          },
        },
      }, { p: pCal });
    });
  });

  // ---------- 2. season (STL-lite) ----------
  safe(() => {
    for (const s of [
      { key: "steps", label: "steps", get: (h) => h.steps, fmt: fmtInt },
      { key: "walkSpeed", label: "walking speed", get: (h) => h.walkSpeed, fmt: (v) => `${fmt1(v)} km/h` },
    ]) {
      const mm = monthlyMeans(rows, s.get, 15);
      const years = new Map();
      for (const m of mm) { const y = m.ym.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y).push(m.v); }
      // deseason by each year's mean (only years with >= 6 months)
      const resid = mm.filter((m) => years.get(m.ym.slice(0, 4)).length >= 6).map((m) => ({ mo: +m.ym.slice(5, 7) - 1, r: m.v / mean(years.get(m.ym.slice(0, 4))) - 1 }));
      const nYears = [...years.values()].filter((v) => v.length >= 6).length;
      if (nYears < 2 || resid.length < 24) continue;
      const groups = MON.map((_, i) => resid.filter((x) => x.mo === i).map((x) => x.r));
      const a = anova(groups.filter((g) => g.length >= 2));
      if (!a) continue;
      const avg = groups.map((g) => (g.length ? mean(g) : null));
      let hi = 0, lo = 0;
      avg.forEach((v, i) => { if (isNum(v) && v > avg[hi]) hi = i; if (isNum(v) && v < avg[lo]) lo = i; });
      add({
        id: `season-${s.key}`,
        kind: "season",
        metric: s.key,
        title: `Your ${s.label} ${s.key === "steps" ? "have" : "has"} a season: peak in ${MON[hi]}, low in ${MON[lo]}`,
        text: `After removing each year's overall level, ${MON[hi]} runs ${pct(avg[hi])} and ${MON[lo]} ${pct(avg[lo])} vs your yearly average. Month explains ${Math.round(a.eta2 * 100)}% of the month-to-month variation (${resid.length} months over ${nYears} years).`,
        evidence: { n: resid.length, effect: `${pct(avg[hi])} / ${pct(avg[lo])}`, eta2: a.eta2 },
        effectSize: (avg[hi] - avg[lo]) / Math.max(0.05, sd(resid.map((x) => x.r))) / 2,
        chart: { type: "bars", data: { items: avg.map((v, i) => ({ label: MON[i][0] + MON[i][1], value: isNum(v) ? v : 0, hl: i === hi || i === lo })), signed: true, fmt: (v) => pct(v) } },
      }, { p: a.p });
    }
  });

  // ---------- 3. weekday effects ----------
  safe(() => {
    const wkMetrics = [
      { key: "steps", label: "steps", get: (h) => h.steps, fmt: fmtInt, rel: true },
      { key: "asleep", label: "sleep", get: (h) => h.asleep, fmt: hm, mins: true },
      { key: "bedtime", label: "bedtime", get: (h) => afterNoon(h.on), fmt: clock, mins: true, nightBefore: true },
      { key: "hrvZ", label: "HRV", get: (h) => h.hrvZ, fmt: (v) => `${signed(v, 2)} SD`, z: true },
      { key: "rhrZ", label: "resting HR", get: (h) => h.rhrZ, fmt: (v) => `${signed(v, 2)} SD`, z: true },
      { key: "load", label: "strain", get: (h) => h.load, fmt: fmt1 },
    ];
    for (const m of wkMetrics) {
      const map = new Map(rows.map((h) => [h.d, m.get(h)]).filter(([, v]) => isNum(v)));
      if (map.size < 42) continue;
      const groups = DOW.map(() => []);
      // sleep metrics belong to the night BEFORE the morning they're stamped on
      for (const [d, v] of map) groups[(dow(d) + (m.nightBefore || m.key === "asleep" || m.z ? 6 : 0)) % 7].push(v);
      const a = anova(groups, deffOf(acf1(map) * 0.5));
      if (!a) continue;
      const avg = groups.map((g) => (g.length ? mean(g) : NaN));
      let hi = 0, lo = 0;
      avg.forEach((v, i) => { if (v > avg[hi]) hi = i; if (v < avg[lo]) lo = i; });
      const all = mean([...map.values()]);
      const night = m.nightBefore || m.key === "asleep" || m.z;
      const nm = (i) => (night ? `${DOWL[i]} nights` : `${DOWL[i]}s`);
      let effect, text;
      if (m.rel) {
        effect = `${pct(avg[hi] / all - 1)} vs ${pct(avg[lo] / all - 1)}`;
        text = `${nm(hi)} are your most active days (${m.fmt(avg[hi])} avg) and ${nm(lo)} the least (${m.fmt(avg[lo])}), a ${pct(avg[hi] / avg[lo] - 1)} gap.`;
      } else if (m.key === "bedtime") {
        effect = `${mins(avg[hi] - avg[lo])} spread`;
        text = `Latest bedtime: ${nm(hi)} (${clock(avg[hi])}); earliest: ${nm(lo)} (${clock(avg[lo])}). That ${mins(avg[hi] - avg[lo])} swing is what your body feels as jet lag.`;
      } else if (m.mins) {
        effect = `${mins(avg[hi] - avg[lo])} gap`;
        text = `You sleep longest on ${nm(hi)} (${hm(avg[hi])}) and shortest on ${nm(lo)} (${hm(avg[lo])}), ${mins(avg[hi] - avg[lo])} apart.`;
      } else if (m.z) {
        effect = m.key === "hrvZ" ? `${pct(zToPct(avg[hi] - avg[lo]))} HRV` : `${signed(avg[hi] - avg[lo], 1)} SD`;
        text = m.key === "hrvZ"
          ? `Your HRV is best after ${nm(hi)} and worst after ${nm(lo)}: about ${pct(zToPct(avg[hi] - avg[lo]))} apart, measured against your own per-device baseline.`
          : `Your resting HR runs highest after ${nm(hi)} and lowest after ${nm(lo)} (${signed(avg[hi] - avg[lo], 1)} SD vs your baseline).`;
      } else {
        effect = `${fmt1(avg[hi])} vs ${fmt1(avg[lo])}`;
        text = `Hardest day of the week: ${nm(hi)} (avg strain ${fmt1(avg[hi])}); easiest: ${nm(lo)} (${fmt1(avg[lo])}).`;
      }
      add({
        id: `dow-${m.key}`,
        kind: "regime",
        metric: m.key,
        title: m.key === "steps" ? `${DOWL[hi]} is your big step day` : m.key === "bedtime" ? `${DOWL[hi]} nights push your bedtime latest` : m.key === "hrvZ" ? `Your HRV has a weekly rhythm` : `Weekly rhythm in your ${m.label}`,
        text: `${text} Weekday explains ${Math.round(a.eta2 * 100)}% of the variation (n=${map.size} days).`,
        evidence: { n: map.size, effect, eta2: a.eta2 },
        effectSize: Math.sqrt(a.eta2 / Math.max(1e-6, 1 - a.eta2)) * 2.5,
        chart: { type: "bars", data: { items: [1, 2, 3, 4, 5, 6, 0].map((i) => ({ label: DOW[i].slice(0, 2), value: isNum(avg[i]) ? (m.rel ? avg[i] / all - 1 : avg[i] - all) : 0, hl: i === hi || i === lo })), signed: true, fmt: m.rel ? pct : m.mins ? (v) => signed(v, 0, "m") : (v) => signed(v, 2) } },
      }, { p: a.p });
    }
  });

  // ---------- 4. trends (drift) ----------
  const trend = (pts) => {
    // OLS slope per day with autocorrelation-adjusted n
    const xs = pts.map((p) => p[0] / DAY), ys = pts.map((p) => p[1]);
    const r = pearson(xs, ys);
    if (!isNum(r)) return null;
    const slope = r * (sd(ys) / sd(xs));
    const res = ys.map((y, i) => y - (mean(ys) + slope * (xs[i] - mean(xs))));
    const rr = pearson(res.slice(0, -1), res.slice(1));
    const rho = isNum(rr) ? clamp(rr, 0, 0.95) : 0;
    const nEff = Math.max(4, (pts.length * (1 - rho)) / (1 + rho));
    return { slope, r, p: pR(r, nEff), n: pts.length };
  };
  safe(() => {
    // walking speed since 2020 (weekly)
    const wk = weekly(rows, (h) => h.walkSpeed, 4);
    if (wk.length >= 26) {
      const tr = trend(wk.map((w) => [w.t, w.v]));
      if (tr) {
        const perYear = tr.slope * 365.25;
        const years = (wk.at(-1).t - wk[0].t) / (365.25 * DAY);
        add({
          id: "trend-walkSpeed",
          kind: "regime",
          metric: "walkSpeed",
          title: `Your walking speed is ${perYear >= 0 ? "creeping up" : "slowly falling"}: ${signed(perYear, 2, " km/h")} per year`,
          text: `Over ${fmt1(years)} years of iPhone gait data (${wk.length} weeks), your typical walking pace moved from ${fmt1(median(wk.slice(0, 26).map((w) => w.v)))} km/h (first 6 months) to ${fmt1(median(wk.slice(-26).map((w) => w.v)))} km/h (last 6 months). Walking speed is one of the strongest everyday predictors of long-term health.`,
          evidence: { n: wk.length, effect: `${signed(perYear, 2)} km/h/yr` },
          effectSize: Math.min(1, Math.abs(perYear * years) / Math.max(0.05, sd(wk.map((w) => w.v))) / 2),
          date: wk.at(-1).d,
          chart: { type: "line", data: { series: [{ name: "Walking speed", color: "var(--accent)", points: wk.map((w) => [w.t, w.v]), width: 1.4, connect: true }, { name: "Trend", color: "var(--text)", dash: "4 3", width: 1.2, connect: true, points: [[wk[0].t, mean(wk.map((w) => w.v)) + tr.slope * ((wk[0].t - mean(wk.map((w) => w.t))) / DAY)], [wk.at(-1).t, mean(wk.map((w) => w.v)) + tr.slope * ((wk.at(-1).t - mean(wk.map((w) => w.t))) / DAY)]] }], fmt: (v) => fmt1(v) } },
        }, { p: tr.p });
      }
    }
    // sleep timing drift over the last 120 nights
    const nights = rows.filter((h) => isNum(afterNoon(h.on))).slice(-120);
    if (nights.length >= 40) {
      const pts = nights.map((h) => [tOf(h.d), afterNoon(h.on)]);
      const tr = trend(pts);
      if (tr) {
        const per30 = tr.slope * 30;
        const r7 = [];
        for (let i = 0; i < nights.length; i++) {
          const v = nights.slice(Math.max(0, i - 6), i + 1).map((h) => afterNoon(h.on));
          r7.push([tOf(nights[i].d), mean(v)]);
        }
        add({
          id: "trend-bedtime",
          kind: "regime",
          metric: "bedtime",
          date: nights.at(-1).d,
          title: `Your bedtime is drifting ${per30 > 0 ? "later" : "earlier"}: ${mins(per30)} per month`,
          text: `Across your last ${nights.length} nights, lights-out moved from about ${clock(mean(pts.slice(0, 14).map((p) => p[1])))} to ${clock(mean(pts.slice(-14).map((p) => p[1])))}.${per30 > 0 ? " Later-than-usual bedtimes are your strongest known HRV drag." : ""}`,
          evidence: { n: nights.length, effect: `${signed(per30, 0, " min")}/month` },
          effectSize: Math.abs(per30 * nights.length / 30) / Math.max(15, sd(pts.map((p) => p[1]))),
          chart: { type: "line", data: { series: [{ name: "Bedtime", color: "var(--sleep)", points: pts, dots: true }, { name: "7-night avg", color: "var(--sleep)", points: r7, width: 2 }], fmt: clock } },
        }, { p: tr.p });
      }
    }
    // social jet lag trend: weekly (Fri/Sat-night midpoint - Sun..Thu midpoint)
    const mid = (h) => {
      const a = afterNoon(h.on), b = afterNoon(h.off);
      return isNum(a) && isNum(b) ? (a + (b >= a ? b : b + 1440)) / 2 : null;
    };
    const blocks = new Map();
    for (const h of rows) {
      const m = mid(h);
      if (!isNum(m)) continue;
      const wkd = addDays(h.d, -((dow(h.d) + 6) % 7));
      if (!blocks.has(wkd)) blocks.set(wkd, { we: [], wd: [] });
      const wd = dow(h.d); // morning day: Sat/Sun mornings follow Fri/Sat nights
      (wd === 0 || wd === 6 ? blocks.get(wkd).we : blocks.get(wkd).wd).push(m);
    }
    const sj = [...blocks.entries()].filter(([, b]) => b.we.length && b.wd.length >= 2).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, b]) => [tOf(d), mean(b.we) - mean(b.wd)]);
    if (sj.length >= 12) {
      const tr = trend(sj);
      const now = mean(sj.slice(-6).map((p) => p[1])), all = mean(sj.map((p) => p[1]));
      if (tr) add({
        id: "trend-sjl",
        kind: "regime",
        metric: "socialJetLag",
        title: `Weekends shift your sleep ${mins(all)} ${all >= 0 ? "later" : "earlier"}`,
        text: `Your weekend sleep midpoint sits ${mins(all)} ${all >= 0 ? "after" : "before"} your weekday one on average (${sj.length} weeks), and ${mins(now)} over the last 6 weeks. Under 60 min is considered low${Math.abs(tr.slope * 30) < 3 ? "; the gap is stable" : `; it is ${tr.slope > 0 ? "growing" : "shrinking"} by ${mins(tr.slope * 30)} per month`}.`,
        evidence: { n: sj.length, effect: `${mins(all)} avg` },
        effectSize: Math.abs(all) / 60,
        chart: { type: "line", data: { series: [{ name: "Weekend − weekday midpoint", color: "var(--ok)", points: sj, width: 1.8, connect: true }], fmt: (v) => `${Math.round(v)}m` } },
      }, { p: pT(mean(sj.map((p) => p[1])) / (sd(sj.map((p) => p[1])) / Math.sqrt(sj.length)), sj.length - 1) });
    }
  });

  // ---------- 5. behaviours -> next morning (habits), workout types ----------
  safe(() => {
    const outcomes = [
      { key: "hrvZ", label: "HRV", get: (n) => n.hrvZ, eff: (diff) => `${pct(zToPct(diff))} HRV`, std: (diff) => diff },
      { key: "rhrZ", label: "resting HR", get: (n) => n.rhrZ, eff: (diff) => `${signed(diff, 2)} SD resting HR`, std: (diff) => -diff },
      { key: "asleep", label: "sleep", get: (n) => n.asleep, eff: (diff) => `${signed(diff, 0, " min")} sleep`, std: (diff) => diff / 60 },
      { key: "deep", label: "deep sleep", get: (n) => n.deep, eff: (diff) => `${signed(diff, 0, " min")} deep sleep`, std: (diff) => diff / 20 },
    ];
    const types = [
      { id: "squash", label: "Squash", re: /squash|racquetball|tennis/ },
      { id: "strength", label: "Strength training", re: /strength|rowing/ },
      { id: "walking", label: "Walking / hiking", re: /walking|hiking/ },
      { id: "running", label: "Running", re: /running/ },
      { id: "martial", label: "Martial arts", re: /martial|wrestling/ },
    ];
    const behaviours = types.map((ty) => ({ id: "wk-" + ty.id, label: `${ty.label} days`, kind: "habit", x: (h) => (h.wk > 0 && ty.re.test(h.wkTypes || "") ? 1 : h.wk > 0 ? null : 0), ref: "rest days", yes: ty.label.toLowerCase() }));
    behaviours.push({ id: "steps10k", src: "steps", label: "10k+ step days", kind: "habit", x: (h) => (isNum(h.steps) ? (h.steps >= 10000 ? 1 : 0) : null), ref: "days under 10k", yes: "10k+ steps" });
    behaviours.push({ id: "hardday", src: "load", label: "Hard days", kind: "habit", x: (h) => (isNum(h.load) ? (h.load >= 14 ? 1 : 0) : null), ref: "lighter days", yes: "strain 14+" });
    behaviours.push({ id: "loudaudio", src: "headphoneDb", label: "Loud headphone days", kind: "habit", x: (h) => (isNum(h.headphoneDb) ? (h.headphoneDb >= 75 ? 1 : 0) : null), ref: "quieter days", yes: "headphones at 75 dB+" });
    // journal questions (asked the evening, answered for that day)
    const qs = new Map();
    for (const h of rows) if (h.journal) for (const q of Object.keys(h.journal)) qs.set(q, (qs.get(q) || 0) + 1);
    for (const [q, cnt] of qs) if (cnt >= 12) behaviours.push({ id: "j-" + q.replace(/\W+/g, "").slice(0, 24), label: q.replace(/\?$/, ""), kind: "habit", journal: true, x: (h) => (h.journal && q in h.journal ? (h.journal[q] ? 1 : 0) : null), ref: "no", yes: "yes" });
    // late bedtime vs YOUR rolling median (the known #1 HRV driver)
    const lateMap = new Map();
    const bt = rows.map((h) => [h, afterNoon(h.on)]);
    for (let i = 0; i < bt.length; i++) {
      const [h, b] = bt[i];
      if (!isNum(b)) continue;
      const prev = bt.slice(Math.max(0, i - 30), i).map((x) => x[1]).filter(isNum);
      if (prev.length >= 10) lateMap.set(h.d, b - median(prev) >= 45 ? 1 : 0);
    }

    for (const b of behaviours) for (const o of outcomes) {
      if (b.journal && (o.key === "deep")) continue;
      const yes = [], no = [];
      for (const h of rows) {
        const x = b.x(h);
        if (x == null) continue;
        const n = next(h);
        if (!n) continue;
        const y = o.get(n);
        if (!isNum(y)) continue;
        (x ? yes : no).push(y);
      }
      if (yes.length < 6 || no.length < 6) continue;
      const w = welch(yes, no, 1.2);
      if (!w) continue;
      const std = o.std(w.diff);
      add({
        id: `habit-${b.id}-${o.key}`,
        kind: "habit",
        metric: o.key,
        src: b.src || null,
        title: `${b.journal ? `"${b.label}?" yes` : b.label} → ${std >= 0 ? "better" : "worse"} ${o.label} next ${o.key === "hrvZ" || o.key === "rhrZ" ? "morning" : "night"}`,
        text: b.journal
          ? `Days you answered yes to "${b.label}?" (n=${yes.length}) vs no (n=${no.length}): ${o.eff(w.diff)} the next ${o.key === "hrvZ" || o.key === "rhrZ" ? "morning, vs your own baseline" : "night"}. From your WHOOP journal.`
          : `After ${b.yes} (n=${yes.length}) vs ${b.ref} (n=${no.length}): ${o.eff(w.diff)}${o.key === "hrvZ" || o.key === "rhrZ" ? ", relative to your own baseline" : ""}.`,
        evidence: { n: yes.length + no.length, nYes: yes.length, nNo: no.length, effect: o.eff(w.diff), d: w.d },
        effectSize: Math.abs(w.d),
        chart: { type: "bars", data: { items: [{ label: b.ref.length > 10 ? "Other" : b.ref, value: w.mb }, { label: "After", value: w.ma, hl: true }], fmt: o.key === "hrvZ" || o.key === "rhrZ" ? (v) => signed(v, 2) : (v) => hm(v), signed: o.key === "hrvZ" || o.key === "rhrZ", polarity: o.key === "rhrZ" ? -1 : 1 } },
      }, { p: w.p });
    }
    // late bedtime (same night) -> HRV / RHR that morning
    for (const o of outcomes.slice(0, 2)) {
      const yes = [], no = [];
      for (const h of rows) {
        const x = lateMap.get(h.d);
        if (x == null || !isNum(o.get(h))) continue;
        (x ? yes : no).push(o.get(h));
      }
      if (yes.length < 6 || no.length < 6) continue;
      const w = welch(yes, no, 1.2);
      if (!w) continue;
      const bx = [], by = [];
      for (const h of rows) { const b0 = afterNoon(h.on); if (isNum(b0) && isNum(o.get(h))) { bx.push(b0); by.push(o.get(h)); } }
      const rB = pearson(bx, by);
      add({
        id: `habit-late-${o.key}`,
        kind: "habit",
        metric: o.key,
        src: "bedtime",
        title: o.key === "hrvZ" ? `Going to bed 45+ min later than usual: ${pct(zToPct(w.diff))} HRV next morning` : `Late nights push your resting HR ${signed(w.diff, 1)} SD above normal`,
        text: `On ${yes.length} nights you went to bed at least 45 min after your recent typical bedtime. The next morning: ${o.eff(w.diff)} vs the other ${no.length} nights${isNum(rB) ? ` (bedtime vs ${o.label} across all nights: r=${rB.toFixed(2)})` : ""}.`,
        evidence: { n: yes.length + no.length, effect: o.eff(w.diff), d: w.d },
        effectSize: Math.abs(w.d),
        chart: { type: "bars", data: { items: [{ label: "Usual", value: w.mb }, { label: "Late", value: w.ma, hl: true }], fmt: (v) => signed(v, 2), signed: true, polarity: o.key === "rhrZ" ? -1 : 1 } },
      }, { p: w.p });
    }
  });

  // ---------- 6. surprising correlations (lag 0 and 1) ----------
  // Every eligible cell enters the BH pool whatever its |r|; tiny effects (|r| < 0.15) are only
  // hidden afterwards, so the false-discovery rate covers all the tests actually run.
  const whenOf = (a, b, lag) => {
    if (!lag) return b.when === "day" ? "the same day" : b.fam === "ans" ? "the next morning" : "that night";
    if (b.when === "day") return a.fam === "ans" ? "later that day" : "the next day"; // a morning reading, then that day
    if (b.fam === "ans") return a.when === "night" ? "one night later" : "the morning after next";
    return a.when === "night" ? "the next night" : "tomorrow night";
  };
  safe(() => {
    for (const lag of [0, 1]) {
      const cm = correlationMatrix(rows, { lag, minN: 30 });
      const k = cm.keys.length;
      for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
        if (i === j) continue;
        if (lag === 0 && j < i) continue; // symmetric
        const a0 = cm.metrics[i], b0 = cm.metrics[j];
        if (lag === 0 && SAME(a0, b0)) continue;
        if (lag === 1 && a0.fam === b0.fam) continue; // autocorrelation-ish
        if (a0.key === "readiness" || b0.key === "readiness") continue; // derived from HRV/RHR/sleep
        const r = cm.matrix[i][j];
        if (!isNum(r) || !isNum(cm.p[i][j])) continue;
        if (Math.abs(r) < 0.15) { tests.push({ p: cm.p[i][j] }); continue; } // counted in the pool, never shown
        // at lag 0 tell it in time order: the day first, then the night after it
        const swap = lag === 0 && a0.when === "night" && b0.when === "day";
        const a = swap ? b0 : a0, b = swap ? a0 : b0;
        const sa = cm.series[swap ? j : i], sb = cm.series[swap ? i : j];
        const n = cm.n[i][j];
        const pts = [];
        for (const [e, x] of sa) {
          const y = sb.get(lag ? addDays(e, lag) : e);
          if (isNum(x) && isNum(y)) pts.push([x, y]);
        }
        const strength = Math.abs(r) >= 0.5 ? "strong" : Math.abs(r) >= 0.3 ? "moderate" : "weak";
        // practical effect: change in y per 1 SD of x
        const sx = sd(pts.map((p) => p[0])), sy = sd(pts.map((p) => p[1]));
        const perSd = r * sy;
        const when = whenOf(a, b, lag);
        const subj = `${cap(a.up)} ${a.noun}${a.when === "day" ? " today" : a.fam === "ans" ? " in the morning" : ""}`;
        const swing = a.key === "bedtime" || a.key === "wake" || a.fam === "sleep" ? mins(sx) : a.dfmt(sx).replace(/^[+]/, "");
        add({
          id: `corr-${lag}-${a.key}-${b.key}`,
          kind: "correlation",
          metric: b.key,
          src: a.key,
          lag,
          title: `${subj} → ${r > 0 ? b.up : b.down} ${b.noun} ${when}`,
          text: `A ${strength} link (r=${r.toFixed(2)}, n=${n} days): a typical swing up in ${a.noun} (${swing}) comes with ${b.dfmt(Math.abs(perSd)).replace(/^[+]/, "")} ${r > 0 ? b.up : b.down} ${b.noun} ${when}${b.key.endsWith("Z") ? " (vs your baseline)" : ""}. Correlation, not proof of cause.`,
          evidence: { n, effect: `r=${r.toFixed(2)}`, r },
          effectSize: Math.abs(r) * 2.2,
          chart: { type: "scatter", data: { points: pts, xLabel: a.short, yLabel: `${b.short}, ${when}`, fmtX: a.fmt, fmtY: b.fmt } },
        }, { p: cm.p[i][j] });
      }
    }
  });

  // ---------- 7. bounce-back after hard days ----------
  safe(() => {
    const W = rows.filter((h) => isNum(h.load) && !h.loadEstimated);
    if (W.length < 60) return;
    const thr = quantile(W.map((h) => h.load), 0.9);
    const hard = W.filter((h) => h.load >= thr);
    const allZ = rows.map((h) => h.hrvZ).filter(isNum);
    const base = mean(allZ);
    const byOff = [1, 2, 3, 4, 5].map((k) => hard.map((h) => { const n = byD.get(addDays(h.d, k)); return n && n.hrvZ; }).filter(isNum));
    if (byOff[0].length < 8) return;
    const w = welch(byOff[0], allZ, 1.2);
    if (!w) return;
    const m = byOff.map((v) => (v.length >= 5 ? mean(v) - base : null));
    let back = m.findIndex((v) => isNum(v) && v >= -0.1);
    const backTxt = back < 0 ? "still below normal after 5 days" : back === 0 ? "already back to normal the next morning" : `back to normal by day ${back + 1}`;
    add({
      id: "bounce-hard",
      kind: "regime",
      metric: "recovery",
      title: back === 0 ? "You bounce back from hard days overnight" : `You need ${back < 0 ? "5+" : back + 1} days to bounce back from your hardest days`,
      text: `Your top-10% strain days (≥${fmt1(thr)}, n=${hard.length}): next-morning HRV is ${pct(zToPct(m[0]))} vs normal, ${backTxt}.`,
      evidence: { n: hard.length, effect: `${pct(zToPct(m[0]))} HRV day+1` },
      effectSize: Math.abs(w.d) * 1.3,
      chart: { type: "bars", data: { items: m.map((v, i) => ({ label: `+${i + 1}d`, value: isNum(v) ? v : 0, hl: i === 0 })), signed: true, polarity: 1, fmt: (v) => pct(zToPct(v)) } },
    }, { p: w.p });
  });

  // ---------- 8. anomalies: illness-like episodes & strangest nights ----------
  safe(() => {
    const flagged = rows.filter((h) => h.nightSignal || ((isNum(h.hrvZ) && h.hrvZ <= -1.5) + (isNum(h.rhrZ) && h.rhrZ >= 1.5) + (isNum(h.respZ) && h.respZ >= 1.5) + (isNum(h.tempZ) && h.tempZ >= 1.5) >= 2));
    const eps = [];
    for (const h of flagged) {
      const last = eps.at(-1);
      if (last && tOf(h.d) - tOf(last.end) <= 3 * DAY) { last.end = h.d; last.days.push(h); }
      else eps.push({ start: h.d, end: h.d, days: [h] });
    }
    const real = eps.filter((e) => e.days.length >= 2 || e.days.some((h) => h.nightSignal === "red"));
    if (real.length) {
      const nightsMonitored = rows.filter((h) => isNum(h.rhrZ)).length;
      const lastE = real.at(-1);
      const dur = mean(real.map((e) => (tOf(e.end) - tOf(e.start)) / DAY + 1));
      // what preceded them: load in the 3 days before vs typical
      const preLoad = real.map((e) => mean([1, 2, 3].map((k) => byD.get(addDays(e.start, -k))).filter((x) => x && isNum(x.load)).map((x) => x.load))).filter(isNum);
      const typLoad = mean(rows.map((h) => h.load).filter(isNum));
      const dev = rows.filter((h) => h.device === (lastE.days[0].device));
      add({
        id: "anom-episodes",
        kind: "anomaly",
        metric: "rhr",
        date: lastE.end,
        title: `${real.length} "body under strain" episodes detected`,
        text: `Nights where resting HR, HRV, breathing or temperature broke from your baseline together (NightSignal-style), in ${nightsMonitored} monitored nights: about one every ${Math.round(nightsMonitored / real.length)} nights, lasting ~${fmt1(dur)} days. Latest: ${dateName(lastE.start)}${lastE.end !== lastE.start ? "–" + dateName(lastE.end) : ""}.${preLoad.length >= 3 ? ` Strain in the 3 days before averaged ${fmt1(mean(preLoad))} vs your usual ${fmt1(typLoad)}.` : ""}`,
        evidence: { n: nightsMonitored, effect: `${real.length} episodes`, rows: real.slice(-5).reverse().map((e) => [dateName(e.start), `${e.days.length} night${e.days.length > 1 ? "s" : ""}`]) },
        effectSize: 0.9,
        chart: { type: "line", data: { series: [{ name: "Resting HR", color: "var(--rhr)", points: dev.filter((h) => isNum(h.rhr)).map((h) => [tOf(h.d), h.rhr]), width: 1.5 }], zones: real.filter((e) => e.days[0].device === lastE.days[0].device).map((e) => ({ from: tOf(e.start) - DAY / 2, to: tOf(e.end) + DAY / 2, color: "rgba(255,107,107,0.22)" })), fmt: (v) => Math.round(v) } },
      });
    }
    // strangest nights: sum of squared z's (chi-square-ish), per device
    const zk = ["hrvZ", "rhrZ", "respZ", "tempZ", "spo2Z"];
    const scored = rows.map((h) => { const z = zk.map((k) => h[k]).filter(isNum); return z.length >= 3 ? { h, s: z.reduce((a, b) => a + b * b, 0) / z.length } : null; }).filter(Boolean);
    if (scored.length >= 30) {
      const top = scored.slice().sort((a, b) => b.s - a.s).slice(0, 3);
      const worst = top[0].h;
      const parts = [];
      if (isNum(worst.hrvZ) && Math.abs(worst.hrvZ) >= 1.5) parts.push(`HRV ${Math.round(worst.hrv)} ms (${signed(worst.hrvZ, 1)} SD)`);
      if (isNum(worst.rhrZ) && Math.abs(worst.rhrZ) >= 1.5) parts.push(`RHR ${Math.round(worst.rhr)} bpm (${signed(worst.rhrZ, 1)} SD)`);
      if (isNum(worst.respZ) && Math.abs(worst.respZ) >= 1.5) parts.push(`breathing ${fmt1(worst.resp)}/min`);
      if (isNum(worst.tempZ) && Math.abs(worst.tempZ) >= 1.5) parts.push(`temperature ${signed(worst.tempZ, 1)} SD`);
      add({
        id: "anom-strangest",
        kind: "anomaly",
        metric: "nights",
        date: worst.d,
        title: `Your most unusual night: ${dateName(worst.d)}`,
        text: `Out of ${scored.length} nights it broke furthest from your baseline across all body signals${parts.length ? ": " + parts.join(", ") : ""}. Runners-up: ${top.slice(1).map((x) => dateName(x.h.d)).join(", ")}.`,
        evidence: { n: scored.length, effect: `${fmt1(Math.sqrt(top[0].s))} SD avg deviation` },
        effectSize: 0.6,
        chart: { type: "calendar", data: { points: scored.map((x) => ({ d: x.h.d, value: Math.sqrt(x.s) })), higherIsBetter: false, fmt: (v) => `${fmt1(v)} SD` } },
      });
    }
  });

  // ---------- 9. records & best/worst months ----------
  safe(() => {
    const recs = [];
    const rec = (label, list, get, better, fmt, scope) => {
      const v = list.filter((h) => isNum(get(h)));
      if (v.length < 30) return;
      const best = v.reduce((a, b) => (better(get(b), get(a)) ? b : a));
      recs.push({ label, d: best.d, v: get(best), fmt, scope, n: v.length, fresh: v.length >= 60 && lastT - tOf(best.d) <= 45 * DAY });
    };
    rec("Most steps in a day", rows, (h) => h.steps, (a, b) => a > b, (v) => fmtInt(v) + " steps");
    rec("Longest sleep", rows, (h) => h.asleep, (a, b) => a > b, hm);
    rec("Fastest walking week", weekly(rows, (h) => h.walkSpeed, 4), (w) => w.v, (a, b) => a > b, (v) => `${fmt1(v)} km/h`);
    for (const e of eras) {
      rec(`Highest HRV (${e.name})`, e.rows, (h) => h.hrv, (a, b) => a > b, (v) => `${Math.round(v)} ms`);
      rec(`Lowest resting HR (${e.name})`, e.rows, (h) => h.rhr, (a, b) => a < b, (v) => `${fmt1(v)} bpm`);
    }
    if (recs.length) {
      const fresh = recs.filter((r) => r.fresh);
      add({
        id: "records",
        kind: "record",
        metric: "records",
        date: recs.map((r) => r.d).sort().at(-1),
        title: fresh.length ? `New personal record: ${fresh[0].label}` : "Your all-time records",
        text: fresh.length ? `${fresh.map((r) => `${r.label}: ${r.fmt(r.v)} on ${dateName(r.d)}`).join("; ")}. Set in the last 45 days.` : `Your personal bests across ${fmtInt(rows.length)} days of data. HRV and RHR records are kept per device because WHOOP and Fitbit measure differently.`,
        evidence: { n: rows.length, effect: `${recs.length} records`, rows: recs.map((r) => [r.label, `${r.fmt(r.v)} · ${dateName(r.d)}`]) },
        effectSize: fresh.length ? 1.2 : 0.4,
        chart: null,
      });
    }
    // best & worst calendar months
    for (const s of [
      { key: "steps", label: "steps", get: (h) => h.steps, fmt: fmtInt },
      { key: "asleep", label: "sleep", get: (h) => h.asleep, fmt: hm },
    ]) {
      const mm = monthlyMeans(rows, s.get, 20);
      if (mm.length < 6) continue;
      const sorted = mm.slice().sort((a, b) => b.v - a.v);
      const best = sorted[0], worst = sorted.at(-1);
      add({
        id: `months-${s.key}`,
        kind: "record",
        metric: s.key,
        date: best.ym + "-15",
        title: `Best ${s.label} month ever: ${monthName(best.ym)}`,
        text: `${monthName(best.ym)} averaged ${s.fmt(best.v)} per ${s.key === "steps" ? "day" : "night"}, vs ${s.fmt(worst.v)} in your weakest month (${monthName(worst.ym)}), across ${mm.length} months. ${s.key === "steps" ? `That's ${pct(best.v / worst.v - 1)}.` : `A ${mins(best.v - worst.v)} difference.`}`,
        evidence: { n: mm.length, effect: `${s.fmt(best.v)} vs ${s.fmt(worst.v)}` },
        effectSize: (best.v - worst.v) / Math.max(1e-6, sd(mm.map((m) => m.v))) / 4,
        chart: { type: "line", data: { series: [{ name: "Monthly avg", color: s.key === "steps" ? "var(--good)" : "var(--sleep)", points: mm.map((m) => [m.t, m.v]), width: 1.8, connect: true }], fmt: s.key === "steps" ? (v) => `${Math.round(v / 100) / 10}k` : (v) => hm(v) } },
      });
    }
  });

  // ---------- 10. streaks ----------
  safe(() => {
    const streak = (key, label, test, fmtTarget, calGet, calFmt, hib = true) => {
      const ok = rows.filter((h) => test(h) != null);
      if (ok.length < 30) return;
      let best = { len: 0 }, cur = 0, curStart = null, prevD = null;
      for (const h of ok) {
        const pass = test(h);
        if (pass && prevD && addDays(prevD, 1) === h.d && cur > 0) cur++;
        else if (pass) { cur = 1; curStart = h.d; }
        else cur = 0;
        if (cur > best.len) best = { len: cur, start: curStart, end: h.d };
        prevD = h.d;
      }
      const lastOk = ok.at(-1);
      const current = lastT - tOf(lastOk.d) <= 2 * DAY ? cur : 0;
      const hitRate = ok.filter((h) => test(h)).length / ok.length;
      if (best.len < 3) return;
      add({
        id: `streak-${key}`,
        kind: "streak",
        metric: key,
        date: best.end,
        title: current >= 3 ? `${current}-day ${label} streak running` : `Longest ${label} streak: ${best.len} days`,
        text: `Record: ${best.len} days in a row (${dateName(best.start)} – ${dateName(best.end)}).${current ? ` Current run: ${current} day${current > 1 ? "s" : ""}.` : ""} You hit ${fmtTarget} on ${Math.round(hitRate * 100)}% of ${ok.length} days.`,
        evidence: { n: ok.length, effect: `${best.len} days`, current },
        effectSize: current >= 3 ? 1 + Math.min(1, current / Math.max(1, best.len)) : 0.35 + Math.min(0.4, best.len / 60),
        chart: { type: "calendar", data: { points: ok.filter((h) => isNum(calGet(h))).map((h) => ({ d: h.d, value: calGet(h) })), higherIsBetter: hib, fmt: calFmt } },
      });
    };
    streak("steps10k", "10k-step", (h) => (isNum(h.steps) ? h.steps >= 10000 : null), "10,000 steps", (h) => h.steps, fmtInt);
    streak("sleep75", "7.5 h sleep", (h) => (isNum(h.asleep) ? h.asleep >= 450 : null), "7.5 h of sleep", (h) => h.asleep / 60, (v) => `${fmt1(v)} h`);
    streak("hrvUp", "HRV-above-baseline", (h) => (isNum(h.hrvZ) ? h.hrvZ > 0 : null), "an above-baseline HRV", (h) => h.hrvZ, (v) => `${signed(v, 1)} SD`);
  });

  // ---------- FDR + scoring ----------
  bh(tests);
  const out = [];
  for (const { card, test } of cands) {
    let qPart = 0.6;
    if (test) {
      card.evidence.p = test.p;
      card.evidence.q = test.q;
      if (!(test.q < 0.1)) continue; // didn't survive the false-discovery filter
      qPart = 1 - Math.min(1, Math.log10(Math.max(test.q, 1e-8)) / -6) * 0 - Math.min(0.5, test.q * 5);
      qPart = clamp(0.5 + Math.min(0.5, -Math.log10(Math.max(test.q, 1e-12)) / 12), 0, 1);
    }
    const eff = clamp((card.effectSize || 0) / 1.2, 0, 1);
    const rec = recency(card.date);
    const kindBoost = { changepoint: 0.06, habit: 0.05, anomaly: 0.04, correlation: 0, regime: 0.02, season: 0.03, record: 0, streak: 0 }[card.kind] || 0;
    card.score = Math.round(clamp(0.5 * eff + 0.25 * qPart + 0.2 * rec + kindBoost, 0, 1) * 1000) / 1000;
    card.confidence = !test ? "descriptive" : test.q < 0.01 ? "strong" : test.q < 0.05 ? "good" : "moderate";
    delete card.effectSize;
    out.push(card);
  }
  // de-duplicate so one metric can't flood the feed: <= 2 cards per (kind, metric),
  // <= 3 per metric overall, each metric in <= 2 correlation cards, <= 8 correlations in total.
  out.sort((a, b) => b.score - a.score);
  const perKey = new Map(), perMetric = new Map(), corrUse = new Map();
  let nCorr = 0;
  // a surviving habit card (late bedtime, hard days, 10k steps...) already tells the same
  // behaviour -> outcome story as the lag-0 link between the same two metrics
  const covered = new Set(out.filter((c) => c.kind === "habit" && c.src).flatMap((c) => [`corr-0-${c.src}-${c.metric}`, `corr-0-${c.metric}-${c.src}`]));
  const final = [];
  for (const c of out) {
    const k = c.kind + ":" + c.metric;
    if ((perKey.get(k) || 0) >= 2) continue;
    if (c.metric !== "records" && (perMetric.get(c.metric) || 0) >= 4) continue;
    if (c.kind === "correlation" && covered.has(c.id)) continue;
    if (c.kind === "correlation") {
      const [, , ka, kb] = c.id.split("-");
      if (nCorr >= 8 || (corrUse.get(ka) || 0) >= 2 || (corrUse.get(kb) || 0) >= 2) continue;
      corrUse.set(ka, (corrUse.get(ka) || 0) + 1);
      corrUse.set(kb, (corrUse.get(kb) || 0) + 1);
      nCorr++;
    }
    perKey.set(k, (perKey.get(k) || 0) + 1);
    perMetric.set(c.metric, (perMetric.get(c.metric) || 0) + 1);
    final.push(c);
  }
  for (const c of final) { delete c.src; delete c.lag; }
  final.meta = { tests: tests.length, survived: tests.filter((t) => t.q < 0.1).length, shownTested: final.filter((c) => isNum(c.evidence && c.evidence.q)).length, days: rows.length };
  return final;
}

// ================================================================ rendering

const KIND_LABEL = { changepoint: "Shift", season: "Season", anomaly: "Anomaly", correlation: "Link", record: "Record", streak: "Streak", regime: "Pattern", habit: "Habit" };
const KIND_COLOR = { changepoint: "var(--accent)", season: "var(--good)", anomaly: "var(--bad)", correlation: "var(--hrv)", record: "var(--ok)", streak: "var(--ok)", regime: "var(--sleep)", habit: "var(--rhr)" };
const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const div = (cls, html) => {
  const e = document.createElement("div");
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
const empty = () => div("dc-empty", "Not enough data");

function barsChart(data) {
  const items = (data && data.items) || [];
  if (!items.length) return empty();
  const wrap = div("dc-bars" + (data.signed ? " signed" : "") + (items.length <= 3 ? " few" : ""));
  const max = Math.max(1e-9, ...items.map((x) => Math.abs(x.value)));
  const fmt = data.fmt || ((v) => fmt1(v));
  const others = items.filter((x) => !x.hl).map((x) => x.value);
  const ref = data.signed || !others.length ? 0 : mean(others);
  for (const it of items) {
    const pol = data.polarity || 0;
    const tone = !pol || !it.hl ? "" : (it.value - ref) * pol >= 0 ? " good" : " bad";
    const col = div("dc-bar" + (it.hl ? " hl" : "") + (it.value < 0 ? " neg" : "") + tone);
    const h = Math.max(2, (Math.abs(it.value) / max) * (data.signed ? 50 : 100));
    col.innerHTML = `<div class="dc-bar-val">${esc(fmt(it.value))}</div><div class="dc-bar-track"><div class="dc-bar-fill" style="height:${h.toFixed(1)}%"></div></div><div class="dc-bar-lab">${esc(it.label)}</div>`;
    wrap.appendChild(col);
  }
  return wrap;
}

function scatterFallback(data) {
  const pts = (data && data.points) || [];
  if (pts.length < 3) return empty();
  const W = 340, Hh = 170, P = { l: 34, r: 8, t: 8, b: 24 };
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (v) => P.l + ((v - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const Y = (v) => Hh - P.b - ((v - y0) / (y1 - y0 || 1)) * (Hh - P.t - P.b);
  const wrap = div("chart dc-scatter");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${Hh}`, class: "line" });
  for (const p of pts) svgEl("circle", { cx: X(p[0]).toFixed(1), cy: Y(p[1]).toFixed(1), r: 2, fill: "var(--hrv)", opacity: 0.45 }, svg);
  const r = pearson(xs, ys);
  if (isNum(r)) {
    const slope = r * (sd(ys) / sd(xs)), b = mean(ys) - slope * mean(xs);
    svgEl("line", { x1: X(x0), y1: Y(b + slope * x0), x2: X(x1), y2: Y(b + slope * x1), stroke: "var(--text)", "stroke-width": 1.5, "stroke-dasharray": "4 3" }, svg);
  }
  const fx = data.fmtX || fmt1, fy = data.fmtY || fmt1;
  const lab = (x, y, txt, anchor) => { const t = svgEl("text", { x, y, "text-anchor": anchor, class: "axis" }, svg); t.textContent = txt; };
  lab(P.l, Hh - 6, fx(x0), "start");
  lab(W - P.r, Hh - 6, fx(x1), "end");
  lab(W / 2, Hh - 6, data.xLabel || "", "middle");
  lab(P.l - 4, Y(y1) + 8, fy(y1), "end");
  lab(P.l - 4, Y(y0), fy(y0), "end");
  wrap.appendChild(svg);
  wrap.appendChild(div("dc-axisnote", `${esc(data.xLabel || "")} → ${esc(data.yLabel || "")}`));
  return wrap;
}

function calendarFallback(data) {
  const pts = ((data && data.points) || []).filter((p) => isNum(p.value)).slice(-371);
  if (pts.length < 7) return empty();
  const vals = pts.map((p) => p.value);
  const qs = [0.2, 0.4, 0.6, 0.8].map((q) => quantile(vals, q));
  const lvl = (v) => qs.filter((q) => v > q).length;
  const first = pts[0].d, start = addDays(first, -dow(first));
  const cols = Math.ceil(((tOf(pts.at(-1).d) - tOf(start)) / DAY + 1) / 7);
  const cs = 11, W = cols * (cs + 2), Hh = 7 * (cs + 2);
  const wrap = div("dc-cal");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${Hh}`, class: "dc-cal-svg" });
  const tip = div("dc-cal-tip", "Tap a day");
  const fmt = data.fmt || fmt1;
  for (const p of pts) {
    const i = Math.round((tOf(p.d) - tOf(start)) / DAY);
    let l = lvl(p.value);
    if (data.higherIsBetter === false) l = 4 - l;
    const r = svgEl("rect", { x: Math.floor(i / 7) * (cs + 2), y: (i % 7) * (cs + 2), width: cs, height: cs, rx: 2, class: `dc-l${l}` }, svg);
    r.addEventListener("click", () => { tip.textContent = `${dateName(p.d)}: ${fmt(p.value)}`; });
  }
  wrap.append(svg, tip);
  return wrap;
}

function corrFallback({ labels, matrix, n }) {
  const k = labels.length;
  if (k < 2) return empty();
  const cs = 22, L = 64, W = L + k * cs, Hh = L + k * cs;
  const wrap = div("dc-corr");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${Hh}`, class: "dc-corr-svg" });
  const tip = div("dc-cal-tip", "Tap a cell to see r and n");
  for (let i = 0; i < k; i++) {
    const t = svgEl("text", { x: L - 4, y: L + i * cs + cs * 0.65, "text-anchor": "end", class: "axis" }, svg);
    t.textContent = labels[i];
    const t2 = svgEl("text", { x: L + j0(i) + cs * 0.6, y: L - 4, transform: `rotate(-50 ${L + i * cs + cs * 0.6} ${L - 4})`, class: "axis" }, svg);
    t2.textContent = labels[i];
    for (let j = 0; j < k; j++) {
      const r = matrix[i][j];
      const col = !isNum(r) ? "var(--track)" : r >= 0 ? `rgba(61,220,151,${Math.abs(r).toFixed(2)})` : `rgba(255,107,107,${Math.abs(r).toFixed(2)})`;
      const c = svgEl("rect", { x: L + j * cs + 1, y: L + i * cs + 1, width: cs - 2, height: cs - 2, rx: 3, fill: col }, svg);
      c.addEventListener("click", () => { tip.textContent = isNum(r) ? `${labels[i]} × ${labels[j]}: r = ${r.toFixed(2)} (n=${n ? n[i][j] : "?"})` : `${labels[i]} × ${labels[j]}: not enough overlap`; });
    }
  }
  function j0(i) { return i * cs; }
  wrap.append(svg, tip);
  return wrap;
}

function chartFor(card, ctx) {
  const c = card.chart;
  if (!c || !c.data) return null;
  const viz = ctx.viz || {};
  const charts = ctx.charts || {};
  try {
    if (c.type === "line") {
      if (!charts.lineChart) return null;
      return charts.lineChart({ ...c.data, height: c.data.height || 140 });
    }
    if (c.type === "bars") return barsChart(c.data);
    if (c.type === "calendar") {
      if (typeof viz.calendarHeatmap === "function") {
        const pts = c.data.points.slice(-371);
        const years = [...new Set(pts.map((p) => +p.d.slice(0, 4)))].slice(-2);
        return viz.calendarHeatmap(pts, { higherIsBetter: c.data.higherIsBetter !== false, fmt: c.data.fmt, years });
      }
      return calendarFallback(c.data);
    }
    if (c.type === "scatter") {
      if (typeof viz.scatterFit === "function") return viz.scatterFit(c.data.points, { xLabel: c.data.xLabel, yLabel: c.data.yLabel, fmtX: c.data.fmtX, fmtY: c.data.fmtY });
      return scatterFallback(c.data);
    }
  } catch (e) {
    return div("dc-empty", "Chart unavailable");
  }
  return null;
}

const fmtP = (q) => (!isNum(q) ? "" : q < 0.001 ? "q<0.001" : `q=${q < 0.01 ? q.toFixed(3) : q.toFixed(2)}`);

function cardEl(card, ctx, idx) {
  const c = div("card dc-card fade-in");
  c.style.animationDelay = `${Math.min(idx, 8) * 40}ms`;
  c.dataset.kind = card.kind;
  const conf = card.confidence === "strong" ? "good" : card.confidence === "good" ? "good" : card.confidence === "moderate" ? "ok" : "";
  c.innerHTML = `
    <div class="dc-head">
      <span class="dc-kind" style="--kc:${KIND_COLOR[card.kind] || "var(--accent)"}">${esc(KIND_LABEL[card.kind] || card.kind)}</span>
      <span class="dc-score" title="Interestingness">${Math.round(card.score * 100)}</span>
    </div>
    <h3 class="dc-title">${esc(card.title)}</h3>
    <p class="dc-text">${esc(card.text)}</p>`;
  const ch = chartFor(card, ctx);
  if (ch) { const box = div("dc-chart"); box.appendChild(ch); c.appendChild(box); }
  const ev = card.evidence || {};
  if (Array.isArray(ev.rows) && ev.rows.length) {
    const list = div("dc-rows");
    list.innerHTML = ev.rows.map(([l, r]) => `<div class="list-row"><span class="l">${esc(l)}</span><span class="r">${esc(r)}</span></div>`).join("");
    c.appendChild(list);
  }
  const foot = div("dc-foot");
  foot.innerHTML = `<span class="pill">n=${esc(ev.n)}</span><span class="pill">${esc(ev.effect)}</span>${isNum(ev.q) ? `<span class="pill ${conf}">${esc(fmtP(ev.q))} · ${esc(card.confidence)}</span>` : `<span class="pill">descriptive</span>`}`;
  c.appendChild(foot);
  return c;
}

/**
 * Render the Discover feed into root. ctx = { H, days, charts, viz, ... }.
 */
export function renderDiscover(root, ctx = {}) {
  const H = ctx.H || [];
  let list = [];
  try { list = Array.isArray(ctx.discoveries) ? ctx.discoveries : discoveries(H, ctx.days); } catch (e) { list = []; }
  const meta = list.meta || { tests: 0, survived: 0, days: H.length };
  const top = div("dc-wrap");
  top.appendChild(div("card dc-intro", `
    <h3>Discover</h3>
    <p class="note">Patterns mined automatically from ${fmtInt(meta.days)} days. ${meta.tests} statistical tests were run and ${meta.survived} passed a 10% false-discovery filter; the ${isNum(meta.shownTested) ? meta.shownTested : meta.survived} strongest of those (without near-duplicates or tiny effects) are shown, plus descriptive records and streaks: ${list.length} cards in all. Score = how surprising, strong and recent (0-100).</p>`));
  if (!list.length) {
    top.appendChild(div("card", `<p class="note">Not enough data yet. Discover needs a few weeks of nights and steps to find anything trustworthy.</p>`));
    root.appendChild(top);
    return;
  }
  // filter chips
  const kinds = ["all", ...Object.keys(KIND_LABEL).filter((k) => list.some((c) => c.kind === k))];
  let active = "all";
  try { active = (typeof localStorage !== "undefined" && localStorage.getItem("dc-kind")) || "all"; } catch (e) { active = "all"; }
  if (!kinds.includes(active)) active = "all";
  const chips = div("dc-chips");
  const feed = div("dc-feed");
  const draw = () => {
    feed.innerHTML = "";
    const shown = list.filter((c) => active === "all" || c.kind === active);
    shown.forEach((c, i) => feed.appendChild(cardEl(c, ctx, i)));
    for (const b of chips.children) b.classList.toggle("on", b.dataset.k === active);
    // keep the active chip visible in the horizontally scrolling strip (no page scroll)
    const on = chips.querySelector(".on");
    if (on && typeof requestAnimationFrame === "function") requestAnimationFrame(() => {
      const cr = chips.getBoundingClientRect(), br = on.getBoundingClientRect();
      if (br.left < cr.left || br.right > cr.right) chips.scrollLeft += br.left - cr.left - (cr.width - br.width) / 2;
    });
  };
  for (const k of kinds) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dc-chip";
    b.dataset.k = k;
    const cnt = k === "all" ? list.length : list.filter((c) => c.kind === k).length;
    b.innerHTML = `${esc(k === "all" ? "All" : KIND_LABEL[k])} <small>${cnt}</small>`;
    b.addEventListener("click", () => {
      active = k;
      try { localStorage.setItem("dc-kind", k); } catch (e) { /* ignore */ }
      draw();
    });
    chips.appendChild(b);
  }
  top.appendChild(chips);
  top.appendChild(feed);
  draw();

  // correlation matrix with lag toggle
  const mc = div("card dc-matrix");
  mc.innerHTML = `<h3>Everything vs everything</h3><p class="note">Correlation (r) between every pair of daily metrics, from −1 (move opposite) to +1 (move together). HRV, RHR and breathing are vs your own per-device baseline, so the WHOOP→Fitbit switch can't fake a link. Tap a cell for r and n.</p>`;
  const seg = div("seg");
  seg.innerHTML = `<button type="button" data-lag="0" class="on">Today → tonight</button><button type="button" data-lag="1">One day later</button>`;
  const box = div("dc-matrix-box");
  const expl = div("note dc-matrix-note");
  const drawM = (lag) => {
    box.innerHTML = "";
    let cm;
    try { cm = correlationMatrix(H, { lag, days: ctx.days }); } catch (e) { cm = { labels: [], matrix: [], n: [] }; }
    const v = ctx.viz || {};
    let el;
    try { el = typeof v.corrMatrix === "function" ? v.corrMatrix({ labels: cm.labels, matrix: cm.matrix, n: cm.n }) : corrFallback(cm); } catch (e) { el = corrFallback(cm); }
    box.appendChild(el);
    expl.textContent = lag ? "Rows = today, columns = one day later (sleep and HRV columns = the night after tomorrow). E.g. row Steps, column Deep: does an active day still show up in deep sleep a night later?" : "Each day paired with the night after it: steps and load today, then tonight's bedtime and sleep and the next morning's HRV and resting HR. Cells need at least 20 overlapping days.";
    for (const b of seg.children) b.classList.toggle("on", +b.dataset.lag === lag);
  };
  for (const b of seg.children) b.addEventListener("click", () => drawM(+b.dataset.lag));
  mc.append(seg, box, expl);
  top.appendChild(mc);
  drawM(0);
  root.appendChild(top);
}
