// Tiny zero-dependency test harness for Pulse (node >= 20).
//   node tools/tests/<file>.test.mjs [path/to/pulse_history.json]
// The private history file is only ever read from the path given in argv[2] or $PULSE_DATA.
// Nothing here writes it anywhere; tests that need it are skipped when it is not given.

import fs from "node:fs";
import path from "node:path";
import * as E from "../../js/engine.js";

const TESTS = [];
export function test(name, fn, { needsData = false } = {}) {
  TESTS.push({ name, fn, needsData });
}

export const DATA_PATH = process.argv[2] || process.env.PULSE_DATA || null;
export const hasData = () => !!DATA_PATH && fs.existsSync(DATA_PATH);

let _raw = null;
/** The private history bundle (parsed once per process). Deep-copy before mutating. */
export function realBundle() {
  if (!hasData()) throw new Error("no data path");
  if (!_raw) _raw = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  return _raw;
}
export const realDays = () => structuredClone(realBundle().days || []);

/** The exact pipeline app.js runs. */
export function pipeline(days) {
  const H = E.addLoad(E.addBaselines(E.harmonise(days)));
  const model = E.addReadiness(H);
  return { H, model };
}

// ------------------------------------------------------------------ assertions

export class AssertionError extends Error {}
export function ok(cond, msg = "assertion failed") {
  if (!cond) throw new AssertionError(msg);
}
export function eq(a, b, msg = "") {
  if (a !== b) throw new AssertionError(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
export function close(a, b, tol, msg = "") {
  if (!(typeof a === "number" && Math.abs(a - b) <= tol)) throw new AssertionError(`${msg} expected ${b} ± ${tol}, got ${a}`);
}
export function throws(fn, msg = "expected a throw") {
  try {
    fn();
  } catch (_) {
    return;
  }
  throw new AssertionError(msg);
}
export async function rejects(p, msg = "expected a rejection") {
  try {
    await p;
  } catch (_) {
    return;
  }
  throw new AssertionError(msg);
}

/**
 * Walks any value and returns the paths of NaN / ±Infinity numbers (functions, DOM-ish objects
 * and cycles are skipped). Use to prove no NaN leaks into what the UI shows.
 */
export function badNumbers(v, { limit = 10, skip = [] } = {}) {
  const out = [];
  const seen = new WeakSet();
  const walk = (x, p, depth) => {
    if (out.length >= limit || depth > 12) return;
    if (typeof x === "number") {
      if (!Number.isFinite(x)) out.push(`${p}=${x}`);
      return;
    }
    if (!x || typeof x !== "object") return;
    if (seen.has(x)) return;
    seen.add(x);
    if (x instanceof Map) {
      for (const [k, val] of x) walk(val, `${p}<${k}>`, depth + 1);
      return;
    }
    for (const k of Object.keys(x)) {
      if (skip.includes(k)) continue;
      walk(x[k], `${p}.${k}`, depth + 1);
    }
  };
  walk(v, "$", 0);
  return out;
}
export function noBadNumbers(v, label = "value", opts) {
  const b = badNumbers(v, opts);
  if (b.length) throw new AssertionError(`${label} has non-finite numbers: ${b.slice(0, 5).join(", ")}`);
}

/** Runs fn while capturing console.warn / console.error (modules use them for swallowed errors). */
export async function captureConsole(fn) {
  const logs = [];
  const w = console.warn, e = console.error;
  console.warn = (...a) => logs.push(["warn", a.map(String).join(" ")]);
  console.error = (...a) => logs.push(["error", a.map(String).join(" ")]);
  try {
    const result = await fn();
    return { result, logs };
  } finally {
    console.warn = w;
    console.error = e;
  }
}

export const time = (fn) => {
  const t0 = performance.now();
  const r = fn();
  return [r, performance.now() - t0];
};

// ------------------------------------------------------------------ synthetic data

/** Deterministic PRNG (mulberry32). */
export function prng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pad = (n) => String(n).padStart(2, "0");
export const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const clock = (d, min) => {
  // minutes after local midnight of day d (may be negative = previous evening) -> "YYYY-MM-DD HH:MM:SS"
  const day = min < 0 ? addDays(d, -1) : d;
  const m = ((min % 1440) + 1440) % 1440;
  return `${day} ${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`;
};

/**
 * Fake day objects shaped like the real bundle. kind: 'phone' | 'whoop' | 'fitbit'.
 * Physiology is mildly realistic: late bedtimes lower HRV and raise RHR.
 */
export function synthDays({ n = 60, kind = "whoop", start = "2025-01-01", seed = 7 } = {}) {
  const r = prng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = addDays(start, i);
    const day = { d, steps: Math.round(6000 + r() * 9000), km: +(4 + r() * 6).toFixed(2), akcal: Math.round(300 + r() * 500), wk: r() < 0.4 ? 1 : 0, wkMin: 0, wkTypes: "" };
    if (day.wk) {
      day.wkMin = 45;
      day.wkTypes = r() < 0.5 ? "Squash" : "Strength";
    }
    const bed = -60 + Math.round(r() * 180); // 23:00 .. 02:00
    const sleep = Math.round(420 + r() * 90 - (bed > 60 ? 30 : 0));
    const hrv = Math.round(85 - (bed - 30) * 0.08 + (r() - 0.5) * 30);
    const rhr = Math.round(44 + (bed - 30) * 0.02 + (r() - 0.5) * 6);
    if (kind === "whoop") {
      day.w = {
        rec: Math.max(1, Math.min(99, Math.round(60 + (hrv - 85) * 1.2 - (rhr - 44) * 2))), hrv, rhr,
        skin: +(33.5 + (r() - 0.5)).toFixed(2), spo2: +(95 + r() * 2).toFixed(1), strain: +(4 + r() * 14).toFixed(1),
        resp: +(14 + r()).toFixed(1), asleep: sleep, inBed: sleep + 30, light: Math.round(sleep * 0.5), deep: Math.round(sleep * 0.2),
        rem: Math.round(sleep * 0.3), awake: 30, need: 500, on: clock(d, bed), off: clock(d, bed + sleep + 30),
      };
      if (i % 5 === 0) day.j = { "Have any alcoholic drinks?": r() < 0.3 };
    } else if (kind === "fitbit") {
      const on = new Date(Date.parse(clock(d, bed).replace(" ", "T"))).toISOString();
      const off = new Date(Date.parse(clock(d, bed + sleep + 30).replace(" ", "T"))).toISOString();
      day.f = {
        steps: day.steps, azmFat: Math.round(r() * 40), azmCardio: Math.round(r() * 20), azmPeak: Math.round(r() * 5), kcal: 2600,
        rhr: rhr + 3, rhrNight: rhr, hrv: hrv * 0.6, hrvDeep: hrv, spo2: 96, resp: 14.5, temp: 0.1 * (r() - 0.5), tempBase: 0,
        on, off, asleep: sleep, inBed: sleep + 30, awake: 30, light: Math.round(sleep * 0.5), deep: Math.round(sleep * 0.2), rem: Math.round(sleep * 0.3),
        workouts: day.wk ? [{ type: "squash", kind: "racket", start: on, min: 45, kcal: 500, avgHr: 150, azm: 40, hrz: [5, 10, 20, 10], src: "fitbit" }] : undefined,
      };
    }
    out.push(day);
  }
  return out;
}

/** Day objects with every kind of junk value the parsers might meet. */
export function junkDays(n = 40, start = "2025-03-01") {
  const junk = [NaN, "abc", null, undefined, Infinity, -Infinity, "", {}, [], "12", true];
  const days = synthDays({ n, kind: "whoop", start, seed: 3 });
  days.forEach((x, i) => {
    const j = junk[i % junk.length];
    x.steps = j;
    x.respA = j;
    x.akcal = j;
    x.km = j;
    x.wk = i % 3 ? j : x.wk;
    x.weight = j;
    if (i % 4 === 0) x.w.hrv = j;
    if (i % 6 === 0) x.w.rhr = j;
    if (i % 7 === 0) x.w.on = j;
    if (i % 8 === 0) x.w.strain = j;
    if (i % 9 === 0) x.w.asleep = j;
    if (i % 10 === 0) x.hr24 = j;
    if (i % 11 === 0) x.stages = [["bad", "worse", "deep"]];
  });
  // fitbit tail with junk too
  const fb = synthDays({ n: 20, kind: "fitbit", start: addDays(start, n), seed: 4 });
  fb.forEach((x, i) => {
    x.f.hrvDeep = junk[i % junk.length];
    x.f.on = i % 5 === 0 ? "not a date" : x.f.on;
    x.f.workouts = i % 4 === 0 ? "nope" : x.f.workouts;
  });
  return [...days, ...fb];
}

/** Named edge-case datasets (days arrays). Real-data subsets are added when data is present. */
export function edgeCases() {
  const cases = {
    empty: [],
    "5 days": synthDays({ n: 5, kind: "whoop" }),
    "1 day": synthDays({ n: 1, kind: "fitbit" }),
    "phone-only": synthDays({ n: 400, kind: "phone", start: "2022-01-01" }),
    "whoop-only": synthDays({ n: 150, kind: "whoop" }),
    "fitbit-only": synthDays({ n: 60, kind: "fitbit" }),
    "whoop->fitbit": [...synthDays({ n: 120, kind: "whoop", start: "2025-01-01" }), ...synthDays({ n: 40, kind: "fitbit", start: "2025-05-01", seed: 9 })],
    "junk fields": junkDays(),
    "bare days": Array.from({ length: 30 }, (_, i) => ({ d: addDays("2025-01-01", i) })),
  };
  if (hasData()) {
    const all = realDays();
    cases["real: phone era only"] = all.filter((x) => x.d < "2025-09-01");
    cases["real: whoop era only"] = all.filter((x) => x.d >= "2025-09-11" && x.d < "2026-11-04");
    cases["real: fitbit era only"] = all.filter((x) => x.d >= "2026-11-04");
    cases["real: last 5 days"] = all.slice(-5);
  }
  return cases;
}

// ------------------------------------------------------------------ runner

export async function run(file) {
  const name = path.basename(file || process.argv[1]);
  let pass = 0, fail = 0, skip = 0;
  for (const tc of TESTS) {
    if (tc.needsData && !hasData()) {
      skip++;
      console.log(`  SKIP ${tc.name} (no data path: pass it as argv or PULSE_DATA)`);
      continue;
    }
    const t0 = performance.now();
    try {
      await tc.fn();
      pass++;
      console.log(`  ok   ${tc.name} (${Math.round(performance.now() - t0)} ms)`);
    } catch (e) {
      fail++;
      console.log(`  FAIL ${tc.name}\n       ${(e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n       ") : e)}`);
    }
  }
  console.log(`${name}: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exitCode = fail ? 1 : 0;
  return { pass, fail, skip };
}
