// Google Health API sync, straight from the phone. No server: OAuth implicit redirect
// (access token only, ~1 hour), data fetched with fetch() and stored in IndexedDB.
import { CONFIG } from "./config.js";
import { kvGet, kvSet, mergeDays } from "./store.js";

const API = "https://health.googleapis.com/v4/users/me";
const SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
];

const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");

// ------------------------------------------------------------------ auth

export function startSignIn({ silent = false } = {}) {
  const state = crypto.getRandomValues(new Uint32Array(4)).join("-");
  sessionStorage.setItem("oauth_state", state);
  if (silent) sessionStorage.setItem("oauth_silent_tried", "1");
  const p = new URLSearchParams({
    client_id: CONFIG.googleClientId,
    redirect_uri: redirectUri(),
    response_type: "token",
    scope: SCOPES.join(" "),
    include_granted_scopes: "true",
    state,
  });
  if (CONFIG.loginHint) p.set("login_hint", CONFIG.loginHint);
  if (silent) p.set("prompt", "none");
  location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + p);
}

/** Call once on load: picks up a token (or error) from the URL fragment after the redirect. */
export async function handleRedirect() {
  if (!location.hash || !/access_token|error=/.test(location.hash)) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
  const expected = sessionStorage.getItem("oauth_state");
  sessionStorage.removeItem("oauth_state");
  if (h.get("state") !== expected) return { error: "state_mismatch" };
  if (h.get("error")) return { error: h.get("error") };
  const token = { value: h.get("access_token"), exp: Date.now() + (Number(h.get("expires_in")) || 3600) * 1000 - 60000 };
  await kvSet("token", token);
  return { ok: true };
}

export async function token() {
  const tk = await kvGet("token");
  return tk && tk.exp > Date.now() ? tk.value : null;
}

export const configured = () => !!CONFIG.googleClientId && !CONFIG.googleClientId.startsWith("PASTE");

// ------------------------------------------------------------------ http

let lastCall = 0;
async function call(method, path, { params, body } = {}) {
  const tk = await token();
  if (!tk) throw Object.assign(new Error("Not connected to Google"), { code: "auth" });
  const wait = 220 - (Date.now() - lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const url = API + path + (params ? "?" + new URLSearchParams(params) : "");
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method,
      headers: { Authorization: "Bearer " + tk, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res.json();
    if (res.status === 401) throw Object.assign(new Error("Google sign-in expired"), { code: "auth" });
    if ([429, 500, 503, 504].includes(res.status) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    const text = await res.text();
    if (text.includes("ACCOUNT_NOT_LINKED")) throw Object.assign(new Error("Link your Fitbit to Google Health first"), { code: "linked" });
    throw Object.assign(new Error(`${res.status}: ${text.slice(0, 160)}`), { code: "http", status: res.status });
  }
}

async function listAll(type, filter, pageSize = 1000) {
  const out = [];
  let page = null;
  for (let i = 0; i < 60; i++) {
    const params = { filter, page_size: pageSize };
    if (page) params.page_token = page;
    const r = await call("GET", `/dataTypes/${type}/dataPoints`, { params });
    out.push(...(r.dataPoints || []));
    page = r.nextPageToken;
    if (!page) break;
  }
  return out;
}

// ------------------------------------------------------------------ helpers

const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(Date.parse(s + "T12:00:00Z") + n * 864e5));
const civil = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return { date: { year: y, month: m, day: d }, time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 } };
};
const civilDate = (c) => (c && c.date ? `${c.date.year}-${String(c.date.month).padStart(2, "0")}-${String(c.date.day).padStart(2, "0")}` : c && c.year ? `${c.year}-${String(c.month).padStart(2, "0")}-${String(c.day).padStart(2, "0")}` : null);
const n = (v) => {
  if (v === undefined || v === null || v === "") return undefined;
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
};
const int = (v) => (n(v) === undefined ? undefined : Math.round(n(v)));
const pad = (x) => String(x).padStart(2, "0");
const localDay = (z) => {
  const d = new Date(z);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** "780s" | "780" | 780 -> 780 (seconds), else undefined. */
export const secs = (v) => n(typeof v === "string" ? v.replace(/s$/, "") : v);

// ------------------------------------------------------------------ pure parsers (tested in node)

/**
 * UTC instant + Google utcOffset ("3600s") -> local ISO with offset: "2026-12-03T01:20:00+01:00".
 * Without an offset the device's own time zone at that instant is used.
 */
export function toLocalIso(z, utcOffset) {
  const ms = Date.parse(z);
  if (!Number.isFinite(ms)) return null;
  let off = secs(utcOffset);
  if (off === undefined) off = -new Date(ms).getTimezoneOffset() * 60;
  const t = new Date(ms + off * 1000);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(Math.round(off / 60));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

const KIND_RULES = [
  ["walk", /walk|commut|marche/], ["hike", /hik|randonn/], ["run", /run|treadmill|course|jog/],
  ["racket", /squash|tennis|racket|raquette|padel|badminton|pickle/],
  ["strength", /strength|weight|bodybuild|gymnast|crossfit|functional|body fit|muscu|hiit/],
  ["row", /row|canoe|kayak|ramer|rameur|canot/], ["cycle", /bik|cycl|spin|vélo|velo/],
  ["swim", /swim|natation|nage/], ["combat", /jiu|wrestl|box|martial|judo|karate|mma/],
  ["team", /volley|frisbee|hockey|football|soccer|basket|rugby|handball/], ["dance", /danc/],
];
/** Cross-device activity category (same rules as workout_kind() in build_app_bundle.py). */
export function kindOf(...names) {
  const t = names.filter(Boolean).join(" ").toLowerCase();
  if (t.includes("treadmill_walk") || (t.includes("walk") && t.includes("treadmill"))) return "walk";
  for (const [kind, rx] of KIND_RULES) if (rx.test(t)) return kind;
  return "other";
}

const STAGE = { LIGHT: "light", DEEP: "deep", REM: "rem", AWAKE: "awake", WAKE: "awake", RESTLESS: "awake", ASLEEP: "asleep" };

/**
 * Sleep dataPoint.sleep -> [[startISO, endISO, stage]] (local ISO with offset), sorted, overlaps
 * trimmed, touching segments of the same stage merged. stage: deep|light|rem|awake|asleep.
 */
export function parseSleepStages(sleep) {
  const raw = [];
  for (const x of (sleep && sleep.stages) || []) {
    const s = Date.parse(x.startTime), e = Date.parse(x.endTime);
    if (!(e > s)) continue;
    raw.push([s, e, STAGE[String(x.type).toUpperCase()] || "asleep", x.startUtcOffset, x.endUtcOffset ?? x.startUtcOffset]);
  }
  raw.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (let [s, e, st, so, eo] of raw) {
    const last = out[out.length - 1];
    if (last && s < last[1]) s = last[1];
    if (e <= s) continue;
    if (last && last[2] === st && s - last[1] <= 60000) { last[1] = Math.max(last[1], e); last[4] = eo; }
    else out.push([s, e, st, so, eo]);
  }
  return out.map(([s, e, st, so, eo]) => [toLocalIso(new Date(s).toISOString(), so), toLocalIso(new Date(e).toISOString(), eo), st]);
}

/** The main sleep of one wake-day: flagged main, else the longest sleep period. */
export function pickMainSleep(list) {
  if (!list || !list.length) return null;
  return list.find((s) => s.metadata?.mainSleep || s.metadata?.main) ||
    list.reduce((a, b) => ((n(b.summary?.minutesInSleepPeriod) ?? 0) > (n(a.summary?.minutesInSleepPeriod) ?? 0) ? b : a));
}

/** Wake date (local) of a sleep session. */
export const sleepDay = (s) => {
  const iv = (s && s.interval) || {};
  const l = toLocalIso(iv.endTime, iv.endUtcOffset);
  return l ? l.slice(0, 10) : null;
};

/** All of one wake-day's sleep sessions -> Fitbit block fields + top-level stages. */
export function parseSleepDay(list) {
  const main = pickMainSleep(list);
  if (!main) return null;
  const sm = main.summary || {};
  const st = Object.fromEntries((sm.stagesSummary || []).map((x) => [String(x.type).toLowerCase(), n(x.minutes)]));
  const stages = parseSleepStages(main);
  return {
    f: {
      on: main.interval?.startTime, off: main.interval?.endTime,
      asleep: n(sm.minutesAsleep), inBed: n(sm.minutesInSleepPeriod), awake: n(sm.minutesAwake),
      light: st.light, deep: st.deep, rem: st.rem,
      asleepAll: list.reduce((acc, s) => acc + (n(s.summary?.minutesAsleep) || 0), 0),
    },
    stages: stages.length ? stages : undefined,
    window: main.interval?.startTime ? [main.interval.startTime, main.interval.endTime] : null,
  };
}

/**
 * exercise dataPoint.exercise -> workout. hrz = minutes in Fitbit HR zones [light, moderate,
 * vigorous, peak] (from metricsSummary.heartRateZoneDurations "780s"); start is local ISO.
 */
export function parseExercise(x) {
  x = x || {};
  const iv = x.interval || {};
  const m = x.metricsSummary || {};
  const z = m.heartRateZoneDurations;
  const ms = Date.parse(iv.endTime) - Date.parse(iv.startTime);
  const name = x.displayName || x.exerciseType || "workout";
  const dist = n(m.distanceMillimeters);
  const w = {
    type: String(name).toLowerCase(), kind: kindOf(x.exerciseType, name),
    start: toLocalIso(iv.startTime, iv.startUtcOffset),
    min: Number.isFinite(ms) ? Math.round(ms / 60000) : undefined,
    kcal: int(m.caloriesKcal), avgHr: int(m.averageHeartRateBeatsPerMinute), azm: int(m.activeZoneMinutes),
    steps: int(m.steps), km: dist ? Math.round(dist / 1e4) / 100 : undefined,
    hrz: z ? ["lightTime", "moderateTime", "vigorousTime", "peakTime"].map((k) => Math.round((secs(z[k]) || 0) / 60)) : undefined,
    src: "fitbit",
  };
  for (const k of Object.keys(w)) if (w[k] === undefined || w[k] === null) delete w[k];
  return w;
}

/** UTC ranges of whole local days [start..end], at most `maxDays` per range (rollUp limit 14 d). */
export function hourRanges(start, end, maxDays = 13) {
  const out = [];
  const mid = (s) => new Date(`${s}T00:00:00`).toISOString(); // local midnight
  for (let s = start; s <= end; s = addDays(s, maxDays)) {
    const e = addDays(s, maxDays - 1) < end ? addDays(s, maxDays - 1) : end;
    out.push({ startTime: mid(s), endTime: mid(addDays(e, 1)) });
  }
  return out;
}

/**
 * heart-rate rollUp points (windowSize 3600s) -> Map(localDay -> [24 x int|null]), local clock
 * hours of this device. Each point: {startTime, endTime, heartRate:{beatsPerMinuteAvg,...}}.
 */
export function parseHourlyHr(points) {
  const acc = new Map();
  for (const p of points || []) {
    const v = n(p?.heartRate?.beatsPerMinuteAvg);
    const t = Date.parse(p?.startTime);
    if (v === undefined || v < 25 || v > 230 || !Number.isFinite(t)) continue;
    const d = localDay(t);
    const h = new Date(t).getHours();
    if (!acc.has(d)) acc.set(d, Array.from({ length: 24 }, () => [0, 0]));
    const c = acc.get(d)[h];
    c[0] += v;
    c[1] += 1;
  }
  const out = new Map();
  for (const [d, hrs] of acc) out.set(d, hrs.map(([s, k]) => (k ? Math.round(s / k) : null)));
  return out;
}

/** Raw heart-rate dataPoints -> lowest 5-minute mean (needs >= 5 readings), 1 decimal. */
export function minRollingHr(points) {
  const hr = (points || [])
    .map((p) => [Date.parse(p.heartRate?.sampleTime?.physicalTime), Number(p.heartRate?.beatsPerMinute)])
    .filter((x) => Number.isFinite(x[0]) && Number.isFinite(x[1]))
    .sort((a, b) => a[0] - b[0]);
  let best = null;
  for (let i = 0, j = 0; i < hr.length; i++) {
    while (hr[i][0] - hr[j][0] > 5 * 60000) j++;
    if (i - j >= 4) {
      let sum = 0;
      for (let k = j; k <= i; k++) sum += hr[k][1];
      const m = sum / (i - j + 1);
      if (best == null || m < best) best = m;
    }
  }
  return best == null ? null : Math.round(best * 10) / 10;
}

/** Workouts -> top-level day summary fields (wk, wkMin, wkTypes). */
export function workoutSummary(list) {
  return {
    wk: list.length,
    wkMin: list.reduce((s, w) => s + (w.min || 0), 0),
    wkTypes: [...new Set(list.map((w) => w.type))].join(" + "),
  };
}

// ------------------------------------------------------------------ sync

/**
 * Pull everything from `start` to `end` (inclusive, YYYY-MM-DD) and merge it into storage as
 * { d, f: {...Fitbit fields, workouts}, hr24: [24], stages: [[startISO,endISO,stage]], wk... }.
 * f is merged key by key into what's stored; hr24 / stages (top-level arrays) replace.
 * Returns the number of days touched.
 */
export async function syncRange(start, end, onStep = () => {}) {
  const byDay = new Map(); // d -> Fitbit block
  const top = new Map(); // d -> top-level fields (hr24, stages)
  const inRange = (d) => d && d >= start && d <= end;
  const put = (d, obj) => {
    if (!inRange(d)) return;
    const cur = byDay.get(d) || {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined && !Number.isNaN(v)) cur[k] = v;
    byDay.set(d, cur);
  };
  const putTop = (d, k, v) => {
    if (!inRange(d) || v === undefined || v === null) return;
    top.set(d, { ...(top.get(d) || {}), [k]: v });
  };
  const soft = (err, also = []) => {
    if (err.code === "auth" || also.includes(err.code)) throw err;
  };

  // 1) daily totals via dailyRollUp (14-day chunks)
  const rollups = [
    ["steps", (p) => ({ steps: n(p.steps?.countSum) })],
    ["distance", (p) => ({ distMm: n(p.distance?.millimetersSum) })],
    ["total-calories", (p) => ({ kcal: n(p.totalCalories?.kcalSum) })],
    ["active-zone-minutes", (p) => ({
      azmFat: n(p.activeZoneMinutes?.sumInFatBurnHeartZone) ?? 0,
      azmCardio: n(p.activeZoneMinutes?.sumInCardioHeartZone) ?? 0,
      azmPeak: n(p.activeZoneMinutes?.sumInPeakHeartZone) ?? 0,
    })],
  ];
  for (const [type, map] of rollups) {
    onStep(type.replace(/-/g, " "));
    for (let s = start; s <= end; s = addDays(s, 14)) {
      const e = addDays(s, 13) < end ? addDays(s, 13) : end;
      try {
        const r = await call("POST", `/dataTypes/${type}/dataPoints:dailyRollUp`, {
          body: { range: { start: civil(s), end: civil(addDays(e, 1)) }, windowSizeDays: 1, dataSourceFamily: "users/me/dataSourceFamilies/google-sources" },
        });
        for (const p of r.rollupDataPoints || []) put(civilDate(p.civilStartTime), map(p));
      } catch (err) {
        soft(err, ["linked"]);
      }
    }
  }

  // 2) hourly heart rate (24 values per day) via rollUp, windowSize 1 h, <= 14 days per call
  onStep("hourly heart rate");
  for (const range of hourRanges(start, end)) {
    try {
      const r = await call("POST", "/dataTypes/heart-rate/dataPoints:rollUp", { body: { range, windowSize: "3600s" } });
      for (const [d, arr] of parseHourlyHr(r.rollupDataPoints)) if (arr.some((v) => v != null)) putTop(d, "hr24", arr);
    } catch (err) {
      soft(err, ["linked"]);
    }
  }

  // 3) one-value-per-day metrics
  const daily = [
    ["daily-resting-heart-rate", "dailyRestingHeartRate", (x) => ({ rhr: n(x.beatsPerMinute) })],
    ["daily-heart-rate-variability", "dailyHeartRateVariability", (x) => ({
      hrv: n(x.averageHeartRateVariabilityMilliseconds),
      hrvDeep: n(x.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds),
      nremHr: n(x.nonRemHeartRateBeatsPerMinute), hrvEntropy: n(x.entropy),
    })],
    ["daily-oxygen-saturation", "dailyOxygenSaturation", (x) => ({ spo2: n(x.averagePercentage) })],
    ["daily-respiratory-rate", "dailyRespiratoryRate", (x) => ({ resp: n(x.breathsPerMinute) })],
    ["daily-sleep-temperature-derivations", "dailySleepTemperatureDerivations", (x) => ({ temp: n(x.nightlyTemperatureCelsius), tempBase: n(x.baselineTemperatureCelsius) })],
  ];
  for (const [type, key, map] of daily) {
    onStep(type.replace("daily-", "").replace(/-/g, " "));
    const f = type.replace(/-/g, "_") + ".date";
    try {
      const pts = await listAll(type, `${f} >= "${start}" AND ${f} < "${addDays(end, 1)}"`);
      for (const p of pts) {
        const x = p[key] || {};
        put(civilDate(x.date), map(x));
      }
    } catch (err) {
      soft(err, ["linked"]);
    }
  }

  // 4) sleep sessions (main sleep -> summary + stage segments; all sessions -> total)
  onStep("sleep");
  const windows = [];
  try {
    const f = "sleep.interval.civil_end_time";
    const pts = await listAll("sleep", `${f} >= "${start}" AND ${f} < "${addDays(end, 1)}"`, 25);
    const perDay = new Map();
    for (const p of pts) {
      const s = p.sleep || {};
      const d = sleepDay(s) || localDay(s.interval?.endTime);
      if (!perDay.has(d)) perDay.set(d, []);
      perDay.get(d).push(s);
    }
    for (const [d, list] of perDay) {
      const r = parseSleepDay(list);
      if (!r) continue;
      put(d, r.f);
      putTop(d, "stages", r.stages);
      if (r.window) windows.push([d, ...r.window]);
    }
  } catch (err) {
    soft(err, ["linked"]);
  }

  // 5) raw overnight heart rate -> unsmoothed resting HR (lowest 5-min average asleep)
  onStep("overnight heart rate");
  for (const [d, s, e] of windows) {
    if (d < start) continue;
    try {
      const f = "heart_rate.sample_time.physical_time";
      const best = minRollingHr(await listAll("heart-rate", `${f} >= "${s}" AND ${f} < "${e}"`, 5000));
      if (best != null) put(d, { rhrNight: best });
    } catch (err) {
      soft(err);
    }
  }

  // 6) workouts (with HR-zone minutes)
  onStep("workouts");
  try {
    const f = "exercise.interval.civil_start_time";
    const pts = await listAll("exercise", `${f} >= "${start}" AND ${f} < "${addDays(end, 1)}"`, 25);
    const per = new Map();
    for (const p of pts) {
      const w = parseExercise(p.exercise);
      const d = w.start ? w.start.slice(0, 10) : null;
      if (!d) continue;
      if (!per.has(d)) per.set(d, []);
      per.get(d).push(w);
    }
    for (const [d, list] of per) put(d, { workouts: list.sort((a, b) => (a.start < b.start ? -1 : 1)) });
  } catch (err) {
    soft(err);
  }

  const all = new Set([...byDay.keys(), ...top.keys()]);
  const days = [...all].sort().map((d) => {
    const f = byDay.get(d);
    const day = { d, ...(top.get(d) || {}) };
    if (f && Object.keys(f).length) day.f = f;
    if (f && f.workouts) Object.assign(day, workoutSummary(f.workouts));
    return day;
  });
  await mergeDays(days);
  await kvSet("lastSync", { at: Date.now(), start, end, days: days.length });
  return days.length;
}

/** Sync the days since the last sync (re-checking the last 3 for late data), max 60 days. */
export async function syncRecent(onStep) {
  const last = await kvGet("lastSync");
  const today = iso(new Date(Date.now() - new Date().getTimezoneOffset() * 60000));
  let start = last ? addDays(last.end, -3) : addDays(today, -30);
  if (start < addDays(today, -60)) start = addDays(today, -60);
  return syncRange(start, today, onStep);
}
