import { CONFIG } from "./config.js";
import * as store from "./store.js";
import * as G from "./google.js";
import * as E from "./engine.js";
import { phenoAge, wearableAge } from "./bioage.js";
import { ring, sparkline, lineChart, barList } from "./charts.js";

const $ = (s, r = document) => r.querySelector(s);
const main = $("#main");
const DAY = E.DAY;
const isNum = E.isNum;
const fmt = (x, n = 0) => (isNum(x) ? x.toLocaleString(undefined, { maximumFractionDigits: n, minimumFractionDigits: n }) : "–");
const hm = (min) => (isNum(min) ? `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, "0")}` : "–");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

let S = { days: [], H: [], model: null, profile: CONFIG.profile, labs: [], tab: "today", range: 90 };

// ------------------------------------------------------------------ boot

async function boot() {
  store.persist();
  // local testing: ?import=file.json loads a history file served next to the app
  const imp = new URLSearchParams(location.search).get("import");
  if (imp && /^[\w.-]+\.json$/.test(imp) && !(await store.allDays()).length) {
    const b = await fetch(imp).then((r) => r.json()).catch(() => null);
    if (b && b.days) {
      await store.mergeDays(b.days);
      if (b.labs) await store.kvSet("labs", b.labs);
      if (b.profile) await store.kvSet("profile", b.profile);
    }
  }
  const r = await G.handleRedirect().catch(() => null);
  S.vault = await fetch("vault.dat", { cache: "no-cache" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  await reload();
  S.vaultSeen = await store.kvGet("vaultGenerated");
  S.tab = sessionStorage.getItem("tab") || "today";
  render();
  if (r && r.error && r.error !== "state_mismatch") {
    if (sessionStorage.getItem("oauth_silent_tried")) toast("Tap “Sync” to reconnect Google");
    else toast("Google: " + r.error);
  }
  autoSync(!!(r && r.ok));
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && autoSync(false));
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}

async function reload() {
  S.days = await store.allDays();
  S.profile = (await store.kvGet("profile")) || CONFIG.profile;
  S.labs = (await store.kvGet("labs")) || [];
  S.H = E.addLoad(E.addBaselines(E.harmonise(S.days)));
  S.model = E.addReadiness(S.H);
}

let syncing = false;
async function autoSync(justSignedIn) {
  if (syncing || !G.configured()) return;
  const last = await store.kvGet("lastSync");
  const fresh = last && Date.now() - last.at < 3 * 3600e3;
  if (fresh && !justSignedIn) return;
  const tk = await G.token();
  if (!tk) {
    // one silent bounce through Google per app session; if it fails we show a button
    if (!sessionStorage.getItem("oauth_silent_tried") && S.days.length) G.startSignIn({ silent: true });
    return;
  }
  await doSync();
}

async function doSync() {
  if (syncing) return;
  if (!(await G.token())) return G.startSignIn();
  syncing = true;
  setSyncLabel(`<span class="spin"></span> Syncing…`);
  try {
    const n = await G.syncRecent((step) => setSyncLabel(`<span class="spin"></span> ${step}…`));
    await reload();
    render();
    toast(`Synced ${n} day${n === 1 ? "" : "s"} from Google`);
  } catch (e) {
    if (e.code === "auth") {
      await store.kvSet("token", null);
      toast("Google sign-in expired, tap Sync");
    } else toast(e.message);
    setSyncLabel("Sync");
  } finally {
    syncing = false;
  }
}

function setSyncLabel(html) {
  const b = $("#syncBtn");
  if (b) b.innerHTML = html;
}

let toastTimer;
function toast(msg) {
  let t = $(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.style.display = "none"), 3500);
}

// ------------------------------------------------------------------ render

const TABS = [
  ["today", "Today", '<path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/><circle cx="12" cy="12" r="4"/>'],
  ["trends", "Trends", '<path d="M3 17l5-5 4 4 8-8"/><path d="M14 8h6v6"/>'],
  ["sleep", "Sleep", '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>'],
  ["age", "Age", '<path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.5-9.5 9-9.5 9z"/>'],
  ["insights", "Insights", '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/>'],
];

function render() {
  const nav = $("nav.tabs");
  nav.innerHTML = TABS.map(([id, label, icon]) => `<button data-tab="${id}" class="${S.tab === id ? "on" : ""}"><svg viewBox="0 0 24 24">${icon}</svg>${label}</button>`).join("");
  nav.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    S.tab = b.dataset.tab;
    sessionStorage.setItem("tab", S.tab);
    render();
    scrollTo(0, 0);
  };
  main.innerHTML = "";
  main.className = "fade-in";
  if (!S.days.length && S.tab !== "settings") return renderWelcome();
  ({ today: renderToday, trends: renderTrends, sleep: renderSleep, age: renderAge, insights: renderInsights, settings: renderSettings })[S.tab]();
}

function header(title, sub) {
  const h = document.createElement("div");
  h.className = "header";
  h.innerHTML = `<div><h1>${title}</h1><div class="date-sub">${sub || ""}</div></div>
    <div class="row" style="gap:8px">
      ${G.configured() ? `<button class="btn small secondary" id="syncBtn">Sync</button>` : ""}
      <button class="btn small secondary" id="gear" aria-label="Settings">⚙︎</button>
    </div>`;
  main.appendChild(h);
  const sb = $("#syncBtn", h);
  if (sb) sb.onclick = doSync;
  $("#gear", h).onclick = () => {
    S.tab = "settings";
    render();
  };
}

function card(html, cls = "") {
  const c = document.createElement("div");
  c.className = "card " + cls;
  c.innerHTML = html;
  main.appendChild(c);
  return c;
}
function section(title) {
  const h = document.createElement("h2");
  h.textContent = title;
  main.appendChild(h);
}

const latest = (key) => {
  for (let i = S.H.length - 1; i >= 0; i--) if (isNum(S.H[i][key])) return S.H[i];
  return null;
};

function delta(cur, base, { invert = false, unit = "", n = 0 } = {}) {
  if (!isNum(cur) || !isNum(base)) return `<span class="flat">no baseline yet</span>`;
  const d = cur - base;
  const good = invert ? d < 0 : d > 0;
  const cls = Math.abs(d) < (base * 0.02 || 0.1) ? "flat" : good ? "up" : "down";
  return `<span class="${cls}">${d > 0 ? "▲" : d < 0 ? "▼" : "•"} ${fmt(Math.abs(d), n)}${unit}</span> <span class="muted">vs ${fmt(base, n)}</span>`;
}

// ------------------------------------------------------------------ Today

function renderToday() {
  const last = S.H[S.H.length - 1];
  const r = latest("readiness"), sl = latest("asleep"), ld = latest("load");
  const d = new Date();
  header(greeting(), d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }));

  if (S.vault && S.vaultSeen && S.vault.generated > S.vaultSeen) unlockCard("Updated history available", "A newer version of your built-in history was published. Unlock it to merge it in.");
  for (const a of E.alerts(S.H)) card(`<h3>${esc(a.title)}</h3><p class="note">${esc(a.text)}</p>`, `alert ${a.level === "bad" ? "bad" : ""}`);

  const rings = card(`<div class="rings"></div><p class="note" id="advice" style="margin-top:12px"></p>`);
  const box = (el, title) => {
    const b = document.createElement("div");
    b.className = "ring-box";
    b.append(el);
    b.insertAdjacentHTML("beforeend", `<div class="ring-title">${title}</div>`);
    return b;
  };
  const rd = r ? r.readiness : null;
  const sleepPct = sl ? Math.min(100, (sl.asleep / (E.sleepStats(S.H).need || 480)) * 100) : null;
  $(".rings", rings).append(
    box(ring(rd ?? 0, { color: rd != null ? E.zoneColor(rd) : "var(--muted)", label: rd != null ? `${rd}%` : "–", sub: r && r.d !== last.d ? r.d.slice(5) : "" }), "Readiness"),
    box(ring(sleepPct ?? 0, { color: "var(--sleep)", label: sl ? hm(sl.asleep).replace(" ", "") : "–", sub: sl ? `${Math.round(sleepPct)}% of need` : "" }), "Sleep"),
    box(ring(ld ? (ld.load / 21) * 100 : 0, { color: "var(--strain)", label: ld ? fmt(ld.load, 1) : "–", sub: ld && ld.loadEstimated ? "estimated" : "strain" }), "Load"),
  );
  $("#advice", rings).textContent = advice(r, ld);

  section("Last night");
  const hrvRow = latest("hrv"), rhrRow = latest("rhr");
  const g = card(`<div class="grid2"></div>`, "tight");
  const grid = $(".grid2", g);
  const metric = (k, v, d, spark) => {
    const m = document.createElement("div");
    m.className = "metric";
    m.innerHTML = `<div class="k">${k}</div><div class="row"><div class="v">${v}</div></div><div class="d">${d}</div>`;
    if (spark) $(".row", m).appendChild(spark);
    grid.appendChild(m);
  };
  const recent = (key) => S.H.slice(-21).map((h) => h[key]);
  metric("HRV", `${fmt(hrvRow?.hrv)}<small> ms</small>`, delta(hrvRow?.hrv, hrvRow?.hrvBase, { unit: " ms" }), sparkline(recent("hrv"), { color: "var(--hrv)" }));
  metric("Resting HR", `${fmt(rhrRow?.rhr, rhrRow?.rhr % 1 ? 1 : 0)}<small> bpm</small>`, delta(rhrRow?.rhr, rhrRow?.rhrBase, { invert: true, unit: "", n: 1 }), sparkline(recent("rhr"), { color: "var(--rhr)" }));
  const rs = latest("resp"), sp = latest("spo2"), tp = latest("tempDev") || latest("skin");
  metric("Breathing", `${fmt(rs?.resp, 1)}<small> /min</small>`, delta(rs?.resp, rs?.respBase, { invert: true, n: 1 }));
  metric("Blood oxygen", `${fmt(sp?.spo2, 1)}<small> %</small>`, delta(sp?.spo2, sp?.spo2Base, { n: 1 }));
  metric("Temperature", tp && isNum(tp.tempDev) ? `${tp.tempDev > 0 ? "+" : ""}${fmt(tp.tempDev, 1)}<small> °C</small>` : `${fmt(tp?.skin, 1)}<small> °C</small>`, tp && isNum(tp.tempDev) ? `<span class="muted">vs your baseline</span>` : delta(tp?.skin, tp?.skinBase, { n: 1 }));
  const st = latest("steps");
  metric("Steps", fmt(st?.steps), `<span class="muted">${st && st.d === new Date().toISOString().slice(0, 10) ? "today so far" : st ? st.d : ""}</span>`, sparkline(recent("steps"), { color: "var(--good)" }));

  section("HRV status · 7-day trend");
  const from = Date.now() - 75 * DAY;
  const H = S.H.filter((h) => h.t >= from);
  const c = card(`<div class="row"><span class="pill ${statusCls(hrvRow?.hrvStatus)}">${hrvRow?.hrvStatus || "calibrating"}</span><small>${hrvRow ? `7-day avg ${fmt(hrvRow.hrv7)} ms` : ""}</small></div>`);
  c.appendChild(lineChart({
    series: [
      { name: "Nightly", color: "var(--hrv)", points: E.series(H, "hrv"), dots: true },
      { name: "7-day", color: "var(--text)", points: E.series(H, "hrv7"), width: 2.2 },
    ],
    band: { lo: E.series(H, "hrvNormLo"), hi: E.series(H, "hrvNormHi") },
    zones: deviceZones(H), unit: "ms", height: 180,
  }));
  c.insertAdjacentHTML("beforeend", `<p class="note">Shaded band = your normal range (60-day baseline ± 0.5 SD, Plews/HRV4Training). Below it for several days = accumulated stress; above it = well recovered. ${hrvRow && hrvRow.device === "fitbit" ? "On Fitbit this uses the deep-sleep RMSSD, the closest match to how WHOOP measured you." : ""}</p>`);
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
const statusCls = (s) => (s === "normal" ? "good" : s === "elevated" ? "good" : s === "suppressed" ? "bad" : "");

function advice(r, ld) {
  if (!r) return "Import your history or sync with Google to get a readiness score.";
  const x = r.readiness, tsb = ld ? ld.tsb : 0;
  if (x >= 67) return tsb < -4 ? "Well recovered, but you've been training hard. A solid session is fine; keep tomorrow easier." : "You're well recovered. A good day for your hardest session.";
  if (x >= 34) return "Moderately recovered. Train, but keep intensity in check and protect tonight's sleep.";
  return "Low readiness. Go easy: walking, mobility, early night. If it lasts 2+ days with high resting HR, rest properly.";
}

function deviceZones(H) {
  const z = [];
  let cur = null;
  for (const h of H) {
    if (!cur || cur.dev !== h.device) {
      if (cur) cur.to = h.t;
      cur = { dev: h.device, from: h.t, to: h.t };
      z.push(cur);
    } else cur.to = h.t;
  }
  return z.filter((x) => x.dev !== "phone").map((x) => ({ from: x.from, to: x.to, label: x.dev === "whoop" ? "WHOOP" : "Fitbit", color: x.dev === "whoop" ? "rgba(255,255,255,.03)" : "rgba(122,162,255,.06)" }));
}

// ------------------------------------------------------------------ Trends

function rangeSeg(onChange) {
  const opts = [[30, "30D"], [90, "90D"], [365, "1Y"], [3650, "All"]];
  const seg = document.createElement("div");
  seg.className = "seg";
  seg.innerHTML = opts.map(([v, l]) => `<button data-v="${v}" class="${S.range === v ? "on" : ""}">${l}</button>`).join("");
  seg.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    S.range = +b.dataset.v;
    onChange();
  };
  main.appendChild(seg);
}

function renderTrends() {
  header("Trends", "Your numbers vs your own baseline");
  rangeSeg(render);
  const from = Date.now() - S.range * DAY;
  const H = S.H.filter((h) => h.t >= from);
  const long = S.range > 365;
  const zones = deviceZones(H);
  const chart = (title, note, opts) => {
    const c = card(`<h3>${title}</h3>${note ? `<p class="note">${note}</p>` : ""}`);
    c.appendChild(lineChart({ zones, ...opts }));
  };
  chart("Readiness", S.model?.learned ? `Fitbit days use a formula learned from your WHOOP recoveries (R² ${fmt(S.model.r2, 2)}).` : "", {
    series: [
      { name: "Daily", color: "var(--good)", points: E.series(H, "readiness"), dots: true },
      { name: "7-day", color: "var(--text)", points: E.rolling(H, "readiness", long ? 30 : 7, { from }) },
    ], yMin: 0, yMax: 100,
  });
  chart("HRV", "Dots = nightly, line = rolling average.", {
    series: [
      { name: "Nightly", color: "var(--hrv)", points: E.series(H, "hrv"), dots: true },
      { name: long ? "30-day" : "7-day", color: "var(--text)", points: E.rolling(H, "hrv", long ? 30 : 7, { from }) },
    ],
  });
  chart("Resting heart rate", "Fitbit days use your raw lowest overnight HR, not Fitbit's smoothed value.", {
    series: [
      { name: "Nightly", color: "var(--rhr)", points: E.series(H, "rhr"), dots: true },
      { name: long ? "30-day" : "7-day", color: "var(--text)", points: E.rolling(H, "rhr", long ? 30 : 7, { from }) },
    ], fmt: (v) => Math.round(v),
  });
  chart("Sleep", "", {
    series: [
      { name: "Asleep (h)", color: "var(--sleep)", points: E.series(H, "asleep").map(([t, v]) => [t, v / 60]), dots: true },
      { name: "Average", color: "var(--text)", points: E.rolling(H, "asleep", long ? 30 : 7, { from }).map(([t, v]) => [t, v / 60]) },
    ], fmt: (v) => v.toFixed(1),
  });
  chart("Training load", "Fitness (42-day) vs fatigue (7-day). Form = fitness − fatigue.", {
    series: [
      { name: "Fitness", color: "var(--strain)", points: E.series(H, "ctl") },
      { name: "Fatigue", color: "var(--rhr)", points: E.series(H, "atl") },
      { name: "Form", color: "var(--muted)", points: E.series(H, "tsb"), dash: "3 3" },
    ], fmt: (v) => v.toFixed(1),
  });
  chart(long ? "Steps (monthly average)" : "Steps", "", {
    series: long
      ? [{ name: "Steps", color: "var(--good)", points: E.monthly(H, "steps") }]
      : [
          { name: "Daily", color: "var(--good)", points: E.series(H, "steps"), dots: true },
          { name: "7-day", color: "var(--text)", points: E.rolling(H, "steps", 7, { from }) },
        ],
  });
  if (H.some((h) => isNum(h.walkSpeed))) chart("Walking speed (km/h)", "From your iPhone. Gait speed is one of the strongest predictors of healthy ageing.", {
    series: [{ name: "Monthly", color: "var(--accent)", points: E.monthly(H, "walkSpeed") }], fmt: (v) => v.toFixed(2),
  });
}

// ------------------------------------------------------------------ Sleep

function renderSleep() {
  header("Sleep", "Duration, stages, timing and regularity");
  const s = E.sleepStats(S.H, 30);
  const last = latest("asleep");
  if (last) {
    const tot = (last.deep || 0) + (last.rem || 0) + (last.light || 0) + (last.awake || 0);
    const pct = (x) => (tot ? ((x || 0) / tot) * 100 : 0);
    const c = card(`<div class="row"><div><div class="k muted" style="font-size:12px">LAST NIGHT · ${last.d}</div><div class="big-age" style="font-size:40px">${hm(last.asleep)}</div></div>
      <div style="text-align:right"><div class="muted" style="font-size:12px">bed → wake</div><b>${last.on ? last.on.slice(11, 16) : "–"} → ${last.off ? last.off.slice(11, 16) : "–"}</b></div></div>
      ${tot ? `<div class="stage-bar"><span style="width:${pct(last.deep)}%;background:#3b5bdb"></span><span style="width:${pct(last.light)}%;background:#5ec8f2"></span><span style="width:${pct(last.rem)}%;background:#b18cff"></span><span style="width:${pct(last.awake)}%;background:#ff8a65"></span></div>
      <div class="legend"><span><i style="background:#3b5bdb"></i>Deep ${hm(last.deep)}</span><span><i style="background:#5ec8f2"></i>Light ${hm(last.light)}</span><span><i style="background:#b18cff"></i>REM ${hm(last.rem)}</span><span><i style="background:#ff8a65"></i>Awake ${hm(last.awake)}</span></div>` : `<p class="note">No stage data for this night.</p>`}`);
  }
  section("Last 30 nights");
  card(`<div class="grid2">
    <div class="metric"><div class="k">Regularity</div><div class="v">${fmt(s.regularity)}<small>/100</small></div><div class="d muted">same bed & wake time = 100</div></div>
    <div class="metric"><div class="k">Sleep debt (7 d)</div><div class="v">${s.debt7 != null ? hm(Math.max(0, s.debt7)) : "–"}</div><div class="d muted">vs ${hm(s.need)} need</div></div>
    <div class="metric"><div class="k">Typical bedtime</div><div class="v">${E.clock(s.onset)}</div><div class="d muted">± ${fmt(s.onsetSd)} min</div></div>
    <div class="metric"><div class="k">Typical wake</div><div class="v">${E.clock(s.wake)}</div><div class="d muted">± ${fmt(s.wakeSd)} min</div></div>
    <div class="metric"><div class="k">Mid-sleep</div><div class="v">${E.clock(s.mid)}</div><div class="d muted">your chronotype</div></div>
    <div class="metric"><div class="k">Social jet lag</div><div class="v">${s.socialJetLag != null ? fmt(Math.abs(s.socialJetLag)) : "–"}<small> min</small></div><div class="d muted">weekend vs weekday</div></div>
  </div><p class="note">Irregular sleep timing is linked to higher mortality independently of sleep length (Windred et al., 2024). Social jet lag over 60 min behaves like flying across a time zone every weekend.</p>`);
  const from = Date.now() - 120 * DAY;
  const H = S.H.filter((h) => h.t >= from);
  const c = card(`<h3>Bedtime & wake (last 4 months)</h3>`);
  const tm = (key) => H.filter((h) => h[key]).map((h) => {
    const m = +h[key].slice(11, 13) * 60 + +h[key].slice(14, 16);
    return [h.t, ((m + 720) % 1440) / 60 - 12];
  });
  c.appendChild(lineChart({ series: [{ name: "Bedtime", color: "var(--hrv)", points: tm("on"), dots: true, r: 2.2, opacity: 0.8 }, { name: "Wake", color: "var(--ok)", points: tm("off"), dots: true, r: 2.2, opacity: 0.8 }], fmt: (v) => E.clock(v * 60), zones: deviceZones(H) }));
  const c2 = card(`<h3>Deep & REM sleep</h3>`);
  c2.appendChild(lineChart({ series: [
    { name: "Deep", color: "#3b5bdb", points: E.rolling(H, "deep", 7, { from }) },
    { name: "REM", color: "var(--hrv)", points: E.rolling(H, "rem", 7, { from }) },
  ], zones: deviceZones(H), fmt: (v) => Math.round(v) + "m" }));
  c2.insertAdjacentHTML("beforeend", `<p class="note">7-day averages in minutes. Stage detection differs between WHOOP and Fitbit, so compare within the same shaded period.</p>`);
}

// ------------------------------------------------------------------ Age

function renderAge() {
  header("Biological age", "How old your body behaves, not your passport");
  const today = new Date().toISOString().slice(0, 10);
  const chrono = E.ageOn(S.profile.birthDate, today);
  const wa = wearableAge(S.H, S.profile);
  const labs = [...S.labs].sort((a, b) => (a.date < b.date ? -1 : 1));
  const ph = labs.map((l) => ({ lab: l, res: phenoAge(l, E.ageOn(S.profile.birthDate, l.date), labs) })).filter((x) => x.res);
  const lastPh = ph[ph.length - 1];

  const big = card(`<div class="muted" style="font-size:12px">BODY AGE · LAST 90 DAYS</div><div class="age-row"><div class="big-age" id="ba"></div><div class="age-delta" id="bd"></div></div><p class="note" id="bnote"></p>`);
  const head = wa ? wa.age : null;
  $("#ba", big).textContent = isNum(head) ? head.toFixed(1) : "–";
  if (isNum(head)) {
    const d = head - chrono;
    $("#bd", big).innerHTML = `<span class="${d <= 0 ? "up" : "down"}">${d <= 0 ? "" : "+"}${d.toFixed(1)} years</span><br><span class="muted">vs ${chrono.toFixed(1)} real</span>`;
  }
  // same estimate 6 months ago, for direction of travel
  const pastH = S.H.filter((h) => h.t <= Date.now() - 182 * DAY);
  const past = wearableAge(pastH, S.profile);
  const pastDev = pastH.length ? pastH[pastH.length - 1].device : null;
  const curDev = S.H.length ? S.H[S.H.length - 1].device : null;
  $("#bnote", big).innerHTML = `From your resting HR, fitness, steps, sleep and sleep regularity. Updates daily.${past ? ` Six months ago: <b>${past.age.toFixed(1)}</b> at ${past.chrono.toFixed(1)} real (gap ${(past.age - past.chrono).toFixed(1)} y${pastDev !== curDev ? `, measured on ${pastDev === "whoop" ? "WHOOP" : pastDev}, so part of the change is the device` : ""}).` : ""}`;

  section("Blood: Levine PhenoAge");
  if (!ph.length) card(`<p class="note">Add a blood test with albumin, creatinine, glucose, CRP, lymphocytes %, MCV, RDW, alkaline phosphatase and white cells to compute PhenoAge.</p>`);
  else {
    const c = card(`<div class="row"><div><div class="big-age" style="font-size:42px">${lastPh.res.age.toFixed(1)}</div><div class="muted">at ${E.ageOn(S.profile.birthDate, lastPh.lab.date).toFixed(1)} real · ${lastPh.lab.date}</div></div>
      <div class="pill ${lastPh.res.age < E.ageOn(S.profile.birthDate, lastPh.lab.date) ? "good" : "bad"}">${(lastPh.res.age - E.ageOn(S.profile.birthDate, lastPh.lab.date)).toFixed(1)} y</div></div>`);
    c.appendChild(lineChart({
      series: [
        { name: "PhenoAge", color: "var(--good)", points: ph.map((x) => [E.t(x.lab.date), x.res.age]), connect: true, width: 2.5 },
        { name: "Real age", color: "var(--muted)", points: ph.map((x) => [E.t(x.lab.date), E.ageOn(S.profile.birthDate, x.lab.date)]), dash: "4 4", connect: true },
      ], fmt: (v) => v.toFixed(1), height: 150,
    }));
    const rows = ph.map((x) => `<div class="list-row"><span class="l">${x.lab.date}${x.res.imputed.length ? ` <small>· estimated ${x.res.imputed.join(", ")}</small>` : ""}</span><span class="r">${x.res.age.toFixed(1)} <small class="muted">(${(x.res.age - E.ageOn(S.profile.birthDate, x.lab.date)).toFixed(1)})</small></span></div>`).join("");
    c.insertAdjacentHTML("beforeend", rows + `<details><summary>What drives your PhenoAge</summary>${lastPh.res.contrib.map((k) => `<div class="list-row"><span class="l">${k.name} <small>${k.value}</small></span><span class="r ${k.years <= 0 ? "up" : "down"}">${k.years > 0 ? "+" : ""}${k.years.toFixed(1)} y</span></div>`).join("")}<p class="note">Years each marker adds or removes vs a population-average value at your age. ${lastPh.res.note}</p></details>`);
  }

  section("Wearables: fitness & lifestyle age");
  if (!wa) card(`<p class="note">Not enough wearable data yet.</p>`);
  else {
    const c = card(`<div class="row"><div><div class="big-age" style="font-size:42px">${wa.age.toFixed(1)}</div><div class="muted">from the last 90 days</div></div><div class="pill ${wa.age < chrono ? "good" : "bad"}">${(wa.age - chrono).toFixed(1)} y</div></div>`);
    c.insertAdjacentHTML("beforeend", wa.components.map((k) => `<div class="list-row"><span class="l">${k.name}<br><small>${k.value}</small></span><span class="r ${k.years <= 0 ? "up" : "down"}">${k.years > 0 ? "+" : ""}${k.years.toFixed(1)} y</span></div>`).join("") + `<p class="note">${wa.note}</p>`);
  }
  if (labs.length) {
    section("Other blood markers");
    const l = labs[labs.length - 1];
    const keys = [["ldl", "LDL", "mg/dL", 0, 115], ["hdl", "HDL", "mg/dL", 40, 999], ["tg", "Triglycerides", "mg/dL", 0, 150], ["hba1c", "HbA1c", "%", 0, 5.7], ["vitD", "Vitamin D", "ng/mL", 30, 100], ["ferritin", "Ferritin", "µg/L", 30, 400], ["tsh", "TSH", "mIU/L", 0.27, 4.2], ["uricAcid", "Uric acid", "mg/dL", 3.4, 7]];
    card(keys.filter(([k]) => labs.some((x) => isNum(x[k]))).map(([k, name, unit, lo, hi]) => {
      const hist = labs.filter((x) => isNum(x[k]));
      const v = hist[hist.length - 1][k];
      const ok = v >= lo && v <= hi;
      return `<div class="list-row"><span class="l">${name}<br><small>${hist.map((x) => x[k]).join(" → ")}</small></span><span class="r ${ok ? "" : "down"}">${v} <small class="muted">${unit}</small></span></div>`;
    }).join("") + `<p class="note">Latest panel: ${l.date}. Flags use the lab's reference range, not medical advice.</p>`);
  }
}

// ------------------------------------------------------------------ Insights

function renderInsights() {
  header("Insights", "Patterns in your own data");
  const cmp = E.deviceComparison(S.H);
  section("WHOOP vs Fitbit: why your numbers changed");
  const row = (name, s) => (s ? `<div class="list-row"><span class="l">${name}<br><small>n=${s.n} nights</small></span><span class="r">${fmt(s.mean)} <small class="muted">± ${fmt(s.sd, 1)} · Δday ${fmt(s.dayChange, 1)}</small></span></div>` : "");
  card(`<h3>HRV</h3>${row("WHOOP (last-deep-sleep RMSSD)", cmp.hrv.whoop)}${row("Fitbit deep-sleep RMSSD (used here)", cmp.hrv.fitbitDeep)}${row("Fitbit app value (whole-night median)", cmp.hrv.fitbitAvg)}
    <h3 style="margin-top:14px">Resting heart rate</h3>${row("WHOOP (sleep RHR)", cmp.rhr.whoop)}${row("Your raw lowest overnight HR (used here)", cmp.rhr.fitbitRaw)}${row("Fitbit app value", cmp.rhr.fitbitApp)}
    <p class="note">It's the measurement, not you. Fitbit reports the median of ~80 five-minute HRV windows across the whole night, which irons out the night-to-night swings. WHOOP weighted the last deep-sleep window, so alcohol, late meals or illness show up strongly. Fitbit's resting HR is also smoothed over several days. Pulse uses Fitbit's deep-sleep HRV and computes your resting HR from raw overnight heart rate, then compares each device only with its own baseline, so trends stay meaningful across the switch.</p>`);

  section("What moves your HRV");
  const dr = E.drivers(S.H).slice(0, 9);
  const c = card(`<p class="note">Correlation with next-morning HRV (vs your baseline). Green = higher HRV, red = lower. “weak” = could be chance.</p>`);
  c.appendChild(barList(dr.map((x) => ({ label: esc(x.label), note: x.note, value: x.value })), { max: Math.max(0.3, ...dr.map((x) => Math.abs(x.value))) }));

  section("Your week");
  const wp = E.weekdayPattern(S.H, "hrvZ");
  const c2 = card(`<p class="note">Average HRV by morning, vs your baseline.</p>`);
  c2.appendChild(barList(wp.map((x) => ({ label: x.label, note: `n=${x.n}`, value: x.value })), { max: Math.max(0.4, ...wp.map((x) => Math.abs(x.value))), fmt: (v) => (v > 0 ? "+" : "") + v.toFixed(2) }));

  section("Year by year");
  const years = {};
  for (const h of S.H) {
    const y = h.d.slice(0, 4);
    years[y] ??= { steps: [], hrv: [], rhr: [], asleep: [] };
    for (const k of ["steps", "hrv", "rhr", "asleep"]) if (isNum(h[k])) years[y][k].push(h[k]);
  }
  card(Object.entries(years).reverse().map(([y, v]) => `<div class="list-row"><span class="l">${y}</span><span class="r">${fmt(E.median(v.steps))} <small class="muted">steps</small>${v.hrv.length > 20 ? ` · ${fmt(E.median(v.hrv))} <small class="muted">ms</small>` : ""}${v.asleep.length > 20 ? ` · ${hm(E.median(v.asleep))}` : ""}</span></div>`).join("") + `<p class="note">Medians per year (steps from iPhone before Nov 2026).</p>`);

  if (S.model) {
    section("How your readiness score works");
    const w = S.model.weights;
    card(`<p class="note">${S.model.learned ? `Learned from ${S.model.n} WHOOP days (R² = ${fmt(S.model.r2, 2)}): how WHOOP's recovery responded to your numbers. Fitbit days are scored with the same formula, using Fitbit's own baselines.` : "Using default weights until there's enough WHOOP history to learn from."}</p>
      <div class="list-row"><span class="l">Base</span><span class="r">${fmt(w[0], 0)}</span></div>
      <div class="list-row"><span class="l">+ per SD of HRV</span><span class="r">${fmt(w[1], 1)}</span></div>
      <div class="list-row"><span class="l">+ per SD of resting HR</span><span class="r">${fmt(w[2], 1)}</span></div>
      <div class="list-row"><span class="l">+ per SD of sleep</span><span class="r">${fmt(w[3], 1)}</span></div>
      <div class="list-row"><span class="l">+ per SD of breathing rate</span><span class="r">${fmt(w[4], 1)}</span></div>
      <div class="list-row"><span class="l">+ yesterday's load (full scale)</span><span class="r">${fmt(w[5], 1)}</span></div>`);
  }
}

// ------------------------------------------------------------------ Settings

async function renderSettings() {
  header("Settings", "Data, sync and backups");
  const last = await store.kvGet("lastSync");
  const tk = await G.token();
  const first = S.days[0]?.d, lastD = S.days[S.days.length - 1]?.d;
  card(`<h3>Google Health (Fitbit)</h3>
    <p class="note">${!G.configured() ? "No Google client ID set in config.js yet." : tk ? "Connected." : "Not connected right now (sign-in lasts about an hour)."}
    ${last ? `Last sync ${new Date(last.at).toLocaleString()}.` : "Never synced."}</p>
    ${G.configured() ? `<button class="btn" id="connect">${tk ? "Sync now" : "Connect Google & sync"}</button><button class="btn secondary" id="full">Re-sync last 60 days</button>` : ""}`);
  card(`<h3>History</h3><p class="note">${S.days.length ? `${S.days.length.toLocaleString()} days stored on this phone (${first} → ${lastD}).` : "Nothing imported yet."}</p>
    <label class="btn secondary" style="display:block;text-align:center">Import history file<input type="file" id="imp" style="display:none"></label>
    <button class="btn secondary" id="exp">Export backup</button>`);
  card(`<h3>Profile</h3><label class="field">Birth date<input type="date" id="bd" value="${S.profile.birthDate}"></label>
    <label class="field">Sex (M/F)<input type="text" id="sx" value="${S.profile.sex}" maxlength="1"></label><button class="btn secondary" id="saveP">Save profile</button>`);
  card(`<button class="btn secondary" id="wipe" style="color:var(--bad)">Delete all data from this phone</button>
    <p class="note">Pulse keeps everything on this device. Your data is only ever sent between this phone and Google.</p>`);
  const c = $("#connect");
  if (c) c.onclick = doSync;
  const f = $("#full");
  if (f) f.onclick = async () => {
    if (!(await G.token())) return G.startSignIn();
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10);
    syncing = true;
    toast("Re-syncing 60 days…");
    try {
      await G.syncRange(start, end, (s) => toast(`Syncing ${s}…`));
      await reload();
      render();
      toast("Done");
    } catch (e) {
      toast(e.message);
    } finally {
      syncing = false;
    }
  };
  $("#imp").onchange = (e) => importFile(e.target.files[0]);
  $("#exp").onclick = exportBackup;
  $("#saveP").onclick = async () => {
    await store.kvSet("profile", { birthDate: $("#bd").value, sex: ($("#sx").value || "M").toUpperCase() });
    await reload();
    toast("Saved");
  };
  $("#wipe").onclick = async () => {
    if (!confirm("Delete all Pulse data from this phone? This can't be undone (keep a backup).")) return;
    await store.wipe();
    await reload();
    render();
  };
}

async function importFile(file) {
  if (!file) return;
  toast("Importing…");
  try {
    const b = JSON.parse(await file.text());
    if (b.kind !== "pulse-history" && b.kind !== "pulse-backup") throw new Error("Not a Pulse history file");
    const n = await store.mergeDays(b.days || []);
    if (b.labs) await store.kvSet("labs", b.labs);
    if (b.profile) await store.kvSet("profile", b.profile);
    if (b.lastSync) await store.kvSet("lastSync", b.lastSync);
    await reload();
    S.tab = "today";
    render();
    toast(`Imported ${n.toLocaleString()} days`);
  } catch (e) {
    toast("Import failed: " + e.message);
  }
}

async function exportBackup() {
  const b = { kind: "pulse-backup", version: 1, generated: new Date().toISOString(), profile: S.profile, labs: S.labs, days: S.days, lastSync: await store.kvGet("lastSync") };
  const blob = new Blob([JSON.stringify(b)], { type: "application/json" });
  const file = new File([blob], `pulse-backup-${new Date().toISOString().slice(0, 10)}.json`, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Pulse backup" });
      return;
    } catch (_) {}
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
}

// ------------------------------------------------------------------ encrypted built-in history

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function unlockVault(pw) {
  const v = S.vault;
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.trim().toLowerCase()), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(v.salt), iterations: v.iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(v.iv) }, key, b64(v.ct)); // throws on a wrong password
  const b = JSON.parse(new TextDecoder().decode(plain));
  const n = await store.mergeDays(b.days || []);
  if (b.labs) await store.kvSet("labs", b.labs);
  if (b.profile) await store.kvSet("profile", b.profile);
  await store.kvSet("vaultGenerated", v.generated);
  S.vaultSeen = v.generated;
  return n;
}

function unlockCard(title, text) {
  const c = card(`<h3>${title}</h3><p class="note">${text}</p>
    <input type="password" id="vpw" placeholder="Password" autocomplete="current-password" autocapitalize="none" style="width:100%;background:var(--card2);color:var(--text);border:1px solid var(--line);border-radius:12px;padding:12px;font:inherit;margin:8px 0">
    <button class="btn" id="vgo">Unlock</button>`);
  const go = async () => {
    const btn = $("#vgo", c);
    btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span> Unlocking…`;
    try {
      const n = await unlockVault($("#vpw", c).value);
      await reload();
      S.tab = "today";
      render();
      toast(`Loaded ${n.toLocaleString()} days`);
      autoSync(false);
    } catch (_) {
      btn.disabled = false;
      btn.textContent = "Unlock";
      toast("Wrong password");
    }
  };
  $("#vgo", c).onclick = go;
  $("#vpw", c).onkeydown = (e) => e.key === "Enter" && go();
  return c;
}

function renderWelcome() {
  header("Pulse", "Your WHOOP, Fitbit & Apple Health history in one place");
  if (S.vault) {
    unlockCard("Unlock your history", "Your 7 years of data are built into the app, encrypted. Enter your password once; after that it stays on this phone.");
    return;
  }
  card(`<h3>1 · Import your history</h3><p class="note">Pick <b>pulse_history.json</b> (Files → iCloud Drive → Desktop → Health). It's read on this phone only.</p>
    <label class="btn" style="display:block;text-align:center">Choose file<input type="file" id="imp" style="display:none"></label>`);
  card(`<h3>2 · Connect Google</h3><p class="note">Pulse then pulls new Fitbit Air data from Google every time you open it.</p>${G.configured() ? `<button class="btn secondary" id="connect">Connect Google</button>` : `<p class="note">Google client ID not set yet.</p>`}`);
  $("#imp").onchange = (e) => importFile(e.target.files[0]);
  const c = $("#connect");
  if (c) c.onclick = () => G.startSignIn();
}

boot();
