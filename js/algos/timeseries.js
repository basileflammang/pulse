/**
 * Pulse - time-series decomposition, change-point detection and robust trend tests.
 *
 * Dependency-free ES module (runs in iPhone Safari and in node >= 18).
 *
 * WHAT IS PORTED, AND FROM WHERE (all permissive licences, translated with attribution):
 *
 *  1. Change-point detection - deepcharles/ruptures (BSD-2-Clause, (c) 2017-2021 Charles Truong,
 *     Laurent Oudre, Nicolas Vayatis). https://github.com/deepcharles/ruptures
 *     - Pelt._seg (ruptures/detection/pelt.py)   -> pelt()
 *     - Binseg._seg / single_bkp (binseg.py)      -> binseg()
 *     - CostL2 (costs/costl2.py), CostRbf (costs/costrbf.py) -> costL2(), costRbf()
 *     Same parameters (model, min_size, jump, pen / n_bkps / epsilon), same breakpoint
 *     convention (sorted segment ENDS, last one == n), same tie-breaking.
 *     Papers: Killick, Fearnhead & Eckley (2012) "Optimal detection of changepoints with a
 *     linear computational cost", JASA 107:1590.  Truong, Oudre & Vayatis (2020) "Selective
 *     review of offline change point detection methods", Signal Processing 167:107299.
 *
 *  2. Seasonal-trend decomposition - statsmodels/statsmodels (BSD-3-Clause, STL Cython code
 *     (c) 2019 Kevin Sheppard, itself a port of the NETLIB STL Fortran by Cleveland et al.).
 *     https://github.com/statsmodels/statsmodels  (statsmodels/tsa/stl/_stl.pyx, mstl.py)
 *     - STL (_onestp, _est, _ess, _ma, _fts, _ss, _rwts)  -> stl()
 *     - MSTL (multiple seasonalities)                     -> mstl()
 *     Papers: Cleveland, Cleveland, McRae & Terpenning (1990) "STL: A Seasonal-Trend
 *     Decomposition Procedure Based on Loess", J. Official Statistics 6:3-73.
 *     Bandara, Hyndman & Bergmeir (2021) "MSTL: A Seasonal-Trend Decomposition Algorithm for
 *     Time Series with Multiple Seasonal Patterns", arXiv:2107.13462.
 *
 *  3. Trend tests - mmhs013/pyMannKendall (MIT, (c) 2019 Md. Manjurul Hussain Shourov).
 *     https://github.com/mmhs013/pyMannKendall
 *     - original_test, hamed_rao_modification_test, sens_slope -> mannKendall(),
 *       hamedRao(), sensSlope()
 *     Papers: Mann (1945); Kendall (1975); Sen (1968) JASA 63:1379; Hamed & Rao (1998)
 *     J. Hydrology 204:182; Hussain & Mahmud (2019) JOSS 4(39):1556.
 *
 *  4. Strength of trend / seasonality: Wang, Smith & Hyndman (2006) "Characteristic-based
 *     clustering for time series data", DMKD 13:335 (as used in R feasts::feat_stl).
 *
 *  Not ported: facebook/prophet (MIT, 20k stars) needs a Stan/L-BFGS MAP fit of a
 *  piecewise-linear model with a Laplace prior on ~25 candidate changepoints; PELT on the
 *  same series already gives exact (not prior-shrunk) regime changes, so it was left out.
 *
 *  Numerical agreement with the original Python libraries on the user's real data is checked
 *  by tools/validate/timeseries.mjs (+ timeseries.py).  Only daily aggregates are used:
 *  nothing here needs beat-to-beat RR intervals or raw PPG/accelerometer.
 */

/** @typedef {{repo:string,url:string,stars:number,license:string,paper:string,what:string}} Source */

/** @type {Source[]} */
export const SOURCES = [
  {
    repo: 'deepcharles/ruptures',
    url: 'https://github.com/deepcharles/ruptures',
    stars: 2129,
    license: 'BSD-2-Clause (translated with attribution)',
    paper: 'Killick, Fearnhead & Eckley 2012, JASA 107:1590 (PELT); Truong, Oudre & Vayatis 2020, Signal Processing 167:107299',
    what: 'PELT and binary segmentation change-point search, l2 and rbf segment costs',
  },
  {
    repo: 'statsmodels/statsmodels',
    url: 'https://github.com/statsmodels/statsmodels',
    stars: 11782,
    license: 'BSD-3-Clause (STL Cython port of the NETLIB Fortran, translated with attribution)',
    paper: 'Cleveland et al. 1990, J. Official Statistics 6:3 (STL); Bandara, Hyndman & Bergmeir 2021, arXiv:2107.13462 (MSTL)',
    what: 'STL / MSTL seasonal-trend decomposition (weekly + yearly seasonality)',
  },
  {
    repo: 'mmhs013/pyMannKendall',
    url: 'https://github.com/mmhs013/pyMannKendall',
    stars: 294,
    license: 'MIT (translated with attribution)',
    paper: 'Mann 1945; Kendall 1975; Sen 1968 JASA 63:1379; Hamed & Rao 1998 J. Hydrol. 204:182; Hussain & Mahmud 2019 JOSS 4:1556',
    what: 'Mann-Kendall trend test, Hamed-Rao autocorrelation correction, Theil-Sen slope',
  },
];

/* ------------------------------------------------------------------------------------------
 * Small numeric helpers
 * ---------------------------------------------------------------------------------------- */

const SQRT1_2 = Math.SQRT1_2;
const INV_SQRT_PI = 1 / Math.sqrt(Math.PI);

/**
 * Complementary error function, ~1e-15 relative accuracy (series for x<2, continued
 * fraction via modified Lentz for x>=2).
 * @param {number} x
 * @returns {number}
 */
export function erfc(x) {
  if (Number.isNaN(x)) return NaN;
  if (x < 0) return 2 - erfc(-x);
  if (x < 2) {
    // erf(x) = 2/sqrt(pi) * exp(-x^2) * sum_n (2x^2)^n x / (1*3*...*(2n+1))   (all terms > 0)
    const x2 = x * x;
    let term = x, sum = x;
    for (let n = 1; n < 200; n++) {
      term *= (2 * x2) / (2 * n + 1);
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return 1 - 2 * INV_SQRT_PI * Math.exp(-x2) * sum;
  }
  // erfc(x) = exp(-x^2)/sqrt(pi) * 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + ...))))
  const tiny = 1e-300;
  let f = x, C = x, D = 0;
  for (let k = 1; k < 5000; k++) {
    const a = k / 2;
    D = x + a * D; if (Math.abs(D) < tiny) D = tiny; D = 1 / D;
    C = x + a / C; if (Math.abs(C) < tiny) C = tiny;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) * INV_SQRT_PI / f;
}

/** Standard normal CDF. @param {number} z */
export function normCdf(z) { return 0.5 * erfc(-z * SQRT1_2); }
/** Standard normal upper tail 1-CDF, without cancellation. @param {number} z */
export function normSf(z) { return 0.5 * erfc(z * SQRT1_2); }

/**
 * Standard normal quantile (inverse CDF), Newton iterations on normCdf.
 * @param {number} p in (0,1)
 */
export function normPpf(p) {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  // solve in the smaller tail so that tiny tail probabilities keep full precision
  return p < 0.5 ? -upperQuantile(p) : upperQuantile(1 - p);
}

/** x such that normSf(x) = q, for q in (0, 0.5]. */
function upperQuantile(q) {
  // initial guess (Abramowitz & Stegun 26.2.23), then Newton on the upper tail
  let x = Math.sqrt(-2 * Math.log(q));
  x = x - (2.515517 + 0.802853 * x + 0.010328 * x * x) / (1 + 1.432788 * x + 0.189269 * x * x + 0.001308 * x * x * x);
  for (let i = 0; i < 60; i++) {
    const f = normSf(x) - q;
    const d = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
    const step = f / d;          // d/dx sf(x) = -pdf(x)  =>  x += (sf - q) / pdf
    x += step;
    if (Math.abs(step) < 1e-15 * Math.max(1, Math.abs(x))) break;
  }
  return x;
}

/** k-th smallest (0-based) of a numeric array, in place (Hoare quickselect). */
function quickselect(a, k) {
  let lo = 0, hi = a.length - 1;
  while (hi > lo) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
}

/** Median (numpy semantics: mean of the two middle values for even n). Mutates `a`. */
function medianInPlace(a) {
  const n = a.length;
  if (!n) return NaN;
  const hi = quickselect(a, n >> 1);
  if (n & 1) return hi;
  // lower middle = max of the left part after partitioning around index n/2
  let lo = -Infinity;
  for (let i = 0; i < (n >> 1); i++) if (a[i] > lo) lo = a[i];
  return (lo + hi) / 2;
}

/** Median ignoring NaN (numpy.nanmedian). @param {ArrayLike<number>} x */
export function nanMedian(x) {
  const a = [];
  for (let i = 0; i < x.length; i++) if (!Number.isNaN(x[i]) && x[i] != null) a.push(+x[i]);
  return medianInPlace(a);
}

function mean(x, from = 0, to = x.length) {
  let s = 0, c = 0;
  for (let i = from; i < to; i++) { const v = x[i]; if (v === v && v != null) { s += v; c++; } }
  return c ? s / c : NaN;
}

function variance(x) {
  const m = mean(x);
  let s = 0, c = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i]; if (v === v) { s += (v - m) * (v - m); c++; } }
  return c ? s / c : NaN;
}

/* ------------------------------------------------------------------------------------------
 * 1. ruptures: segment costs, PELT, binary segmentation
 * ---------------------------------------------------------------------------------------- */

/**
 * @typedef {{n:number, minSize:number, error:(start:number,end:number)=>number, model:string}} Cost
 */

/**
 * CostL2 (ruptures): error(start,end) = sum over the segment of squared deviations from the
 * segment mean (= var * length), computed in O(1) with prefix sums on the centred signal.
 * @param {ArrayLike<number>} signal 1-D, no NaN
 * @returns {Cost}
 */
export function costL2(signal) {
  const n = signal.length;
  const mu = n ? mean(signal) : 0;
  const s1 = new Float64Array(n + 1), s2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = signal[i] - mu;
    s1[i + 1] = s1[i] + v;
    s2[i + 1] = s2[i] + v * v;
  }
  return {
    model: 'l2', n, minSize: 1,
    error(start, end) {
      const m = end - start;
      if (m < 1) throw new Error('NotEnoughPoints');
      const a = s1[end] - s1[start];
      const e = (s2[end] - s2[start]) - (a * a) / m;
      return e > 0 ? e : 0;
    },
  };
}

/**
 * CostRbf (ruptures): kernel mean-change cost with Gaussian kernel, gamma by the median
 * heuristic, off-diagonal squared distances clipped to [1e-2, 1e2] exactly like ruptures
 * (pdist -> clip -> exp(squareform(-K)), so the Gram diagonal is exactly 1 while equal
 * off-diagonal points give exp(-0.01)).  Uses an O(n^2) Gram prefix table -> limited to n <= maxN.
 * @param {ArrayLike<number>} signal
 * @param {{gamma?:number, maxN?:number}} [opt]
 * @returns {Cost & {gamma:number}}
 */
export function costRbf(signal, opt = {}) {
  const n = signal.length;
  const maxN = opt.maxN ?? 1500;
  if (n > maxN) throw new Error(`costRbf: n=${n} > maxN=${maxN} (O(n^2) memory); aggregate first`);
  let gamma = opt.gamma;
  if (gamma == null) {
    gamma = 1;
    const m = (n * (n - 1)) / 2;
    if (m > 0) {
      const d = new Float64Array(m);
      let k = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const t = signal[i] - signal[j]; d[k++] = t * t; }
      const med = medianInPlace(d);
      if (med !== 0) gamma = 1 / med;
    }
  }
  // P[(i)*(n+1)+(j)] = sum_{a<i, b<j} K[a][b]
  const W = n + 1;
  const P = new Float64Array(W * W);
  for (let i = 0; i < n; i++) {
    let row = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) { row += 1; P[(i + 1) * W + (j + 1)] = P[i * W + (j + 1)] + row; continue; }
      const t = signal[i] - signal[j];
      let k = t * t * gamma;
      if (k < 1e-2) k = 1e-2; else if (k > 1e2) k = 1e2;
      row += Math.exp(-k);
      P[(i + 1) * W + (j + 1)] = P[i * W + (j + 1)] + row;
    }
  }
  const diag = 1;   // squareform() puts 0 on the diagonal BEFORE exp -> K[i][i] = exp(0) = 1 (clip only touches pdist)
  return {
    model: 'rbf', n, minSize: 1, gamma,
    error(start, end) {
      const m = end - start;
      if (m < 1) throw new Error('NotEnoughPoints');
      const sub = P[end * W + end] - P[start * W + end] - P[end * W + start] + P[start * W + start];
      return m * diag - sub / m;
    },
  };
}

function makeCost(signal, model, params) {
  if (model === 'l2') return costL2(signal);
  if (model === 'rbf') return costRbf(signal, params || {});
  throw new Error(`unknown cost model ${model}`);
}

/** ruptures.utils.sanity_check */
function sanityCheck(nSamples, nBkps, jump, minSize) {
  const nAdm = Math.floor(nSamples / jump);
  if (nBkps > nAdm) return false;
  if (nBkps * Math.ceil(minSize / jump) * jump + minSize > nSamples) return false;
  return true;
}

/**
 * PELT (ruptures.Pelt._seg), exact search of the penalised segmentation.
 * Breakpoints are segment ends, sorted, last == n (ruptures convention).
 * @param {ArrayLike<number>} signal 1-D, no NaN
 * @param {{pen:number, model?:'l2'|'rbf', minSize?:number, jump?:number, params?:object}} opt
 * @returns {number[]}
 */
export function pelt(signal, opt) {
  const n = signal.length;
  const model = opt.model || 'l2';
  const cost = makeCost(signal, model, opt.params);
  const minSize = Math.max(opt.minSize ?? 2, cost.minSize);
  const jump = opt.jump ?? 5;
  const pen = opt.pen;
  if (!(pen >= 0)) throw new Error('pelt: pen must be >= 0');
  if (!sanityCheck(n, 0, jump, minSize)) throw new Error('BadSegmentationParameters');
  // F[t] = sum(partitions[t].values()), prev[t] = start of the last segment ending at t
  const F = new Map(), prev = new Map();
  F.set(0, 0); prev.set(0, -1);
  let admissible = [];
  const ind = [];
  for (let k = 0; k < n; k += jump) if (k >= minSize) ind.push(k);
  ind.push(n);
  for (const bkp of ind) {
    admissible.push(Math.floor((bkp - minSize) / jump) * jump);
    const keptT = [], vals = [];
    let best = Infinity, bestT = -1;
    for (const t of admissible) {
      if (!F.has(t)) continue;          // KeyError in ruptures -> skipped (and dropped by zip)
      const v = F.get(t) + (cost.error(t, bkp) + pen);
      keptT.push(t); vals.push(v);
      if (v < best) { best = v; bestT = t; }   // python min(): first minimum wins
    }
    F.set(bkp, best); prev.set(bkp, bestT);
    const thr = best + pen;
    admissible = [];
    for (let i = 0; i < keptT.length; i++) if (vals[i] <= thr) admissible.push(keptT[i]);
  }
  const bkps = [];
  let e = n;
  while (e > 0) { bkps.push(e); e = prev.get(e); }
  return bkps.reverse();
}

/**
 * Binary segmentation (ruptures.Binseg._seg).  Give exactly one stopping rule.
 * @param {ArrayLike<number>} signal
 * @param {{nBkps?:number, pen?:number, epsilon?:number, model?:'l2'|'rbf', minSize?:number, jump?:number, params?:object}} opt
 * @returns {number[]} sorted segment ends, last == n
 */
export function binseg(signal, opt) {
  const n = signal.length;
  const model = opt.model || 'l2';
  const cost = makeCost(signal, model, opt.params);
  const minSize = Math.max(opt.minSize ?? 2, cost.minSize);
  const jump = opt.jump ?? 5;
  const { nBkps, pen, epsilon } = opt;
  if (nBkps == null && pen == null && epsilon == null) throw new Error('Give a parameter.');
  if (!sanityCheck(n, nBkps == null ? 0 : nBkps, jump, minSize)) throw new Error('BadSegmentationParameters');
  const cache = new Map();
  const singleBkp = (start, end) => {
    const key = start * (n + 1) + end;
    if (cache.has(key)) return cache.get(key);
    const segCost = cost.error(start, end);
    let bestGain = -Infinity, bestB = null;
    for (let b = start; b < end; b += jump) {
      if (b - start >= minSize && end - b >= minSize) {
        const gain = segCost - cost.error(start, b) - cost.error(b, end);
        // python max() over (gain, bkp) tuples: larger gain, ties -> larger bkp
        if (gain > bestGain || (gain === bestGain && b > bestB)) { bestGain = gain; bestB = b; }
      }
    }
    const r = bestB == null ? [null, 0] : [bestB, bestGain];
    cache.set(key, r);
    return r;
  };
  const sumOfCosts = (bk) => { let s = 0, a = 0; for (const b of bk) { s += cost.error(a, b); a = b; } return s; };
  const bkps = [n];
  for (;;) {
    let stop = true;
    let a = 0, best = null;
    for (const b of bkps) {
      const r = singleBkp(a, b);
      if (best == null || r[1] > best[1]) best = r;   // first maximum wins
      a = b;
    }
    const [bkp, gain] = best;
    if (bkp == null) break;
    if (nBkps != null) { if (bkps.length - 1 < nBkps) stop = false; }
    else if (pen != null) { if (gain > pen) stop = false; }
    else if (epsilon != null) { if (sumOfCosts(bkps) > epsilon) stop = false; }
    if (stop) break;
    bkps.push(bkp);
    bkps.sort((x, y) => x - y);
  }
  return bkps;
}

/**
 * Robust noise scale for change-point penalties: MAD of first differences / sqrt(2)
 * (insensitive to the mean shifts we are looking for).
 * @param {ArrayLike<number>} x
 */
export function robustSigma(x) {
  const d = [];
  for (let i = 1; i < x.length; i++) d.push(x[i] - x[i - 1]);
  if (!d.length) return 0;
  const med = medianInPlace(d.slice());
  const dev = d.map((v) => Math.abs(v - med));
  return (1.4826 * medianInPlace(dev)) / Math.SQRT2;
}

/**
 * BIC-type penalty for the l2 cost: each change adds a mean + a location (2 parameters),
 * -2 log L = SSE / sigma^2, so pen = beta * sigma^2 * ln(n) with beta = 2.
 * @param {ArrayLike<number>} x
 * @param {{beta?:number, sigma?:number}} [opt]
 */
export function bicPenalty(x, opt = {}) {
  const sigma = opt.sigma ?? robustSigma(x);
  const beta = opt.beta ?? 2;
  return { pen: beta * sigma * sigma * Math.log(Math.max(2, x.length)), sigma, beta, kind: 'BIC' };
}

/**
 * Describe the segments between breakpoints (ruptures convention).
 * @param {ArrayLike<number>} x the series used for the means (NaN allowed, skipped)
 * @param {number[]} bkps
 */
export function segmentStats(x, bkps) {
  const out = [];
  let a = 0;
  for (const b of bkps) { out.push({ start: a, end: b, mean: mean(x, a, b), n: b - a }); a = b; }
  return out;
}

/* ------------------------------------------------------------------------------------------
 * 2. statsmodels STL / MSTL  (line-by-line translation of statsmodels/tsa/stl/_stl.pyx)
 * ---------------------------------------------------------------------------------------- */

function stlEst(y, n, len, ideg, xs, nleft, nright, w, userw, rw) {
  const rng = n - 1.0;
  let h = Math.max(xs - nleft, nright - xs);
  if (len > n) h += Math.floor((len - n) / 2.0);
  const h9 = 0.999 * h, h1 = 0.001 * h;
  let a = 0.0;
  for (let j = nleft - 1; j < nright; j++) {
    w[j] = 0;
    const r = Math.abs(j + 1 - xs);
    if (r <= h9) {
      if (r <= h1) w[j] = 1.0;
      else { const q = r / h; const t = 1.0 - q * q * q; w[j] = t * t * t; }
      if (userw) w[j] = w[j] * rw[j];
      a = a + w[j];
    }
  }
  if (a <= 0) return NaN;
  for (let j = nleft - 1; j < nright; j++) w[j] = w[j] / a;
  if (h > 0 && ideg > 0) {
    a = 0.0;
    for (let j = nleft - 1; j < nright; j++) a = a + w[j] * (j + 1);
    let b = xs - a;
    let c = 0.0;
    for (let j = nleft - 1; j < nright; j++) { const dj = j + 1 - a; c = c + w[j] * dj * dj; }
    if (Math.sqrt(c) > 0.001 * rng) {
      b = b / c;
      for (let j = nleft - 1; j < nright; j++) w[j] = w[j] * (b * (j + 1 - a) + 1.0);
    }
  }
  let ys = 0.0;
  for (let j = nleft - 1; j < nright; j++) ys = ys + w[j] * y[j];
  return ys;
}

function stlEss(y, n, len, ideg, njump, userw, rw, ys, res) {
  if (n < 2) { ys[0] = y[0]; return; }
  const newnj = Math.min(njump, n - 1);
  let nleft = 0, nright = 0;
  if (len >= n) {
    nleft = 1; nright = n;
    for (let i = 0; i < n; i += newnj) {
      ys[i] = stlEst(y, n, len, ideg, i + 1, nleft, nright, res, userw, rw);
      if (Number.isNaN(ys[i])) ys[i] = y[i];
    }
  } else if (newnj === 1) {
    const nsh = Math.floor((len + 2) / 2);
    nleft = 1; nright = len;
    for (let i = 0; i < n; i++) {
      if (i + 1 > nsh && nright !== n) { nleft++; nright++; }
      ys[i] = stlEst(y, n, len, ideg, i + 1, nleft, nright, res, userw, rw);
      if (Number.isNaN(ys[i])) ys[i] = y[i];
    }
  } else {
    const nsh = Math.floor((len + 1) / 2);
    for (let i = 0; i < n; i += newnj) {
      if (i + 1 < nsh) { nleft = 1; nright = len; }
      else if (i + 1 >= n - nsh + 1) { nleft = n - len + 1; nright = n; }
      else { nleft = i + 1 - nsh + 1; nright = len + i + 1 - nsh; }
      ys[i] = stlEst(y, n, len, ideg, i + 1, nleft, nright, res, userw, rw);
      if (Number.isNaN(ys[i])) ys[i] = y[i];
    }
  }
  if (newnj === 1) return;
  for (let i = 0; i < n - newnj; i += newnj) {
    const delta = (ys[i + newnj] - ys[i]) / newnj;
    for (let j = i; j < i + newnj; j++) ys[j] = ys[i] + delta * ((j + 1) - (i + 1));
  }
  const k = Math.floor((n - 1) / newnj) * newnj + 1;
  if (k !== n) {
    ys[n - 1] = stlEst(y, n, len, ideg, n, nleft, nright, res, userw, rw);
    if (Number.isNaN(ys[n - 1])) ys[n - 1] = y[n - 1];
    if (k !== n - 1) {
      const delta = (ys[n - 1] - ys[k - 1]) / (n - k);
      for (let j = k; j < n; j++) ys[j] = ys[k - 1] + delta * ((j + 1) - k);
    }
  }
}

function stlMa(x, n, len, ave) {
  const newn = n - len + 1;
  const flen = len;
  let v = 0.0;
  for (let i = 0; i < len; i++) v = v + x[i];
  ave[0] = v / flen;
  let k = len, m = 0;
  for (let j = 1; j < newn; j++) { v += x[k] - x[m]; ave[j] = v / flen; k++; m++; }
}

const isOddInt = (x) => Number.isInteger(x) && x > 0 && x % 2 === 1;

/**
 * STL decomposition (statsmodels.tsa.seasonal.STL(...).fit()).  Same defaults as statsmodels:
 * seasonal=7, trend=next odd >= 1.5*period/(1-1.5/seasonal), low_pass=next odd > period,
 * degrees 1, jumps 1, inner 5/outer 0 (non-robust) or inner 2/outer 15 (robust).
 * @param {ArrayLike<number>} endog no NaN (fill gaps first, see fillGaps)
 * @param {{period:number, seasonal?:number, trend?:number, lowPass?:number, seasonalDeg?:number,
 *   trendDeg?:number, lowPassDeg?:number, robust?:boolean, seasonalJump?:number, trendJump?:number,
 *   lowPassJump?:number, innerIter?:number, outerIter?:number}} opt
 * @returns {{seasonal:Float64Array, trend:Float64Array, resid:Float64Array, weights:Float64Array, config:object}}
 */
export function stl(endog, opt) {
  const y = Float64Array.from(endog);
  const nobs = y.length;
  const period = opt.period;
  if (!Number.isInteger(period) || period < 2) throw new Error('period must be a positive integer >= 2');
  const seasonal = opt.seasonal ?? 7;
  if (!isOddInt(seasonal) || seasonal < 3) throw new Error('seasonal must be an odd positive integer >= 3');
  let trend = opt.trend;
  if (trend == null) {
    trend = Math.ceil((1.5 * period) / (1 - 1.5 / seasonal));
    if (trend % 2 === 0) trend += 1;
  }
  if (!isOddInt(trend) || trend < 3 || trend <= period) throw new Error('trend must be an odd positive integer >= 3 where trend > period');
  let lowPass = opt.lowPass;
  if (lowPass == null) { lowPass = period + 1; if (lowPass % 2 === 0) lowPass += 1; }
  if (!isOddInt(lowPass) || lowPass < 3 || lowPass <= period) throw new Error('low_pass must be an odd positive integer >= 3 where low_pass > period');
  const isdeg = opt.seasonalDeg ?? 1, itdeg = opt.trendDeg ?? 1, ildeg = opt.lowPassDeg ?? 1;
  const robust = !!opt.robust;
  const nsjump = opt.seasonalJump ?? 1, ntjump = opt.trendJump ?? 1, nljump = opt.lowPassJump ?? 1;
  const innerIter = opt.innerIter ?? (robust ? 2 : 5);
  const outerIter = opt.outerIter ?? (robust ? 15 : 0);
  if (nobs < 2 * period) throw new Error(`STL needs at least 2 full periods (n=${nobs}, period=${period})`);

  const np = period, n = nobs;
  const W = n + 2 * np;
  const work = [0, 1, 2, 3, 4, 5, 6].map(() => new Float64Array(W));
  const trendArr = new Float64Array(n), season = new Float64Array(n), rw = new Float64Array(n).fill(1);
  let useRw = false;

  const ss = () => {
    const yy = work[0], seasonOut = work[1], work1 = work[2], work2 = work[3], work3 = work[4], work4 = season;
    for (let j = 0; j < np; j++) {
      const k = Math.floor((n - (j + 1)) / np) + 1;
      for (let i = 0; i < k; i++) work1[i] = yy[i * np + j];
      if (useRw) for (let i = 0; i < k; i++) work3[i] = rw[i * np + j];
      stlEss(work1, k, seasonal, isdeg, nsjump, useRw, work3, work2.subarray(1), work4);
      let xs = 0;
      const nright = Math.min(seasonal, k);
      work2[0] = stlEst(work1, k, seasonal, isdeg, xs, 1, nright, work4, useRw, work3);
      if (Number.isNaN(work2[0])) work2[0] = work2[1];
      xs = k + 1;
      const nleft = Math.max(1, k - seasonal + 1);
      work2[k + 1] = stlEst(work1, k, seasonal, isdeg, xs, nleft, k, work4, useRw, work3);
      if (Number.isNaN(work2[k + 1])) work2[k + 1] = work2[k];
      for (let m = 0; m < k + 2; m++) seasonOut[m * np + j] = work2[m];
    }
  };
  const fts = () => {
    const x = work[1], tr = work[2], wk = work[0];
    const nn = n + 2 * np;
    stlMa(x, nn, np, tr);
    stlMa(tr, nn - np + 1, np, wk);
    stlMa(wk, nn - 2 * np + 2, 3, tr);
  };
  const onestp = (inner) => {
    for (let j = 0; j < inner; j++) {
      for (let i = 0; i < n; i++) work[0][i] = y[i] - trendArr[i];
      ss();
      fts();
      stlEss(work[2], n, lowPass, ildeg, nljump, false, work[3], work[0], work[4]);
      for (let i = 0; i < n; i++) {
        season[i] = work[1][np + i] - work[0][i];
        work[0][i] = y[i] - season[i];
      }
      stlEss(work[0], n, trend, itdeg, ntjump, useRw, rw, trendArr, work[2]);
    }
  };
  const rwts = () => {
    const fit = work[0];
    for (let i = 0; i < n; i++) rw[i] = Math.abs(y[i] - fit[i]);
    const sorted = Float64Array.from(rw).sort();
    const mid0 = Math.floor(n / 2), mid1 = n - mid0 - 1;
    const cmad = 3.0 * (sorted[mid0] + sorted[mid1]);
    if (cmad === 0) { rw.fill(1); return; }
    const c9 = 0.999 * cmad, c1 = 0.001 * cmad;
    for (let i = 0; i < n; i++) {
      if (rw[i] <= c1) rw[i] = 1.0;
      else if (rw[i] <= c9) { const q = rw[i] / cmad; const t = 1.0 - q * q; rw[i] = t * t; }
      else rw[i] = 0.0;
    }
  };

  let k = 0;
  for (;;) {
    onestp(innerIter);
    k += 1;
    if (k > outerIter) break;
    for (let i = 0; i < n; i++) work[0][i] = trendArr[i] + season[i];
    rwts();
    useRw = true;
  }
  const resid = new Float64Array(n);
  for (let i = 0; i < n; i++) resid[i] = y[i] - season[i] - trendArr[i];
  return {
    seasonal: season, trend: trendArr, resid, weights: rw,
    config: { period, seasonal, trend, lowPass, seasonalDeg: isdeg, trendDeg: itdeg, lowPassDeg: ildeg, robust, seasonalJump: nsjump, trendJump: ntjump, lowPassJump: nljump, innerIter, outerIter },
  };
}

/**
 * R/Fortran-style speed-up jumps (ceil(window/10)), as recommended by Cleveland et al. 1990
 * and used by R stats::stl.  Pass the result into stl()/mstl() options.
 * @param {number} period @param {number} [seasonal=7]
 */
export function stlFastJumps(period, seasonal = 7) {
  let trend = Math.ceil((1.5 * period) / (1 - 1.5 / seasonal)); if (trend % 2 === 0) trend += 1;
  let lowPass = period + 1; if (lowPass % 2 === 0) lowPass += 1;
  return { seasonalJump: Math.ceil(seasonal / 10), trendJump: Math.ceil(trend / 10), lowPassJump: Math.ceil(lowPass / 10) };
}

/**
 * MSTL (statsmodels.tsa.seasonal.MSTL(...).fit()), no Box-Cox.  periods are sorted,
 * default windows 7+4i (11, 15, ...), periods >= n/2 are dropped (as statsmodels does).
 * stlOpts may contain per-period options through a function (period) => options.
 * @param {ArrayLike<number>} endog
 * @param {{periods:number[], windows?:number[], iterate?:number, stlOpts?:object|((p:number)=>object)}} opt
 * @returns {{seasonal:Float64Array[], periods:number[], windows:number[], trend:Float64Array, resid:Float64Array, weights:Float64Array}}
 */
export function mstl(endog, opt) {
  const y = Float64Array.from(endog);
  const nobs = y.length;
  let periods = [...opt.periods];
  let windows;
  if (opt.windows) {
    const pairs = periods.map((p, i) => [p, opt.windows[i]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    periods = pairs.map((p) => p[0]); windows = pairs.map((p) => p[1]);
  } else {
    windows = periods.map((_, i) => 7 + 4 * (i + 1));
    periods.sort((a, b) => a - b);
  }
  const keep = periods.filter((p) => p < nobs / 2);
  periods = keep; windows = windows.slice(0, keep.length);
  if (!periods.length) throw new Error('MSTL: no period shorter than half the series');
  const ns = periods.length;
  const iterate = ns === 1 ? 1 : (opt.iterate ?? 2);
  const seasonal = periods.map(() => new Float64Array(nobs));
  let deseas = y;
  let res = null;
  for (let it = 0; it < iterate; it++) {
    for (let i = 0; i < ns; i++) {
      const d2 = new Float64Array(nobs);
      for (let t = 0; t < nobs; t++) d2[t] = deseas[t] + seasonal[i][t];
      const extra = typeof opt.stlOpts === 'function' ? opt.stlOpts(periods[i], windows[i]) : (opt.stlOpts || {});
      res = stl(d2, { ...extra, period: periods[i], seasonal: windows[i] });
      seasonal[i] = res.seasonal;
      deseas = new Float64Array(nobs);
      for (let t = 0; t < nobs; t++) deseas[t] = d2[t] - seasonal[i][t];
    }
  }
  const resid = new Float64Array(nobs);
  for (let t = 0; t < nobs; t++) resid[t] = deseas[t] - res.trend[t];
  return { seasonal, periods, windows, trend: res.trend, resid, weights: res.weights };
}

/**
 * Strength of trend and seasonality (Wang, Smith & Hyndman 2006):
 * F = max(0, 1 - Var(R) / Var(component + R)).  0 = none, 1 = dominant.
 */
export function componentStrength(component, resid) {
  const s = new Float64Array(resid.length);
  for (let i = 0; i < s.length; i++) s[i] = component[i] + resid[i];
  const v = variance(s);
  return v > 0 ? Math.max(0, 1 - variance(resid) / v) : 0;
}

/* ------------------------------------------------------------------------------------------
 * 3. pyMannKendall: Mann-Kendall, Hamed-Rao modification, Theil-Sen slope
 * ---------------------------------------------------------------------------------------- */

function dropNaN(x) {
  const out = [];
  for (let i = 0; i < x.length; i++) { const v = x[i]; if (v != null && v === v) out.push(+v); }
  return out;
}

function mkScore(x) {
  const n = x.length;
  let s = 0;
  for (let k = 0; k < n - 1; k++) {
    const xk = x[k];
    for (let j = k + 1; j < n; j++) { const d = x[j] - xk; if (d > 0) s++; else if (d < 0) s--; }
  }
  return s;
}

function varianceS(x) {
  const n = x.length;
  const counts = new Map();
  for (const v of x) counts.set(v, (counts.get(v) || 0) + 1);
  let tie = 0;
  if (counts.size !== n) for (const tp of counts.values()) tie += tp * (tp - 1) * (2 * tp + 5);
  return (n * (n - 1) * (2 * n + 5) - tie) / 18;
}

function zScore(s, varS) {
  if (s > 0) return (s - 1) / Math.sqrt(varS);
  if (s < 0) return (s + 1) / Math.sqrt(varS);
  return 0;
}

function pValue(z, alpha) {
  const p = erfc(Math.abs(z) * SQRT1_2);   // = 2*(1-Phi(|z|)), without cancellation
  const h = Math.abs(z) > normPpf(1 - alpha / 2);
  const trend = z < 0 && h ? 'decreasing' : z > 0 && h ? 'increasing' : 'no trend';
  return { p, h, trend };
}

/**
 * Theil-Sen slope with Conover intercept (pymannkendall.sens_slope).  NaN allowed: pairs with
 * a NaN are ignored, time index = array position.
 * @param {ArrayLike<number>} x
 * @returns {{slope:number, intercept:number}}
 */
export function sensSlope(x) {
  const n = x.length;
  const idx = [];
  for (let i = 0; i < n; i++) if (x[i] != null && x[i] === x[i]) idx.push(i);
  const m = idx.length;
  if (m < 2) return { slope: NaN, intercept: NaN };   // pymannkendall: nanmedian(all-NaN) -> NaN
  const d = new Float64Array((m * (m - 1)) / 2);
  let k = 0;
  for (let a = 0; a < m - 1; a++) {
    const i = idx[a], xi = x[i];
    for (let b = a + 1; b < m; b++) { const j = idx[b]; d[k++] = (x[j] - xi) / (j - i); }
  }
  const slope = medianInPlace(d);
  const intercept = nanMedian(x) - medianInPlace(idx.slice()) * slope;
  return { slope, intercept };
}

/**
 * @typedef {{trend:'increasing'|'decreasing'|'no trend', h:boolean, p:number, z:number, Tau:number,
 *  s:number, var_s:number, slope:number, intercept:number, n:number}} MKResult
 */

/**
 * Original Mann-Kendall test (pymannkendall.original_test).
 * @param {ArrayLike<number>} xOld
 * @param {{alpha?:number}} [opt]
 * @returns {MKResult}
 */
export function mannKendall(xOld, opt = {}) {
  const alpha = opt.alpha ?? 0.05;
  const x = dropNaN(xOld);
  const n = x.length;
  if (n < 3) return { trend: 'no trend', h: false, p: NaN, z: NaN, Tau: NaN, s: NaN, var_s: NaN, slope: NaN, intercept: NaN, n };
  const s = mkScore(x);
  const varS = varianceS(x);
  const Tau = s / (0.5 * n * (n - 1));
  const z = zScore(s, varS);
  const { p, h, trend } = pValue(z, alpha);
  const { slope, intercept } = sensSlope(xOld);
  return { trend, h, p, z, Tau, s, var_s: varS, slope, intercept, n };
}

/** scipy.stats.rankdata(method='average') */
function rankAverage(x) {
  const n = x.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => x[a] - x[b]);
  const r = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && x[order[j + 1]] === x[order[i]]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[order[k]] = avg;
    i = j + 1;
  }
  return r;
}

/**
 * Modified Mann-Kendall test for autocorrelated data, Hamed & Rao (1998)
 * (pymannkendall.hamed_rao_modification_test).  Daily physiological series are strongly
 * autocorrelated, so this is the p-value to show; the original test is over-confident.
 * @param {ArrayLike<number>} xOld
 * @param {{alpha?:number, lag?:number|null}} [opt]
 * @returns {MKResult & {n_ns:number}}
 */
export function hamedRao(xOld, opt = {}) {
  const alpha = opt.alpha ?? 0.05;
  const x = dropNaN(xOld);
  const n = x.length;
  if (n < 4) return { ...mannKendall(xOld, opt), n_ns: NaN };
  const s = mkScore(x);
  let varS = varianceS(x);
  const Tau = s / (0.5 * n * (n - 1));
  const lag = opt.lag == null ? n : opt.lag + 1;
  const { slope, intercept } = sensSlope(xOld);
  const xd = new Float64Array(n);
  for (let i = 0; i < n; i++) xd[i] = x[i] - (i + 1) * slope;
  const I = rankAverage(xd);
  // acf (numpy correlate 'full' / n, normalised by lag 0)
  const mu = mean(I);
  const yv = new Float64Array(n);
  for (let i = 0; i < n; i++) yv[i] = I[i] - mu;
  let c0 = 0;
  for (let i = 0; i < n; i++) c0 += yv[i] * yv[i];
  const interval = normPpf(1 - alpha / 2) / Math.sqrt(n);
  let sni = 0;
  for (let i = 1; i < lag; i++) {
    let c = 0;
    for (let t = 0; t < n - i; t++) c += yv[t] * yv[t + i];
    const acf = c / c0;
    if (!(acf <= interval && acf >= -interval)) sni += (n - i) * (n - i - 1) * (n - i - 2) * acf;
  }
  const nNs = 1 + (2 / (n * (n - 1) * (n - 2))) * sni;
  varS = varS * nNs;
  const z = zScore(s, varS);
  const { p, h, trend } = pValue(z, alpha);
  return { trend, h, p, z, Tau, s, var_s: varS, slope, intercept, n, n_ns: nNs };
}

/* ------------------------------------------------------------------------------------------
 * Preprocessing helpers (bundle and raw Apple Health CSV -> regular daily series)
 * ---------------------------------------------------------------------------------------- */

const DAY_MS = 86400000;
const isoToUtcMs = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const msToIso = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Add `k` days to an ISO date. */
export const addDays = (d, k) => msToIso(isoToUtcMs(d) + k * DAY_MS);

function getPath(obj, path) {
  if (typeof path === 'function') return path(obj);
  let o = obj;
  for (const p of path.split('.')) { if (o == null) return undefined; o = o[p]; }
  return o;
}

/**
 * Build a regular (one value per calendar day) series from the Pulse bundle.
 * Missing days -> NaN.  Values outside [min,max] -> NaN.
 * @param {{d:string}[]} days bundle.days (sorted or not)
 * @param {string|((day:object)=>number|undefined)} pick e.g. 'steps', 'w.hrv', 'f.hrv'
 * @param {{from?:string, to?:string, min?:number, max?:number, where?:(day:object)=>boolean, trim?:boolean}} [opt]
 *   trim (default true) cuts leading/trailing NaN.
 * @returns {{start:string, dates:string[], values:Float64Array, nValid:number}}
 */
export function dailySeries(days, pick, opt = {}) {
  const rows = (days || []).filter((r) => r && r.d);
  if (!rows.length) return { start: null, dates: [], values: new Float64Array(0), nValid: 0 };
  let lo = Infinity, hi = -Infinity;
  const map = new Map();
  for (const r of rows) {
    if (opt.where && !opt.where(r)) continue;
    const v = getPath(r, pick);
    if (v == null || typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (opt.min != null && v < opt.min) continue;
    if (opt.max != null && v > opt.max) continue;
    const t = isoToUtcMs(r.d);
    if (opt.from && r.d < opt.from) continue;
    if (opt.to && r.d > opt.to) continue;
    map.set(t, v);
    if (t < lo) lo = t; if (t > hi) hi = t;
  }
  if (opt.trim === false) {
    for (const r of rows) { const t = isoToUtcMs(r.d); if ((!opt.from || r.d >= opt.from) && (!opt.to || r.d <= opt.to)) { if (t < lo) lo = t; if (t > hi) hi = t; } }
  }
  if (!(hi >= lo)) return { start: null, dates: [], values: new Float64Array(0), nValid: 0 };
  const n = Math.round((hi - lo) / DAY_MS) + 1;
  const values = new Float64Array(n).fill(NaN);
  const dates = new Array(n);
  for (let i = 0; i < n; i++) { const t = lo + i * DAY_MS; dates[i] = msToIso(t); const v = map.get(t); if (v != null) values[i] = v; }
  return { start: dates[0], dates, values, nValid: map.size };
}

/**
 * Linear interpolation of interior NaN, nearest value at the edges (STL/PELT need no gaps).
 * @param {ArrayLike<number>} x
 * @returns {{values:Float64Array, filled:number}}
 */
export function fillGaps(x) {
  const n = x.length;
  const out = Float64Array.from(x);
  let filled = 0, last = -1;
  for (let i = 0; i < n; i++) {
    if (out[i] === out[i]) {
      if (last === -1 && i > 0) { for (let k = 0; k < i; k++) out[k] = out[i]; filled += i; }
      else if (last >= 0 && i - last > 1) {
        for (let k = last + 1; k < i; k++) out[k] = out[last] + ((out[i] - out[last]) * (k - last)) / (i - last);
        filled += i - last - 1;
      }
      last = i;
    }
  }
  if (last === -1) return { values: out, filled: 0 };
  for (let k = last + 1; k < n; k++) { out[k] = out[last]; filled++; }
  return { values: out, filled };
}

/**
 * Calendar-bucket means (ISO week starting Monday, or calendar month), NaN skipped.
 * @param {string[]} dates @param {ArrayLike<number>} values @param {'week'|'month'} unit
 * @param {{minCount?:number}} [opt] buckets with fewer valid days become NaN
 * @returns {{keys:string[], values:Float64Array, counts:number[]}}
 */
export function bucketMeans(dates, values, unit, opt = {}) {
  const minCount = opt.minCount ?? 1;
  const keys = [], sums = [], counts = [];
  let cur = null;
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    let key;
    if (unit === 'month') key = d.slice(0, 7);
    else { const t = isoToUtcMs(d); const dow = (new Date(t).getUTCDay() + 6) % 7; key = msToIso(t - dow * DAY_MS); }
    if (key !== cur) { keys.push(key); sums.push(0); counts.push(0); cur = key; }
    const v = values[i];
    if (v === v) { sums[sums.length - 1] += v; counts[counts.length - 1]++; }
  }
  const out = new Float64Array(keys.length);
  for (let i = 0; i < keys.length; i++) out[i] = counts[i] >= minCount ? sums[i] / counts[i] : NaN;
  return { keys, values: out, counts };
}

/**
 * Parse an Apple Health record CSV (start,end,value,unit,source) exported by the Pulse
 * tooling.  Fast line splitter, no quoting support needed for these files.
 * @param {string} text
 * @returns {{start:string,end:string,value:string,unit:string,source:string}[]}
 */
export function parseHealthCsv(text) {
  const out = [];
  if (!text) return out;
  let pos = text.indexOf('\n') + 1;   // skip header
  while (pos > 0 && pos < text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    const line = text.slice(pos, nl).replace(/\r$/, '');
    pos = nl + 1;
    if (!line) continue;
    const c = line.split(',');
    out.push({ start: c[0], end: c[1], value: c[2], unit: c[3], source: c.slice(4).join(',') });
  }
  return out;
}

/**
 * Aggregate parsed CSV records into one value per LOCAL calendar day (date = first 10
 * characters of the local `start` timestamp).  Use `source` to keep a single device, which
 * avoids double counting when several devices record the same steps.
 * @param {{start:string,value:string,source:string}[]} rows
 * @param {{agg?:'sum'|'mean'|'min'|'max', source?:string|RegExp}} [opt]
 * @returns {{d:string, v:number}[]} sorted by date
 */
export function dailyFromRecords(rows, opt = {}) {
  const agg = opt.agg || 'sum';
  const m = new Map();
  for (const r of rows) {
    if (opt.source != null) {
      if (opt.source instanceof RegExp ? !opt.source.test(r.source) : r.source !== opt.source) continue;
    }
    const v = parseFloat(r.value);
    if (!Number.isFinite(v)) continue;
    const d = r.start.slice(0, 10);
    let a = m.get(d);
    if (!a) { a = { s: 0, c: 0, mn: Infinity, mx: -Infinity }; m.set(d, a); }
    a.s += v; a.c++; if (v < a.mn) a.mn = v; if (v > a.mx) a.mx = v;
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, a]) => ({
    d, v: agg === 'sum' ? a.s : agg === 'mean' ? a.s / a.c : agg === 'min' ? a.mn : a.mx,
  }));
}

/**
 * The analysed series, built from the bundle, so the validator and the UI use the same
 * inputs.  Each entry: {key, label, unit, device, pick, min, max}.
 */
export const SERIES = [
  { key: 'steps', label: 'Daily steps', unit: 'steps', device: 'phone/watch', pick: 'steps', min: 50, events: 'steps' },
  { key: 'sleep_whoop', label: 'Sleep (WHOOP)', unit: 'min', device: 'WHOOP', pick: 'w.asleep', min: 120, max: 900 },
  { key: 'sleep_fitbit', label: 'Sleep (Fitbit)', unit: 'min', device: 'Fitbit', pick: 'f.asleep', min: 120, max: 900 },
  { key: 'inbed_iphone', label: 'Time in bed (iPhone schedule)', unit: 'min', device: 'iPhone', pick: (r) => (r.sleepSrc === 'iPhone' ? r.inBedA : undefined), min: 120, max: 960, events: 'sleep' },
  { key: 'hrv_whoop', label: 'HRV (WHOOP, RMSSD)', unit: 'ms', device: 'WHOOP', pick: 'w.hrv', min: 5, max: 300 },
  { key: 'hrv_fitbit', label: 'HRV (Fitbit, RMSSD)', unit: 'ms', device: 'Fitbit', pick: 'f.hrv', min: 5, max: 300 },
  { key: 'rhr_whoop', label: 'Resting HR (WHOOP)', unit: 'bpm', device: 'WHOOP', pick: 'w.rhr', min: 25, max: 120 },
  { key: 'rhr_fitbit', label: 'Resting HR (Fitbit)', unit: 'bpm', device: 'Fitbit', pick: 'f.rhr', min: 25, max: 120 },
];

/**
 * Build every SERIES entry from a bundle.
 * @param {{days:object[]}} bundle
 * @returns {Record<string, {start:string, dates:string[], values:Float64Array, nValid:number, meta:object}>}
 */
export function buildSeries(bundle) {
  const days = (bundle && bundle.days) || [];
  const out = {};
  for (const s of SERIES) {
    const r = dailySeries(days, s.pick, { min: s.min, max: s.max });
    out[s.key] = { ...r, meta: s };
  }
  return out;
}

/* ------------------------------------------------------------------------------------------
 * High-level analysis for the UI
 * ---------------------------------------------------------------------------------------- */

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const r0 = (v) => (Number.isFinite(v) ? Math.round(v) : null);
const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
const sig = (v) => (Number.isFinite(v) ? Number(v.toPrecision(3)) : null);

/**
 * Change points of a daily series: PELT (l2, BIC penalty) on the gap-filled series.
 * @param {{dates:string[], values:Float64Array}} series
 * @param {{minSize?:number, beta?:number, jump?:number, events?:{date:string,label:string}[]}} [opt]
 */
export function detectChangepoints(series, opt = {}) {
  const n = series.values.length;
  const minSize = opt.minSize ?? 30;
  if (n < 2 * minSize + 1) return { changepoints: [], penalty: null, note: 'series too short' };
  const { values: y } = fillGaps(series.values);
  const pen = bicPenalty(y, { beta: opt.beta });
  const bkps = pelt(y, { pen: pen.pen, model: 'l2', minSize, jump: opt.jump ?? 1 });
  const segs = segmentStats(series.values, bkps);
  const cps = [];
  for (let i = 1; i < segs.length; i++) {
    const a = segs[i - 1], b = segs[i];
    const date = series.dates[b.start];
    const ev = (opt.events || []).find((e) => Math.abs((isoToUtcMs(e.date) - isoToUtcMs(date)) / DAY_MS) <= 7);
    cps.push({
      date, index: b.start, before: sig(a.mean), after: sig(b.mean),
      deltaPct: r1((100 * (b.mean - a.mean)) / Math.abs(a.mean)),
      nearEvent: ev ? ev.label : undefined,
    });
  }
  return {
    changepoints: cps,
    segments: segs.map((s) => ({ from: series.dates[s.start], to: series.dates[s.end - 1], mean: sig(s.mean), days: s.n })),
    penalty: { kind: 'BIC 2*sigma^2*ln(n)', sigma: sig(pen.sigma), value: sig(pen.pen), minSize },
  };
}

/**
 * Trend tests for a daily series: Theil-Sen slope + Hamed-Rao modified Mann-Kendall on the
 * last `windowDays` days, and on monthly means over the full history.
 */
export function trendTests(series, opt = {}) {
  const windowDays = opt.windowDays ?? 90;
  const out = {};
  const v = series.values;
  if (v.length >= 10) {
    const tail = v.slice(Math.max(0, v.length - windowDays));
    const valid = tail.filter((x) => x === x).length;
    if (valid >= 10) {
      const t = hamedRao(tail);
      out.recent = { days: tail.length, valid, to: series.dates[series.dates.length - 1], slopePerWeek: sig(t.slope * 7), p: sig(t.p), tau: r3(t.Tau), trend: t.trend, test: 'Hamed-Rao MK' };
    }
  }
  const mo = bucketMeans(series.dates, v, 'month', { minCount: 10 });
  if (mo.values.filter((x) => x === x).length >= 6) {
    const t = hamedRao(mo.values);
    out.monthly = { months: mo.keys.length, slopePerYear: sig(t.slope * 12), p: sig(t.p), tau: r3(t.Tau), trend: t.trend, test: 'Hamed-Rao MK on monthly means' };
  }
  return out;
}

/**
 * Weekly (and, when >= 2 years of data, yearly) seasonal profile via STL / MSTL.
 */
export function seasonalProfile(series, opt = {}) {
  const n = series.values.length;
  if (n < 28) return null;
  const { values: y, filled } = fillGaps(series.values);
  const withYear = n >= 2 * 365 + 1 && opt.yearly !== false;
  // robust STL (15 outer iterations) on the short weekly fits; the 7-year MSTL uses the
  // non-robust fit (its 609-day trend window already damps single outlier days) to stay fast.
  const robust = opt.robust ?? !withYear;
  let res, weekly, yearly = null;
  if (withYear) {
    res = mstl(y, { periods: [7, 365], stlOpts: (p, w) => ({ robust, ...stlFastJumps(p, w) }) });
    weekly = res.seasonal[0]; yearly = res.seasonal[1];
  } else {
    res = stl(y, { period: 7, robust });
    weekly = res.seasonal;
  }
  // day-of-week profile: mean weekly component per weekday over the last 365 days
  const from = Math.max(0, n - 365);
  const dowSum = new Array(7).fill(0), dowCnt = new Array(7).fill(0);
  for (let i = from; i < n; i++) {
    const dow = (new Date(isoToUtcMs(series.dates[i])).getUTCDay() + 6) % 7;
    dowSum[dow] += weekly[i]; dowCnt[dow]++;
  }
  const profile = dowSum.map((s, i) => ({ dow: DOW[i], effect: sig(s / (dowCnt[i] || 1)) }));
  const effects = profile.map((p) => p.effect);
  const out = {
    method: withYear ? `MSTL periods 7+365${robust ? ' (robust)' : ''}` : `STL period 7${robust ? ' (robust)' : ''}`,
    filledDays: filled,
    weekly: {
      profile,
      amplitude: sig(Math.max(...effects) - Math.min(...effects)),
      highest: profile[effects.indexOf(Math.max(...effects))].dow,
      lowest: profile[effects.indexOf(Math.min(...effects))].dow,
      strength: r3(componentStrength(weekly, res.resid)),
    },
    trendStrength: r3(componentStrength(res.trend, res.resid)),
  };
  if (yearly) {
    const mSum = new Array(12).fill(0), mCnt = new Array(12).fill(0);
    for (let i = 0; i < n; i++) { const m = +series.dates[i].slice(5, 7) - 1; mSum[m] += yearly[i]; mCnt[m]++; }
    const byMonth = mSum.map((s, i) => ({ month: MONTHS[i], effect: sig(s / (mCnt[i] || 1)) }));
    const e = byMonth.map((b) => b.effect);
    out.yearly = {
      byMonth, amplitude: sig(Math.max(...e) - Math.min(...e)),
      peak: byMonth[e.indexOf(Math.max(...e))].month, trough: byMonth[e.indexOf(Math.min(...e))].month,
      strength: r3(componentStrength(yearly, res.resid)),
    };
  }
  // trend sampled weekly for a sparkline
  const tr = [];
  for (let i = 0; i < n; i += 7) tr.push(sig(res.trend[i]));
  out.trend = { start: series.dates[0], everyDays: 7, values: tr, now: sig(res.trend[n - 1]), yearAgo: n > 365 ? sig(res.trend[n - 366]) : null };
  return out;
}

function deviceEvents(days) {
  const ev = [];
  let prevSrc = null;
  for (const r of days || []) {
    if (r.sleepSrc && r.sleepSrc !== prevSrc && prevSrc != null) {
      if (!ev.some((e) => e.label === `sleep source -> ${r.sleepSrc}`)) ev.push({ date: r.d, label: `sleep source -> ${r.sleepSrc}`, kind: 'sleep' });
    }
    if (r.sleepSrc) prevSrc = r.sleepSrc;
  }
  const firstF = (days || []).find((r) => r.f && r.f.steps != null);
  if (firstF) ev.push({ date: firstF.d, label: 'Fitbit starts counting steps (wrist > pocket)', kind: 'steps' });
  const firstW = (days || []).find((r) => r.w && r.w.hrv != null);
  if (firstW) ev.push({ date: firstW.d, label: 'WHOOP starts', kind: 'whoop' });
  return ev;
}

const CAVEATS = {
  steps: 'Steps came from the iPhone until Nov 2026 (only counted when the phone is carried) and from the Fitbit wrist tracker after; a level shift at that switch is partly the device.',
  sleep_whoop: 'WHOOP sleep = total asleep time from its own staging; not comparable 1:1 with Fitbit or the iPhone schedule.',
  sleep_fitbit: 'Fitbit sleep starts Nov 2026: too short for yearly patterns; changepoints need >= 2 x 14 days.',
  inbed_iphone: 'iPhone "in bed" is the Bedtime schedule / phone usage window, not measured sleep.',
  hrv_whoop: 'WHOOP HRV = RMSSD weighted towards the last slow-wave sleep; do not mix with Fitbit values.',
  hrv_fitbit: 'Fitbit HRV = mean RMSSD of 5-min windows during sleep; ~1 month only.',
  rhr_whoop: 'WHOOP resting HR is measured during sleep.',
  rhr_fitbit: 'Fitbit resting HR blends sleep and calm daytime periods; usually a few bpm above WHOOP.',
};

/**
 * One-stop analysis for the UI.
 * @param {{days:object[]}|object[]} input the Pulse bundle (or its days array)
 * @param {{keys?:string[]}} [opt] subset of SERIES keys
 * @returns {object} compact JSON: per series {changepoints, seasonality, trend, explain, caveat}
 */
export function summarize(input, opt = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const days = Array.isArray(input) ? input : (input && input.days) || [];
  const out = { generated: new Date().toISOString(), sources: SOURCES.map((s) => s.repo), series: {} };
  if (!days.length) { out.note = 'no data'; return out; }
  const sorted = days.filter((r) => r && r.d).slice().sort((a, b) => (a.d < b.d ? -1 : 1));
  const events = deviceEvents(sorted);
  out.events = events;
  const all = buildSeries({ days: sorted });
  const keys = opt.keys || SERIES.map((s) => s.key);
  for (const key of keys) {
    const s = all[key];
    if (!s || s.nValid < 14) { out.series[key] = { label: SERIES.find((x) => x.key === key)?.label, n: s ? s.nValid : 0, note: 'not enough data (< 14 days)' }; continue; }
    const meta = s.meta;
    const long = s.values.length >= 365;
    const cp = detectChangepoints(s, { minSize: long ? 30 : 14, events: events.filter((e) => e.kind === meta.events) });
    const tt = trendTests(s, { windowDays: 90 });
    let seas = null;
    try { seas = seasonalProfile(s); } catch (e) { seas = { error: String(e.message || e) }; }
    const res = {
      label: meta.label, unit: meta.unit, device: meta.device,
      from: s.dates[0], to: s.dates[s.dates.length - 1], days: s.values.length, valid: s.nValid,
      changepoints: cp.changepoints, segments: cp.segments, penalty: cp.penalty,
      trend: tt, seasonality: seas, caveat: CAVEATS[key],
    };
    res.explain = explain(meta, res);
    out.series[key] = res;
  }
  out.ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  return out;
}

function explain(meta, r) {
  const parts = [];
  const u = meta.unit;
  if (r.changepoints.length) {
    const big = r.changepoints.slice().sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct))[0];
    parts.push(`${r.changepoints.length} lasting shift${r.changepoints.length > 1 ? 's' : ''} found; the biggest on ${big.date} (${big.before} -> ${big.after} ${u}, ${big.deltaPct > 0 ? '+' : ''}${big.deltaPct}%).`);
  } else parts.push('No lasting shift in level detected.');
  const rec = r.trend.recent;
  if (rec) parts.push(rec.trend === 'no trend' ? `${rec.days} days to ${rec.to}: no significant trend (p=${rec.p}).` : `${rec.days} days to ${rec.to}: ${rec.trend} by ${Math.abs(rec.slopePerWeek)} ${u}/week (p=${rec.p}).`);
  const mo = r.trend.monthly;
  if (mo && mo.trend !== 'no trend') parts.push(`Long-term: ${mo.trend} by ${Math.abs(mo.slopePerYear)} ${u}/year over ${mo.months} months (p=${mo.p}).`);
  const w = r.seasonality && r.seasonality.weekly;
  if (w) parts.push(`Weekly rhythm: highest on ${w.highest}, lowest on ${w.lowest} (swing ${w.amplitude} ${u}).`);
  const yv = r.seasonality && r.seasonality.yearly;
  if (yv) parts.push(`Yearly rhythm peaks in ${yv.peak}, lowest in ${yv.trough}.`);
  return parts.join(' ');
}
