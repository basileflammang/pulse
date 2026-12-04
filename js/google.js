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
const n = (v) => (v === undefined || v === null || v === "" ? undefined : Number(v));
const localDay = (z) => {
  const d = new Date(z);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// ------------------------------------------------------------------ sync

/**
 * Pull everything from `start` to `end` (inclusive, YYYY-MM-DD) and merge it into storage
 * as Fitbit blocks: { d, f: {...} }. Returns the number of days touched.
 */
export async function syncRange(start, end, onStep = () => {}) {
  const byDay = new Map();
  const put = (d, obj) => {
    if (!d || d < start || d > end) return;
    const cur = byDay.get(d) || {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined && !Number.isNaN(v)) cur[k] = v;
    byDay.set(d, cur);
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
        if (err.code === "auth" || err.code === "linked") throw err;
      }
    }
  }

  // 2) one-value-per-day metrics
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
      if (err.code === "auth" || err.code === "linked") throw err;
    }
  }

  // 3) sleep sessions (main sleep -> stages; all sessions -> total)
  onStep("sleep");
  const windows = [];
  try {
    const f = "sleep.interval.civil_end_time";
    const pts = await listAll("sleep", `${f} >= "${start}" AND ${f} < "${addDays(end, 1)}"`, 25);
    const perDay = new Map();
    for (const p of pts) {
      const s = p.sleep || {};
      const d = localDay(s.interval?.endTime);
      if (!perDay.has(d)) perDay.set(d, []);
      perDay.get(d).push(s);
    }
    for (const [d, list] of perDay) {
      const main = list.find((s) => s.metadata?.mainSleep || s.metadata?.main) || list.reduce((a, b) => (n(b.summary?.minutesInSleepPeriod) > n(a.summary?.minutesInSleepPeriod) ? b : a));
      const sm = main.summary || {};
      const st = Object.fromEntries((sm.stagesSummary || []).map((x) => [String(x.type).toLowerCase(), n(x.minutes)]));
      put(d, {
        on: main.interval?.startTime, off: main.interval?.endTime,
        asleep: n(sm.minutesAsleep), inBed: n(sm.minutesInSleepPeriod), awake: n(sm.minutesAwake),
        light: st.light, deep: st.deep, rem: st.rem,
        asleepAll: list.reduce((acc, s) => acc + (n(s.summary?.minutesAsleep) || 0), 0),
      });
      if (main.interval?.startTime) windows.push([d, main.interval.startTime, main.interval.endTime]);
    }
  } catch (err) {
    if (err.code === "auth" || err.code === "linked") throw err;
  }

  // 4) raw overnight heart rate -> unsmoothed resting HR (lowest 5-min average asleep)
  onStep("overnight heart rate");
  for (const [d, s, e] of windows) {
    if (d < start) continue;
    try {
      const f = "heart_rate.sample_time.physical_time";
      const pts = await listAll("heart-rate", `${f} >= "${s}" AND ${f} < "${e}"`, 5000);
      const hr = pts
        .map((p) => [Date.parse(p.heartRate?.sampleTime?.physicalTime), Number(p.heartRate?.beatsPerMinute)])
        .filter((x) => isFinite(x[0]) && isFinite(x[1]))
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
      if (best != null) put(d, { rhrNight: Math.round(best * 10) / 10 });
    } catch (err) {
      if (err.code === "auth") throw err;
    }
  }

  // 5) workouts
  onStep("workouts");
  try {
    const f = "exercise.interval.civil_start_time";
    const pts = await listAll("exercise", `${f} >= "${start}" AND ${f} < "${addDays(end, 1)}"`, 25);
    const per = new Map();
    for (const p of pts) {
      const x = p.exercise || {};
      const d = localDay(x.interval?.startTime);
      if (!per.has(d)) per.set(d, []);
      const ms = Date.parse(x.interval?.endTime) - Date.parse(x.interval?.startTime);
      per.get(d).push({
        type: (x.displayName || x.exerciseType || "workout").toLowerCase(),
        min: Math.round(ms / 60000), kcal: n(x.metricsSummary?.caloriesKcal),
        avgHr: n(x.metricsSummary?.averageHeartRateBeatsPerMinute), azm: n(x.metricsSummary?.activeZoneMinutes),
        start: x.interval?.startTime,
      });
    }
    for (const [d, list] of per) put(d, { workouts: list });
  } catch (err) {
    if (err.code === "auth") throw err;
  }

  const days = [...byDay.entries()].map(([d, f]) => {
    const day = { d, f };
    if (f.workouts) {
      day.wk = f.workouts.length;
      day.wkMin = f.workouts.reduce((s, w) => s + (w.min || 0), 0);
      day.wkTypes = [...new Set(f.workouts.map((w) => w.type))].join(" + ");
    }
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
