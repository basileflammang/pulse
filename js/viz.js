// Pulse viz: dependency-free SVG visualisations for a phone screen (dark theme, CSS vars).
// Every builder returns a <div class="viz ..."> wrapper holding an SVG plus a tap/hover readout.
// Empty or unusable input returns a wrapper with a "Not enough data" note instead of throwing.
// Ideas borrowed from chronobiology actograms, Kubios-style Poincare plots, GitHub contribution
// calendars, joyplots (ridgelines), Oura/WHOOP hypnograms and SEM path diagrams.

const NS = "http://www.w3.org/2000/svg";
const DAY = 864e5;
let UID = 0;

// ------------------------------------------------------------------ small helpers

export const isNum = (x) => typeof x === "number" && isFinite(x);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r1 = (x) => Math.round(x * 10) / 10;
const defFmt = (v) => (!isNum(v) ? "–" : Math.abs(v) >= 100 ? String(Math.round(v)) : String(r1(v)));
const signed = (v, n = 2) => { const a = Math.abs(v).toFixed(n); return (+a === 0 ? "" : v > 0 ? "+" : "−") + a; };

function S(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function D(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
function T(parent, x, y, str, attrs = {}) {
  const t = S("text", { x: r1(x), y: r1(y), ...attrs }, parent);
  t.textContent = str;
  return t;
}
const P = (n) => (Math.round(n * 10) / 10).toString();

function sortedNums(a) {
  return a.filter(isNum).sort((x, y) => x - y);
}
function quant(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
function mean(a) {
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
}
function sd(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
/** fraction of sorted values strictly below v (+ half the ties) -> percentile 0..100 */
function pctRank(sorted, v) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; }
  let eq = lo;
  while (eq < sorted.length && sorted[eq] === v) eq++;
  return (100 * (lo + (eq - lo) / 2)) / sorted.length;
}
function ordinal(n) {
  const k = Math.round(n), s = ["th", "st", "nd", "rd"], v = k % 100;
  return k + (s[(v - 20) % 10] || s[v] || s[0]);
}
// normal CDF (Abramowitz-Stegun erf)
function phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
const strength = (r) => { const a = Math.abs(r); return a < 0.1 ? "negligible" : a < 0.3 ? "weak" : a < 0.5 ? "moderate" : "strong"; };
const fmtP = (p) => (!isNum(p) ? "" : p < 0.001 ? "p<0.001" : `p=${p < 0.01 ? p.toFixed(3) : p.toFixed(2)}`);

// ---- dates & clock times (all handled as "naive local" ms so time zones never shift bars)
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayMs(d) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function fmtDay(d, year = true) {
  const ms = typeof d === "number" ? d : dayMs(d);
  if (!isFinite(ms)) return esc(d);
  const x = new Date(ms);
  return `${WD[x.getUTCDay()]} ${x.getUTCDate()} ${MO[x.getUTCMonth()]}${year ? " " + x.getUTCFullYear() : ""}`;
}
const shortDay = (ms) => { const x = new Date(ms); return `${x.getUTCDate()} ${MO[x.getUTCMonth()]}`; };
/** 'YYYY-MM-DD HH:MM[:SS]' (local, no zone) or any ISO string -> naive-local ms */
function naive(s) {
  if (s == null) return NaN;
  if (typeof s === "number") return s;
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?$/.exec(String(s).trim());
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const x = new Date(s);
  if (isNaN(x)) return NaN;
  return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate(), x.getHours(), x.getMinutes(), x.getSeconds());
}
const minOfDay = (ms) => ((ms % DAY) + DAY) % DAY / 60000;
const hhmm = (min) => {
  const x = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
const dur = (min) => (isNum(min) ? `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, "0")}` : "–");
/** circular mean of clock minutes */
function circMean(mins) {
  if (!mins.length) return null;
  let sx = 0, sy = 0;
  for (const m of mins) { const a = (m / 1440) * 2 * Math.PI; sx += Math.cos(a); sy += Math.sin(a); }
  return (((Math.atan2(sy, sx) / (2 * Math.PI)) * 1440) + 1440) % 1440;
}
/** circular SD in minutes */
function circSd(mins) {
  if (mins.length < 2) return null;
  let sx = 0, sy = 0;
  for (const m of mins) { const a = (m / 1440) * 2 * Math.PI; sx += Math.cos(a); sy += Math.sin(a); }
  const R = Math.min(1, Math.hypot(sx, sy) / mins.length);
  return (Math.sqrt(-2 * Math.log(Math.max(R, 1e-9))) / (2 * Math.PI)) * 1440;
}

// ---- stages
const STAGES = ["awake", "rem", "light", "deep"];
const STAGE_LABEL = { awake: "Awake", rem: "REM", light: "Light", deep: "Deep", asleep: "Asleep" };
function normStage(s) {
  const k = String(s || "").toLowerCase();
  if (/deep|slow|n3|sws/.test(k)) return "deep";
  if (/rem/.test(k)) return "rem";
  if (/wake|awake|restless|out/.test(k)) return "awake";
  if (/^(asleep|sleep|sleeping|unknown|unspecified)$/.test(k)) return "asleep"; // WHOOP-style sleep/wake only
  if (/light|core|n1|n2/.test(k)) return "light";
  return null;
}
const stageColor = (st) => `var(--st-${st})`;

// ---- smooth path through points (Catmull-Rom -> cubic Bezier)
function smooth(pts, tension = 0.5) {
  if (!pts.length) return "";
  let d = `M${P(pts[0][0])},${P(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + ((p2[0] - p0[0]) / 6) * tension * 2, p1[1] + ((p2[1] - p0[1]) / 6) * tension * 2];
    const c2 = [p2[0] - ((p3[0] - p1[0]) / 6) * tension * 2, p2[1] - ((p3[1] - p1[1]) / 6) * tension * 2];
    d += ` C${P(c1[0])},${P(c1[1])} ${P(c2[0])},${P(c2[1])} ${P(p2[0])},${P(p2[1])}`;
  }
  return d;
}
function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}
function gaussKde(vals, xs, bw) {
  const k = 1 / (vals.length * bw * Math.sqrt(2 * Math.PI));
  return xs.map((x) => { let s = 0; for (const v of vals) { const u = (x - v) / bw; s += Math.exp(-0.5 * u * u); } return s * k; });
}
function silverman(sorted) {
  const s = sd(sorted) || 0, iqr = (quant(sorted, 0.75) - quant(sorted, 0.25)) / 1.34;
  const a = Math.min(s, iqr > 0 ? iqr : s) || s || Math.abs(sorted[0]) * 0.05 || 1;
  return 0.9 * a * Math.pow(sorted.length, -0.2);
}
/** two-sided t quantile 97.5% approximation */
const t975 = (df) => (df <= 0 ? NaN : 1.96 + 2.4 / df + 3.3 / (df * df));
function lerpHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const c = [16, 8, 0].map((s) => Math.round(((pa >> s) & 255) + ((((pb >> s) & 255) - ((pa >> s) & 255)) * t)));
  return "#" + c.map((x) => x.toString(16).padStart(2, "0")).join("");
}
const HEAT = ["#16223d", "#24407a", "#5b3f95", "#a8417f", "#e3604f", "#f6a93b", "#fde68a"];
function heatColor(t) {
  const x = clamp(t, 0, 1) * (HEAT.length - 1), i = Math.min(HEAT.length - 2, Math.floor(x));
  return lerpHex(HEAT[i], HEAT[i + 1], x - i);
}

// ------------------------------------------------------------------ frame, empty state, interaction

function frame(kind, title) {
  const w = D("div", `viz viz-${kind}`);
  if (title) D("div", "viz-title", w, title);
  return w;
}
function empty(kind, title, msg = "Not enough data") {
  const w = frame(kind, title);
  w.className += " is-empty";
  D("div", "viz-empty", w, msg);
  return w;
}
function svgRoot(W, H, parent, cls = "") {
  return S("svg", { viewBox: `0 0 ${W} ${H}`, class: `viz-svg ${cls}`.trim(), preserveAspectRatio: "xMidYMid meet", role: "img" }, parent);
}
function note(parent, html, cls = "viz-note") {
  const n = D("div", cls, parent);
  n.innerHTML = html;
  return n;
}

/**
 * Tap / hover readout. pick(x, y) gets SVG-unit coords and returns
 * { html, x, y, marks: [[tag, attrs], ...] } or null.
 */
function interact(wrap, svg, W, pick) {
  const tip = D("div", "viz-tip", wrap);
  const hi = S("g", { class: "viz-hi" }, svg);
  let timer = 0;
  const hide = () => {
    tip.style.opacity = "0";
    while (hi.firstChild) hi.removeChild(hi.firstChild);
  };
  const at = (ev) => {
    if (!svg.getBoundingClientRect) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const k = W / rect.width;
    const sx = (ev.clientX - rect.left) * k, sy = (ev.clientY - rect.top) * k;
    let r = null;
    try { r = pick(sx, sy); } catch (e) { r = null; }
    if (!r) return hide();
    while (hi.firstChild) hi.removeChild(hi.firstChild);
    for (const [tag, a] of r.marks || []) S(tag, { ...a, class: `viz-mark ${a.class || ""}` }, hi);
    tip.innerHTML = r.html;
    tip.style.opacity = "1";
    const wr = wrap.getBoundingClientRect();
    const px = rect.left - wr.left + (isNum(r.x) ? r.x : sx) / k;
    const py = rect.top - wr.top + (isNum(r.y) ? r.y : sy) / k;
    const tw = tip.offsetWidth || 120, th = tip.offsetHeight || 36;
    const left = clamp(px - tw / 2, 0, Math.max(0, wr.width - tw));
    let top = py - th - 12;
    if (top < 0) top = py + 16;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    clearTimeout(timer);
    if (ev.pointerType !== "mouse") timer = setTimeout(hide, 4000);
  };
  svg.addEventListener("pointerdown", at);
  svg.addEventListener("pointermove", (ev) => { if (ev.pointerType === "mouse" || ev.buttons) at(ev); });
  svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hide(); });
  return { hide };
}
function nearest(items, x, y, maxD = 22) {
  let best = null, bd = maxD * maxD;
  for (const it of items) {
    const d = (it.px - x) ** 2 + (it.py - y) ** 2;
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}
function gradient(defs, id, color, o1, o2, vertical = true) {
  const g = S("linearGradient", { id, x1: 0, y1: 0, x2: vertical ? 0 : 1, y2: vertical ? 1 : 0 }, defs);
  S("stop", { offset: "0%", style: `stop-color:${color};stop-opacity:${o1}` }, g);
  S("stop", { offset: "100%", style: `stop-color:${color};stop-opacity:${o2}` }, g);
  return `url(#${id})`;
}

// ================================================================== 1. calendar heatmap

/**
 * GitHub-style year grids (Mon-first weeks as columns). Cells are coloured by per-series
 * quintiles so the scale adapts to any metric; tap a cell for the date, value and percentile.
 */
export function calendarHeatmap(points, opts = {}) {
  const { higherIsBetter = true, fmt = defFmt, title = "", years, color = "var(--good)" } = opts;
  const pts = (points || []).filter((p) => p && typeof p.d === "string" && isFinite(dayMs(p.d)) && isNum(p.value));
  if (!pts.length) return empty("cal", title);
  const map = new Map(pts.map((p) => [p.d.slice(0, 10), p.value]));
  const sorted = sortedNums(pts.map((p) => p.value));
  const qs = [0.2, 0.4, 0.6, 0.8].map((p) => quant(sorted, p));
  const level = (v) => { let l = 0; for (const q of qs) if (v > q) l++; return higherIsBetter ? l : 4 - l; };
  const OP = [0.16, 0.34, 0.55, 0.78, 1];
  const days = [...map.keys()].sort();
  const firstY = +days[0].slice(0, 4), lastY = +days[days.length - 1].slice(0, 4);
  let ys = [];
  for (let y = lastY; y >= firstY; y--) ys.push(y);
  if (Array.isArray(years)) ys = years.map(Number).filter((y) => y >= firstY && y <= lastY).sort((a, b) => b - a);
  else if (isNum(years) && years > 0) ys = ys.slice(0, Math.max(1, Math.round(Math.min(years, 50))));
  else ys = ys.slice(0, 3);
  if (!ys.length) return empty("cal", title);
  const lastMs = dayMs(days[days.length - 1]);

  const C = 12, G = 2, ST = C + G, TOP = 16, GUT = 30, BH = TOP + 7 * ST + 12;
  const H = ys.length * BH;
  const W = 54 * ST + 4;
  const wrap = frame("cal", title);
  const row = D("div", "viz-cal-row", wrap);
  const gut = S("svg", { viewBox: `0 0 ${GUT} ${H}`, width: GUT, height: H, class: "viz-cal-gut" }, row);
  const scroller = D("div", "viz-scroll", row);
  const svg = S("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "viz-svg viz-fixed" }, scroller);
  const cells = []; // [blockIndex] -> { y, jan1Offset }
  let scrollX = W;
  ys.forEach((year, bi) => {
    const y0 = bi * BH;
    T(gut, 0, y0 + 11, String(year), { class: "viz-ax viz-strong" });
    ["M", "", "W", "", "F", "", ""].forEach((l, i) => l && T(gut, GUT - 6, y0 + TOP + i * ST + C - 2, l, { class: "viz-ax", "text-anchor": "end" }));
    const jan1 = Date.UTC(year, 0, 1);
    const off = (new Date(jan1).getUTCDay() + 6) % 7; // Monday = 0
    const nDays = (Date.UTC(year + 1, 0, 1) - jan1) / DAY;
    cells.push({ year, y0, jan1, off, nDays });
    const g = S("g", {}, svg);
    for (let m = 0; m < 12; m++) {
      const ms = Date.UTC(year, m, 1), idx = (ms - jan1) / DAY + off;
      T(g, Math.floor(idx / 7) * ST, y0 + 11, MO[m], { class: "viz-ax" });
    }
    for (let i = 0; i < nDays; i++) {
      const ms = jan1 + i * DAY, idx = i + off, col = Math.floor(idx / 7), r = idx % 7;
      const x = col * ST, y = y0 + TOP + r * ST;
      const v = map.get(isoDay(ms));
      if (isNum(v)) S("rect", { x, y, width: C, height: C, rx: 2.5, style: `fill:${color};fill-opacity:${OP[level(v)]}` }, g);
      else S("rect", { x, y, width: C, height: C, rx: 2.5, class: ms > lastMs ? "viz-cell-future" : "viz-cell-empty" }, g);
      if (bi === 0 && ms === lastMs) {
        S("rect", { x: x - 1, y: y - 1, width: C + 2, height: C + 2, rx: 3.5, class: "viz-cell-today" }, g);
        scrollX = x + C;
      }
    }
  });
  // legend + summary
  const lg = D("div", "viz-legend viz-cal-legend", wrap);
  lg.innerHTML = `<span>${higherIsBetter ? "Lower" : "Higher"}</span>${OP.map((o) => `<i style="background:${color};opacity:${o}"></i>`).join("")}<span>${higherIsBetter ? "Higher" : "Lower"}</span>` +
    `<span class="viz-sep">·</span><span>${pts.length} days · median ${esc(fmt(quant(sorted, 0.5)))}</span>`;
  note(wrap, `Each square is a day, coloured by quintile of your own range (${esc(fmt(qs[0]))} / ${esc(fmt(qs[1]))} / ${esc(fmt(qs[2]))} / ${esc(fmt(qs[3]))}).`);

  interact(wrap, svg, W, (x, y) => {
    const bi = Math.floor(y / BH), b = cells[bi];
    if (!b) return null;
    const r = Math.floor((y - b.y0 - TOP) / ST), col = Math.floor(x / ST);
    if (r < 0 || r > 6 || col < 0) return null;
    const i = col * 7 + r - b.off;
    if (i < 0 || i >= b.nDays) return null;
    const ms = b.jan1 + i * DAY, d = isoDay(ms), v = map.get(d);
    const cx = col * ST, cy = b.y0 + TOP + r * ST;
    const pr = isNum(v) ? pctRank(sorted, v) : null;
    return {
      html: `<div class="viz-tip-h">${fmtDay(ms)}</div>${isNum(v) ? `<b>${esc(fmt(v))}</b> <span class="viz-dim">· ${ordinal(pr)} percentile</span>` : `<span class="viz-dim">no data</span>`}`,
      x: cx + C / 2, y: cy,
      marks: [["rect", { x: cx - 1.5, y: cy - 1.5, width: C + 3, height: C + 3, rx: 3.5, class: "viz-mark-box" }]],
    };
  });
  autoScroll(scroller, scrollX);
  return wrap;
}
function autoScroll(scroller, x) {
  // runs once the wrapper is in the DOM and laid out (rAF is paused in hidden tabs, so also poll)
  let tries = 0, done = false;
  const go = () => {
    if (done) return;
    if (!scroller.isConnected || !scroller.clientWidth) {
      if (tries++ < 120) setTimeout(go, 50);
      return;
    }
    done = true;
    scroller.scrollLeft = Math.max(0, x - scroller.clientWidth + 24);
  };
  if (typeof setTimeout === "function") setTimeout(go, 0);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(go);
}

// ================================================================== 2. actogram

/** One row per night on an 18:00 -> 14:00 axis; stage-coloured when stages exist. */
export function actogram(nights, opts = {}) {
  const { days = 60, title = "" } = opts;
  const valid = [];
  for (const n of nights || []) {
    if (!n || !n.d || !n.on || !n.off) continue;
    const ref = dayMs(n.d) - 6 * 3600e3; // 18:00 the evening before the wake day
    const on = naive(n.on), off = naive(n.off);
    if (![ref, on, off].every(isFinite) || off <= on || off - on > 20 * 3600e3) continue;
    const segs = [];
    if (Array.isArray(n.stages)) for (const s of n.stages) {
      const a = naive(s && s[0]), b = naive(s && s[1]), st = normStage(s && s[2]);
      if (isFinite(a) && isFinite(b) && b > a && st) segs.push([(a - ref) / 3600e3, (b - ref) / 3600e3, st]);
    }
    valid.push({ d: n.d.slice(0, 10), ms: dayMs(n.d), x0: (on - ref) / 3600e3, x1: (off - ref) / 3600e3, on, off, segs });
  }
  if (!valid.length) return empty("acto", title);
  valid.sort((a, b) => a.ms - b.ms);
  const end = valid[valid.length - 1].ms, start = end - (Math.max(1, days) - 1) * DAY;
  const byDay = new Map(valid.filter((v) => v.ms >= start).map((v) => [v.ms, v]));
  const inWin = [...byDay.values()];
  if (!inWin.length) return empty("acto", title);
  const N = Math.round((end - start) / DAY) + 1;
  const rowH = N <= 21 ? 12 : N <= 45 ? 8 : N <= 75 ? 6 : N <= 120 ? 4 : 3;
  const W = 340, L = 40, R = 8, TOP = 20, B = 4, H = TOP + N * rowH + B;
  const X = (h) => L + (clamp(h, 0, 20) / 20) * (W - L - R);
  const wrap = frame("acto", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  const defs = S("defs", {}, svg);
  const fillUrl = gradient(defs, id + "g", "var(--sleep)", 0.95, 0.65, false);
  // night shading 00:00-06:00
  S("rect", { x: X(6), y: TOP, width: X(12) - X(6), height: N * rowH, class: "viz-zone" }, svg);
  for (let h = 0; h <= 20; h += 3) {
    S("line", { x1: X(h), x2: X(h), y1: TOP - 3, y2: TOP + N * rowH, class: "viz-grid" }, svg);
    T(svg, X(h), 11, String((18 + h) % 24).padStart(2, "0"), { class: "viz-ax", "text-anchor": "middle" });
  }
  const g = S("g", {}, svg);
  for (let i = 0; i < N; i++) {
    const ms = start + i * DAY, y = TOP + i * rowH, v = byDay.get(ms);
    if (i % 7 === (N - 1) % 7 && rowH * 7 >= 24) T(svg, L - 5, y + rowH / 2 + 3.5, shortDay(ms), { class: "viz-ax", "text-anchor": "end" });
    if (!v) continue;
    const bh = Math.max(2, rowH - (rowH > 5 ? 2 : 1)), by = y + (rowH - bh) / 2, rx = Math.min(bh / 2, 3);
    if (v.segs.length) {
      for (const [a, b, st] of v.segs) S("rect", { x: X(a), y: by, width: Math.max(0.6, X(b) - X(a)), height: bh, style: `fill:${stageColor(st)}` }, g);
    } else {
      S("rect", { x: X(v.x0), y: by, width: Math.max(1, X(v.x1) - X(v.x0)), height: bh, rx, fill: fillUrl }, g);
    }
  }
  // medians
  const onM = inWin.map((v) => minOfDay(v.on)), offM = inWin.map((v) => minOfDay(v.off));
  const mOn = circMean(onM), mOff = circMean(offM);
  const toH = (m) => (((m - 18 * 60) + 1440) % 1440) / 60;
  for (const [m, lab] of [[mOn, "bed"], [mOff, "wake"]]) {
    if (!isNum(m)) continue;
    const x = X(toH(m));
    S("line", { x1: x, x2: x, y1: TOP, y2: TOP + N * rowH, class: "viz-median" }, svg);
  }
  const sdOn = circSd(onM), durs = inWin.map((v) => (v.off - v.on) / 60000);
  const hasStages = inWin.some((v) => v.segs.length);
  const lg = D("div", "viz-legend", wrap);
  const present = new Set(inWin.flatMap((v) => v.segs.map((q) => q[2])));
  lg.innerHTML = hasStages
    ? STAGES.concat(["asleep"]).filter((s) => present.has(s)).map((s) => `<span><i style="background:${stageColor(s)}"></i>${STAGE_LABEL[s]}</span>`).join("")
    : `<span><i style="background:var(--sleep)"></i>Asleep window</span><span><i class="viz-dash"></i>Median bed ${hhmm(mOn)} / wake ${hhmm(mOff)}</span>`;
  note(wrap, `${inWin.length} of ${N} nights · bedtime varies ±${Math.round(sdOn || 0)} min (SD) · median ${dur(quant(sortedNums(durs), 0.5))} in bed-to-wake. Straight vertical edges = a steady body clock.`);
  const el = wrap;
  el.stats = { medianOn: mOn, medianOff: mOff, sdOn, n: inWin.length };
  interact(wrap, svg, W, (x, y) => {
    const i = Math.floor((y - TOP) / rowH);
    if (i < 0 || i >= N) return null;
    const ms = start + i * DAY, v = byDay.get(ms), yy = TOP + i * rowH;
    const marks = [["rect", { x: L, y: yy - 0.5, width: W - L - R, height: rowH + 1, rx: 2, class: "viz-mark-row" }]];
    if (!v) return { html: `<div class="viz-tip-h">${fmtDay(ms)}</div><span class="viz-dim">no night recorded</span>`, x: X(10), y: yy, marks };
    let st = "";
    if (v.segs.length) {
      const tot = {};
      for (const [a, b, s] of v.segs) tot[s] = (tot[s] || 0) + (b - a) * 60;
      st = "<br>" + STAGES.concat(["asleep"]).filter((s) => tot[s]).map((s) => `<span style="color:${stageColor(s)}">●</span> ${STAGE_LABEL[s]} ${dur(tot[s])}`).join(" ");
    }
    return { html: `<div class="viz-tip-h">Night to ${fmtDay(ms)}</div><b>${hhmm(minOfDay(v.on))} → ${hhmm(minOfDay(v.off))}</b> · ${dur((v.off - v.on) / 60000)}${st}`, x: X((v.x0 + v.x1) / 2), y: yy, marks };
  });
  return el;
}

// ================================================================== 3. polar clock

/** 24 h radial plot: each night an arc (older inside, recent outside & brighter). */
export function polarClock(nights, opts = {}) {
  const { days = 90, title = "" } = opts;
  const valid = [];
  for (const n of nights || []) {
    if (!n || !n.d || !n.on || !n.off) continue;
    const on = naive(n.on), off = naive(n.off);
    if (!isFinite(on) || !isFinite(off) || off <= on || off - on > 20 * 3600e3) continue;
    valid.push({ d: n.d.slice(0, 10), ms: dayMs(n.d), on, off, a: minOfDay(on), span: (off - on) / 60000 });
  }
  if (!valid.length) return empty("polar", title);
  valid.sort((a, b) => a.ms - b.ms);
  const end = valid[valid.length - 1].ms;
  const list = valid.filter((v) => v.ms > end - Math.max(1, days) * DAY);
  const N = list.length;
  const W = 340, H = 330, cx = W / 2, cy = 160, R = 122, r0 = 46;
  const ang = (m) => (m / 1440) * 2 * Math.PI - Math.PI / 2;
  const pt = (m, r) => [cx + r * Math.cos(ang(m)), cy + r * Math.sin(ang(m))];
  const arc = (m0, span, r) => {
    const [x0, y0] = pt(m0, r), [x1, y1] = pt(m0 + Math.min(span, 1439.9), r);
    return `M${P(x0)},${P(y0)} A${P(r)},${P(r)} 0 ${span > 720 ? 1 : 0} 1 ${P(x1)},${P(y1)}`;
  };
  const wrap = frame("polar", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  const defs = S("defs", {}, svg);
  const rg = S("radialGradient", { id: id + "r", cx: "50%", cy: "50%", r: "50%" }, defs);
  S("stop", { offset: "0%", style: "stop-color:var(--accent);stop-opacity:0.10" }, rg);
  S("stop", { offset: "100%", style: "stop-color:var(--accent);stop-opacity:0" }, rg);
  S("circle", { cx, cy, r: R + 4, fill: `url(#${id}r)` }, svg);
  S("circle", { cx, cy, r: R + 2, class: "viz-ring-outline" }, svg);
  S("circle", { cx, cy, r: r0 - 3, class: "viz-ring-outline" }, svg);
  // night half shading (18:00 -> 06:00)
  S("path", { d: arc(18 * 60, 720, (R + r0) / 2), class: "viz-polar-night", "stroke-width": R - r0 + 4 }, svg);
  for (let h = 0; h < 24; h++) {
    const [a1, b1] = pt(h * 60, R + 5), [a2, b2] = pt(h * 60, R + (h % 6 ? 9 : 13));
    S("line", { x1: a1, y1: b1, x2: a2, y2: b2, class: h % 6 ? "viz-tick" : "viz-tick viz-tick-major" }, svg);
    if (h % 3 === 0) {
      const [lx, ly] = pt(h * 60, R + 23);
      T(svg, lx, ly + 3.5, String(h).padStart(2, "0"), { class: h % 6 ? "viz-ax" : "viz-ax viz-strong", "text-anchor": "middle" });
    }
  }
  const step = (R - r0) / Math.max(N, 1);
  const sw = Math.max(1.2, Math.min(7, step * 0.78));
  const rad = (i) => r0 + (i + 0.5) * step;
  const g = S("g", { "stroke-linecap": "round" }, svg);
  list.forEach((v, i) => {
    const f = N > 1 ? i / (N - 1) : 1;
    S("path", { d: arc(v.a, v.span, rad(i)), class: "viz-polar-arc", "stroke-width": P(sw), style: `stroke-opacity:${(0.18 + 0.82 * f ** 1.4).toFixed(2)}` }, g);
  });
  const last = list[N - 1];
  S("path", { d: arc(last.a, last.span, rad(N - 1)), class: "viz-polar-last", "stroke-width": P(Math.max(sw, 2.6)) }, g);
  const mOn = circMean(list.map((v) => v.a)), mOff = circMean(list.map((v) => minOfDay(v.off)));
  for (const [m, lab, cls] of [[mOn, "bed", "viz-polar-bed"], [mOff, "wake", "viz-polar-wake"]]) {
    const [x1, y1] = pt(m, r0 - 6), [x2, y2] = pt(m, R + 4);
    S("line", { x1, y1, x2, y2, class: `viz-polar-med ${cls}` }, svg);
    const [dx, dy] = pt(m, R + 4);
    S("circle", { cx: dx, cy: dy, r: 4, class: `viz-polar-dot ${cls}` }, svg);
  }
  const durs = sortedNums(list.map((v) => v.span));
  T(svg, cx, cy - 4, dur(quant(durs, 0.5)), { class: "viz-center-big", "text-anchor": "middle" });
  T(svg, cx, cy + 12, "median window", { class: "viz-ax", "text-anchor": "middle" });
  const sdOn = circSd(list.map((v) => v.a));
  const lg = D("div", "viz-legend", wrap);
  lg.innerHTML = `<span><i class="viz-dot" style="background:var(--hrv)"></i>Bed ${hhmm(mOn)}</span><span><i class="viz-dot" style="background:var(--ok)"></i>Wake ${hhmm(mOff)}</span><span>±${Math.round(sdOn || 0)} min bedtime SD</span>`;
  note(wrap, `Last ${N} nights, oldest at the centre, newest on the outside (brightest). A tight wedge means a regular schedule.`);
  wrap.stats = { medianOn: mOn, medianOff: mOff, sdOn, n: N };
  interact(wrap, svg, W, (x, y) => {
    const rr = Math.hypot(x - cx, y - cy);
    if (rr < r0 - 2 || rr > R + 3) return null;
    const i = clamp(Math.floor((rr - r0) / step), 0, N - 1), v = list[i];
    const [tx, ty] = pt(v.a + v.span / 2, rad(i));
    return {
      html: `<div class="viz-tip-h">Night to ${fmtDay(v.ms)}</div><b>${hhmm(v.a)} → ${hhmm(minOfDay(v.off))}</b> · ${dur(v.span)}`,
      x: tx, y: ty, marks: [["path", { d: arc(v.a, v.span, rad(i)), class: "viz-mark-arc", "stroke-width": Math.max(sw + 2, 4) }]],
    };
  });
  return wrap;
}

// ================================================================== 4. lag / Poincare plot

/** x_t vs x_{t+lag}; SD1 = short-term (night-to-night) variability, SD2 = longer drift. */
export function lagPlot(values, opts = {}) {
  const { lag = 1, label = "HRV", title = "", fmt = defFmt, color = "var(--hrv)" } = opts;
  const v = values || [];
  const pairs = [];
  for (let i = 0; i + lag < v.length; i++) if (isNum(v[i]) && isNum(v[i + lag])) pairs.push([v[i], v[i + lag], i]);
  if (pairs.length < 5) return empty("lag", title);
  const xs = pairs.map((p) => p[0]), ys = pairs.map((p) => p[1]);
  const diff = pairs.map((p) => (p[1] - p[0]) / Math.SQRT2), sum = pairs.map((p) => (p[1] + p[0]) / Math.SQRT2);
  const sd1 = sd(diff), sd2 = sd(sum), mx = mean(xs), my = mean(ys);
  const sx = sd(xs), sy = sd(ys);
  const r = sx && sy ? pairs.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / ((pairs.length - 1) * sx * sy) : 0;
  const all = sortedNums(xs.concat(ys));
  let lo = quant(all, 0), hi = quant(all, 1);
  const pad = (hi - lo) * 0.08 || 1;
  lo -= pad; hi += pad;
  const W = 340, H = 300, L = 38, Rr = 12, TOP = 10, B = 30;
  const side = Math.min(W - L - Rr, H - TOP - B), ox = L + (W - L - Rr - side) / 2;
  const X = (a) => ox + ((a - lo) / (hi - lo)) * side, Y = (b) => TOP + side - ((b - lo) / (hi - lo)) * side;
  const wrap = frame("lag", title);
  const svg = svgRoot(W, H, wrap);
  S("rect", { x: ox, y: TOP, width: side, height: side, rx: 8, class: "viz-plotbg" }, svg);
  for (const t of niceTicks(lo, hi, 4)) {
    if (t < lo || t > hi) continue;
    S("line", { x1: X(t), x2: X(t), y1: TOP, y2: TOP + side, class: "viz-grid" }, svg);
    S("line", { x1: ox, x2: ox + side, y1: Y(t), y2: Y(t), class: "viz-grid" }, svg);
    T(svg, X(t), TOP + side + 13, fmt(t), { class: "viz-ax", "text-anchor": "middle" });
    T(svg, ox - 5, Y(t) + 3.5, fmt(t), { class: "viz-ax", "text-anchor": "end" });
  }
  T(svg, ox + side / 2, H - 3, `${label} today`, { class: "viz-ax viz-strong", "text-anchor": "middle" });
  T(svg, 10, TOP + side / 2, `${label} ${lag === 1 ? "next day" : `+${lag} days`}`, { class: "viz-ax viz-strong", "text-anchor": "middle", transform: `rotate(-90 10 ${TOP + side / 2})` });
  S("line", { x1: X(lo), y1: Y(lo), x2: X(hi), y2: Y(hi), class: "viz-identity" }, svg);
  const k = side / (hi - lo);
  S("ellipse", { cx: X(mx), cy: Y(my), rx: P(2 * sd2 * k), ry: P(2 * sd1 * k), transform: `rotate(-45 ${P(X(mx))} ${P(Y(my))})`, class: "viz-ellipse" }, svg);
  // SD axes
  const a2 = 2 * sd2 * k / Math.SQRT2, a1 = 2 * sd1 * k / Math.SQRT2;
  S("line", { x1: X(mx) - a2, y1: Y(my) + a2, x2: X(mx) + a2, y2: Y(my) - a2, class: "viz-sdaxis" }, svg);
  S("line", { x1: X(mx) - a1, y1: Y(my) - a1, x2: X(mx) + a1, y2: Y(my) + a1, class: "viz-sdaxis" }, svg);
  const g = S("g", {}, svg);
  const n = pairs.length;
  const items = pairs.map((p, i) => {
    const f = n > 1 ? i / (n - 1) : 1;
    const px = X(p[0]), py = Y(p[1]);
    S("circle", { cx: P(px), cy: P(py), r: 2.6, style: `fill:${color};fill-opacity:${(0.18 + 0.6 * f).toFixed(2)}` }, g);
    return { px, py, p };
  });
  const tail = items.slice(-7);
  if (tail.length > 1) S("polyline", { points: tail.map((t) => `${P(t.px)},${P(t.py)}`).join(" "), class: "viz-trail" }, svg);
  const lt = items[n - 1];
  S("circle", { cx: lt.px, cy: lt.py, r: 7, class: "viz-halo" }, svg);
  S("circle", { cx: lt.px, cy: lt.py, r: 4, style: `fill:${color}`, class: "viz-latest" }, svg);
  const st = D("div", "viz-stats", wrap);
  st.innerHTML = `<span><b>SD1 ${esc(fmt(sd1))}</b> jumpiness</span><span><b>SD2 ${esc(fmt(sd2))}</b> drift</span><span><b>r ${signed(r)}</b> carry-over</span><span class="viz-dim">n=${n}</span>`;
  note(wrap, `Each dot pairs a day with the ${lag === 1 ? "next" : `+${lag}`}; points on the diagonal = no change. Ellipse = ±2 SD. Line = last 7 days.`);
  wrap.stats = { sd1, sd2, ratio: sd2 ? sd1 / sd2 : null, r, n };
  interact(wrap, svg, W, (x, y) => {
    const it = nearest(items, x, y, 20);
    if (!it) return null;
    return { html: `<b>${esc(fmt(it.p[0]))}</b> → <b>${esc(fmt(it.p[1]))}</b> <span class="viz-dim">(${signed(it.p[1] - it.p[0], 1)})</span>`, x: it.px, y: it.py, marks: [["circle", { cx: it.px, cy: it.py, r: 6, class: "viz-mark-ring" }]] };
  });
  return wrap;
}

// ================================================================== 5. correlation matrix

/** Diverging heatmap of r in -1..1 (blue = move together, orange = opposite). */
export function corrMatrix(input, opts = {}) {
  const { labels = [], matrix = [], n = null } = input || {};
  const title = opts.title || "";
  const k = labels.length;
  if (!k || !Array.isArray(matrix) || matrix.length < k || !matrix.some((row) => Array.isArray(row) && row.some(isNum))) return empty("corr", title);
  const W = 340, maxLen = Math.max(...labels.map((l) => String(l).length));
  const L = clamp(maxLen * 5.6 + 10, 40, 104), TOP = clamp(maxLen * 4.2 + 12, 30, 84);
  // rotated column labels lean right: leave room so the last one is not clipped
  const R = clamp(Math.min(maxLen, 14) * 3.3, 4, 40);
  const cell = (W - L - R) / k, H = TOP + k * cell + 4;
  const wrap = frame("corr", title);
  const svg = svgRoot(W, H, wrap);
  const short = (s) => { s = String(s); const m = Math.floor((L - 8) / 5.6); return s.length > m ? s.slice(0, m - 1) + "…" : s; };
  labels.forEach((lab, i) => {
    T(svg, L - 6, TOP + i * cell + cell / 2 + 3.5, short(lab), { class: "viz-ax", "text-anchor": "end" });
    const x = L + i * cell + cell / 2 + 3, y = TOP - 6;
    T(svg, x, y, short(lab), { class: "viz-ax", "text-anchor": "start", transform: `rotate(-55 ${P(x)} ${P(y)})` });
  });
  const pad = Math.min(1.5, cell * 0.06);
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
    const v = matrix[i] && matrix[i][j], x = L + j * cell + pad, y = TOP + i * cell + pad, w = cell - 2 * pad;
    if (i === j) { S("rect", { x, y, width: w, height: w, rx: 3, class: "viz-cell-diag" }, svg); continue; }
    if (!isNum(v)) { S("rect", { x, y, width: w, height: w, rx: 3, class: "viz-cell-empty" }, svg); continue; }
    const c = v >= 0 ? "var(--strain)" : "var(--rhr)";
    S("rect", { x, y, width: w, height: w, rx: 3, style: `fill:${c};fill-opacity:${(0.06 + 0.94 * Math.min(1, Math.abs(v)) ** 0.85).toFixed(2)}` }, svg);
    if (cell >= 24) T(svg, x + w / 2, y + w / 2 + 3.5, (v < 0 ? "−" : "") + Math.abs(v).toFixed(2).replace(/^0/, ""), { class: Math.abs(v) > 0.45 ? "viz-cell-txt viz-strong" : "viz-cell-txt", "text-anchor": "middle" });
  }
  const lg = D("div", "viz-legend viz-corr-legend", wrap);
  lg.innerHTML = `<span>−1</span><b class="viz-ramp"></b><span>+1</span><span>orange = opposite · blue = together</span>`;
  note(wrap, `r measures how closely two metrics move together day to day (|r| < .3 weak, .3–.5 moderate, > .5 strong). Not causation.`);
  interact(wrap, svg, W, (x, y) => {
    const j = Math.floor((x - L) / cell), i = Math.floor((y - TOP) / cell);
    if (i < 0 || j < 0 || i >= k || j >= k) return null;
    const v = matrix[i] && matrix[i][j], nn = n && n[i] ? n[i][j] : null;
    const marks = [["rect", { x: L + j * cell, y: TOP + i * cell, width: cell, height: cell, rx: 4, class: "viz-mark-box" }]];
    const head = `<div class="viz-tip-h">${esc(labels[i])} × ${esc(labels[j])}</div>`;
    if (i === j) return { html: head + `<span class="viz-dim">same metric</span>`, x: L + j * cell + cell / 2, y: TOP + i * cell, marks };
    if (!isNum(v)) return { html: head + `<span class="viz-dim">not enough paired days</span>`, x: L + j * cell + cell / 2, y: TOP + i * cell, marks };
    let p = "";
    if (isNum(nn) && nn > 3) p = " · " + fmtP(2 * (1 - phi(Math.abs(Math.atanh(clamp(v, -0.999, 0.999))) * Math.sqrt(nn - 3))));
    return { html: head + `<b>r = ${signed(v)}</b> · ${strength(v)}${isNum(nn) ? ` · n=${nn}` : ""}${p}${isNum(nn) && nn < 20 ? ` <span class="viz-warn">low n</span>` : ""}`, x: L + j * cell + cell / 2, y: TOP + i * cell, marks };
  });
  return wrap;
}

// ================================================================== 6. ridgeline

/** Stacked KDE densities sharing one x-axis (e.g. HRV by month), median tick per row. */
export function ridgeline(groups, opts = {}) {
  const { fmt = defFmt, title = "", color = "var(--hrv)", unit = "" } = opts;
  const gs = (groups || []).map((g) => ({ label: String(g && g.label != null ? g.label : ""), vals: sortedNums((g && g.values) || []) })).filter((g) => g.vals.length);
  const usable = gs.filter((g) => g.vals.length >= 3);
  if (!usable.length) return empty("ridge", title);
  const pooled = sortedNums(usable.flatMap((g) => g.vals));
  let lo = quant(pooled, 0.005), hi = quant(pooled, 0.995);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.06;
  lo -= pad; hi += pad;
  const xs = Array.from({ length: 70 }, (_, i) => lo + ((hi - lo) * i) / 69);
  const dens = gs.map((g) => (g.vals.length >= 3 ? gaussKde(g.vals, xs, Math.max(silverman(g.vals), (hi - lo) / 60)) : null));
  const maxD = Math.max(...dens.filter(Boolean).flat());
  const G = gs.length, rowH = G > 14 ? 16 : G > 8 ? 20 : 26, peak = rowH * 1.9;
  const W = 340, L = 58, Rr = 44, TOP = peak - rowH + 8, B = 22, H = TOP + G * rowH + B;
  const X = (v) => L + ((v - lo) / (hi - lo)) * (W - L - Rr);
  const wrap = frame("ridge", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  const defs = S("defs", {}, svg);
  const fillUrl = gradient(defs, id + "f", color, 0.55, 0.06);
  const fillLast = gradient(defs, id + "l", color, 0.9, 0.15);
  const ticks = niceTicks(lo, hi, 4);
  for (const t of ticks) {
    if (t < lo || t > hi) continue;
    S("line", { x1: X(t), x2: X(t), y1: 4, y2: H - B, class: "viz-grid" }, svg);
    T(svg, X(t), H - 7, fmt(t) + unit, { class: "viz-ax", "text-anchor": "middle" });
  }
  const pm = quant(pooled, 0.5);
  S("line", { x1: X(pm), x2: X(pm), y1: 4, y2: H - B, class: "viz-median" }, svg);
  const rows = [];
  gs.forEach((g, i) => {
    const base = TOP + (i + 1) * rowH;
    T(svg, L - 6, base - 3, g.label.length > 10 ? g.label.slice(0, 9) + "…" : g.label, { class: "viz-ax", "text-anchor": "end" });
    const med = quant(g.vals, 0.5);
    rows.push({ g, base, med });
    if (!dens[i]) {
      T(svg, X(med), base - 3, `n=${g.vals.length}`, { class: "viz-ax viz-dim", "text-anchor": "middle" });
      return;
    }
    const pts = xs.map((x, j) => [X(x), base - (dens[i][j] / maxD) * peak]);
    const line = smooth(pts, 0.5);
    const isLast = i === G - 1;
    S("path", { d: `${line} L${P(X(hi))},${base} L${P(X(lo))},${base} Z`, fill: isLast ? fillLast : fillUrl, class: "viz-ridge-fill" }, svg);
    S("path", { d: line, class: "viz-ridge-line", style: `stroke:${color}` }, svg);
    S("line", { x1: X(lo), x2: X(hi), y1: base, y2: base, class: "viz-ridge-base" }, svg);
    S("line", { x1: X(med), x2: X(med), y1: base - 6, y2: base, class: "viz-ridge-med" }, svg);
    T(svg, W - Rr + 6, base - 3, fmt(med), { class: isLast ? "viz-ax viz-strong" : "viz-ax" });
  });
  note(wrap, `Each curve is the spread of values in that group; the tick and right-hand number are its median. Dashed line = overall median ${esc(fmt(pm))}${esc(unit)}.`);
  interact(wrap, svg, W, (x, y) => {
    let best = null;
    for (const r of rows) if (y <= r.base + 2 && y >= r.base - rowH - 2) best = r;
    if (!best) best = rows.reduce((a, r) => (Math.abs(r.base - y) < Math.abs(a.base - y) ? r : a), rows[0]);
    const v = best.g.vals;
    return {
      html: `<div class="viz-tip-h">${esc(best.g.label)}</div>median <b>${esc(fmt(best.med))}${esc(unit)}</b> · middle half ${esc(fmt(quant(v, 0.25)))}–${esc(fmt(quant(v, 0.75)))} · n=${v.length}`,
      x: X(best.med), y: best.base - rowH,
      marks: [["line", { x1: L, x2: W - Rr, y1: best.base, y2: best.base, class: "viz-mark-line" }]],
    };
  });
  return wrap;
}

// ================================================================== 7. scatter + OLS fit

/** Scatter + least-squares line with 95% band; element.stats = {slope,intercept,r,n,p}. */
export function scatterFit(points, opts = {}) {
  const { xLabel = "x", yLabel = "y", fmtX = defFmt, fmtY = defFmt, title = "", color = "var(--accent)" } = opts;
  const pts = (points || []).filter((p) => p && isNum(p[0]) && isNum(p[1]));
  const n = pts.length;
  const fail = () => { const e = empty("scatter", title); e.stats = { slope: null, intercept: null, r: null, n }; return e; };
  if (n < 3) return fail();
  const mx = mean(pts.map((p) => p[0])), my = mean(pts.map((p) => p[1]));
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
  if (sxx === 0) return fail();
  const slope = sxy / sxx, intercept = my - slope * mx;
  const r = syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  const se = n > 2 ? Math.sqrt(Math.max(0, (syy - slope * sxy) / (n - 2))) : 0;
  const tStat = n > 2 && Math.abs(r) < 1 ? r * Math.sqrt((n - 2) / (1 - r * r)) : Infinity;
  const p = n > 3 ? 2 * (1 - phi(Math.abs(Math.atanh(clamp(r, -0.9999, 0.9999))) * Math.sqrt(n - 3))) : null;
  const xsS = sortedNums(pts.map((q) => q[0])), ysS = sortedNums(pts.map((q) => q[1]));
  let x0 = xsS[0], x1 = xsS[n - 1], y0 = ysS[0], y1 = ysS[n - 1];
  const px = (x1 - x0) * 0.06 || 1, py = (y1 - y0) * 0.1 || 1;
  x0 -= px; x1 += px; y0 -= py; y1 += py;
  const W = 340, H = 236, L = 40, Rr = 10, TOP = 10, B = 34;
  const X = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - Rr), Y = (v) => TOP + (H - TOP - B) - ((v - y0) / (y1 - y0)) * (H - TOP - B);
  const wrap = frame("scatter", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  S("clipPath", { id: id + "c" }, S("defs", {}, svg)).appendChild(S("rect", { x: L, y: TOP, width: W - L - Rr, height: H - TOP - B }));
  S("rect", { x: L, y: TOP, width: W - L - Rr, height: H - TOP - B, rx: 8, class: "viz-plotbg" }, svg);
  for (const t of niceTicks(y0, y1, 4)) {
    if (t < y0 || t > y1) continue;
    S("line", { x1: L, x2: W - Rr, y1: Y(t), y2: Y(t), class: "viz-grid" }, svg);
    T(svg, L - 5, Y(t) + 3.5, fmtY(t), { class: "viz-ax", "text-anchor": "end" });
  }
  for (const t of niceTicks(x0, x1, 4)) {
    if (t < x0 || t > x1) continue;
    T(svg, X(t), H - B + 13, fmtX(t), { class: "viz-ax", "text-anchor": "middle" });
  }
  T(svg, L + (W - L - Rr) / 2, H - 4, xLabel, { class: "viz-ax viz-strong", "text-anchor": "middle" });
  T(svg, 10, TOP + (H - TOP - B) / 2, yLabel, { class: "viz-ax viz-strong", "text-anchor": "middle", transform: `rotate(-90 10 ${TOP + (H - TOP - B) / 2})` });
  // confidence band for the mean line
  const tq = t975(n - 2);
  const band = [], K = 30;
  for (let i = 0; i <= K; i++) {
    const x = x0 + ((x1 - x0) * i) / K, yh = intercept + slope * x, h = tq * se * Math.sqrt(1 / n + (x - mx) ** 2 / sxx);
    band.push([x, yh - h, yh + h]);
  }
  const clip = `url(#${id}c)`;
  if (isFinite(tq) && se > 0) {
    const top = band.map((b) => `${P(X(b[0]))},${P(Y(b[2]))}`), bot = band.slice().reverse().map((b) => `${P(X(b[0]))},${P(Y(b[1]))}`);
    S("polygon", { points: top.concat(bot).join(" "), class: "viz-ci", "clip-path": clip }, svg);
  }
  const g = S("g", {}, svg);
  const items = pts.map((q) => {
    const it = { px: X(q[0]), py: Y(q[1]), q };
    S("circle", { cx: P(it.px), cy: P(it.py), r: 2.8, style: `fill:${color}`, class: "viz-dot-pt" }, g);
    return it;
  });
  S("line", { x1: X(x0), y1: Y(intercept + slope * x0), x2: X(x1), y2: Y(intercept + slope * x1), class: "viz-fit", "clip-path": clip }, svg);
  const st = D("div", "viz-stats", wrap);
  const weak = Math.abs(r) < 0.3 || (isNum(p) && p >= 0.05);
  st.innerHTML = `<span><b>r ${signed(r)}</b> ${strength(r)}</span><span>n=${n}</span>${p != null ? `<span>${fmtP(p)}</span>` : ""}${weak ? `<span class="viz-warn">weak evidence</span>` : ""}`;
  note(wrap, `Each +1 ${esc(xLabel)} goes with ${signed(slope, Math.abs(slope) >= 10 ? 0 : Math.abs(slope) >= 1 ? 1 : 2)} ${esc(yLabel)} on average (shaded = 95% range of the line). Association, not proof of cause.`);
  wrap.stats = { slope, intercept, r, n, p, t: tStat };
  interact(wrap, svg, W, (x, y) => {
    const it = nearest(items, x, y, 22);
    if (!it) return null;
    const lab = it.q[2] != null ? `<div class="viz-tip-h">${typeof it.q[2] === "string" && /^\d{4}-\d\d-\d\d/.test(it.q[2]) ? fmtDay(it.q[2]) : esc(it.q[2])}</div>` : "";
    return { html: `${lab}${esc(xLabel)} <b>${esc(fmtX(it.q[0]))}</b><br>${esc(yLabel)} <b>${esc(fmtY(it.q[1]))}</b>`, x: it.px, y: it.py, marks: [["circle", { cx: it.px, cy: it.py, r: 6, class: "viz-mark-ring" }]] };
  });
  return wrap;
}

// ================================================================== 8. quadrant

/** 2x2 chart (e.g. strain vs recovery) with % of days per quadrant, a 7-day trail and today. */
export function quadrant(points, opts = {}) {
  const { xLabel = "x", yLabel = "y", labels = ["", "", "", ""], title = "", fmtX = defFmt, fmtY = defFmt, color = "var(--accent)" } = opts;
  const pts = (points || []).filter((p) => p && isNum(p.x) && isNum(p.y));
  if (pts.length < 3) return empty("quad", title);
  const xsS = sortedNums(pts.map((p) => p.x)), ysS = sortedNums(pts.map((p) => p.y));
  const xMid = isNum(opts.xMid) ? opts.xMid : quant(xsS, 0.5), yMid = isNum(opts.yMid) ? opts.yMid : quant(ysS, 0.5);
  let x0 = Math.min(xsS[0], xMid), x1 = Math.max(xsS[xsS.length - 1], xMid), y0 = Math.min(ysS[0], yMid), y1 = Math.max(ysS[ysS.length - 1], yMid);
  const px = (x1 - x0) * 0.06 || 1, py = (y1 - y0) * 0.08 || 1;
  if (!isNum(opts.xMin)) x0 -= px; else x0 = opts.xMin;
  if (!isNum(opts.xMax)) x1 += px; else x1 = opts.xMax;
  if (!isNum(opts.yMin)) y0 -= py; else y0 = opts.yMin;
  if (!isNum(opts.yMax)) y1 += py; else y1 = opts.yMax;
  const W = 340, H = 270, L = 36, Rr = 10, TOP = 10, B = 32, PW = W - L - Rr, PH = H - TOP - B;
  const X = (v) => L + ((v - x0) / (x1 - x0)) * PW, Y = (v) => TOP + PH - ((v - y0) / (y1 - y0)) * PH;
  const wrap = frame("quad", title);
  const svg = svgRoot(W, H, wrap);
  const mx = X(xMid), my = Y(yMid);
  const q = (p) => (p.y >= yMid ? (p.x < xMid ? 0 : 1) : p.x < xMid ? 2 : 3);
  const counts = [0, 0, 0, 0];
  for (const p of pts) counts[q(p)]++;
  const rects = [[L, TOP, mx - L, my - TOP], [mx, TOP, W - Rr - mx, my - TOP], [L, my, mx - L, TOP + PH - my], [mx, my, W - Rr - mx, TOP + PH - my]];
  const tint = ["viz-q0", "viz-q1", "viz-q2", "viz-q3"];
  rects.forEach((r, i) => S("rect", { x: r[0], y: r[1], width: Math.max(0, r[2]), height: Math.max(0, r[3]), class: `viz-quad ${tint[i]}` }, svg));
  S("line", { x1: mx, x2: mx, y1: TOP, y2: TOP + PH, class: "viz-median" }, svg);
  S("line", { x1: L, x2: W - Rr, y1: my, y2: my, class: "viz-median" }, svg);
  const corner = [[L + 6, TOP + 13, "start"], [W - Rr - 6, TOP + 13, "end"], [L + 6, TOP + PH - 7, "start"], [W - Rr - 6, TOP + PH - 7, "end"]];
  corner.forEach(([x, y, a], i) => {
    // "Head: tail" labels go on two lines so the bottom pair can't collide on a 375px screen
    const lab = String(labels[i] || ""), cut = lab.indexOf(": ");
    const head = cut > 0 ? lab.slice(0, cut) : lab, tail = cut > 0 ? lab.slice(cut + 2) : "";
    const pct = ` ${Math.round((100 * counts[i]) / pts.length)}%`;
    const bottom = i >= 2;
    const t = T(svg, x, tail && bottom ? y - 12 : y, "", { class: "viz-quad-label", "text-anchor": a });
    const s1 = S("tspan", { class: "viz-strong" }, t); s1.textContent = head;
    if (tail) {
      const s3 = S("tspan", { class: "viz-dim", x, dy: 12 }, t); s3.textContent = tail + pct;
    } else {
      const s2 = S("tspan", { class: "viz-dim" }, t); s2.textContent = pct;
    }
  });
  for (const t of niceTicks(x0, x1, 4)) if (t >= x0 && t <= x1) T(svg, X(t), H - B + 13, fmtX(t), { class: "viz-ax", "text-anchor": "middle" });
  for (const t of niceTicks(y0, y1, 4)) if (t >= y0 && t <= y1) T(svg, L - 5, Y(t) + 3.5, fmtY(t), { class: "viz-ax", "text-anchor": "end" });
  T(svg, L + PW / 2, H - 4, xLabel, { class: "viz-ax viz-strong", "text-anchor": "middle" });
  T(svg, 10, TOP + PH / 2, yLabel, { class: "viz-ax viz-strong", "text-anchor": "middle", transform: `rotate(-90 10 ${TOP + PH / 2})` });
  const n = pts.length;
  const g = S("g", {}, svg);
  const items = pts.map((p, i) => {
    const f = n > 1 ? i / (n - 1) : 1, it = { px: X(p.x), py: Y(p.y), p };
    S("circle", { cx: P(it.px), cy: P(it.py), r: 3, style: `fill:${color};fill-opacity:${(0.12 + 0.55 * f).toFixed(2)}` }, g);
    return it;
  });
  const tail = items.slice(-7);
  if (tail.length > 1) {
    S("polyline", { points: tail.map((t) => `${P(t.px)},${P(t.py)}`).join(" "), class: "viz-trail" }, svg);
    tail.slice(0, -1).forEach((t) => S("circle", { cx: t.px, cy: t.py, r: 2.4, class: "viz-trail-dot" }, svg));
  }
  const lt = items[n - 1];
  S("circle", { cx: lt.px, cy: lt.py, r: 9, class: "viz-halo" }, svg);
  S("circle", { cx: lt.px, cy: lt.py, r: 5, class: "viz-latest", style: `fill:${color}` }, svg);
  T(svg, clamp(lt.px, L + 18, W - Rr - 18), lt.py - 12 < TOP + 18 ? lt.py + 20 : lt.py - 12, lt.p.d ? "latest" : "latest", { class: "viz-ax viz-strong", "text-anchor": "middle" });
  note(wrap, `Lines split at ${esc(fmtX(xMid))} ${esc(xLabel)} and ${esc(fmtY(yMid))} ${esc(yLabel)}; % = share of your ${n} days in each box. Faded dots are older, the line is the last 7 days.`);
  wrap.stats = { counts, xMid, yMid, n, latestQuadrant: q(lt.p) };
  interact(wrap, svg, W, (x, y) => {
    const it = nearest(items.slice().reverse(), x, y, 20);
    if (!it) return null;
    return {
      html: `${it.p.d ? `<div class="viz-tip-h">${fmtDay(it.p.d)}</div>` : ""}${esc(xLabel)} <b>${esc(fmtX(it.p.x))}</b> · ${esc(yLabel)} <b>${esc(fmtY(it.p.y))}</b>${labels[q(it.p)] ? `<br><span class="viz-dim">${esc(labels[q(it.p)])}</span>` : ""}`,
      x: it.px, y: it.py, marks: [["circle", { cx: it.px, cy: it.py, r: 7, class: "viz-mark-ring" }]],
    };
  });
  return wrap;
}

// ================================================================== 9. hypnogram

/** Classic stepped sleep-stage chart with rounded stage bars and stage totals. */
export function hypnogram(segments, opts = {}) {
  const title = opts.title || "";
  const segs = [];
  for (const s of segments || []) {
    if (!Array.isArray(s)) continue;
    const a = naive(s[0]), b = naive(s[1]), st = normStage(s[2]);
    if (isFinite(a) && isFinite(b) && b > a && st && b - a < 16 * 3600e3) segs.push({ a, b, st });
  }
  if (!segs.length) return empty("hypno", title);
  segs.sort((p, q) => p.a - q.a);
  const t0 = segs[0].a, t1 = Math.max(...segs.map((s) => s.b));
  if (t1 - t0 > 20 * 3600e3) return empty("hypno", title, "Sleep stages look malformed");
  const W = 340, L = 46, Rr = 8, TOP = 8, ROW = 30, B = 22, H = TOP + 4 * ROW + B;
  const X = (ms) => L + ((ms - t0) / (t1 - t0 || 1)) * (W - L - Rr);
  const lvl = { awake: 0, rem: 1, light: 2, deep: 3, asleep: 2 };
  const coarse = segs.some((q) => q.st === "asleep") && !segs.some((q) => q.st === "light" || q.st === "deep" || q.st === "rem");
  const Yc = (st) => TOP + lvl[st] * ROW + ROW / 2;
  const wrap = frame("hypno", title);
  const svg = svgRoot(W, H, wrap);
  STAGES.forEach((st, i) => {
    S("rect", { x: L, y: TOP + i * ROW + 2, width: W - L - Rr, height: ROW - 4, rx: 6, class: "viz-lane" }, svg);
    const lab = coarse && st === "light" ? "asleep" : st;
    T(svg, L - 7, TOP + i * ROW + ROW / 2 + 3.5, STAGE_LABEL[lab], { class: "viz-ax", "text-anchor": "end", style: `fill:${stageColor(lab)}` });
  });
  // hour ticks
  const spanH = (t1 - t0) / 3600e3, every = spanH > 9 ? 2 : 1;
  let hr = Math.ceil(t0 / 3600e3) * 3600e3;
  for (; hr <= t1; hr += 3600e3) {
    const h = new Date(hr).getUTCHours();
    if (h % every) continue;
    S("line", { x1: X(hr), x2: X(hr), y1: TOP, y2: TOP + 4 * ROW, class: "viz-grid" }, svg);
    T(svg, X(hr), H - 7, String(h).padStart(2, "0") + ":00", { class: "viz-ax", "text-anchor": "middle" });
  }
  // connectors (the stepped line)
  let d = "";
  segs.forEach((s, i) => {
    const y = Yc(s.st);
    d += `${i ? "L" : "M"}${P(X(s.a))},${P(y)} L${P(X(s.b))},${P(y)} `;
  });
  S("path", { d, class: "viz-hypno-step" }, svg);
  const BH = 14;
  const g = S("g", {}, svg);
  for (const s of segs) {
    const w = Math.max(1.2, X(s.b) - X(s.a));
    S("rect", { x: P(X(s.a)), y: P(Yc(s.st) - BH / 2), width: P(w), height: BH, rx: Math.min(4, w / 2), style: `fill:${stageColor(s.st)}` }, g);
  }
  const tot = { awake: 0, rem: 0, light: 0, deep: 0, asleep: 0 };
  for (const s of segs) tot[s.st] += (s.b - s.a) / 60000;
  const asleep = tot.rem + tot.light + tot.deep + tot.asleep;
  const lg = D("div", "viz-legend viz-hypno-legend", wrap);
  lg.innerHTML = STAGES.concat(["asleep"]).filter((st) => tot[st] || (st !== "asleep" && !coarse)).map((st) => `<span><i style="background:${stageColor(st)}"></i>${STAGE_LABEL[st]} <b>${dur(tot[st])}</b>${st !== "awake" && asleep ? ` <span class="viz-dim">${Math.round((100 * tot[st]) / asleep)}%</span>` : ""}</span>`).join("");
  note(wrap, `${hhmm(minOfDay(t0))} → ${hhmm(minOfDay(t1))} · ${dur(asleep)} asleep. ${coarse ? "This device only reported asleep vs awake for this night." : "Deep is front-loaded and REM grows toward morning in a typical night."}`);
  wrap.stats = { ...tot, asleep, start: t0, end: t1 };
  interact(wrap, svg, W, (x, y) => {
    const t = t0 + ((x - L) / (W - L - Rr)) * (t1 - t0);
    const s = segs.find((q) => t >= q.a && t <= q.b) || null;
    if (!s) return null;
    return {
      html: `<span style="color:${stageColor(s.st)}">●</span> <b>${STAGE_LABEL[s.st]}</b> ${(s.b - s.a) < 3600e3 ? Math.round((s.b - s.a) / 60000) + " min" : dur((s.b - s.a) / 60000)}<br><span class="viz-dim">${hhmm(minOfDay(s.a))} – ${hhmm(minOfDay(s.b))}</span>`,
      x: X((s.a + s.b) / 2), y: Yc(s.st) - BH / 2,
      marks: [["line", { x1: X(t), x2: X(t), y1: TOP, y2: TOP + 4 * ROW, class: "viz-mark-line" }]],
    };
  });
  return wrap;
}

// ================================================================== 10. hour heatmap

/** Rows = days (newest at the bottom), columns = clock hours, colour = value (e.g. HR). */
export function hourHeatmap(rows, opts = {}) {
  const { fmt = (v) => `${Math.round(v)}`, title = "", unit = "bpm" } = opts;
  const rs = (rows || []).filter((r) => r && r.d && Array.isArray(r.hours) && r.hours.some(isNum)).slice().sort((a, b) => dayMs(a.d) - dayMs(b.d));
  if (!rs.length) return empty("hourmap", title);
  const all = sortedNums(rs.flatMap((r) => r.hours.slice(0, 24)));
  const lo = quant(all, 0.03), hi = quant(all, 0.97);
  const N = rs.length;
  const rowH = N <= 14 ? 12 : N <= 40 ? 7 : N <= 90 ? 4 : N <= 180 ? 2.4 : 1.6;
  const W = 340, L = 40, Rr = 4, TOP = 16, PROF = 46, H = TOP + N * rowH + 10 + PROF + 14;
  const cw = (W - L - Rr) / 24;
  const wrap = frame("hourmap", title);
  const svg = svgRoot(W, H, wrap);
  for (let h = 0; h < 24; h += 3) T(svg, L + h * cw + cw / 2, 11, String(h).padStart(2, "0"), { class: "viz-ax", "text-anchor": "middle" });
  const g = S("g", { "shape-rendering": rowH < 4 ? "crispEdges" : "auto" }, svg);
  const labelEvery = Math.max(1, Math.ceil(16 / rowH));
  rs.forEach((r, i) => {
    const y = TOP + i * rowH;
    if ((N - 1 - i) % labelEvery === 0) T(svg, L - 5, y + rowH / 2 + 3.5, shortDay(dayMs(r.d)), { class: "viz-ax", "text-anchor": "end" });
    for (let h = 0; h < 24; h++) {
      const v = r.hours[h];
      if (!isNum(v)) continue;
      S("rect", { x: P(L + h * cw + 0.4), y: P(y + (rowH > 3 ? 0.4 : 0)), width: P(cw - 0.8), height: P(rowH > 3 ? rowH - 0.8 : rowH), rx: rowH > 5 ? 1.5 : 0, fill: heatColor((v - lo) / (hi - lo || 1)) }, g);
    }
  });
  // average-day profile
  const prof = [];
  for (let h = 0; h < 24; h++) { const v = rs.map((r) => r.hours[h]).filter(isNum); prof.push(v.length ? mean(v) : null); }
  const pv = prof.filter(isNum), pl = Math.min(...pv), ph = Math.max(...pv);
  const py0 = TOP + N * rowH + 10;
  const PY = (v) => py0 + PROF - 4 - ((v - pl) / (ph - pl || 1)) * (PROF - 10);
  S("rect", { x: L, y: py0, width: W - L - Rr, height: PROF, rx: 6, class: "viz-plotbg" }, svg);
  const ppts = prof.map((v, h) => (isNum(v) ? [L + h * cw + cw / 2, PY(v)] : null)).filter(Boolean);
  if (ppts.length > 1) {
    const id = `vz${++UID}`;
    const fillUrl = gradient(S("defs", {}, svg), id + "p", "var(--rhr)", 0.4, 0.02);
    const line = smooth(ppts, 0.5);
    S("path", { d: `${line} L${P(ppts[ppts.length - 1][0])},${py0 + PROF} L${P(ppts[0][0])},${py0 + PROF} Z`, fill: fillUrl }, svg);
    S("path", { d: line, class: "viz-prof-line" }, svg);
  }
  T(svg, L - 5, py0 + PROF / 2 + 3.5, "avg", { class: "viz-ax viz-strong", "text-anchor": "end" });
  const minH = prof.indexOf(pl), maxH = prof.indexOf(ph);
  T(svg, L + 4, H - 2, `lowest ${fmt(pl)} ${unit} at ${String(minH).padStart(2, "0")}h · highest ${fmt(ph)} at ${String(maxH).padStart(2, "0")}h`, { class: "viz-ax" });
  const lg = D("div", "viz-legend viz-corr-legend", wrap);
  lg.innerHTML = `<span>${esc(fmt(lo))}</span><b class="viz-ramp viz-ramp-heat"></b><span>${esc(fmt(hi))} ${esc(unit)}</span>`;
  note(wrap, `Each row is a day, each column an hour. The dark band is your sleep; it should sit at the same columns every night.`);
  wrap.stats = { profile: prof, lo, hi, n: N };
  interact(wrap, svg, W, (x, y) => {
    const h = Math.floor((x - L) / cw);
    if (h < 0 || h > 23) return null;
    if (y >= py0) {
      if (!isNum(prof[h])) return null;
      return { html: `<div class="viz-tip-h">Average ${String(h).padStart(2, "0")}:00</div><b>${esc(fmt(prof[h]))}</b> ${esc(unit)}`, x: L + h * cw + cw / 2, y: PY(prof[h]), marks: [["circle", { cx: L + h * cw + cw / 2, cy: PY(prof[h]), r: 4, class: "viz-mark-ring" }]] };
    }
    const i = Math.floor((y - TOP) / rowH);
    if (i < 0 || i >= N) return null;
    const v = rs[i].hours[h];
    return {
      html: `<div class="viz-tip-h">${fmtDay(rs[i].d)} · ${String(h).padStart(2, "0")}:00</div>${isNum(v) ? `<b>${esc(fmt(v))}</b> ${esc(unit)}` : `<span class="viz-dim">no data</span>`}`,
      x: L + h * cw + cw / 2, y: TOP + i * rowH,
      marks: [["rect", { x: L + h * cw, y: TOP + i * rowH - 0.5, width: cw, height: Math.max(rowH, 3) + 1, rx: 2, class: "viz-mark-box" }]],
    };
  });
  return wrap;
}

// ================================================================== 11. histogram

/** Distribution with optional marker (e.g. today's value) and its percentile. */
export function histogram(values, opts = {}) {
  const { bins = 20, marker = null, fmt = defFmt, title = "", color = "var(--accent)", unit = "", markerLabel = "today" } = opts;
  const v = sortedNums(values || []);
  if (v.length < 3) return empty("hist", title);
  let lo = v[0], hi = v[v.length - 1];
  if (isNum(marker)) { lo = Math.min(lo, marker); hi = Math.max(hi, marker); }
  if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
  const nb = clamp(Math.round(bins), 3, 60), bw = (hi - lo) / nb;
  const counts = new Array(nb).fill(0);
  for (const x of v) counts[Math.min(nb - 1, Math.floor((x - lo) / bw))]++;
  const cmax = Math.max(...counts);
  const W = 340, H = 180, L = 10, Rr = 10, TOP = 26, B = 22, PH = H - TOP - B;
  const X = (x) => L + ((x - lo) / (hi - lo)) * (W - L - Rr);
  const wrap = frame("hist", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  const defs = S("defs", {}, svg);
  const fillUrl = gradient(defs, id + "b", color, 0.75, 0.25);
  const fillHi = gradient(defs, id + "h", color, 1, 0.55);
  const mBin = isNum(marker) ? Math.min(nb - 1, Math.floor((marker - lo) / bw)) : -1;
  const bars = [];
  counts.forEach((c, i) => {
    const x = X(lo + i * bw) + 0.8, w = Math.max(1, X(lo + (i + 1) * bw) - X(lo + i * bw) - 1.6), h = (c / cmax) * PH;
    bars.push({ i, x, w, c });
    if (!c) return;
    const y = TOP + PH - h, r = Math.min(3, w / 2, h);
    S("path", { d: `M${P(x)},${TOP + PH} V${P(y + r)} Q${P(x)},${P(y)} ${P(x + r)},${P(y)} H${P(x + w - r)} Q${P(x + w)},${P(y)} ${P(x + w)},${P(y + r)} V${TOP + PH} Z`, fill: i === mBin ? fillHi : fillUrl }, svg);
  });
  // KDE overlay
  const xs = Array.from({ length: 60 }, (_, i) => lo + ((hi - lo) * i) / 59);
  const dens = gaussKde(v, xs, Math.max(silverman(v), (hi - lo) / 50));
  const scale = (v.length * bw) / cmax * PH;
  S("path", { d: smooth(xs.map((x, i) => [X(x), TOP + PH - Math.min(PH + 10, dens[i] * scale)]), 0.5), class: "viz-kde" }, svg);
  S("line", { x1: L, x2: W - Rr, y1: TOP + PH, y2: TOP + PH, class: "viz-axis-line" }, svg);
  for (const t of niceTicks(lo, hi, 5)) if (t >= lo && t <= hi) T(svg, X(t), H - 6, fmt(t) + unit, { class: "viz-ax", "text-anchor": "middle" });
  const med = quant(v, 0.5);
  S("line", { x1: X(med), x2: X(med), y1: TOP - 4, y2: TOP + PH, class: "viz-median" }, svg);
  let pr = null;
  if (isNum(marker)) {
    pr = pctRank(v, marker);
    const mx = X(marker);
    S("line", { x1: mx, x2: mx, y1: 14, y2: TOP + PH, class: "viz-marker" }, svg);
    S("circle", { cx: mx, cy: 14, r: 3.5, class: "viz-marker-dot" }, svg);
    T(svg, clamp(mx, L + 40, W - Rr - 40), 9, `${markerLabel} ${fmt(marker)}${unit} · ${ordinal(pr)} pct`, { class: "viz-ax viz-strong", "text-anchor": "middle" });
  }
  const st = D("div", "viz-stats", wrap);
  st.innerHTML = `<span>median <b>${esc(fmt(med))}${esc(unit)}</b></span><span>middle half <b>${esc(fmt(quant(v, 0.25)))}–${esc(fmt(quant(v, 0.75)))}</b></span><span class="viz-dim">n=${v.length}</span>`;
  note(wrap, isNum(marker) ? `${esc(markerLabel[0].toUpperCase() + markerLabel.slice(1))} is higher than ${Math.round(pr)}% of your days. Dashed line = median.` : `How often each value occurs. Dashed line = median.`);
  wrap.stats = { median: med, n: v.length, percentile: pr };
  interact(wrap, svg, W, (x) => {
    const b = bars.find((q) => x >= q.x - 1 && x <= q.x + q.w + 1);
    if (!b) return null;
    const a = lo + b.i * bw;
    return {
      html: `<div class="viz-tip-h">${esc(fmt(a))}–${esc(fmt(a + bw))}${esc(unit)}</div><b>${b.c}</b> day${b.c === 1 ? "" : "s"} <span class="viz-dim">(${Math.round((100 * b.c) / v.length)}%)</span>`,
      x: b.x + b.w / 2, y: TOP + PH - (b.c / cmax) * PH,
      marks: [["rect", { x: b.x - 1, y: TOP, width: b.w + 2, height: PH, rx: 3, class: "viz-mark-col" }]],
    };
  });
  return wrap;
}

// ================================================================== 12. path diagram

/** Left-to-right causal path diagram: width = |coef|, green raises / red lowers, dashed = p >= .05. */
export function pathDiagram(input, opts = {}) {
  const title = opts.title || "";
  const nodes = ((input && input.nodes) || []).filter((n) => n && n.id != null);
  const ids = new Set(nodes.map((n) => String(n.id)));
  const edges = ((input && input.edges) || []).filter((e) => e && ids.has(String(e.from)) && ids.has(String(e.to)) && String(e.from) !== String(e.to) && isNum(e.coef));
  if (!nodes.length) return empty("path", title);
  const fmtC = opts.fmt || ((c) => signed(c, 2));
  // layering by longest path (bounded so cycles cannot loop forever)
  const layer = new Map(nodes.map((n) => [String(n.id), 0]));
  for (let it = 0; it < nodes.length; it++) {
    let changed = false;
    for (const e of edges) {
      const a = layer.get(String(e.from)), b = layer.get(String(e.to));
      if (b < a + 1 && a + 1 < nodes.length) { layer.set(String(e.to), a + 1); changed = true; }
    }
    if (!changed) break;
  }
  const Lc = Math.max(...layer.values()) + 1;
  const cols = Array.from({ length: Lc }, () => []);
  nodes.forEach((n) => cols[layer.get(String(n.id))].push(n));
  const W = 340, PAD = 6, maxRows = Math.max(...cols.map((c) => c.length));
  // Phones are narrow: up to 3 layers flow left -> right, deeper graphs flow top -> bottom.
  const vert = Lc >= 4 && maxRows <= 4;
  let nw, nh, H;
  const pos = new Map();
  if (!vert) {
    nw = Lc === 1 ? 120 : clamp((W - 2 * PAD - (Lc - 1) * 40) / Lc, 56, 104);
    nh = 38;
    const gapY = maxRows > 4 ? 16 : 30;
    H = Math.max(130, maxRows * (nh + gapY) + 40);
  } else {
    nw = clamp((W - 2 * PAD - (maxRows - 1) * 14) / maxRows, 70, 112);
    nh = 34;
    H = (Lc - 1) * 86 + nh + 10;
  }
  const colMain = (c) => (vert ? 4 + nh / 2 + c * 86 : Lc === 1 ? W / 2 : PAD + nw / 2 + (c * (W - 2 * PAD - nw)) / (Lc - 1));
  cols.forEach((col, c) => {
    if (c > 0) {
      // barycentre ordering to reduce crossings
      const bc = (n) => { const v = edges.filter((e) => String(e.to) === String(n.id) && pos.has(String(e.from))).map((e) => (vert ? pos.get(String(e.from)).cx : pos.get(String(e.from)).cy)); return v.length ? mean(v) : vert ? W / 2 : H / 2; };
      col.sort((a, b) => bc(a) - bc(b));
    }
    col.forEach((n, j) => {
      const off = j - (col.length - 1) / 2;
      // stagger single-node columns slightly so long skip edges do not hide behind nodes
      if (vert) pos.set(String(n.id), { cx: W / 2 + off * (nw + 14), cy: colMain(c), n, layer: c });
      else pos.set(String(n.id), { cx: colMain(c), cy: H / 2 + off * (nh + (maxRows > 4 ? 16 : 30)), n, layer: c });
    });
  });
  const wrap = frame("path", title);
  const svg = svgRoot(W, H, wrap);
  const id = `vz${++UID}`;
  const defs = S("defs", {}, svg);
  for (const [k, c] of [["p", "var(--good)"], ["n", "var(--bad)"], ["z", "var(--muted)"]]) {
    const m = S("marker", { id: `${id}${k}`, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse", orient: "auto" }, defs);
    S("path", { d: "M0,1 L9,5 L0,9 Z", style: `fill:${c}` }, m);
  }
  const maxAbs = Math.max(1e-9, ...edges.map((e) => Math.abs(e.coef)));
  const eg = S("g", {}, svg), lg = S("g", {}, svg);
  const hits = [];
  const bez = (p0, p1, p2, p3, t) => { const u = 1 - t; return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]; };
  const labelBoxes = [];
  const mainU = vert ? [0, 1] : [1, 0], crossU = vert ? [1, 0] : [0, 1];
  const add = (p, u, k) => [p[0] + u[0] * k, p[1] + u[1] * k];
  for (const e of edges) {
    const A = pos.get(String(e.from)), Bn = pos.get(String(e.to));
    const span = Bn.layer - A.layer;
    const halfA = vert ? nh / 2 : nw / 2, halfB = vert ? nh / 2 : nw / 2;
    let p0, p3, p1, p2;
    if (span >= 1) {
      p0 = add([A.cx, A.cy], mainU, halfA);
      p3 = add([Bn.cx, Bn.cy], mainU, -halfB - 2);
      const d = vert ? p3[1] - p0[1] : p3[0] - p0[0];
      const side = (vert ? A.cx + Bn.cx < W : A.cy + Bn.cy < H) ? -1 : 1;
      let bow = span > 1 ? side * (34 + 16 * (span - 2)) : 0;
      if (span > 1) {
        // make the curve (and its label) clear every node in the layers it jumps over
        const mid = vert ? (p0[0] + p3[0]) / 2 : (p0[1] + p3[1]) / 2, half = vert ? nw / 2 : nh / 2;
        const between = [...pos.values()].filter((q) => q.layer > A.layer && q.layer < Bn.layer).map((q) => (vert ? q.cx : q.cy));
        if (between.length) {
          const need = side < 0 ? Math.min(...between) - half - 24 : Math.max(...between) + half + 24;
          const b2 = (need - mid) / 0.75;
          if (side < 0 ? b2 < bow : b2 > bow) bow = b2;
        }
      }
      p1 = add(add(p0, mainU, d * 0.5), crossU, bow);
      p2 = add(add(p3, mainU, -d * 0.5), crossU, bow);
    } else {
      // same layer or backwards (cycle): loop out on the cross side
      p0 = add([A.cx, A.cy], crossU, vert ? nw / 2 : nh / 2);
      p3 = add([Bn.cx, Bn.cy], crossU, (vert ? nw / 2 : nh / 2) + 2);
      p1 = add(p0, crossU, 50); p2 = add(p3, crossU, 50);
    }
    const pos_ = e.coef >= 0, sig = !(isNum(e.p) && e.p >= 0.05);
    const w = 1.2 + 5 * (Math.abs(e.coef) / maxAbs);
    S("path", {
      d: `M${P(p0[0])},${P(p0[1])} C${P(p1[0])},${P(p1[1])} ${P(p2[0])},${P(p2[1])} ${P(p3[0])},${P(p3[1])}`,
      class: `viz-edge ${pos_ ? "pos" : "neg"}${sig ? "" : " ns"}`, "stroke-width": P(w), "marker-end": `url(#${id}${sig ? (pos_ ? "p" : "n") : "z"})`,
    }, eg);
    const samples = Array.from({ length: 21 }, (_, i) => bez(p0, p1, p2, p3, i / 20));
    let [mx, my] = bez(p0, p1, p2, p3, 0.5);
    const text = e.label != null ? String(e.label) : fmtC(e.coef);
    const tw = Math.max(28, text.length * 5.9 + 10);
    mx = clamp(mx, tw / 2 + 1, W - tw / 2 - 1);
    // slide the label along its own curve to the first spot that clears other labels and nodes
    const busy = (x, y) => labelBoxes.some((b) => Math.abs(b[0] - x) < (b[2] + tw) / 2 + 2 && Math.abs(b[1] - y) < 17) ||
      [...pos.values()].some((q) => Math.abs(q.cx - x) < (nw + tw) / 2 + 1 && Math.abs(q.cy - y) < nh / 2 + 9);
    if (busy(mx, my)) {
      for (const tt of [0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.2, 0.8]) {
        const [cx, cy] = bez(p0, p1, p2, p3, tt), x = clamp(cx, tw / 2 + 1, W - tw / 2 - 1);
        if (!busy(x, cy)) { mx = x; my = cy; break; }
      }
    }
    for (let tries = 0; tries < 6 && labelBoxes.some((b) => Math.abs(b[0] - mx) < (b[2] + tw) / 2 + 2 && Math.abs(b[1] - my) < 17); tries++) { if (vert) mx = clamp(mx + 24, tw / 2 + 1, W - tw / 2 - 1); else my += 17; }
    labelBoxes.push([mx, my, tw]);
    S("rect", { x: P(mx - tw / 2), y: P(my - 8), width: P(tw), height: 16, rx: 8, class: `viz-edge-pill ${pos_ ? "pos" : "neg"}${sig ? "" : " ns"}` }, lg);
    T(lg, mx, my + 3.5, text, { class: "viz-edge-txt", "text-anchor": "middle" });
    hits.push({ e, samples, mx, my, A, Bn });
  }
  const ng = S("g", {}, svg);
  for (const { cx, cy, n } of pos.values()) {
    S("rect", { x: P(cx - nw / 2), y: P(cy - nh / 2), width: P(nw), height: nh, rx: 11, class: "viz-node" }, ng);
    const words = String(n.label != null ? n.label : n.id).split(/\s+/), maxC = Math.max(6, Math.floor((nw - 10) / 5.6));
    const lines = [];
    for (const wd of words) {
      if (lines.length && (lines[lines.length - 1] + " " + wd).length <= maxC) lines[lines.length - 1] += " " + wd;
      else lines.push(wd.length > maxC ? wd.slice(0, maxC - 1) + "…" : wd);
    }
    const ls = lines.slice(0, 2);
    if (lines.length > 2) ls[1] = ls[1].slice(0, maxC - 1) + "…";
    ls.forEach((l, i) => T(ng, cx, cy + 3.5 + (i - (ls.length - 1) / 2) * 12, l, { class: "viz-node-txt", "text-anchor": "middle" }));
  }
  const lgd = D("div", "viz-legend", wrap);
  lgd.innerHTML = `<span><i style="background:var(--good)"></i>raises</span><span><i style="background:var(--bad)"></i>lowers</span><span><i class="viz-dash"></i>not significant</span><span class="viz-dim">thicker = stronger</span>`;
  note(wrap, opts.note || `Arrows show the estimated direct effect of one factor on the next, holding the others fixed (standardised β). Estimates from your own data, not proof of cause.`);
  interact(wrap, svg, W, (x, y) => {
    for (const { cx, cy, n } of pos.values()) {
      if (Math.abs(x - cx) <= nw / 2 && Math.abs(y - cy) <= nh / 2) {
        const ins = edges.filter((e) => String(e.to) === String(n.id)), outs = edges.filter((e) => String(e.from) === String(n.id));
        const lab = (k) => esc((pos.get(String(k)).n.label) ?? k);
        const body = ins.map((e) => `← ${lab(e.from)} <b>${esc(fmtC(e.coef))}</b>`).concat(outs.map((e) => `→ ${lab(e.to)} <b>${esc(fmtC(e.coef))}</b>`)).join("<br>");
        return {
          html: `<div class="viz-tip-h">${esc(n.label ?? n.id)}</div>${body || '<span class="viz-dim">no links</span>'}`,
          x: cx, y: cy - nh / 2,
          marks: [["rect", { x: cx - nw / 2 - 2, y: cy - nh / 2 - 2, width: nw + 4, height: nh + 4, rx: 13, class: "viz-mark-box" }]],
        };
      }
    }
    let best = null, bd = 16 * 16;
    for (const h of hits) {
      for (const s of h.samples.concat([[h.mx, h.my]])) { const d = (s[0] - x) ** 2 + (s[1] - y) ** 2; if (d < bd) { bd = d; best = h; } }
    }
    if (!best) return null;
    const e = best.e;
    return {
      html: `<div class="viz-tip-h">${esc(best.A.n.label ?? e.from)} → ${esc(best.Bn.n.label ?? e.to)}</div><b>${esc(fmtC(e.coef))}</b> ${e.coef >= 0 ? "raises" : "lowers"}${isNum(e.p) ? ` · ${fmtP(e.p)}${e.p >= 0.05 ? ' <span class="viz-warn">weak</span>' : ""}` : ""}${e.note ? `<br><span class="viz-dim">${esc(e.note)}</span>` : ""}`,
      x: best.mx, y: best.my - 8, marks: [["rect", { x: best.mx - 18, y: best.my - 10, width: 36, height: 20, rx: 10, class: "viz-mark-box" }]],
    };
  });
  return wrap;
}

// ================================================================== 13. gauge

/** Semicircle gauge with coloured zones, progress arc and knob. */
export function gauge(value, opts = {}) {
  const { min = 0, max = 100, label = "", zones = null, fmt = defFmt, title = "", sub = "" } = opts;
  if (!isNum(value) || !(max > min)) return empty("gauge", title);
  const W = 220, H = 136, cx = 110, cy = 112, R = 88, SW = 14;
  const f = (v) => clamp((v - min) / (max - min), 0, 1);
  const pt = (t, r = R) => [cx + r * Math.cos(Math.PI + t * Math.PI), cy + r * Math.sin(Math.PI + t * Math.PI)];
  const arc = (t0, t1, r = R) => { const [a, b] = pt(t0, r), [c, d] = pt(t1, r); return `M${P(a)},${P(b)} A${r},${r} 0 0 1 ${P(c)},${P(d)}`; };
  const wrap = frame("gauge", title);
  const svg = svgRoot(W, H, wrap);
  S("path", { d: arc(0, 1), class: "viz-gauge-track", "stroke-width": SW }, svg);
  const zs = Array.isArray(zones) && zones.length ? zones.filter((z) => z && isNum(z.to)).sort((a, b) => a.to - b.to) : [{ to: max, color: "var(--accent)" }];
  let prev = min, cur = zs[zs.length - 1].color;
  for (const z of zs) {
    const a = f(prev), b = f(z.to);
    if (b > a) S("path", { d: arc(a + 0.004, b - 0.004), style: `stroke:${z.color}`, class: "viz-gauge-zone", "stroke-width": SW }, svg);
    if (value <= z.to && value >= prev) cur = z.color;
    prev = z.to;
  }
  const fv = f(value);
  if (fv > 0.005) S("path", { d: arc(0, fv), style: `stroke:${cur}`, class: "viz-gauge-val", "stroke-width": SW - 6 }, svg);
  for (let i = 0; i <= 10; i++) { const [a, b] = pt(i / 10, R - SW / 2 - 4), [c, d] = pt(i / 10, R - SW / 2 - (i % 5 ? 7 : 10)); S("line", { x1: a, y1: b, x2: c, y2: d, class: "viz-tick" }, svg); }
  const [kx, ky] = pt(fv);
  S("circle", { cx: kx, cy: ky, r: SW / 2 + 3, class: "viz-gauge-knob", style: `stroke:${cur}` }, svg);
  T(svg, cx, cy - 18, fmt(value), { class: "viz-gauge-val-txt", "text-anchor": "middle", style: `fill:${cur}` });
  if (label) T(svg, cx, cy + 2, label, { class: "viz-ax viz-strong", "text-anchor": "middle" });
  T(svg, cx - R, cy + 18, fmt(min), { class: "viz-ax", "text-anchor": "middle" });
  T(svg, cx + R, cy + 18, fmt(max), { class: "viz-ax", "text-anchor": "middle" });
  if (sub) note(wrap, esc(sub));
  wrap.stats = { value, fraction: fv, color: cur };
  interact(wrap, svg, W, () => ({ html: `${label ? `<div class="viz-tip-h">${esc(label)}</div>` : ""}<b>${esc(fmt(value))}</b> <span class="viz-dim">on a ${esc(fmt(min))}–${esc(fmt(max))} scale</span>`, x: kx, y: ky - 10 }));
  return wrap;
}

// ------------------------------------------------------------------ convenience adapters for the engine's H array

/** H rows -> nights for actogram / polarClock */
export const nightsFromH = (H) => (H || []).filter((h) => h && h.on && h.off).map((h) => ({ d: h.d, on: h.on, off: h.off, stages: h.stages }));
/** H rows -> calendar points for a key */
export const pointsFromH = (H, key) => (H || []).filter((h) => h && isNum(h[key])).map((h) => ({ d: h.d, value: h[key] }));
