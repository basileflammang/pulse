// Engine pipeline invariants: harmonise -> addBaselines -> addLoad -> addReadiness.
import * as E from "../../js/engine.js";
import { test, run, ok, eq, close, noBadNumbers, pipeline, realDays, synthDays, junkDays, edgeCases, addDays } from "./_lib.mjs";

const SCORE_KEYS = ["readiness", "hrvZ", "rhrZ", "respZ", "asleepZ", "skinZ", "spo2Z", "tempZ", "load", "acute", "chronic", "acwr", "ctl", "atl", "tsb", "hrvBase", "rhrBase", "hrv7", "hrvNormLo", "hrvNormHi"];
const DEVICES = new Set(["whoop", "fitbit", "phone"]);

function checkInvariants(H, model, label) {
  for (let i = 0; i < H.length; i++) {
    const h = H[i];
    ok(typeof h.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.d), `${label}: bad date at ${i}`);
    if (i) ok(H[i - 1].d < h.d, `${label}: not strictly sorted / duplicate at ${h.d}`);
    ok(DEVICES.has(h.device), `${label}: unknown device ${h.device}`);
    for (const k of SCORE_KEYS) {
      const v = h[k];
      ok(v === undefined || v === null || (typeof v === "number" && Number.isFinite(v)), `${label}: ${h.d}.${k} = ${v}`);
    }
    if (h.readiness != null) ok(Number.isInteger(h.readiness) && h.readiness >= 1 && h.readiness <= 99, `${label}: readiness ${h.readiness} on ${h.d}`);
    for (const k of ["hrvZ", "rhrZ", "respZ", "asleepZ", "skinZ", "spo2Z"]) if (h[k] != null) ok(h[k] >= -3 && h[k] <= 3, `${label}: ${k} not clipped (${h[k]})`);
    if (h.load != null) ok(h.load >= 0 && h.load <= 21, `${label}: load ${h.load} outside 0-21`);
    for (const k of ["on", "off"]) ok(h[k] == null || typeof h[k] === "string", `${label}: ${k} not a string`);
    ok(h.hr24 === null || (Array.isArray(h.hr24) && h.hr24.length === 24), `${label}: hr24 shape on ${h.d}`);
  }
  ok(model && Array.isArray(model.weights) && model.weights.length === 6, `${label}: model weights`);
  noBadNumbers(model.weights, `${label} model.weights`);
}

test("real data: one row per day, sorted, no NaN in scores, readiness 1-99", () => {
  const days = realDays();
  const { H, model } = pipeline(days);
  eq(H.length, new Set(days.map((d) => d.d)).size, "row count");
  checkInvariants(H, model, "real");
  ok(model.learned && model.n >= 300 && model.r2 > 0.6, `readiness model weak: n=${model.n} r2=${model.r2}`);
  const W = H.filter((h) => h.device === "whoop"), F = H.filter((h) => h.device === "fitbit");
  ok(W.length > 350 && F.length >= 20, `device split whoop ${W.length} fitbit ${F.length}`);
  const ready = H.filter((h) => h.readiness != null).length;
  ok(ready > 300, `readiness on ${ready} days`);
  // sane physiology for this user (sleeping RHR ~40-50, HRV ~60-120 ms on WHOOP)
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  const rhr = med(W.map((h) => h.rhr).filter(E.isNum)), hrv = med(W.map((h) => h.hrv).filter(E.isNum));
  ok(rhr > 35 && rhr < 60, `WHOOP median RHR ${rhr}`);
  ok(hrv > 40 && hrv < 150, `WHOOP median HRV ${hrv}`);
}, { needsData: true });

test("real data: z-scores use same-device history only (recomputed independently)", () => {
  const { H } = pipeline(realDays());
  let checked = 0;
  const median = (a) => {
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  for (let i = 0; i < H.length; i++) {
    const h = H[i];
    if (!E.isNum(h.rhr)) continue;
    const prev = [];
    for (let j = i - 1; j >= 0 && h.t - H[j].t <= 60 * E.DAY; j--) if (H[j].device === h.device && E.isNum(H[j].rhr)) prev.push(H[j].rhr);
    if (prev.length < 14) {
      ok(h.rhrZ === undefined, `rhrZ present with only ${prev.length} same-device nights on ${h.d}`);
      continue;
    }
    close(h.rhrBase, median(prev), 1e-9, `rhrBase ${h.d}`);
    checked++;
  }
  ok(checked > 300, `checked ${checked}`);
  // the first Fitbit nights must be calibrating, not z-scored against WHOOP
  const firstFitbit = H.findIndex((h) => h.device === "fitbit" && E.isNum(h.hrv));
  ok(firstFitbit > 0, "found the device switch");
  for (let k = firstFitbit; k < firstFitbit + 10 && k < H.length; k++) ok(H[k].hrvZ === undefined && H[k].rhrZ === undefined, `Fitbit night ${H[k].d} z-scored before 14 Fitbit nights`);
}, { needsData: true });

test("synthetic device switch: WHOOP 80 ms -> Fitbit 40 ms is not a 'crash' in z", () => {
  const days = [...synthDays({ n: 100, kind: "whoop", start: "2025-01-01" }), ...synthDays({ n: 40, kind: "fitbit", start: "2025-04-11", seed: 5 })];
  for (const x of days) if (x.f) x.f.hrvDeep = x.f.hrvDeep / 2; // Fitbit reads half as high
  const { H, model } = pipeline(days);
  checkInvariants(H, model, "switch");
  const fb = H.filter((h) => h.device === "fitbit" && E.isNum(h.hrvZ));
  ok(fb.length >= 20, `fitbit z-scored nights ${fb.length}`);
  const m = fb.reduce((s, h) => s + h.hrvZ, 0) / fb.length;
  ok(Math.abs(m) < 1, `mean Fitbit hrvZ ${m.toFixed(2)} should be ~0 (per-device baseline)`);
  ok(fb.every((h) => h.hrvBase < 60), "Fitbit baseline built from Fitbit nights only");
});

test("harmonise: unsorted input, duplicates, nulls and bad dates -> one sorted row per day", () => {
  const days = synthDays({ n: 30, kind: "whoop" });
  const shuffled = [...days].reverse();
  shuffled.splice(5, 0, null, { d: "not-a-date" }, { nope: 1 });
  shuffled.push({ ...days[3], steps: 4242 });
  const H = E.harmonise(shuffled);
  eq(H.length, 30, "rows");
  for (let i = 1; i < H.length; i++) ok(H[i - 1].d < H[i].d, "sorted");
  eq(H.find((h) => h.d === days[3].d).steps, 4242, "later duplicate wins");
  eq(E.harmonise(undefined).length, 0, "undefined input");
});

test("harmonise: junk values never leak as strings/NaN into numeric fields", () => {
  const H = E.harmonise(junkDays());
  const numeric = ["hrv", "rhr", "asleep", "resp", "spo2", "steps", "kcalActive", "km", "flights", "weight", "wk", "wkMin", "strain", "rec", "load"];
  for (const h of H) for (const k of numeric) ok(h[k] == null || (typeof h[k] === "number" && Number.isFinite(h[k])), `${h.d}.${k} = ${JSON.stringify(h[k])}`);
  for (const h of H) ok(h.on == null || /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(h.on), `on = ${h.on}`);
});

test("edge cases: pipeline + engine helpers never throw and never emit NaN scores", () => {
  for (const [name, days] of Object.entries(edgeCases())) {
    const { H, model } = pipeline(days);
    checkInvariants(H, model, name);
    E.alerts(H);
    E.drivers(H).forEach((d) => ok(Number.isFinite(d.value), `${name}: driver r ${d.value}`));
    E.weekdayPattern(H);
    E.deviceComparison(H);
    const st = E.sleepStats(H);
    ok(typeof E.clock(st.onset) === "string", "clock() formats missing values");
    const sri = E.sleepRegularityIndex(H);
    ok(sri === null || (sri >= -100 && sri <= 100), `${name}: SRI ${sri}`);
  }
});

test("phone-only history: no readiness, no z-scored HRV, steps still present", () => {
  const { H } = pipeline(synthDays({ n: 200, kind: "phone" }));
  ok(H.every((h) => h.device === "phone" && h.readiness == null && h.hrvZ == null), "phone rows carry no recovery scores");
  ok(H.filter((h) => E.isNum(h.steps)).length === 200, "steps kept");
});

test("readiness fallback weights are used (and bounded) with < 40 WHOOP recovery days", () => {
  const { H, model } = pipeline(synthDays({ n: 50, kind: "whoop" }));
  ok(!model.learned, "should not learn from ~35 rows");
  ok(H.some((h) => h.readiness != null), "fallback still scores days");
  checkInvariants(H, model, "fallback");
});

test("addLoad: Fitbit AZM is mapped onto the WHOOP strain scale and flagged as estimated", () => {
  const days = [...synthDays({ n: 90, kind: "whoop" }), ...synthDays({ n: 30, kind: "fitbit", start: addDays("2025-01-01", 90), seed: 11 })];
  const { H } = pipeline(days);
  const est = H.filter((h) => h.loadEstimated);
  eq(est.length, 30, "estimated days");
  ok(est.every((h) => h.load >= 0 && h.load <= 21), "estimated load on the 0-21 scale");
  ok(H.filter((h) => h.device === "whoop").every((h) => !h.loadEstimated), "WHOOP strain not estimated");
});

test("NightSignal flags need two consecutive elevated nights on the same device", () => {
  const days = synthDays({ n: 40, kind: "whoop" });
  days.forEach((x) => (x.w.rhr = 44));
  days[30].w.rhr = 50;
  days[31].w.rhr = 50;
  days[35].w.rhr = 50; // single night: no flag
  const { H } = pipeline(days);
  eq(H[30].nightSignal, null, "first elevated night");
  eq(H[31].nightSignal, "red", "second elevated night");
  eq(H[35].nightSignal, null, "isolated night");
});

await run(import.meta.url);
