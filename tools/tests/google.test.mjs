// Google Health API parsers (pure functions in js/google.js), on synthetic API responses.
// Runs in a fixed time zone so "local hour" assertions are deterministic.
process.env.TZ = "Europe/Luxembourg";
import * as G from "../../js/google.js";
import { test, run, ok, eq, noBadNumbers } from "./_lib.mjs";

test("secs: '780s' | '780' | 780 -> 780, junk -> undefined", () => {
  eq(G.secs("780s"), 780);
  eq(G.secs("780"), 780);
  eq(G.secs(780), 780);
  for (const j of [undefined, null, "", "abc", "s", NaN, {}]) eq(G.secs(j), undefined, `secs(${String(j)})`);
});

test("toLocalIso: applies utcOffset, falls back to device zone, rejects junk", () => {
  eq(G.toLocalIso("2026-12-03T00:20:00Z", "3600s"), "2026-12-03T01:20:00+01:00");
  eq(G.toLocalIso("2026-12-03T00:20:00Z", "-18000s"), "2026-12-02T19:20:00-05:00");
  eq(G.toLocalIso("2026-12-03T00:20:00Z", "19800s"), "2026-12-03T05:50:00+05:30", "half-hour zone");
  eq(G.toLocalIso("2026-07-03T00:20:00Z"), "2026-07-03T02:20:00+02:00", "summer time from device zone");
  eq(G.toLocalIso("2026-01-03T00:20:00Z"), "2026-01-03T01:20:00+01:00", "winter time from device zone");
  for (const j of [undefined, null, "", "nope"]) eq(G.toLocalIso(j, "3600s"), null, `junk ${j}`);
  // round trip: the ISO string with offset parses back to the same instant
  const z = "2026-03-29T00:30:00Z";
  eq(Date.parse(G.toLocalIso(z)), Date.parse(z), "round trip across the DST switch");
});

test("kindOf: cross-device activity categories", () => {
  const cases = [
    [["SQUASH"], "racket"], [["tennis"], "racket"], [["treadmill_walk"], "walk"], [["Walking"], "walk"], [["Treadmill run"], "run"],
    [["Running"], "run"], [["Weightlifting"], "strength"], [["Functional Strength Training"], "strength"], [["HIIT"], "strength"],
    [["Rowing"], "row"], [["Outdoor Bike"], "cycle"], [["Spinning"], "cycle"], [["Swimming"], "swim"], [["Boxing"], "combat"],
    [["Volleyball"], "team"], [["Dance"], "dance"], [["Hiking"], "hike"], [["Yoga"], "other"], [[], "other"], [[undefined, null, "Walk"], "walk"],
  ];
  for (const [names, want] of cases) eq(G.kindOf(...names), want, `kindOf(${names.join(",")})`);
});

test("parseSleepStages: sorts, trims overlaps, merges touching same-stage runs, maps types", () => {
  const off = "3600s";
  const s = (a, b, type) => ({ startTime: `2026-12-03T${a}:00Z`, endTime: `2026-12-03T${b}:00Z`, type, startUtcOffset: off, endUtcOffset: off });
  const out = G.parseSleepStages({
    stages: [
      s("01:00", "01:30", "DEEP"), s("00:00", "00:30", "LIGHT"), s("00:30", "01:00", "LIGHT"), // touching LIGHT -> merged
      s("01:20", "02:00", "REM"), // overlaps DEEP -> trimmed to start 01:30
      s("02:00", "02:00", "AWAKE"), // zero length -> dropped
      s("02:00", "02:10", "RESTLESS"), s("02:10", "02:20", "SOMETHING_NEW"),
    ],
  });
  eq(JSON.stringify(out), JSON.stringify([
    ["2026-12-03T01:00:00+01:00", "2026-12-03T02:00:00+01:00", "light"],
    ["2026-12-03T02:00:00+01:00", "2026-12-03T02:30:00+01:00", "deep"],
    ["2026-12-03T02:30:00+01:00", "2026-12-03T03:00:00+01:00", "rem"],
    ["2026-12-03T03:00:00+01:00", "2026-12-03T03:10:00+01:00", "awake"],
    ["2026-12-03T03:10:00+01:00", "2026-12-03T03:20:00+01:00", "asleep"],
  ]));
  eq(G.parseSleepStages(undefined).length, 0, "undefined");
  eq(G.parseSleepStages({ stages: [{ startTime: "x", endTime: "y", type: "DEEP" }] }).length, 0, "junk times");
});

test("pickMainSleep / sleepDay / parseSleepDay", () => {
  const nap = { interval: { startTime: "2026-12-03T13:00:00Z", endTime: "2026-12-03T13:40:00Z", endUtcOffset: "3600s" }, summary: { minutesInSleepPeriod: 40, minutesAsleep: 35 } };
  const night = {
    interval: { startTime: "2026-12-02T23:30:00Z", endTime: "2026-12-03T07:30:00Z", endUtcOffset: "3600s" },
    summary: { minutesInSleepPeriod: 480, minutesAsleep: 440, minutesAwake: 40, stagesSummary: [{ type: "DEEP", minutes: "80" }, { type: "LIGHT", minutes: 250 }, { type: "REM", minutes: 110 }] },
    stages: [{ startTime: "2026-12-02T23:30:00Z", endTime: "2026-12-03T00:30:00Z", type: "LIGHT", startUtcOffset: "3600s" }],
  };
  eq(G.pickMainSleep([nap, night]), night, "longest wins");
  const flagged = { ...nap, metadata: { mainSleep: true } };
  eq(G.pickMainSleep([night, flagged]), flagged, "flag wins");
  eq(G.pickMainSleep([]), null, "empty");
  eq(G.sleepDay(night), "2026-12-03", "wake day");
  eq(G.sleepDay({}), null, "no interval");
  const p = G.parseSleepDay([nap, night]);
  eq(p.f.asleep, 440);
  eq(p.f.deep, 80, "string minutes parsed");
  eq(p.f.asleepAll, 475, "naps included in asleepAll");
  eq(p.stages.length, 1);
  eq(p.stages[0][0], "2026-12-03T00:30:00+01:00");
  eq(G.parseSleepDay([]), null, "empty day");
});

test("parseExercise: duration, zones, distance, kind; junk input yields no NaN", () => {
  const w = G.parseExercise({
    displayName: "Squash", exerciseType: "SQUASH",
    interval: { startTime: "2026-12-03T18:00:00Z", endTime: "2026-12-03T18:52:30Z", startUtcOffset: "3600s" },
    metricsSummary: { caloriesKcal: "612.4", averageHeartRateBeatsPerMinute: 151, activeZoneMinutes: "48", distanceMillimeters: "3456000", steps: 5400, heartRateZoneDurations: { lightTime: "600s", moderateTime: "780s", vigorousTime: "1200s", peakTime: "330s" } },
  });
  eq(w.type, "squash");
  eq(w.kind, "racket");
  eq(w.start, "2026-12-03T19:00:00+01:00");
  eq(w.min, 53);
  eq(w.kcal, 612);
  eq(w.azm, 48);
  eq(w.km, 3.46);
  eq(JSON.stringify(w.hrz), "[10,13,20,6]");
  eq(w.src, "fitbit");
  for (const junk of [undefined, null, {}, { interval: { startTime: "x" }, metricsSummary: { caloriesKcal: "abc" } }]) {
    const j = G.parseExercise(junk);
    eq(j.type, "workout", "default type");
    noBadNumbers(j, "junk exercise");
    ok(!("kcal" in j) && !("min" in j), "junk fields dropped");
  }
});

test("hourRanges: contiguous local-midnight windows of <= 13 days, across DST", () => {
  const r = G.hourRanges("2026-10-01", "2026-11-03");
  eq(r.length, 3, "34 days -> 13 + 13 + 8");
  eq(r[0].startTime, new Date("2026-10-01T00:00:00").toISOString(), "first = local midnight");
  for (let i = 1; i < r.length; i++) eq(r[i].startTime, r[i - 1].endTime, "contiguous");
  eq(r.at(-1).endTime, new Date("2026-11-04T00:00:00").toISOString(), "covers the end day");
  for (const x of r) ok((Date.parse(x.endTime) - Date.parse(x.startTime)) / 864e5 <= 13.05, "<= 13 days (+1h DST)");
  eq(G.hourRanges("2026-10-05", "2026-10-05").length, 1, "single day");
  eq(G.hourRanges("2026-10-05", "2026-10-01").length, 0, "reversed range");
});

test("parseHourlyHr: local-hour buckets, outliers dropped, missing hours null", () => {
  const pt = (iso, bpm) => ({ startTime: iso, endTime: iso, heartRate: { beatsPerMinuteAvg: bpm } });
  const m = G.parseHourlyHr([
    pt("2026-12-03T06:00:00Z", 50), pt("2026-12-03T06:30:00Z", "60"), // 07:00 local, averaged
    pt("2026-12-03T22:59:00Z", 70), // 23:00 local
    pt("2026-12-03T23:10:00Z", 80), // 00:10 local next day
    pt("2026-12-03T10:00:00Z", 20), pt("2026-12-03T10:00:00Z", 300), pt("bad", 60), { heartRate: {} }, null,
  ]);
  eq(m.size, 2, "two local days");
  const d = m.get("2026-12-03");
  eq(d.length, 24);
  eq(d[7], 55);
  eq(d[23], 70);
  eq(d[11], null, "outliers dropped");
  eq(m.get("2026-12-04")[0], 80);
  eq(G.parseHourlyHr(undefined).size, 0);
});

test("minRollingHr: lowest 5-minute mean, needs >= 5 readings", () => {
  const t0 = Date.parse("2026-12-03T02:00:00Z");
  const pts = [];
  for (let s = 0; s < 3600; s += 30) pts.push({ heartRate: { sampleTime: { physicalTime: new Date(t0 + s * 1000).toISOString() }, beatsPerMinute: s >= 1200 && s <= 1500 ? 40 : 55 } });
  eq(G.minRollingHr(pts), 40);
  eq(G.minRollingHr(pts.slice(0, 4)), null, "too few readings");
  eq(G.minRollingHr([]), null);
  eq(G.minRollingHr([{}, { heartRate: { beatsPerMinute: "x" } }]), null, "junk");
});

test("workoutSummary", () => {
  const s = G.workoutSummary([{ type: "squash", min: 50 }, { type: "walk", min: 30 }, { type: "squash" }]);
  eq(s.wk, 3);
  eq(s.wkMin, 80);
  eq(s.wkTypes, "squash + walk");
  eq(G.workoutSummary([]).wkTypes, "");
});

await run(import.meta.url);
