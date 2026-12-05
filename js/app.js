import { CONFIG } from "./config.js";
import * as store from "./store.js";
import * as G from "./google.js";
import * as E from "./engine.js";
import { phenoAge, wearableAge } from "./bioage.js";
import * as charts from "./charts.js";
import * as viz from "./viz.js";
import { renderDetail, metricMeta, METRIC_KEYS } from "./detail.js";
import { renderCoach, coachFor, bedtimeNow } from "./coach.js";
import { renderDiscover, discoveries } from "./discover.js";
import { renderScience } from "./science.js";
import { renderForecast } from "./forecast.js";

const { ring, sparkline, lineChart, barList } = charts;
const $ = (s, r = document) => r.querySelector(s);
const main = $("#main");
const DAY = E.DAY;
const isNum = E.isNum;
const fmt = (x, n = 0) => (isNum(x) ? x.toLocaleString(undefined, { maximumFractionDigits: n, minimumFractionDigits: n }) : "–");
const hm = (min) => (isNum(min) ? `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, "0")}` : "–");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let S = { days: [], H: [], model: null, profile: CONFIG.profile, labs: [], tab: "today", route: "today", range: 90, version: 0, ctx: null, stack: ["today"], scrolls: {} };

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
  const r = await G.handleRedirect().catch(() => null); // must run before we read the hash as a route
  S.vault = await fetch("vault.dat", { cache: "no-cache" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  await reload();
  S.vaultSeen = await store.kvGet("vaultGenerated");
  initRouter();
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
  // one shared context per data version; heavy analyses are memoised against it
  S.version++;
  MEMO = new Map();
  S.ctx = { H: S.H, days: S.days, model: S.model, profile: S.profile, labs: S.labs, E, charts, viz, nav };
}

// ------------------------------------------------------------------ memo (per data version)

let MEMO = new Map();
function memo(key, fn) {
  if (!MEMO.has(key)) {
    const t0 = performance.now();
    let v;
    try {
      v = { ok: true, v: fn() };
    } catch (e) {
      console.error(`[pulse] ${key} failed`, e);
      v = { ok: false, e };
    }
    v.ms = Math.round(performance.now() - t0);
    MEMO.set(key, v);
  }
  const m = MEMO.get(key);
  if (!m.ok) throw m.e;
  return m.v;
}
/** Run cb(memo(key)) now if cached, otherwise after the first paint (so screens appear instantly). */
function deferred(key, fn, cb, delay = 24) {
  const ver = S.version, rid = renderId;
  const go = () => {
    if (ver !== S.version) return; // data changed meanwhile; the new render handles it
    let v;
    try {
      v = memo(key, fn);
    } catch (e) {
      return cb(null, e);
    }
    if (rid === renderId) cb(v);
  };
  if (MEMO.has(key)) go();
  else setTimeout(go, delay);
}
const getCoach = () => memo("coach", () => coachFor(S.H));
const getDiscoveries = () => memo("discover", () => discoveries(S.H, S.days));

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
    const n = await G.syncRecent((step) => setSyncLabel(`<span class="spin"></span> ${esc(step)}…`));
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

// ------------------------------------------------------------------ router
// Routes: tabs (today, trends, coach, discover, age) swap in place; sub-pages (detail:<key>, sleep,
// settings) push a history entry so the iOS edge-swipe / browser back returns where you came from.

const TABS = [
  ["today", "Today", '<path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/><circle cx="12" cy="12" r="4"/>'],
  ["trends", "Trends", '<path d="M3 17l5-5 4 4 8-8"/><path d="M14 8h6v6"/>'],
  ["coach", "Coach", '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>'],
  ["discover", "Discover", '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'],
  ["age", "Age", '<path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.5-9.5 9-9.5 9z"/>'],
];
const TAB_IDS = TABS.map((t) => t[0]);
const ROUTE_LABEL = { today: "Today", trends: "Trends", coach: "Coach", discover: "Discover", age: "Age", sleep: "Sleep", settings: "Settings", science: "Science Lab" };
const isDetail = (r) => typeof r === "string" && r.startsWith("detail:");
const isSub = (r) => isDetail(r) || r === "sleep" || r === "settings" || r === "science";
function cleanRoute(r) {
  if (r === "insights") return "discover"; // old tab, folded into Discover
  if (TAB_IDS.includes(r) || r === "sleep" || r === "settings" || r === "science") return r;
  if (isDetail(r) && METRIC_KEYS.includes(r.slice(7))) return r;
  return null;
}
const routeLabel = (r) => (isDetail(r) ? metricMeta[r.slice(7)]?.label || "Detail" : ROUTE_LABEL[r] || "Back");

function initRouter() {
  const fromHash = /^#[a-z]+(:[a-z0-9]+)?$/.test(location.hash) ? cleanRoute(location.hash.slice(1)) : null;
  const saved = cleanRoute(sessionStorage.getItem("route") || sessionStorage.getItem("tab") || "");
  const r = fromHash || saved || "today";
  S.stack = isSub(r) ? ["today", r] : [r];
  if (isSub(r)) {
    // seed a Today entry underneath so "back" has somewhere to go after a reload
    history.replaceState({ route: "today", idx: 0 }, "", "#today");
    history.pushState({ route: r, idx: 1 }, "", "#" + r);
  } else history.replaceState({ route: r, idx: 0 }, "", "#" + r);
  setRoute(r);
  addEventListener("popstate", onPop);
}

function setRoute(r) {
  S.route = r;
  if (TAB_IDS.includes(r)) S.tab = r;
  try {
    sessionStorage.setItem("route", r);
    if (TAB_IDS.includes(r)) sessionStorage.setItem("tab", r);
  } catch (_) {}
}

let pendingTab = null;
function onPop(e) {
  const st = e.state;
  if (pendingTab) {
    // we unwound sub-pages to switch tab: replace the root entry with the new tab
    const r = pendingTab;
    pendingTab = null;
    S.stack = [r];
    history.replaceState({ route: r, idx: 0 }, "", "#" + r);
    setRoute(r);
    render();
    scrollTo(0, 0);
    return;
  }
  const r = (st && cleanRoute(st.route)) || cleanRoute(location.hash.slice(1)) || "today";
  const idx = st && isNum(st.idx) ? st.idx : 0;
  S.stack = S.stack.slice(0, idx + 1);
  while (S.stack.length < idx + 1) S.stack.push(r);
  S.stack[idx] = r;
  setRoute(r);
  render();
  const y = S.scrolls[idx] || 0;
  scrollTo(0, y);
  requestAnimationFrame(() => scrollTo(0, y)); // again once deferred cards have laid out
}

/** nav(route): "today" | "trends" | "coach" | "discover" | "age" | "sleep" | "settings" | "detail:<key>" */
function nav(route) {
  const r = cleanRoute(route) || "today";
  const cur = S.route;
  if (r === cur) return scrollTo({ top: 0, behavior: "smooth" });
  const idx = S.stack.length - 1;
  S.scrolls[idx] = scrollY;
  // going back to where we came from (also the detail page's "‹ Today" button) = real history back
  if (idx > 0 && (S.stack[idx - 1] === r || (isDetail(cur) && r === "today"))) return history.back();
  if (TAB_IDS.includes(r)) {
    if (idx > 0) {
      // switching tab from a sub-page: unwind to the root entry, then swap it
      pendingTab = r;
      return history.go(-idx);
    }
    S.stack = [r];
    history.replaceState({ route: r, idx: 0 }, "", "#" + r);
  } else if (isDetail(cur) && isDetail(r)) {
    // hopping between metrics replaces, so back still returns to the origin screen
    S.stack[idx] = r;
    history.replaceState({ route: r, idx }, "", "#" + r);
  } else {
    S.stack.push(r);
    history.pushState({ route: r, idx: idx + 1 }, "", "#" + r);
  }
  setRoute(r);
  render();
  scrollTo(0, 0);
}
function goBack() {
  if (S.stack.length > 1) history.back();
  else nav("today");
}

// ------------------------------------------------------------------ render

let renderId = 0;
function render() {
  renderId++;
  const navEl = $("nav.tabs");
  const activeTab = TAB_IDS.includes(S.route) ? S.route : S.stack.slice().reverse().find((r) => TAB_IDS.includes(r)) || S.tab;
  navEl.innerHTML = TABS.map(([id, label, icon]) => `<button type="button" data-tab="${id}" class="${activeTab === id ? "on" : ""}" aria-label="${label}"${activeTab === id ? ' aria-current="page"' : ""}><svg viewBox="0 0 24 24">${icon}</svg>${label}</button>`).join("");
  navEl.onclick = (e) => {
    const b = e.target.closest("button");
    if (b) nav(b.dataset.tab);
  };
  main.innerHTML = "";
  main.className = "fade-in";
  main.dataset.route = S.route;
  if (!S.days.length && S.route !== "settings") return safe("welcome", renderWelcome);
  const r = S.route;
  if (isDetail(r)) return safe("detail page", () => renderDetailRoute(r.slice(7)));
  const fn = { today: renderToday, trends: renderTrends, coach: renderCoachTab, discover: renderDiscoverTab, age: renderAge, sleep: renderSleep, settings: renderSettings, science: renderScienceRoute }[r] || renderToday;
  const out = safe(ROUTE_LABEL[r] || r, fn);
  if (out && typeof out.catch === "function") out.catch((e) => renderError(ROUTE_LABEL[r] || r, e));
}

/** Never crash a whole screen: a failing section becomes a small note. */
function safe(name, fn, root = main) {
  try {
    return fn();
  } catch (e) {
    renderError(name, e, root);
  }
}
function renderError(name, e, root = main) {
  console.error(`[pulse] couldn't render ${name}`, e);
  const c = document.createElement("div");
  c.className = "card tight render-err";
  c.innerHTML = `<p class="note">Couldn't render ${esc(name)}. <small>${esc(e && e.message ? e.message : "")}</small></p>`;
  root.appendChild(c);
}

function header(title, sub, { back = false } = {}) {
  const h = document.createElement("div");
  h.className = "header" + (back ? " has-back" : "");
  const prev = S.stack[S.stack.length - 2];
  h.innerHTML = `${back ? `<button type="button" class="back-btn" aria-label="Back">‹ ${esc(prev ? routeLabel(prev) : "Today")}</button>` : ""}
    <div class="header-row"><div class="header-title"><h1>${title}</h1><div class="date-sub">${sub || ""}</div></div>
    <div class="row" style="gap:8px">
      ${G.configured() && !back ? `<button type="button" class="btn small secondary" id="syncBtn">Sync</button>` : ""}
      ${S.route !== "settings" ? `<button type="button" class="btn small secondary icon-btn" id="gear" aria-label="Settings">⚙︎</button>` : ""}
    </div></div>`;
  main.appendChild(h);
  const sb = $("#syncBtn", h);
  if (sb) {
    sb.onclick = doSync;
    if (syncing) sb.innerHTML = `<span class="spin"></span> Syncing…`;
  }
  const g = $("#gear", h);
  if (g) g.onclick = () => nav("settings");
  const bb = $(".back-btn", h);
  if (bb) bb.onclick = goBack;
}

function card(html, cls = "", root = main) {
  const c = document.createElement("div");
  c.className = "card " + cls;
  c.innerHTML = html;
  root.appendChild(c);
  return c;
}
/** A whole card that behaves like a button (>= 44px, chevron, pressed state). */
function tapCard(html, route, cls = "", root = main, label = "") {
  const c = document.createElement("button");
  c.type = "button";
  c.className = "card tap tap-card " + cls;
  c.innerHTML = html + `<span class="chev" aria-hidden="true">›</span>`;
  if (label) c.setAttribute("aria-label", label);
  c.onclick = () => nav(route);
  root.appendChild(c);
  return c;
}
/** Card whose title row is a button to a detail page; the chart below stays interactive. */
function linkedCard(title, route, note = "", root = main, right = "") {
  const c = card("", "", root);
  const b = document.createElement("button");
  b.type = "button";
  b.className = "card-link";
  b.innerHTML = `<h3>${title}</h3>${right ? `<span class="card-link-r">${right}</span>` : ""}<span class="chev" aria-hidden="true">›</span>`;
  b.onclick = () => nav(route);
  c.appendChild(b);
  if (note) c.insertAdjacentHTML("beforeend", `<p class="note">${note}</p>`);
  return c;
}
function section(title, root = main, route = null) {
  if (route) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "h2-link";
    b.innerHTML = `<h2>${title}</h2><span class="chev" aria-hidden="true">›</span>`;
    b.onclick = () => nav(route);
    root.appendChild(b);
    return b;
  }
  const h = document.createElement("h2");
  h.textContent = title;
  root.appendChild(h);
  return h;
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
const ago = (d) => {
  if (!d) return "";
  const days = Math.round((Date.parse(E.localDate()) - Date.parse(d)) / DAY);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? `${days} days ago` : d;
};

// ------------------------------------------------------------------ Today

function renderToday() {
  const last = S.H[S.H.length - 1];
  const r = latest("readiness"), sl = latest("asleep"), ld = latest("load");
  const d = new Date();
  header(greeting(), d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }));

  safe("update notice", () => {
    if (S.vault && S.vaultSeen && S.vault.generated > S.vaultSeen) unlockCard("Updated history available", "A newer version of your built-in history was published. Unlock it to merge it in.");
  });
  safe("alerts", () => {
    for (const a of E.alerts(S.H)) card(`<h3>${esc(a.title)}</h3><p class="note">${esc(a.text)}</p>`, `alert ${a.level === "bad" ? "bad" : ""}`);
  });

  // ---- rings: each opens its deep-dive
  safe("rings", () => {
    const rings = card(`<div class="rings"></div><p class="note" id="advice" style="margin-top:10px"></p>`, "rings-card");
    const box = (el, title, key) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ring-box tap";
      b.setAttribute("aria-label", `${title}: open details`);
      b.append(el);
      b.insertAdjacentHTML("beforeend", `<div class="ring-title">${title}<span class="chev" aria-hidden="true">›</span></div>`);
      b.onclick = () => nav("detail:" + key);
      return b;
    };
    const rd = r ? r.readiness : null;
    const sleepPct = sl ? Math.min(100, (sl.asleep / (E.sleepStats(S.H).need || 480)) * 100) : null;
    $(".rings", rings).append(
      box(ring(rd ?? 0, { color: rd != null ? E.zoneColor(rd) : "var(--muted)", label: rd != null ? `${rd}%` : "–", sub: r && r.readinessCalibrating ? "calibrating" : r && last && r.d !== last.d ? r.d.slice(5) : "" }), "Readiness", "readiness"),
      box(ring(sleepPct ?? 0, { color: "var(--sleep)", label: sl ? hm(sl.asleep).replace(" ", "") : "–", sub: sl ? `${Math.round(sleepPct)}% of need` : "" }), "Sleep", "sleep"),
      box(ring(ld ? (ld.load / 21) * 100 : 0, { color: "var(--strain)", label: ld ? fmt(ld.load, 1) : "–", sub: ld && ld.loadEstimated ? "estimated" : "strain" }), "Load", "load"),
    );
    $("#advice", rings).textContent = advice(r, ld);
  });

  // ---- coach: today's plan (lazy, memoised)
  safe("today's plan", () => {
    const slot = tapCard(`<div class="plan-mini"><div class="kicker">Today's plan</div><div class="skel-line"></div><div class="skel-line short"></div></div>`, "coach", "plan-card", main, "Open Coach");
    deferred("coach", () => coachFor(S.H), (C, err) => {
      const P = C && C.plan;
      if (!P || (!C.n.ready && !C.n.hrv)) {
        slot.querySelector(".plan-mini").innerHTML = `<div class="kicker">Today's plan</div><p class="note">${err ? "Couldn't build the plan right now." : "The coach needs ~60 nights with HRV to learn what moves your mornings."}</p>`;
        return;
      }
      const tr = P.today.training, tl = P.today.targetLoad || [];
      const lbl = { push: "Push", maintain: "Maintain", recover: "Recover" }[tr] || tr;
      const top = (C.levers || []).find((l) => l.confidence !== "weak");
      const bedNow = bedtimeNow(P.tonight);
      slot.querySelector(".plan-mini").innerHTML = `
        <div class="plan-top"><div><div class="kicker">Today's plan</div><div class="plan-call ${esc(tr)}">${esc(lbl)}</div></div>
          <div class="plan-num"><div class="kicker">Target load</div><b>${isNum(tl[0]) ? `${fmt(tl[0], tl[0] % 1 ? 1 : 0)}–${fmt(tl[1], tl[1] % 1 ? 1 : 0)}` : "–"}</b></div>
          <div class="plan-num"><div class="kicker">${bedNow.passed ? "In bed" : "In bed by"}</div><b>${esc(bedNow.label)}</b></div></div>
        <p class="note">${esc(P.today.why)}</p>
        ${top ? `<p class="note plan-lever">Biggest lever: <b>${esc(top.name)}</b> (${esc(top.unit)}: ${top.effectOnReadiness >= 0 ? "+" : ""}${fmt(top.effectOnReadiness, 1)} readiness, ${esc(top.confidence)})</p>` : ""}`;
    }, 30);
  });

  // ---- last night tiles
  section("Last night");
  safe("last night", () => {
    const hrvRow = latest("hrv"), rhrRow = latest("rhr");
    const g = card(`<div class="grid2"></div>`, "tight");
    const grid = $(".grid2", g);
    const metric = (k, key, v, dd, spark) => {
      const m = document.createElement("button");
      m.type = "button";
      m.className = "metric tap";
      m.setAttribute("aria-label", `${k}: open details`);
      m.innerHTML = `<div class="k">${k}<span class="chev" aria-hidden="true">›</span></div><div class="row"><div class="v">${v}</div></div><div class="d">${dd}</div>`;
      if (spark) $(".row", m).appendChild(spark);
      m.onclick = () => nav("detail:" + key);
      grid.appendChild(m);
    };
    const recent = (key) => S.H.slice(-21).map((h) => h[key]);
    metric("HRV", "hrv", `${fmt(hrvRow?.hrv)}<small> ms</small>`, delta(hrvRow?.hrv, hrvRow?.hrvBase, { unit: " ms" }), sparkline(recent("hrv"), { color: "var(--hrv)" }));
    metric("Resting HR", "rhr", `${fmt(rhrRow?.rhr, rhrRow?.rhr % 1 ? 1 : 0)}<small> bpm</small>`, delta(rhrRow?.rhr, rhrRow?.rhrBase, { invert: true, unit: "", n: 1 }), sparkline(recent("rhr"), { color: "var(--rhr)" }));
    const rs = latest("resp"), sp = latest("spo2"), tp = latest("tempDev") || latest("skin");
    metric("Breathing", "resp", `${fmt(rs?.resp, 1)}<small> /min</small>`, delta(rs?.resp, rs?.respBase, { invert: true, n: 1 }));
    metric("Blood oxygen", "spo2", `${fmt(sp?.spo2, 1)}<small> %</small>`, delta(sp?.spo2, sp?.spo2Base, { n: 1 }));
    metric("Temperature", "temp", tp && isNum(tp.tempDev) ? `${tp.tempDev > 0 ? "+" : ""}${fmt(tp.tempDev, 1)}<small> °C</small>` : `${fmt(tp?.skin, 1)}<small> °C</small>`, tp && isNum(tp.tempDev) ? `<span class="muted">vs your baseline</span>` : delta(tp?.skin, tp?.skinBase, { n: 1 }));
    const st = latest("steps");
    metric("Steps", "steps", fmt(st?.steps), `<span class="muted">${st && st.d === E.localDate() ? "today so far" : st ? esc(ago(st.d)) : ""}</span>`, sparkline(recent("steps"), { color: "var(--good)" }));
  });

  // ---- last night's hypnogram -> sleep lab
  safe("sleep stages", () => {
    const n = [...S.H].reverse().find((h) => Array.isArray(h.stages) && h.stages.length);
    if (!n) return;
    const c = linkedCard("Sleep stages", "sleep", "", main, `<small class="muted">${esc(ago(n.d))} · ${esc(hm(n.asleep))}</small>`);
    c.appendChild(viz.hypnogram(n.stages, {}));
    c.insertAdjacentHTML("beforeend", `<p class="note">Your night as a timeline. Tap the title for bedtimes, regularity and stage trends.</p>`);
  });

  // ---- tomorrow (forecast module trains lazily and caches per H)
  safe("forecast", () => renderForecast(main, S.ctx));

  // ---- discoveries teaser
  safe("discoveries", () => {
    const slot = tapCard(`<div class="disc-mini"><div class="kicker">Discoveries</div><div class="skel-line"></div><div class="skel-line"></div><div class="skel-line short"></div></div>`, "discover", "disc-card", main, "Open Discover");
    deferred("discover", () => discoveries(S.H, S.days), (list, err) => {
      const box = slot.querySelector(".disc-mini");
      if (!list || !list.length) {
        box.innerHTML = `<div class="kicker">Discoveries</div><p class="note">${err ? "Couldn't mine patterns right now." : "Not enough data yet to find trustworthy patterns."}</p>`;
        return;
      }
      const top = list.slice(0, 3);
      box.innerHTML = `<div class="kicker">Discoveries · ${list.length} found</div>` + top.map((x) => `<div class="disc-row"><span class="disc-kind">${esc(KIND[x.kind] || x.kind)}</span><span class="disc-title">${esc(x.title)}</span><span class="pill ${x.confidence === "strong" ? "good" : x.confidence === "good" ? "good" : x.confidence === "moderate" ? "ok" : ""}">${esc(x.confidence)}</span></div>`).join("") +
        `<p class="note">Mined from ${fmt(list.meta ? list.meta.days : S.H.length)} days; only results that survive a false-discovery filter are shown.</p>`;
    }, 80);
  });

  // ---- HRV status chart
  safe("HRV status", () => {
    const hrvRow = latest("hrv");
    const c = linkedCard("HRV status · 7-day trend", "detail:hrv", "", main, `<span class="pill ${statusCls(hrvRow?.hrvStatus)}">${esc(hrvRow?.hrvStatus || "calibrating")}</span>`);
    const from = Date.now() - 75 * DAY;
    const H = S.H.filter((h) => h.t >= from);
    if (hrvRow) c.insertAdjacentHTML("beforeend", `<p class="note" style="margin-top:0">7-day average ${fmt(hrvRow.hrv7)} ms.</p>`);
    c.appendChild(lineChart({
      series: [
        { name: "Nightly", color: "var(--hrv)", points: E.series(H, "hrv"), dots: true },
        { name: "7-day", color: "var(--text)", points: E.series(H, "hrv7"), width: 2.2 },
      ],
      band: { lo: E.series(H, "hrvNormLo"), hi: E.series(H, "hrvNormHi") },
      zones: deviceZones(H), unit: "ms", height: 180,
    }));
    c.insertAdjacentHTML("beforeend", `<p class="note">Shaded band = your normal range (60-day baseline ± 0.5 SD, Plews/HRV4Training). Below it for several days = accumulated stress; above it = well recovered. ${hrvRow && hrvRow.device === "fitbit" ? "On Fitbit this uses the deep-sleep RMSSD, the closest match to how WHOOP measured you." : ""}</p>`);
  });
}
const KIND = { changepoint: "Shift", season: "Season", anomaly: "Anomaly", correlation: "Link", record: "Record", streak: "Streak", regime: "Pattern", habit: "Habit" };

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
  // a few phone-only days inside the WHOOP era must not split it into two zones ("WHOOPWHOOP" labels)
  const merged = [];
  for (const x of z.filter((q) => q.dev !== "phone")) {
    const prev = merged[merged.length - 1];
    if (prev && prev.dev === x.dev) prev.to = x.to;
    else merged.push({ ...x });
  }
  // a label in a sliver of shading gets clipped at the chart edge ("Fitbi", "F"): leave it off
  const span = H.length ? H[H.length - 1].t - H[0].t : 0;
  return merged.map((x) => ({ from: x.from, to: x.to, label: x.to - x.from < span * 0.08 ? "" : x.dev === "whoop" ? "WHOOP" : "Fitbit", color: x.dev === "whoop" ? "rgba(255,255,255,.03)" : "rgba(122,162,255,.06)" }));
}

// ------------------------------------------------------------------ Detail

function renderDetailRoute(key) {
  renderDetail(main, key, S.ctx);
  // the module's back button says "Today"; name the real origin (it does history.back via nav)
  const prev = S.stack[S.stack.length - 2];
  const bb = $(".dt-back", main);
  if (bb && prev) bb.textContent = "‹ " + routeLabel(prev);
  // keep the selected metric chip visible (Temperature/Blood oxygen sit off-screen at 375px)
  const chip = $(".dt-chip.on", main), strip = chip && chip.parentElement;
  if (strip && strip.scrollWidth > strip.clientWidth) {
    const cr = chip.getBoundingClientRect(), sr = strip.getBoundingClientRect();
    strip.scrollLeft += cr.left - sr.left - (sr.width - cr.width) / 2;
  }
  if (key === "sleep") {
    const page = $(".dt", main) || main;
    tapCard(`<h3>Sleep lab</h3><p class="note">Last night's stages, bedtime &amp; wake drift, regularity, chronotype and social jet lag.</p>`, "sleep", "", page, "Open sleep lab");
  }
}

// ------------------------------------------------------------------ Coach & Discover tabs

function loadingCard(text) {
  return card(`<div class="loading-row"><span class="spin"></span> ${esc(text)}</div><div class="skel-block"></div>`, "loading-card");
}

function renderCoachTab() {
  header("Coach", "What to do next, learned from your own nights");
  const host = document.createElement("div");
  main.appendChild(host);
  const ph = loadingCard("Fitting your path model and backtests…");
  deferred("coach", () => coachFor(S.H), (C, err) => {
    ph.remove();
    if (err) return renderError("Coach", err, host);
    safe("Coach", () => renderCoach(host, S.ctx), host);
  });
}

function renderScienceRoute() {
  header("Science Lab", "Open-source algorithms, validated on your data");
  const host = document.createElement("div");
  main.appendChild(host);
  const ph = loadingCard("Running 5 research-grade algorithm suites…");
  setTimeout(() => {
    ph.remove();
    safe("Science Lab", () => renderScience(host, S.ctx), host);
  }, 30);
}

function renderDiscoverTab() {
  header("Discover", "Patterns hiding in your data");
  safe("science link", () => linkedCard("🔬 Science Lab", "science", "Recovery ensemble, illness watch, life chapters, body clock: open-source algorithms validated on your data"));
  const host = document.createElement("div");
  main.appendChild(host);
  const ph = loadingCard("Mining 7 years of data…");
  deferred("discover", () => discoveries(S.H, S.days), (list, err) => {
    ph.remove();
    if (err) renderError("Discover feed", err, host);
    else safe("Discover feed", () => renderDiscover(host, { ...S.ctx, discoveries: list }), host);
    const more = document.createElement("div");
    host.appendChild(more);
    safe("more patterns", () => renderInsights(more), more);
  });
}

// ------------------------------------------------------------------ Trends

function rangeSeg(onChange) {
  const opts = [[30, "30D"], [90, "90D"], [365, "1Y"], [3650, "All"]];
  const seg = document.createElement("div");
  seg.className = "seg";
  seg.innerHTML = opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${S.range === v ? "on" : ""}">${l}</button>`).join("");
  seg.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    S.range = +b.dataset.v;
    onChange();
  };
  main.appendChild(seg);
}

function renderTrends() {
  header("Trends", "Your numbers vs your own baseline. Tap a title to dig in.");
  rangeSeg(() => {
    const y = scrollY;
    render();
    scrollTo(0, y);
  });
  const from = Date.now() - S.range * DAY;
  const H = S.H.filter((h) => h.t >= from);
  const long = S.range > 365;
  const zones = deviceZones(H);
  const skipped = [];
  const chart = (title, note, opts, key) =>
    safe(title, () => {
      // a wall of "No data yet" boxes (phone-only history, short ranges) helps nobody: list them once instead
      // (an all-zero series, e.g. training load with no strain data, counts as empty too)
      if (!opts.series.some((sr) => sr.points && sr.points.some((p) => isFinite(p[1]) && p[1] !== 0))) return skipped.push(title);
      const c = key ? linkedCard(title, "detail:" + key, note) : card(`<h3>${title}</h3>${note ? `<p class="note">${note}</p>` : ""}`);
      c.appendChild(lineChart({ zones, ...opts }));
    });
  chart("Readiness", S.model?.learned ? `Fitbit days use a formula learned from your WHOOP recoveries (R² ${fmt(S.model.r2, 2)}).` : "", {
    series: [
      { name: "Daily", color: "var(--good)", points: E.series(H, "readiness"), dots: true },
      { name: long ? "30-day" : "7-day", color: "var(--text)", points: E.rolling(H, "readiness", long ? 30 : 7, { from }) },
    ], yMin: 0, yMax: 100,
  }, "readiness");
  chart("HRV", "Dots = nightly, line = rolling average.", {
    series: [
      { name: "Nightly", color: "var(--hrv)", points: E.series(H, "hrv"), dots: true },
      { name: long ? "30-day" : "7-day", color: "var(--text)", points: E.rolling(H, "hrv", long ? 30 : 7, { from }) },
    ],
  }, "hrv");
  chart("Resting heart rate", "Fitbit days use your raw lowest overnight HR, not Fitbit's smoothed value.", {
    series: [
      { name: "Nightly", color: "var(--rhr)", points: E.series(H, "rhr"), dots: true },
      { name: long ? "30-day" : "7-day", color: "var(--text)", points: E.rolling(H, "rhr", long ? 30 : 7, { from }) },
    ], fmt: (v) => Math.round(v),
  }, "rhr");
  chart("Sleep", "Hours asleep per night.", {
    series: [
      { name: "Asleep (h)", color: "var(--sleep)", points: E.series(H, "asleep").map(([t, v]) => [t, v / 60]), dots: true },
      { name: "Average", color: "var(--text)", points: E.rolling(H, "asleep", long ? 30 : 7, { from }).map(([t, v]) => [t, v / 60]) },
    ], fmt: (v) => v.toFixed(1),
  }, "sleep");
  chart("Training load", "Fitness (42-day) vs fatigue (7-day). Form = fitness − fatigue.", {
    series: [
      { name: "Fitness", color: "var(--strain)", points: E.series(H, "ctl") },
      { name: "Fatigue", color: "var(--rhr)", points: E.series(H, "atl") },
      { name: "Form", color: "var(--muted)", points: E.series(H, "tsb"), dash: "3 3" },
    ], fmt: (v) => v.toFixed(1),
  }, "load");
  chart(long ? "Steps (monthly average)" : "Steps", "", {
    series: long
      ? [{ name: "Steps", color: "var(--good)", points: E.monthly(H, "steps"), connect: true }]
      : [
          { name: "Daily", color: "var(--good)", points: E.series(H, "steps"), dots: true },
          { name: "7-day", color: "var(--text)", points: E.rolling(H, "steps", 7, { from }) },
        ],
    // 5-digit labels ("19428") overflow the 30px axis gutter
    fmt: (v) => (Math.abs(v) >= 1000 ? (v / 1000).toFixed(1) + "k" : String(Math.round(v))),
  }, "steps");
  if (H.some((h) => isNum(h.walkSpeed))) chart("Walking speed (km/h)", "From your iPhone. Gait speed is one of the strongest predictors of healthy ageing.", {
    series: [{ name: "Monthly", color: "var(--accent)", points: E.monthly(H, "walkSpeed"), connect: true }], fmt: (v) => v.toFixed(2), zones: [],
  });

  if (skipped.length) card(`<p class="note">Nothing to chart in this range for ${esc(skipped.join(", "))}. Try a longer range, or sync a WHOOP or Fitbit for the overnight metrics.</p>`);

  // 24-hour heart-rate map: only days where the watch saw most of the day
  safe("24-hour heart rate", () => {
    const rows = S.H.filter((h) => Array.isArray(h.hr24) && h.hr24.filter(isNum).length >= 18).slice(-60).map((h) => ({ d: h.d, hours: h.hr24 }));
    if (rows.length < 5) return;
    const c = card(`<h3>Your day, hour by hour</h3><p class="note">Average heart rate per hour on the ${rows.length} most recent fully-tracked days. Dark = calm, bright = active. Shows when you really wind down.</p>`);
    c.appendChild(viz.hourHeatmap(rows, { unit: "bpm" }));
  });
}

// ------------------------------------------------------------------ Sleep lab

function renderSleep() {
  header("Sleep lab", "Stages, timing and regularity", { back: true });
  const s = E.sleepStats(S.H, 30);
  const last = latest("asleep");
  safe("last night", () => {
    if (!last) return;
    const tot = (last.deep || 0) + (last.rem || 0) + (last.light || 0) + (last.awake || 0);
    const pct = (x) => (tot ? ((x || 0) / tot) * 100 : 0);
    const c = card(`<div class="row"><div><div class="k muted" style="font-size:12px">LAST NIGHT · ${esc(new Date(last.d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }).toUpperCase())}</div><div class="big-age" style="font-size:40px">${hm(last.asleep)}</div></div>
      <div style="text-align:right"><div class="muted" style="font-size:12px">bed → wake</div><b>${last.on ? esc(last.on.slice(11, 16)) : "–"} → ${last.off ? esc(last.off.slice(11, 16)) : "–"}</b></div></div>
      ${tot && !(Array.isArray(last.stages) && last.stages.length) ? `<div class="stage-bar"><span style="width:${pct(last.deep)}%;background:var(--st-deep,#3b5bdb)"></span><span style="width:${pct(last.light)}%;background:var(--st-light,#5ec8f2)"></span><span style="width:${pct(last.rem)}%;background:var(--st-rem,#b18cff)"></span><span style="width:${pct(last.awake)}%;background:var(--st-awake,#ff8a65)"></span></div>
      <div class="legend"><span><i style="background:var(--st-deep,#3b5bdb)"></i>Deep ${hm(last.deep)}</span><span><i style="background:var(--st-light,#5ec8f2)"></i>Light ${hm(last.light)}</span><span><i style="background:var(--st-rem,#b18cff)"></i>REM ${hm(last.rem)}</span><span><i style="background:var(--st-awake,#ff8a65)"></i>Awake ${hm(last.awake)}</span></div>` : tot ? "" : `<p class="note">No stage data for this night.</p>`}`);
    if (Array.isArray(last.stages) && last.stages.length) c.appendChild(viz.hypnogram(last.stages, {}));
  });
  tapCard(`<h3>Sleep deep-dive</h3><p class="note">History, baseline, what predicts your sleep, records and calendar.</p>`, "detail:sleep", "", main, "Open sleep details");
  section("Last 30 nights");
  safe("sleep stats", () => card(`<div class="grid2">
    <div class="metric"><div class="k">Regularity</div><div class="v">${fmt(s.regularity)}<small>/100</small></div><div class="d muted">same bed & wake time = 100</div></div>
    <div class="metric"><div class="k">Sleep debt (7 d)</div><div class="v">${s.debt7 != null ? hm(Math.max(0, s.debt7)) : "–"}</div><div class="d muted">vs ${hm(s.need)} need</div></div>
    <div class="metric"><div class="k">Typical bedtime</div><div class="v">${E.clock(s.onset)}</div><div class="d muted">± ${fmt(s.onsetSd)} min</div></div>
    <div class="metric"><div class="k">Typical wake</div><div class="v">${E.clock(s.wake)}</div><div class="d muted">± ${fmt(s.wakeSd)} min</div></div>
    <div class="metric"><div class="k">Mid-sleep</div><div class="v">${E.clock(s.mid)}</div><div class="d muted">your chronotype</div></div>
    <div class="metric"><div class="k">Social jet lag</div><div class="v">${s.socialJetLag != null ? fmt(Math.abs(s.socialJetLag)) : "–"}<small> min</small></div><div class="d muted">weekend vs weekday</div></div>
  </div><p class="note">Irregular sleep timing is linked to higher mortality independently of sleep length (Windred et al., 2024). Social jet lag over 60 min behaves like flying across a time zone every weekend.</p>`));
  safe("sleep clock", () => {
    const nights = viz.nightsFromH(S.H);
    if (nights.length < 7) return;
    const c = card(`<h3>Sleep clock · 90 nights</h3><p class="note">Each arc is one night on a 24-hour dial, newest outside. A tight bundle = a regular body clock.</p>`);
    c.appendChild(viz.polarClock(nights, { days: 90 }));
  });
  safe("bedtime chart", () => {
    const from = Date.now() - 120 * DAY;
    const H = S.H.filter((h) => h.t >= from);
    const c = card(`<h3>Bedtime & wake (last 4 months)</h3>`);
    // hours on an 18:00 -> 18:00 axis (values 18..42), so a night never wraps through midnight
    const tm = (key) => H.filter((h) => h[key]).map((h) => {
      const m = +h[key].slice(11, 13) * 60 + +h[key].slice(14, 16);
      return [h.t, 18 + ((m - 1080 + 1440) % 1440) / 60];
    });
    const on = tm("on"), off = tm("off"), ys = on.concat(off).map((p) => p[1]);
    let yMin, yMax;
    if (ys.length) {
      // whole-hour gridlines: the chart draws 4 evenly spaced labels, so make the span a multiple of 3 h
      yMin = Math.floor(Math.min(...ys));
      yMax = yMin + Math.max(3, Math.ceil((Math.ceil(Math.max(...ys)) - yMin) / 3) * 3);
    }
    const hh = (v) => { const x = ((Math.round(v * 60) % 1440) + 1440) % 1440, m = x % 60; return m ? `${Math.floor(x / 60)}:${String(m).padStart(2, "0")}` : `${Math.floor(x / 60)}h`; };
    c.appendChild(lineChart({ series: [{ name: "Bedtime", color: "var(--hrv)", points: on, dots: true, r: 2.2, opacity: 0.8 }, { name: "Wake", color: "var(--ok)", points: off, dots: true, r: 2.2, opacity: 0.8 }], fmt: hh, yMin, yMax, zones: deviceZones(H) }));
    c.insertAdjacentHTML("beforeend", `<p class="note">Later clock time is higher. Two tight, flat bands mean a regular body clock.</p>`);
    const c2 = card(`<h3>Deep & REM sleep</h3>`);
    c2.appendChild(lineChart({ series: [
      { name: "Deep", color: "#3b5bdb", points: E.rolling(H, "deep", 7, { from }) },
      { name: "REM", color: "var(--hrv)", points: E.rolling(H, "rem", 7, { from }) },
    ], zones: deviceZones(H), fmt: (v) => Math.round(v) + "m" }));
    c2.insertAdjacentHTML("beforeend", `<p class="note">7-day averages in minutes. Stage detection differs between WHOOP and Fitbit, so compare within the same shaded period.</p>`);
  });
}

// ------------------------------------------------------------------ Age

function renderAge() {
  header("Biological age", "How old your body behaves, not your passport");
  const today = E.localDate();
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
      <div><div class="pill ${lastPh.res.age < E.ageOn(S.profile.birthDate, lastPh.lab.date) ? "good" : "bad"}">${(lastPh.res.age - E.ageOn(S.profile.birthDate, lastPh.lab.date)).toFixed(1)} y</div>${lastPh.res.lowConfidence ? `<div class="pill ok" style="margin-top:6px">mostly estimated markers · low confidence</div>` : ""}${lastPh.res.outOfRange ? `<div class="pill" style="margin-top:6px">below model range</div>` : ""}</div></div>`);
    c.appendChild(lineChart({
      series: [
        { name: "PhenoAge", color: "var(--good)", points: ph.map((x) => [E.t(x.lab.date), x.res.age]), connect: true, width: 2.5 },
        { name: "Real age", color: "var(--muted)", points: ph.map((x) => [E.t(x.lab.date), E.ageOn(S.profile.birthDate, x.lab.date)]), dash: "4 4", connect: true },
      ], fmt: (v) => v.toFixed(1), height: 150,
    }));
    const rows = ph.map((x) => {
      const gap = x.res.age - E.ageOn(S.profile.birthDate, x.lab.date);
      const when = new Date(x.lab.date + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
      const flags = `${x.res.lowConfidence ? ` <span class="pill ok">low confidence</span>` : ""}${x.res.outOfRange ? ` <span class="pill">outside model range</span>` : ""}`;
      return `<div class="list-row"><span class="l">${esc(when)}${x.res.imputed.length ? ` <small>· estimated ${esc(x.res.imputed.join(", "))}</small>` : ""}${flags}</span><span class="r">${x.res.age.toFixed(1)} <small class="muted">${gap > 0 ? "+" : ""}${gap.toFixed(1)} y</small></span></div>`;
    }).join("");
    c.insertAdjacentHTML("beforeend", rows + `<details><summary>What drives your PhenoAge</summary>${lastPh.res.contrib.map((k) => `<div class="list-row"><span class="l">${k.name} <small>${k.value}</small></span><span class="r ${k.years <= 0 ? "up" : "down"}">${k.years > 0 ? "+" : ""}${k.years.toFixed(1)} y</span></div>`).join("")}<p class="note">Years each marker adds or removes vs a population-average value at your age. ${lastPh.res.note}</p></details>`);
  }

  section("Wearables: fitness & lifestyle age");
  if (!wa) card(`<p class="note">Not enough wearable data yet.</p>`);
  else {
    const c = card(`<div class="row"><div><div class="big-age" style="font-size:42px">${wa.age.toFixed(1)}</div><div class="muted">from the last 90 days${wa.basis ? ` · resting HR from ${esc(wa.basis.device)}` : ""}</div></div><div class="pill ${wa.age < chrono ? "good" : "bad"}">${(wa.age - chrono).toFixed(1)} y</div></div>`);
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

// ------------------------------------------------------------------ Insights (in Discover)

// The old Insights tab, now the tail of Discover: device comparison, HRV drivers, week, years, readiness formula.
function renderInsights(root) {
  const card = (html, cls = "") => cardIn(html, cls, root);
  const section = (title) => sectionIn(title, root);
  section("Under the hood");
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


const cardIn = (html, cls, root) => card(html, cls, root);
const sectionIn = (title, root) => section(title, root);
/** Jump to a root screen, dropping the in-app back stack (after import / unlock). */
function resetTo(r) {
  S.stack = [r];
  history.replaceState({ route: r, idx: 0 }, "", "#" + r);
  setRoute(r);
  render();
  scrollTo(0, 0);
}

// ------------------------------------------------------------------ Settings

async function renderSettings() {
  header("Settings", "Data, sync and backups", { back: true });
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
    const end = E.localDate();
    const start = E.localDate(Date.now() - 60 * DAY);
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
    resetTo("today");
    toast(`Imported ${n.toLocaleString()} days`);
  } catch (e) {
    toast("Import failed: " + e.message);
  }
}

async function exportBackup() {
  const b = { kind: "pulse-backup", version: 1, generated: new Date().toISOString(), profile: S.profile, labs: S.labs, days: S.days, lastSync: await store.kvGet("lastSync") };
  const blob = new Blob([JSON.stringify(b)], { type: "application/json" });
  const file = new File([blob], `pulse-backup-${E.localDate()}.json`, { type: "application/json" });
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
      resetTo("today");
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
