// Tiny dependency-free SVG charts tuned for a phone screen.
const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

export function ring(value, { size = 120, stroke = 11, color = "var(--accent)", label = "", sub = "" } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value ?? 0));
  const svg = el("svg", { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: "ring" });
  el("circle", { cx: size / 2, cy: size / 2, r, fill: "none", stroke: "var(--track)", "stroke-width": stroke }, svg);
  el("circle", {
    cx: size / 2, cy: size / 2, r, fill: "none", stroke: color, "stroke-width": stroke,
    "stroke-linecap": "round", "stroke-dasharray": `${(pct / 100) * c} ${c}`,
    transform: `rotate(-90 ${size / 2} ${size / 2})`, class: "ring-arc",
  }, svg);
  const t = el("text", { x: "50%", y: sub ? "47%" : "53%", "text-anchor": "middle", class: "ring-val" }, svg);
  t.textContent = label;
  if (sub) {
    const s = el("text", { x: "50%", y: "66%", "text-anchor": "middle", class: "ring-sub" }, svg);
    s.textContent = sub;
  }
  return svg;
}

export function sparkline(values, { width = 90, height = 28, color = "var(--accent)" } = {}) {
  const v = values.filter((x) => x != null && isFinite(x));
  const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height, class: "spark" });
  if (v.length < 2) return svg;
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  let i = 0;
  const pts = values
    .map((x, idx) => (x == null || !isFinite(x) ? null : [(idx / (values.length - 1)) * width, height - 2 - ((x - lo) / span) * (height - 4)]))
    .filter(Boolean);
  el("polyline", { points: pts.map((p) => p.join(",")).join(" "), fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
  const last = pts[pts.length - 1];
  el("circle", { cx: last[0], cy: last[1], r: 2.4, fill: color }, svg);
  return svg;
}

const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "2-digit" });

/**
 * lineChart({ series: [{ name, color, points: [[ms, value]], dots, width, dash }],
 *             band: { lo: [[ms,v]], hi: [[ms,v]], color }, height, unit, yMin, yMax,
 *             zones: [{ from: ms, to: ms, label, color }], fmt })
 */
export function lineChart(opts) {
  const W = 340, H = opts.height || 170, P = { l: 30, r: 8, t: 10, b: 22 };
  const all = opts.series.flatMap((s) => s.points).concat(opts.band ? [...opts.band.lo, ...opts.band.hi] : []);
  const wrap = document.createElement("div");
  wrap.className = "chart";
  if (!all.length) {
    wrap.innerHTML = `<div class="empty">No data yet</div>`;
    return wrap;
  }
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]).filter((y) => isFinite(y));
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = opts.yMin ?? Math.min(...ys), y1 = opts.yMax ?? Math.max(...ys);
  const pad = (y1 - y0) * 0.08 || 1;
  if (opts.yMin == null) y0 -= pad;
  if (opts.yMax == null) y1 += pad;
  const X = (t) => P.l + ((t - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const Y = (v) => H - P.b - ((v - y0) / (y1 - y0 || 1)) * (H - P.t - P.b);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "line" });

  for (const z of opts.zones || []) {
    const r = el("rect", { x: X(z.from), y: P.t, width: Math.max(1, X(z.to) - X(z.from)), height: H - P.t - P.b, fill: z.color || "var(--zone)" }, svg);
    if (z.label) {
      const t = el("text", { x: X(z.from) + 3, y: P.t + 9, class: "zone-label" }, svg);
      t.textContent = z.label;
    }
  }
  // grid + y labels
  for (let i = 0; i <= 3; i++) {
    const v = y0 + ((y1 - y0) * i) / 3;
    el("line", { x1: P.l, x2: W - P.r, y1: Y(v), y2: Y(v), class: "grid" }, svg);
    const t = el("text", { x: P.l - 4, y: Y(v) + 3, "text-anchor": "end", class: "axis" }, svg);
    t.textContent = opts.fmt ? opts.fmt(v) : Math.round(v);
  }
  // x labels
  for (const f of [0, 0.5, 1]) {
    const t = el("text", { x: P.l + f * (W - P.l - P.r), y: H - 6, "text-anchor": f === 0 ? "start" : f === 1 ? "end" : "middle", class: "axis" }, svg);
    t.textContent = fmtDate(x0 + f * (x1 - x0));
  }
  if (opts.band && opts.band.lo.length > 1) {
    const top = opts.band.hi.map((p) => `${X(p[0])},${Y(p[1])}`);
    const bot = opts.band.lo.slice().reverse().map((p) => `${X(p[0])},${Y(p[1])}`);
    el("polygon", { points: top.concat(bot).join(" "), fill: opts.band.color || "var(--band)" }, svg);
  }
  for (const s of opts.series) {
    const pts = s.points.filter((p) => isFinite(p[1]));
    if (!pts.length) continue;
    if (s.dots) {
      for (const p of pts) el("circle", { cx: X(p[0]), cy: Y(p[1]), r: s.r || 1.6, fill: s.color, opacity: s.opacity ?? 0.55 }, svg);
    } else {
      // break the line on gaps > 3 days
      let d = "";
      pts.forEach((p, i) => {
        const gap = i && !s.connect && p[0] - pts[i - 1][0] > 3 * 864e5;
        d += `${i === 0 || gap ? "M" : "L"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`;
      });
      el("path", { d, fill: "none", stroke: s.color, "stroke-width": s.width || 2, "stroke-linejoin": "round", "stroke-linecap": "round", "stroke-dasharray": s.dash || "" }, svg);
    }
  }
  // touch / hover readout
  const cursor = el("line", { y1: P.t, y2: H - P.b, class: "cursor", visibility: "hidden" }, svg);
  const tip = document.createElement("div");
  tip.className = "tip";
  wrap.append(svg, tip);
  const primary = opts.series.find((s) => !s.dots) || opts.series[0];
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const cx = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left) * (W / rect.width);
    const t = x0 + ((cx - P.l) / (W - P.l - P.r)) * (x1 - x0);
    const lines = [];
    let nearestT = null;
    for (const s of opts.series) {
      let best = null;
      for (const p of s.points) if (isFinite(p[1]) && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
      if (best && Math.abs(best[0] - t) < 4 * 864e5) {
        lines.push(`<span style="color:${s.color}">●</span> ${s.name}: <b>${opts.fmt ? opts.fmt(best[1]) : Math.round(best[1] * 10) / 10}</b>`);
        if (s === primary || nearestT == null) nearestT = best[0];
      }
    }
    if (nearestT == null) return;
    cursor.setAttribute("x1", X(nearestT));
    cursor.setAttribute("x2", X(nearestT));
    cursor.setAttribute("visibility", "visible");
    tip.innerHTML = `<div class="tip-date">${fmtDate(nearestT)}</div>${lines.join("<br>")}`;
    tip.style.opacity = 1;
  };
  const leave = () => {
    cursor.setAttribute("visibility", "hidden");
    tip.style.opacity = 0;
  };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("touchmove", move, { passive: true });
  svg.addEventListener("pointerleave", leave);
  svg.addEventListener("touchend", () => setTimeout(leave, 1500));
  if (opts.legend !== false && opts.series.length > 1) {
    const lg = document.createElement("div");
    lg.className = "legend";
    lg.innerHTML = opts.series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("");
    wrap.appendChild(lg);
  }
  return wrap;
}

/** Horizontal bar list, e.g. correlations: [{label, value (-1..1), note}] */
export function barList(items, { max = 1, fmt = (v) => v.toFixed(2) } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "barlist";
  for (const it of items) {
    const w = Math.min(100, (Math.abs(it.value) / max) * 50);
    const row = document.createElement("div");
    row.className = "bar-row";
    row.innerHTML = `<div class="bar-label">${it.label}${it.note ? `<small>${it.note}</small>` : ""}</div>
      <div class="bar-track"><div class="bar-mid"></div><div class="bar-fill ${it.value < 0 ? "neg" : "pos"}" style="${it.value < 0 ? `right:50%` : `left:50%`};width:${w}%"></div></div>
      <div class="bar-val">${fmt(it.value)}</div>`;
    wrap.appendChild(row);
  }
  return wrap;
}
