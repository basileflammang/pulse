// Science Lab: runs the open-source algorithms ported (and validated against the original
// libraries) in js/algos/*, on the user's own data, and credits every source repo.
import * as training from "./algos/training.js";
import * as sleepSci from "./algos/sleep.js";
import * as ts from "./algos/timeseries.js";
import * as anomaly from "./algos/anomaly.js";
import * as circadian from "./algos/circadian.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const num = (x) => typeof x === "number" && isFinite(x);
const f = (x, n = 0) => (num(x) ? x.toLocaleString(undefined, { maximumFractionDigits: n, minimumFractionDigits: n }) : "–");
const hhmm = (h) => {
  if (!num(h)) return "–";
  const m = Math.round((((h % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

let cache = { key: null, res: null };

function hourlyHr(days) {
  const withHr = days.filter((d) => Array.isArray(d.hr24));
  if (!withHr.length) return null;
  const t0 = Date.parse(withHr[0].d + "T00:00:00");
  const n = Math.round((Date.parse(withHr[withHr.length - 1].d + "T00:00:00") - t0) / 864e5) + 1;
  const v = new Float64Array(n * 24).fill(NaN);
  for (const d of withHr) {
    const i = Math.round((Date.parse(d.d + "T00:00:00") - t0) / 864e5);
    d.hr24.forEach((x, h) => {
      if (x != null && isFinite(x)) v[i * 24 + h] = x;
    });
  }
  return { t0, binMinutes: 60, values: v, kind: "mean" };
}

/** Runs every algorithm once per data version (each is < 200 ms on 7 years). */
export function computeScience(ctx) {
  const days = ctx.days || [];
  const key = days.length + ":" + (days[days.length - 1]?.d || "");
  if (cache.key === key) return cache.res;
  const bundle = { days, profile: ctx.profile, labs: ctx.labs };
  const run = (name, fn) => {
    const t = performance.now();
    try {
      const r = fn();
      return { ok: true, r, ms: Math.round(performance.now() - t) };
    } catch (e) {
      console.error(`[pulse] science ${name}`, e);
      return { ok: false, err: e.message };
    }
  };
  const res = {
    training: run("training", () => training.summarize({ bundle })),
    sleep: run("sleep", () => sleepSci.summarize({ bundle })),
    trends: run("timeseries", () => ts.summarize(bundle)),
    anomaly: run("anomaly", () => anomaly.summarize({ bundle })),
    circadian: run("circadian", () => circadian.summarize({ hr: hourlyHr(days), sleepEpisodes: circadian.sleepEpisodesFromBundle(days) })),
  };
  cache = { key, res };
  return res;
}

const ALL_SOURCES = () => {
  const out = new Map();
  for (const m of [training, sleepSci, ts, anomaly, circadian])
    for (const s of m.SOURCES || []) if (s && s.repo && !out.has(s.repo)) out.set(s.repo, s);
  return [...out.values()];
};

function card(root, html, cls = "") {
  const c = document.createElement("div");
  c.className = "card sci " + cls;
  c.innerHTML = html;
  root.appendChild(c);
  return c;
}
const tiles = (items) =>
  `<div class="grid3 sci-tiles">${items.map(([k, v, d]) => `<div class="metric"><div class="k">${esc(k)}</div><div class="v">${v}</div>${d ? `<div class="d muted">${esc(d)}</div>` : ""}</div>`).join("")}</div>`;
const srcLine = (names) => `<div class="sci-src">${names.map((n) => `<span class="pill">${esc(n)}</span>`).join(" ")}</div>`;
const explainList = (arr) => (Array.isArray(arr) && arr.length ? `<details><summary>How it's computed</summary>${arr.map((x) => `<p class="note">${esc(x)}</p>`).join("")}</details>` : "");

export function renderScience(root, ctx) {
  const { charts } = ctx;
  const S = computeScience(ctx);
  card(root, `<p class="note">Every card below runs an algorithm ported from a published open-source project and checked against the original library on your own data (differences around 1e-12). Sources are credited on each card and at the bottom.</p>`, "tight");

  // ---- illness watch
  if (S.anomaly.ok) {
    const a = S.anomaly.r, ns = a.nightSignal || {};
    const lvl = a.status === "red" ? "bad" : a.status === "yellow" ? "ok" : "good";
    const dev = (k, name) => (ns[k] ? `<div class="list-row"><span class="l">${name} · ${ns[k].nights} nights</span><span class="r">${ns[k].redDays} red · ${ns[k].yellowDays} yellow · ${(ns[k].episodes || []).length} episodes</span></div>` : "");
    card(root, `<div class="row"><h3>Illness watch</h3><span class="pill ${lvl}">${esc(a.status)}</span></div>
      <p>${esc(a.headline)}</p>${dev("whoop", "WHOOP")}${dev("fitbit", "Fitbit")}
      ${a.rhrDiff && a.rhrDiff.explain ? `<p class="note">${esc(a.rhrDiff.explain)}</p>` : ""}
      ${srcLine(["Stanford wearable-infection", "WearableDetection (CuSum)", "AnomalyDetect (HROS)"])}
      ${explainList([ns.whoop && ns.whoop.explain, ...(a.caveats || [])].filter(Boolean))}`);
  }

  // ---- recovery ensemble
  if (S.training.ok && S.training.r.ok) {
    const T = S.training.r, R = T.recovery || {}, L = R.latest || {}, V = R.vsWhoop || {};
    const c = card(root, `<div class="row"><h3>Recovery · open-source ensemble</h3><span class="pill">${esc(L.d || "")}</span></div>
      <div class="age-row"><div class="big-age" style="font-size:46px">${f(L.ensemble)}<small style="font-size:18px">%</small></div>
      <div class="age-delta muted">tracks WHOOP's own recovery at r = ${f(V.ensemble?.r, 2)}<br>(${f(V.ensemble?.n)} WHOOP nights)</div></div>
      ${tiles([["geniemax", f(L.genie), `r ${f(V.genie?.r, 2)} vs WHOOP`], ["OpenStrap", f(L.openstrap), `r ${f(V.openstrap?.r, 2)}`], ["HRV status", f(L.hrvStatus), `r ${f(V.hrvStatus?.r, 2)}`]])}
      ${L.overreaching ? `<p class="note down">Overreaching pattern detected (HRV + RHR + load).</p>` : ""}
      ${srcLine(["satayutata/geniemax-core", "OpenStrap", "Plews/HRV4Training"])}${explainList(R.explain)}`);
    // training load
    const P = T.load || {}, St = T.strain || {}, B = T.banister || {};
    const lc = card(root, `<h3>Training load · GoldenCheetah PMC</h3>
      ${tiles([["Fitness", f(P.ctl, 1), "CTL · 42-day"], ["Fatigue", f(P.atl, 1), "ATL · 7-day"], ["Form", f(P.tsb, 1), P.tsb < -10 ? "deep fatigue" : P.tsb < 0 ? "building" : "fresh"]])}
      <p class="note">Acute:chronic ratio ${f(P.acwr, 2)} · ramp ${f(P.rampPerWeek, 1)}/week. Heart-rate-zone TRIMP matches WHOOP strain at ρ = ${f(St.calibration?.trimpVsWhoopSpearman?.banister, 2)} (Banister), so Fitbit workouts get a WHOOP-equivalent strain${St.lastWorkout ? `: last workout ${esc(St.lastWorkout.type)} → ${f(St.lastWorkout.whoopEquivalentStrain, 1)}` : ""}.</p>`);
    if (Array.isArray(P.last28) && P.last28.length > 3) {
      const pts = (k) => P.last28.filter((x) => num(x[k])).map((x) => [Date.parse(x.d + "T12:00:00"), x[k]]);
      lc.appendChild(charts.lineChart({ series: [{ name: "Fitness", color: "var(--strain)", points: pts("ctl") }, { name: "Fatigue", color: "var(--rhr)", points: pts("atl") }], height: 150, fmt: (v) => v.toFixed(0) }));
    }
    const bv = B.whoopRecovery || B.lnHrvZ;
    lc.insertAdjacentHTML("beforeend", `${bv ? `<p class="note"><b>Banister fitness-fatigue model, fitted to you:</b> ${esc(bv.verdict)}</p>` : ""}${srcLine(["GoldenCheetah", "Athlytics", "Edwards/Banister/Lucia TRIMP"])}${explainList(St.explain)}`);
  }

  // ---- sleep science
  if (S.sleep.ok && S.sleep.r.ok) {
    const Z = S.sleep.r, h = Z.headline || {};
    card(root, `<div class="row"><h3>Sleep science · ${esc(Z.headlineSource || "")}, ${f(Z.windowDays)} nights</h3><span class="pill good">${f(h.score)}/100</span></div>
      ${tiles([["Regularity", f(h.sri, 1), "SRI · UK median 81"], ["Phase dev.", `${f(h.cpdH, 2)}<small> h</small>`, "lower = steadier"], ["Jet lag", `${f(h.sjlH, 2)}<small> h</small>`, "weekend shift"], ["Chronotype", esc(h.msfSc || "–"), "mid-sleep, free days"], ["Asleep", `${f(h.tstH, 1)}<small> h</small>`, "avg"], ["Efficiency", `${f(h.se, 1)}<small>%</small>`, "asleep / in bed"]])}
      ${srcLine(["GGIR", "mengelhard/sri", "ropensci/mctq", "yasa"])}${explainList(Z.explain)}`);
  }

  // ---- long-term trends
  if (S.trends.ok) {
    const st = S.trends.r.series?.steps;
    if (st && Array.isArray(st.segments)) {
      const c = card(root, `<h3>Life chapters in your steps · ruptures PELT</h3>
        <p class="note">${f(st.changepoints?.length)} lasting changes in your daily steps since ${esc(st.from)}, found by PELT changepoint detection (min 30 days per chapter). Long-term trend ${f(st.trend?.monthly?.slopePerYear)} steps/year (Mann–Kendall p = ${f(st.trend?.monthly?.p, 3)}); last 90 days ${f(st.trend?.recent?.slopePerWeek)} steps/week (${esc(st.trend?.recent?.trend || "")}).</p>`);
      const seg = [];
      for (const s of st.segments) {
        seg.push([Date.parse(s.from + "T12:00:00"), s.mean]);
        seg.push([Date.parse(s.to + "T12:00:00"), s.mean]);
      }
      c.appendChild(charts.lineChart({ series: [{ name: "Chapter average", color: "var(--good)", points: seg, connect: true, width: 2.4 }], height: 170, fmt: (v) => (v / 1000).toFixed(1) + "k", legend: false }));
      c.insertAdjacentHTML("beforeend", `<details><summary>All ${f(st.changepoints.length)} changes</summary>${st.changepoints.map((p) => `<div class="list-row"><span class="l">${esc(p.date)}</span><span class="r ${p.deltaPct >= 0 ? "up" : "down"}">${f(p.before)} → ${f(p.after)} (${p.deltaPct > 0 ? "+" : ""}${f(p.deltaPct)}%)</span></div>`).join("")}</details>
        ${st.seasonality ? `<p class="note">Seasons (MSTL): most active in <b>${esc(st.seasonality.yearly?.peak)}</b>, least in <b>${esc(st.seasonality.yearly?.trough)}</b> (±${f(st.seasonality.yearly?.amplitude)} steps); busiest weekday <b>${esc(st.seasonality.weekly?.highest)}</b>, quietest <b>${esc(st.seasonality.weekly?.lowest)}</b>.</p>` : ""}
        ${srcLine(["deepcharles/ruptures", "statsmodels STL/MSTL", "pyMannKendall"])}`);
    }
    const rows = ["hrv_whoop", "hrv_fitbit", "rhr_whoop", "rhr_fitbit", "sleep_whoop", "sleep_fitbit"]
      .map((k) => [k, S.trends.r.series?.[k]])
      .filter(([, s]) => s && s.trend && s.trend.recent);
    if (rows.length)
      card(root, `<h3>Per-device trends · Mann–Kendall</h3>${rows.map(([k, s]) => `<div class="list-row"><span class="l">${esc(s.label || k)}<br><small>${esc(s.from)} → ${esc(s.to)}</small></span><span class="r">${esc(s.trend.recent.trend)}<br><small class="muted">p = ${f(s.trend.recent.p, 3)}</small></span></div>`).join("")}<p class="note">Tested within each device only; WHOOP and Fitbit levels are never compared.</p>`);
  }

  // ---- body clock
  if (S.circadian.ok) {
    const C = S.circadian.r, hr = C.hr, ch = C.chronotype;
    const rec = hr && (hr.recent || hr.lastYear);
    if (rec || ch) {
      const c = card(root, `<h3>Body clock · pyActigraphy + CosinorPy</h3>
        ${rec ? tiles([["Stability", f(rec.IS, 2), "IS · 1 = clockwork"], ["Fragment.", f(rec.IV, 2), "IV · lower = smoother"], ["HR low", hhmm(rec.L5start), `${f(rec.L5, 1)} bpm`], ["HR peak", hhmm(rec.peakH), "cosinor acrophase"], ["Active from", hhmm(rec.M10start), "10 busiest hours"], ["Amplitude", f(rec.RA, 2), "RA · day vs night"]]) : ""}
        ${ch ? `<p class="note">Chronotype (MCTQ, corrected for sleep debt): <b>${esc(ch.label || "")}</b>${num(ch.msfSc) ? `, mid-sleep on free days ${hhmm(ch.msfSc)}` : ""}${num(ch.sjl) ? `, social jet lag ${f(ch.sjl, 1)} h` : ""}.</p>` : ""}
        ${C.dlmo && num(C.dlmo.hour) ? `<p class="note">Estimated melatonin onset (Hannay 2019 model): <b>${hhmm(C.dlmo.hour)}</b>.</p>` : ""}`);
      const tr = hr && hr.trend;
      if (tr && Array.isArray(tr.end) && tr.end.length > 2) {
        const pts = (k) => tr.end.map((d, i) => [Date.parse(d + "T12:00:00"), tr[k][i]]).filter((p) => num(p[1]));
        c.appendChild(charts.lineChart({ series: [{ name: "HR rhythm peak (h)", color: "var(--hrv)", points: pts("peakH") }], height: 130, fmt: (v) => hhmm(v) }));
      }
      c.insertAdjacentHTML("beforeend", `${srcLine(["pyActigraphy", "CosinorPy", "ropensci/mctq", "Arcascope circadian"])}${explainList(C.caveats)}`);
    }
  }

  // ---- credits
  const src = ALL_SOURCES();
  card(root, `<h3>Open-source credits</h3>${src.map((s) => `<div class="list-row"><span class="l">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.repo)}</a>` : esc(s.repo)}<br><small>${esc(s.what || s.ported || s.paper || "")}</small></span><span class="r">${num(s.stars) && s.stars ? `${f(s.stars)}★` : ""}<br><small class="muted">${esc(s.license || "")}</small></span></div>`).join("")}
    <p class="note">MIT/BSD/Apache code is translated with attribution; GPL projects (pyActigraphy, GoldenCheetah) were re-implemented from their papers and docs. Validation scripts: tools/validate/*.</p>`);
}
