/* global window, document */
"use strict";

const SVG_NS = "http://www.w3.org/2000/svg";
const state = {
  tsTreatments: new Set(["NON", "MIN", "SLU", "SLA", "SLA+", "LID"]),
  loadCrops: new Set(["maize", "wheat", "barley", "grass"]),
  tsCrop: "maize",
  tsSem: true,
  ch4Crop: "maize",
  driverVariable: "nitrate",
  driverScale: "log",
};

let results;
let plots;
let observations;
let workflowRun;
let tooltip;

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : Number(v).toFixed(d));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const TREATMENTS = ["NON", "MIN", "SLU", "SLA", "SLA+", "LID"];
const CROPS = ["maize", "wheat", "barley", "grass"];

function niceDomain(values, pad = 0.08, includeZero = false) {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (includeZero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  const p = (hi - lo || 1) * pad;
  return [lo - p, hi + p];
}

function niceTicks(domain, count = 5) {
  const step0 = (domain[1] - domain[0]) / Math.max(1, count - 1);
  const pow = 10 ** Math.floor(Math.log10(step0 || 1));
  const norm = step0 / pow;
  const mult = [1, 2, 2.5, 5, 10].find((v) => v >= norm) || 10;
  const step = mult * pow;
  const first = Math.ceil(domain[0] / step) * step;
  const ticks = [];
  for (let x = first; x <= domain[1] + step * 1e-8; x += step) ticks.push(Number(x.toFixed(10)));
  return ticks;
}

function tickLabel(value, span) {
  if (Math.abs(value) >= 1000) return Number(value).toLocaleString("zh-CN");
  if (span < 0.2) return fmt(value, 2);
  if (span < 2) return fmt(value, 1);
  return Number.isInteger(value) ? String(value) : fmt(value, 1);
}

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  });
  if (text !== undefined) node.textContent = text;
  return node;
}

function createSvg(width, height, label) {
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": label,
    preserveAspectRatio: "xMidYMid meet",
  });
  svg.appendChild(svgEl("rect", { width, height, rx: 10, class: "plot-bg" }));
  return svg;
}

function scales(xDomain, yDomain, width, height, margins) {
  const x0 = margins.left;
  const x1 = width - margins.right;
  const y0 = height - margins.bottom;
  const y1 = margins.top;
  return {
    x0, x1, y0, y1,
    x: (v) => x0 + ((v - xDomain[0]) / (xDomain[1] - xDomain[0])) * (x1 - x0),
    y: (v) => y0 - ((v - yDomain[0]) / (yDomain[1] - yDomain[0])) * (y0 - y1),
  };
}

function drawAxes(svg, sc, xDomain, yDomain, xLabel, yLabel, opts = {}) {
  const xTicks = opts.xTicks || niceTicks(xDomain, 5).filter((t) => t >= xDomain[0] && t <= xDomain[1]);
  const yTicks = opts.yTicks || niceTicks(yDomain, 5).filter((t) => t >= yDomain[0] && t <= yDomain[1]);
  const xs = xDomain[1] - xDomain[0];
  const ys = yDomain[1] - yDomain[0];
  yTicks.forEach((t) => {
    const yy = sc.y(t);
    svg.appendChild(svgEl("line", { x1: sc.x0, y1: yy, x2: sc.x1, y2: yy, class: "plot-grid" }));
    svg.appendChild(svgEl("text", { x: sc.x0 - 10, y: yy + 4, "text-anchor": "end", class: "plot-tick" }, tickLabel(t, ys)));
  });
  xTicks.forEach((t) => {
    const xx = sc.x(t);
    svg.appendChild(svgEl("line", { x1: xx, y1: sc.y1, x2: xx, y2: sc.y0, class: "plot-grid" }));
    svg.appendChild(svgEl("line", { x1: xx, y1: sc.y0, x2: xx, y2: sc.y0 + 6, class: "plot-axis" }));
    svg.appendChild(svgEl("text", { x: xx, y: sc.y0 + 24, "text-anchor": "middle", class: "plot-tick" }, tickLabel(t, xs)));
  });
  svg.appendChild(svgEl("line", { x1: sc.x0, y1: sc.y0, x2: sc.x1, y2: sc.y0, class: "plot-axis" }));
  svg.appendChild(svgEl("line", { x1: sc.x0, y1: sc.y1, x2: sc.x0, y2: sc.y0, class: "plot-axis" }));
  svg.appendChild(svgEl("text", { x: (sc.x0 + sc.x1) / 2, y: sc.y0 + 54, "text-anchor": "middle", class: "plot-label" }, xLabel));
  svg.appendChild(svgEl("text", {
    x: 20, y: (sc.y0 + sc.y1) / 2, transform: `rotate(-90 20 ${(sc.y0 + sc.y1) / 2})`,
    "text-anchor": "middle", class: "plot-label",
  }, yLabel));
}

function showTooltip(event, title, lines) {
  tooltip.replaceChildren();
  const h = document.createElement("strong");
  h.textContent = title;
  tooltip.appendChild(h);
  lines.forEach((line) => {
    const span = document.createElement("span");
    span.textContent = line;
    span.style.display = "block";
    tooltip.appendChild(span);
  });
  tooltip.classList.add("visible");
  positionTooltip(event);
}

function positionTooltip(event) {
  const rect = tooltip.getBoundingClientRect();
  let x = event.clientX + 16;
  let y = event.clientY + 16;
  if (x + rect.width + 12 > window.innerWidth) x = event.clientX - rect.width - 16;
  if (y + rect.height + 12 > window.innerHeight) y = event.clientY - rect.height - 16;
  tooltip.style.left = `${Math.max(12, x)}px`;
  tooltip.style.top = `${Math.max(12, y)}px`;
}

function hideTooltip() {
  tooltip.classList.remove("visible");
}

function bindTooltip(node, title, lines) {
  node.classList.add("hoverable");
  node.setAttribute("tabindex", "0");
  node.setAttribute("aria-label", `${title}；${lines.join("；")}`);
  node.addEventListener("pointerenter", (e) => showTooltip(e, title, lines));
  node.addEventListener("pointermove", positionTooltip);
  node.addEventListener("pointerleave", hideTooltip);
  node.addEventListener("focus", () => {
    const r = node.getBoundingClientRect();
    showTooltip({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }, title, lines);
  });
  node.addEventListener("blur", hideTooltip);
}

function makeCheckChips(containerId, items, stateSet, colorMap, onChange, aria = "筛选") {
  const host = $(containerId);
  host.replaceChildren();
  items.forEach((item) => {
    const label = document.createElement("label");
    label.className = "check-chip";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = stateSet.has(item);
    input.setAttribute("aria-label", `${aria} ${item}`);
    const dot = document.createElement("i");
    const text = document.createElement("span");
    text.textContent = item;
    const paint = () => { label.style.color = stateSet.has(item) ? colorMap[item] : "#6b777e"; };
    input.addEventListener("change", () => {
      if (input.checked) stateSet.add(item);
      else stateSet.delete(item);
      paint();
      onChange();
    });
    label.append(input, dot, text);
    host.appendChild(label);
    paint();
  });
}

function makeTable(hostId, headers, rows) {
  const host = $(hostId);
  host.replaceChildren();
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tr = document.createElement("tr");
  headers.forEach((h) => {
    const th = document.createElement("th");
    th.textContent = h;
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  rows.forEach((cells) => {
    const row = document.createElement("tr");
    cells.forEach((cell) => {
      const td = document.createElement("td");
      td.textContent = cell;
      row.appendChild(td);
    });
    tbody.appendChild(row);
  });
  table.appendChild(tbody);
  host.appendChild(table);
}

function pText(p) {
  return p < 0.0001 ? "<0.0001" : fmt(p, 4);
}

function initSummary() {
  $("headline").textContent = results.findings.headline;
  const list = $("finding-list");
  list.replaceChildren();
  results.findings.bullets.slice(0, 3).forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    list.appendChild(li);
  });
  const maize = results.load_summary.cropSummary.find((r) => r.crop === "maize");
  const bio = results.load_summary.biochar.find((r) => r.scope === "overall_33_months");
  const early = results.methane_pulses.early.find((r) => r.crop === "maize" && r.treatment === "SLA+");
  const model = results.drivers.models.find((r) => r.scope === "overall");
  $("kpi-maize").textContent = `${(maize.mean * 100).toFixed(1)}%`;
  $("kpi-maize-note").textContent = `牧草第二：${(results.load_summary.cropSummary.find((r) => r.crop === "grass").mean * 100).toFixed(1)}%`;
  $("kpi-biochar").textContent = `${bio.percent_change >= 0 ? "+" : ""}${bio.percent_change.toFixed(1)}%`;
  $("kpi-biochar-note").textContent = `Holm p=${pText(bio.p_holm)} · 无减排证据`;
  $("kpi-ch4").textContent = early.max_flux.toFixed(3);
  $("kpi-ch4-note").textContent = `SLA 同期最大 ${results.methane_pulses.early.find((r) => r.crop === "maize" && r.treatment === "SLA").max_flux.toFixed(3)}`;
  $("kpi-r2").textContent = model.r2.toFixed(3);
  $("kpi-r2-note").textContent = `n=${model.n} · 调整 R²=${model.adjusted_r2.toFixed(3)}`;
  $("rotation-note").textContent = `玉米份额均值 ${(maize.mean * 100).toFixed(1)}%（95% CI ${(maize.ci95_low * 100).toFixed(1)}–${(maize.ci95_high * 100).toFixed(1)}%）。`;
  $("maize-share").textContent = `${(maize.mean * 100).toFixed(1)}%`;
  $("maize-share-note").textContent = `95% CI ${(maize.ci95_low * 100).toFixed(1)}–${(maize.ci95_high * 100).toFixed(1)}%；n=24 个地块`;
  $("friedman-q").textContent = `Q=${results.load_summary.friedman.statistic.toFixed(1)}`;
  $("friedman-note").textContent = `Friedman p=${pText(results.load_summary.friedman.p)}；Kendall’s W=${results.load_summary.friedman.kendall_w.toFixed(2)}`;
  $("model-r2").textContent = model.r2.toFixed(3);
  $("model-r2-note").textContent = `n=${model.n}；调整 R²=${model.adjusted_r2.toFixed(3)}；忽略时间自相关`;
}

function initControls() {
  makeCheckChips("ts-treatment", TREATMENTS, state.tsTreatments, plots.comparisons.treatmentColors, renderTimeseries, "显示处理");
  makeCheckChips("load-crop", CROPS, state.loadCrops, plots.comparisons.cropColors, renderLoads, "显示作物");
  $("ts-crop").addEventListener("change", (e) => {
    state.tsCrop = e.target.value;
    renderTimeseries();
  });
  $("ts-ci").addEventListener("change", (e) => {
    state.tsSem = e.target.checked;
    renderTimeseries();
  });
  $("ch4-crop").addEventListener("change", (e) => {
    state.ch4Crop = e.target.value;
    renderMethane();
  });
  $("driver-variable").addEventListener("change", (e) => {
    state.driverVariable = e.target.value;
    renderDrivers();
  });
  $("driver-scale").addEventListener("change", (e) => {
    state.driverScale = e.target.value;
    renderDrivers();
  });
}

function renderTimeseries() {
  const host = $("timeseries-chart");
  host.replaceChildren();
  const crop = state.tsCrop;
  const bounds = results.crop_bounds[crop];
  const selected = TREATMENTS.filter((t) => state.tsTreatments.has(t));
  const rows = observations.filter(
    (r) => r.crop === crop && r.n2o !== null && state.tsTreatments.has(r.treatment),
  );
  const dateMap = new Map();
  rows.forEach((r) => {
    if (!dateMap.has(r.date)) dateMap.set(r.date, { date: r.date, day: r.days, byTreatment: {} });
    const d = dateMap.get(r.date);
    if (!d.byTreatment[r.treatment]) d.byTreatment[r.treatment] = [];
    d.byTreatment[r.treatment].push(r.n2o);
  });
  const dates = [...dateMap.values()].sort((a, b) => a.day - b.day);
  const values = dates.flatMap((d) => selected.flatMap((t) => {
    const a = d.byTreatment[t];
    if (!a?.length) return [];
    const m = mean(a);
    const se = sd(a) / Math.sqrt(a.length);
    d.byTreatment[t] = { mean: m, se: se, n: a.length };
    return state.tsSem ? [m - se, m + se] : [m];
  }));
  if (!values.length) {
    host.textContent = "请选择至少一个处理。";
    return;
  }
  const width = 840, height = 520, margins = { top: 30, right: 28, bottom: 70, left: 76 };
  const xDomain = [bounds.first_day, bounds.last_day];
  const yDomain = niceDomain(values, 0.08, true);
  const svg = createSvg(width, height, `${plots.comparisons.cropLabels[crop]} N₂O 时间序列`);
  const sc = scales(xDomain, yDomain, width, height, margins);
  drawAxes(svg, sc, xDomain, yDomain, `距试验开始天数（${bounds.first_date} — ${bounds.last_date}）`, "N₂O 通量值（公开表数值）");
  svg.appendChild(svgEl("text", { x: sc.x0 + 8, y: sc.y1 + 6, class: "plot-note" },
    `${plots.comparisons.cropLabels[crop]} · ${selected.length} 个处理 · 悬停或聚焦数据点`));

  selected.forEach((treatment) => {
    const color = plots.comparisons.treatmentColors[treatment];
    const pts = dates.map((d) => ({ day: d.day, ...d.byTreatment[treatment], date: d.date })).filter((p) => p.mean !== undefined);
    if (!pts.length) return;
    svg.appendChild(svgEl("polyline", {
      points: pts.map((p) => `${sc.x(p.day)},${sc.y(p.mean)}`).join(" "),
      fill: "none", stroke: color, "stroke-width": 2.3, "stroke-linejoin": "round", "stroke-linecap": "round",
    }));
    pts.forEach((p) => {
      if (state.tsSem) {
        svg.appendChild(svgEl("line", {
          x1: sc.x(p.day), y1: sc.y(p.mean - p.se), x2: sc.x(p.day), y2: sc.y(p.mean + p.se),
          stroke: color, "stroke-width": 1.5, opacity: 0.65,
        }));
      }
      const dot = svgEl("circle", {
        cx: sc.x(p.day), cy: sc.y(p.mean), r: 4.5, fill: color, stroke: "#fffdf8", "stroke-width": 1.2,
      });
      bindTooltip(dot, `${treatment} · ${p.date} · ${plots.comparisons.cropLabels[crop]}`, [
        `均值 ${fmt(p.mean, 4)}，SEM ${fmt(p.se, 4)}，n=${p.n}`,
        `平均区间 ${fmt(p.mean - p.se, 4)}–${fmt(p.mean + p.se, 4)}`,
        `距试验开始 ${p.day} 天`,
      ]);
      svg.appendChild(dot);
    });
  });
  const legend = selected.map((t, i) => {
    const x = sc.x0 + (i % 3) * 160;
    const y = 16 + Math.floor(i / 3) * 20;
    return `<g transform="translate(${x},${y})"><circle cx="4" cy="0" r="4" fill="${plots.comparisons.treatmentColors[t]}"/><text x="13" y="4" class="plot-label-soft">${t}</text></g>`;
  }).join("");
  const frag = document.createElementNS(SVG_NS, "g");
  frag.innerHTML = legend;
  svg.appendChild(frag);
  host.appendChild(svg);
}

function renderLoads() {
  const host = $("load-chart");
  host.replaceChildren();
  const crops = CROPS.filter((c) => state.loadCrops.has(c));
  if (!crops.length) {
    host.textContent = "请选择至少一个作物阶段。";
    return;
  }
  const rows = plots.cropLoads;
  const allValues = rows.filter((r) => state.loadCrops.has(r.crop)).map((r) => r.n2o_load_index);
  const width = 960, height = 520, margins = { top: 36, right: 26, bottom: 74, left: 74 };
  const xDomain = [-0.5, crops.length - 0.5];
  const yMax = Math.ceil(Math.max(...allValues) / 20) * 20;
  const yDomain = [0, yMax * 1.04];
  const svg = createSvg(width, height, "各处理与作物阶段的 N₂O 相对负荷");
  const sc = scales(xDomain, yDomain, width, height, margins);
  drawAxes(svg, sc, xDomain, yDomain, "作物阶段", "N₂O 相对负荷指数（NON 33 个月 = 100）", {
    xTicks: [],
    yTicks: niceTicks(yDomain, 6).filter((t) => t >= 0 && t <= yMax),
  });
  const slotW = (sc.x1 - sc.x0) / crops.length;
  const barW = Math.min(25, (slotW - 42) / TREATMENTS.length);

  crops.forEach((crop, ci) => {
    const center = sc.x0 + (ci + 0.5) * slotW;
    svg.appendChild(svgEl("text", { x: center, y: sc.y0 + 27, "text-anchor": "middle", class: "plot-label" },
      plots.comparisons.cropLabels[crop]));
    TREATMENTS.forEach((t, ti) => {
      const vals = rows.filter((r) => r.crop === crop && r.treatment === t);
      const m = mean(vals.map((r) => r.n2o_load_index));
      const s = sd(vals.map((r) => r.n2o_load_index));
      const x = center - (TREATMENTS.length * barW) / 2 + ti * barW + barW / 2;
      const bar = svgEl("rect", {
        x: x - barW * 0.38, y: sc.y(m), width: barW * 0.76, height: sc.y0 - sc.y(m), rx: 3,
        fill: plots.comparisons.treatmentColors[t], opacity: 0.8,
      });
      bindTooltip(bar, `${plots.comparisons.cropLabels[crop]} · ${t}`, [
        `相对负荷均值 ${fmt(m, 2)}，SD ${fmt(s, 2)}，n=4`,
        `相对负荷指数：NON 的 33 个月平均总积分 = 100`,
      ]);
      svg.appendChild(bar);
      svg.appendChild(svgEl("line", {
        x1: x, y1: sc.y(Math.max(0, m - s)), x2: x, y2: sc.y(m + s),
        stroke: "#18324A", "stroke-width": 1.25,
      }));
      svg.appendChild(svgEl("line", { x1: x - 3, y1: sc.y(Math.max(0, m - s)), x2: x + 3, y2: sc.y(Math.max(0, m - s)), stroke: "#18324A" }));
      svg.appendChild(svgEl("line", { x1: x - 3, y1: sc.y(m + s), x2: x + 3, y2: sc.y(m + s), stroke: "#18324A" }));
      vals.forEach((r, j) => {
        const jitter = [-0.22, -0.07, 0.08, 0.23][j] * barW;
        const dot = svgEl("circle", {
          cx: x + jitter, cy: sc.y(r.n2o_load_index), r: 3.1, fill: "#fffdf8", stroke: plots.comparisons.treatmentColors[t], "stroke-width": 1.4,
        });
        bindTooltip(dot, `${plots.comparisons.cropLabels[crop]} · ${t} · 重复 ${r.replicate}`, [
          `相对负荷指数 ${fmt(r.n2o_load_index, 2)}`,
          `作物贡献份额 ${(r.crop_share * 100).toFixed(1)}%`,
        ]);
        svg.appendChild(dot);
      });
    });
  });

  const legend = TREATMENTS.map((t, i) => {
    const x = sc.x0 + (i % 6) * 125;
    const y = 18 + Math.floor(i / 6) * 20;
    return `<g transform="translate(${x},${y})"><rect width="10" height="10" rx="2" fill="${plots.comparisons.treatmentColors[t]}"/><text x="15" y="9" class="plot-label-soft">${t}</text></g>`;
  }).join("");
  const g = document.createElementNS(SVG_NS, "g");
  g.innerHTML = legend;
  svg.appendChild(g);
  host.appendChild(svg);
}

function renderBiochar() {
  const host = $("biochar-chart");
  host.replaceChildren();
  const rows = results.load_summary.biochar;
  const W = 560, H = 440, m = { top: 36, right: 26, bottom: 76, left: 70 };
  const val = rows.map((r) => r.percent_change);
  const ci = rows.flatMap((r) => [r.ci95_low / r.mean_sla_base * 100, r.ci95_high / r.mean_sla_base * 100]);
  const domain = niceDomain([...val, ...ci, 0], 0.1, true);
  const svg = createSvg(W, H, "生物炭对 N2O 的配对效应");
  const sc = scales([-0.5, rows.length - 0.5], domain, W, H, m);
  drawAxes(svg, sc, [-0.5, rows.length - 0.5], domain, "比较范围", "SLA+ 相对 SLA 的 N₂O 变化（%）", { xTicks: [], yTicks: niceTicks(domain, 6) });
  svg.appendChild(svgEl("line", { x1: sc.x0, y1: sc.y(0), x2: sc.x1, y2: sc.y(0), class: "plot-zero" }));
  const slot = (sc.x1 - sc.x0) / rows.length;
  rows.forEach((r, i) => {
    const cx = sc.x0 + (i + 0.5) * slot;
    const y = sc.y(r.percent_change);
    const color = r.percent_change <= 0 ? "#23877B" : "#C03A5A";
    const bar = svgEl("rect", {
      x: cx - 23, y: Math.min(y, sc.y(0)), width: 46, height: Math.max(2, Math.abs(y - sc.y(0))), rx: 5, fill: color, opacity: 0.84,
    });
    bindTooltip(bar, r.scope === "overall_33_months" ? "33 个月总量" : plots.comparisons.cropLabels[r.scope], [
      `配对变化 ${r.percent_change >= 0 ? "+" : ""}${fmt(r.percent_change, 1)}%`,
      `SLA=${fmt(r.mean_sla_base, 1)} → SLA+=${fmt(r.mean_sla_plus, 1)}`,
      `配对差 95% CI ${fmt(r.ci95_low, 1)}–${fmt(r.ci95_high, 1)} 指数点`,
      `Holm p=${pText(r.p_holm)}；Hedges’ g=${fmt(r.hedges_g, 2)}`,
    ]);
    svg.appendChild(bar);
    svg.appendChild(svgEl("line", {
      x1: cx, y1: sc.y(r.ci95_low / r.mean_sla_base * 100), x2: cx,
      y2: sc.y(r.ci95_high / r.mean_sla_base * 100), stroke: "#18324A", "stroke-width": 1.5,
    }));
    svg.appendChild(svgEl("line", {
      x1: cx - 5, y1: sc.y(r.ci95_low / r.mean_sla_base * 100),
      x2: cx + 5, y2: sc.y(r.ci95_low / r.mean_sla_base * 100), stroke: "#18324A",
    }));
    svg.appendChild(svgEl("line", {
      x1: cx - 5, y1: sc.y(r.ci95_high / r.mean_sla_base * 100),
      x2: cx + 5, y2: sc.y(r.ci95_high / r.mean_sla_base * 100), stroke: "#18324A",
    }));
    svg.appendChild(svgEl("text", {
      x: cx, y: y + (r.percent_change >= 0 ? -9 : 18), "text-anchor": "middle", class: "plot-value",
    }, `${r.percent_change >= 0 ? "+" : ""}${r.percent_change.toFixed(1)}%`));
    svg.appendChild(svgEl("text", {
      x: cx, y: sc.y0 + 26, "text-anchor": "middle", class: "plot-tick",
    }, r.scope === "overall_33_months" ? "总量" : plots.comparisons.cropLabels[r.scope]));
    svg.appendChild(svgEl("text", {
      x: cx, y: sc.y0 + 46, "text-anchor": "middle", class: "plot-note",
    }, `pₕ=${pText(r.p_holm)}`));
  });
  host.appendChild(svg);
}

function renderMethane() {
  const host = $("methane-chart");
  host.replaceChildren();
  const crop = state.ch4Crop;
  const bounds = results.crop_bounds[crop];
  const rows = observations.filter((r) => r.crop === crop && r.ch4 !== null);
  const W = 660, H = 440, m = { top: 38, right: 24, bottom: 72, left: 72 };
  const xMax = Math.max(...rows.map((r) => r.days - bounds.first_day), 1);
  const yMax = Math.max(...rows.map((r) => Math.sqrt(r.ch4)), 0.05) * 1.08;
  const svg = createSvg(W, H, `${plots.comparisons.cropLabels[crop]} CH4 脉冲`);
  const sc = scales([0, xMax], [0, yMax], W, H, m);
  drawAxes(svg, sc, [0, xMax], [0, yMax], `距${plots.comparisons.cropLabels[crop]}首次采样天数`,
    "CH₄ 通量（平方根坐标；刻度显示平方根值）");
  rows.sort((a, b) => (a.ch4 > 0) - (b.ch4 > 0));
  rows.forEach((r) => {
    const isPulse = r.ch4 > 0;
    const dot = svgEl("circle", {
      cx: sc.x(r.days - bounds.first_day), cy: sc.y(Math.sqrt(r.ch4)),
      r: isPulse ? clamp(2.7 + Math.sqrt(r.ch4) * 5, 3, 7) : 1.5,
      fill: isPulse ? plots.comparisons.treatmentColors[r.treatment] : "#AAB4B8",
      opacity: isPulse ? 0.88 : 0.22,
      stroke: isPulse ? "#fffdf8" : "none", "stroke-width": isPulse ? 0.8 : 0,
    });
    bindTooltip(dot, `${plots.comparisons.cropLabels[crop]} · ${r.date} · ${r.treatment}`, [
      `重复区组 ${r.replicate}；距首采样 ${r.days - bounds.first_day} 天`,
      `CH₄=${fmt(r.ch4, 6)}；√CH₄=${fmt(Math.sqrt(r.ch4), 4)}`,
      `同期 N₂O=${fmt(r.n2o, 5)}`,
    ]);
    svg.appendChild(dot);
  });
  const pulseCount = rows.filter((r) => r.ch4 > 0).length;
  svg.appendChild(svgEl("text", { x: sc.x0 + 8, y: sc.y1 + 5, class: "plot-note" },
    `${plots.comparisons.cropLabels[crop]} · 正向观测 ${pulseCount}/${rows.length} · 最大 ${Math.max(...rows.map((r) => r.ch4)).toFixed(4)}`));
  host.appendChild(svg);
}

function transformedY(value, scale) {
  return scale === "log" ? Math.log10(value + 0.01) : Math.sqrt(value);
}

function renderDrivers() {
  const host = $("driver-chart");
  host.replaceChildren();
  const key = state.driverVariable;
  const scale = state.driverScale;
  const rows = observations.filter((r) => r.n2o !== null && r[key] !== null);
  if (!rows.length) {
    host.textContent = "当前变量没有可用记录。";
    return;
  }
  const W = 840, H = 520, m = { top: 36, right: 26, bottom: 72, left: 78 };
  const xDomain = niceDomain(rows.map((r) => r[key]), 0.06, true);
  const yVals = rows.map((r) => transformedY(r.n2o, scale));
  const yDomain = niceDomain(yVals, 0.08);
  const svg = createSvg(W, H, `${key} 与 N2O 的环境关联`);
  const sc = scales(xDomain, yDomain, W, H, m);
  const driver = results.drivers.correlations.find((r) => r.gas === "n2o" && r.driver === key);
  const unit = driver ? driver.unit : "";
  drawAxes(svg, sc, xDomain, yDomain, `${driver?.driver_label || key}${unit ? `（${unit}）` : ""}`,
    scale === "log" ? "log₁₀(N₂O + 0.01)" : "√N₂O");
  svg.appendChild(svgEl("text", { x: sc.x0 + 8, y: sc.y1 + 5, class: "plot-note" },
    `未调整 Spearman ρ=${driver?.estimate?.toFixed(3) ?? "—"}；Holm p=${driver ? pText(driver.p_holm) : "—"}；n=${rows.length}`));
  rows.forEach((r) => {
    const dot = svgEl("circle", {
      cx: sc.x(r[key]), cy: sc.y(transformedY(r.n2o, scale)), r: 3.8,
      fill: plots.comparisons.cropColors[r.crop], opacity: 0.62, stroke: "#fffdf8", "stroke-width": 0.5,
    });
    bindTooltip(dot, `${plots.comparisons.cropLabels[r.crop]} · ${r.date} · ${r.treatment}`, [
      `${driver?.driver_label || key}=${fmt(r[key], 3)} ${unit}`,
      `N₂O=${fmt(r.n2o, 5)}；CH₄=${fmt(r.ch4, 5)}`,
      `WFPS=${fmt(r.wfps, 1)}%；土壤温度=${fmt(r.soil_temp, 1)}°C`,
    ]);
    svg.appendChild(dot);
  });
  const mx = mean(rows.map((r) => r[key]));
  const my = mean(yVals);
  let num = 0, den = 0;
  rows.forEach((r, i) => {
    num += (r[key] - mx) * (yVals[i] - my);
    den += (r[key] - mx) ** 2;
  });
  if (den > 0) {
    const slope = num / den;
    const intercept = my - slope * mx;
    svg.appendChild(svgEl("line", {
      x1: sc.x(xDomain[0]), y1: sc.y(intercept + slope * xDomain[0]),
      x2: sc.x(xDomain[1]), y2: sc.y(intercept + slope * xDomain[1]),
      stroke: "#18324A", "stroke-width": 2.2, "stroke-dasharray": "7 5", opacity: 0.75,
    }));
  }
  const legend = CROPS.map((c, i) => {
    const x = sc.x0 + i * 115;
    return `<g transform="translate(${x},18)"><circle cx="4" cy="0" r="4" fill="${plots.comparisons.cropColors[c]}"/><text x="13" y="4" class="plot-label-soft">${plots.comparisons.cropLabels[c]}</text></g>`;
  }).join("");
  const g = document.createElementNS(SVG_NS, "g");
  g.innerHTML = legend;
  svg.appendChild(g);
  host.appendChild(svg);
}

function renderTables() {
  const tLabel = plots.comparisons.treatmentLabels;
  const cLabel = plots.comparisons.cropLabels;
  makeTable("crop-share-table", ["作物", "份额", "95% CI"], results.load_summary.cropSummary.map((r) => [
    cLabel[r.crop], `${(r.mean * 100).toFixed(1)}%`,
    `${(r.ci95_low * 100).toFixed(1)}–${(r.ci95_high * 100).toFixed(1)}%`,
  ]));

  makeTable("overall-load-table", ["处理", "相对指数", "SD", "论文相对 CO₂-eq"], results.load_summary.overallTreatment.map((r) => [
    r.treatment, fmt(r.mean, 1), fmt(r.sd, 1), fmt(results.provenance.paper_benchmarks.relative_co2e_to_non[r.treatment], 1),
  ]));
  makeTable("benchmark-table", ["处理", "本分析 N₂O 指数", "论文 CO₂-eq 相对值", "论文年度 t CO₂-eq"], results.load_summary.overallTreatment.map((r) => [
    r.treatment, fmt(r.mean, 1),
    fmt(results.provenance.paper_benchmarks.relative_co2e_to_non[r.treatment], 1),
    fmt(r.paper_annual_co2e_t_ha, 2),
  ]));
  makeTable("treatment-test-table", ["范围", "Kruskal H", "df", "p", "Holm p", "η²H"], results.load_summary.treatmentTests.map((r) => [
    r.scope === "overall_33_months" ? "33 个月总量" : cLabel[r.scope],
    fmt(r.statistic, 2), r.df, pText(r.p), pText(r.p_holm), fmt(r.eta_squared_h, 3),
  ]));

  makeTable("biochar-table", ["范围", "变化", "CI（指数点）", "Hedges’ g", "Holm p"], results.load_summary.biochar.map((r) => [
    r.scope === "overall_33_months" ? "33 个月总量" : cLabel[r.scope],
    `${r.percent_change >= 0 ? "+" : ""}${fmt(r.percent_change, 1)}%`,
    `${fmt(r.ci95_low, 1)} ～ ${fmt(r.ci95_high, 1)}`,
    fmt(r.hedges_g, 2), pText(r.p_holm),
  ]));
  makeTable("pulse-table", ["日期", "作物", "处理", "重复", "CH₄"], results.methane_pulses.top_pulses.slice(0, 8).map((r) => [
    r.date, cLabel[r.crop], r.treatment, r.replicate, fmt(r.ch4, 4),
  ]));
  const maize = results.methane_pulses.maize_test;
  $("methane-callout").textContent = `玉米前 30 天处理均值 Kruskal–Wallis H=${maize.statistic.toFixed(2)}，p=${pText(maize.p)}，η²H=${maize.eta_squared_h.toFixed(2)}。`;

  const overallModel = results.drivers.models.find((r) => r.scope === "overall");
  const terms = {
    wfps: "WFPS", soil_temp: "土壤温度", nitrate: "NO₃⁻", ammonium: "NH₄⁺", "(Intercept)": "截距",
  };
  makeTable("model-table", ["变量", "exp(β)", "95% CI", "p"], overallModel.coefficients.filter((c) => c.term !== "(Intercept)").map((c) => [
    terms[c.term] || c.term, fmt(c.multiplicative, 3),
    `${fmt(c.multiplicative_ci95_low, 3)}–${fmt(c.multiplicative_ci95_high, 3)}`, pText(c.p),
  ]));
  makeTable("correlation-table", ["气体", "变量", "n", "Spearman ρ", "p", "Holm p"], results.drivers.correlations.map((r) => [
    r.gas_label, r.driver_label, r.n, fmt(r.estimate, 3), pText(r.p), pText(r.p_holm),
  ]));
  const modelRows = [];
  results.drivers.models.forEach((m) => m.coefficients.filter((c) => c.term !== "(Intercept)").forEach((c) => {
    modelRows.push([
      m.scope === "overall" ? "总体" : cLabel[m.scope], terms[c.term] || c.term,
      fmt(c.multiplicative, 3), `${fmt(c.multiplicative_ci95_low, 3)}–${fmt(c.multiplicative_ci95_high, 3)}`,
      pText(c.p), fmt(m.r2, 3), m.n,
    ]);
  }));
  makeTable("all-models-table", ["范围", "变量", "exp(β)", "95% CI", "p", "R²", "n"], modelRows);
}

function initWorkflow() {
  const qc = results.qc;
  const cards = [
    [String(qc.table_rows["data_ghg.csv"]), "通量观测行"],
    [String(qc.duplicate_keys), "重复主键"],
    [String(qc.sentinel_values_cleaned), "水分哨兵清洗"],
    [String(qc.wfps_over_100_cleaned), "WFPS 越界清洗"],
    [String(results.integration.plot_crop_series), "地块×作物序列"],
    [String(qc.joined_observations.complete_core_drivers), "四驱动变量完整行"],
  ];
  const grid = $("qc-grid");
  grid.replaceChildren();
  cards.forEach(([value, label]) => {
    const div = document.createElement("div");
    div.className = "qc-card";
    const strong = document.createElement("strong");
    strong.textContent = value;
    const span = document.createElement("span");
    span.textContent = label;
    div.append(strong, span);
    grid.appendChild(div);
  });
  const date = new Date(workflowRun.finished_at || workflowRun.started_at);
  $("run-time").textContent = date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  $("run-workflow").textContent = workflowRun.workflow;
  $("run-runtime").textContent = `Node ${workflowRun.node_version} · ${workflowRun.platform}`;
  $("run-skill-hash").textContent = workflowRun.skill.sha256.slice(0, 16) + "…";
  $("run-skill-hash").title = workflowRun.skill.sha256;
  $("run-output-count").textContent = `${workflowRun.outputs.length} 个哈希产物`;
  const audit = results.provenance.unit_audit;
  $("unit-audit-text").textContent =
    `README 声明的单位是 ${audit.readme_declared_flux_unit}，但公开表 N₂O 最大值为 ${audit.raw_n2o_max.toFixed(3)}，` +
    `而论文图 2 报告峰值可达约 ${audit.paper_reported_peak_up_to_microg_n_m2_h} µg。` +
    `由于原始发布包没有给出能把两者统一的换算说明，本报告不擅自缩放绝对量；主结论使用作物份额、以 NON 为 100 的相对负荷指数和配对变化。论文的 0.03–3.9 kg N₂O-N ha⁻¹ crop⁻¹ 只作外部基准。`;

  const align = $("alignment-list");
  align.replaceChildren();
  results.paper_alignment.forEach((item) => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = item.status;
    if (item.status !== "一致") b.style.color = "#8a5b16";
    const span = document.createElement("span");
    span.textContent = item.text;
    li.append(b, span);
    align.appendChild(li);
  });
  const lim = $("limitations-list");
  lim.replaceChildren();
  results.limitations.forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    lim.appendChild(li);
  });
}

async function loadJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function init() {
  tooltip = $("tooltip");
  try {
    [results, plots, observations, workflowRun] = await Promise.all([
      loadJson("data/results.json"),
      loadJson("data/plots.json"),
      loadJson("data/observations.json"),
      loadJson("data/workflow_run.json"),
    ]);
  } catch (error) {
    $("headline").textContent = "数据载入失败，请通过本地预览或 GitHub Pages 打开本页。";
    $("finding-list").textContent = error.message;
    console.error(error);
    return;
  }
  initSummary();
  initControls();
  renderTables();
  initWorkflow();
  renderTimeseries();
  renderLoads();
  renderBiochar();
  renderMethane();
  renderDrivers();
  window.addEventListener("scroll", hideTooltip, { passive: true });
  window.addEventListener("resize", hideTooltip);
}

document.addEventListener("DOMContentLoaded", init);
