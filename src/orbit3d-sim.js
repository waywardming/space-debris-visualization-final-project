/* 第 5 章 · 三维推演壳层（05-未来模拟.html 的 #sim-3d）
   壳层 = SIM_FUTURE 的 layer-L1…L6；透明度 = 该层计数 ÷ 2026 基准（线性）。
   点云 = 2026 观测快照的全部编目碎片，与壳层同屏但视觉可分（点 vs 半透明面）。
   只读 window.SIM_FUTURE 与页面上已有的年份 / 情景控件，不改 src/sim.js。 */
import { EQUATOR_KM, earthAngle, initialize, stateAt, sunDirection } from "./orbit3d-model.js";
import { createOrbitScene, tint } from "./orbit3d-scene.js";

const byId = (id) => document.getElementById(id);
const formatCount = new Intl.NumberFormat("zh-CN");
const count = (value) => formatCount.format(Math.round(value));
const DATA = window.SIM_FUTURE;
const panel = byId("sim-3d");

// 与 src/sim.js 的分层表保持一致（同一组颜色与高度带），不新增色板。
const LAYERS = [
  { key: "layer-L1", code: "L1", range: "100–400 km", inner: 100, outer: 400, color: "#8fe8e0" },
  { key: "layer-L2", code: "L2", range: "400–600 km", inner: 400, outer: 600, color: "#7fc4ff" },
  { key: "layer-L3", code: "L3", range: "600–900 km", inner: 600, outer: 900, color: "#b5a5ff" },
  { key: "layer-L4", code: "L4", range: "900–2,000 km", inner: 900, outer: 2000, color: "#f7c473" },
  { key: "layer-L5", code: "L5", range: "2,000–21,000 km", inner: 2000, outer: 21000, color: "#f98f9a" },
  { key: "layer-L6", code: "L6", range: "21,000–40,000 km", inner: 21000, outer: 40000, color: "#c4e88a" },
].filter((layer) => DATA?.series?.[layer.key]);
const YEARS = DATA?.years || [];
const SCENARIOS = DATA?.scenarios || [];
const ANCHOR = (() => {
  const match = /^(\d{4})/.exec(String(DATA?.baseSnapshot || ""));
  const year = match ? Number(match[1]) : 2026;
  return YEARS.includes(year) ? year : (YEARS.includes(2026) ? 2026 : YEARS[YEARS.length - 1]);
})();
const ANCHOR_INDEX = YEARS.indexOf(ANCHOR);
const BASE_OPACITY = 0.5;
const BAR_MAX = 2.8;
const NEUTRAL = "#b8c7d7";

const range = byId("sim-year-range");
const yearOutput = byId("sim-year-output");
const scenarioGroup = byId("sim-scenario-group");
const status = { stage: null, canvas: null, legend: null, readout: null, tip: null, hint: null, note: null };
const view = { cut: true, cloud: true, shells: true, tint: false, leo: false };
let scene = null;
let samples = [];
let hoverKey = null;
let pending = 0;

function readState() {
  const year = Number(range?.value);
  const pressed = scenarioGroup?.querySelector("button[aria-pressed=true]");
  const scenario = pressed?.dataset.scenario || SCENARIOS[0]?.key || "trend";
  return {
    year: YEARS.includes(year) ? year : ANCHOR,
    scenario: DATA?.series?.["layer-L1"]?.[scenario] ? scenario : "trend",
  };
}

function formatDelta(ratio) {
  const percent = (ratio - 1) * 100;
  if (Math.abs(percent) < 0.05) return "持平";
  return `${percent > 0 ? "+" : "−"}${Math.abs(percent) >= 9.95 ? Math.abs(percent).toFixed(0) : Math.abs(percent).toFixed(1)}%`;
}

function buildStage() {
  panel.querySelector(".sim-3d-placeholder")?.remove();
  const stage = document.createElement("div");
  stage.className = "sim-3d-stage";
  stage.innerHTML = '<canvas class="sim-3d-canvas" role="img"'
    + ' aria-label="六层碎片壳层的三维推演视图：半透明壳的透明度等于该层碎片数除以 2026 基准"></canvas>'
    + '<div class="sim-3d-top"><span class="sim-badge">推演 · 非观测</span>'
    + '<p class="sim-3d-readout" id="sim-3d-readout">—</p></div>'
    + '<div class="sim-3d-tools" role="group" aria-label="三维视图开关">'
    + '<button type="button" data-act="cut" aria-pressed="true">剖切 90°</button>'
    + '<button type="button" data-act="cloud" aria-pressed="true">观测点云</button>'
    + '<button type="button" data-act="shells" aria-pressed="true">推演壳层</button>'
    + '<button type="button" data-act="tint" aria-pressed="false">点云按层着色</button>'
    + '<button type="button" data-act="leo" aria-pressed="false">LEO 近景</button>'
    + '<button type="button" data-act="reset">重置视角</button></div>'
    + '<ul class="sim-3d-legend" id="sim-3d-legend" aria-label="六层壳层读数"></ul>'
    + '<p class="sim-3d-hint" id="sim-3d-hint"></p>'
    + '<div class="sim-3d-tip" id="sim-3d-tip" hidden></div>'
    + '<p class="sim-3d-status" id="sim-3d-status">正在载入 2026 观测点云…</p>';
  panel.append(stage);
  status.stage = stage;
  status.canvas = stage.querySelector("canvas");
  status.legend = byId("sim-3d-legend");
  status.readout = byId("sim-3d-readout");
  status.tip = byId("sim-3d-tip");
  status.hint = byId("sim-3d-hint");
  status.note = byId("sim-3d-status");
  for (const layer of LAYERS) {
    const item = document.createElement("li");
    item.style.setProperty("--c", layer.color);
    item.dataset.key = layer.key;
    item.innerHTML = `<i aria-hidden="true"></i><span>${layer.code}</span><small>${layer.range}</small>`
      + '<b class="mono" data-role="value"></b><em class="mono" data-role="ratio"></em>'
      + '<span class="sim-3d-bar" aria-hidden="true"><span data-role="fill"></span><span class="sim-3d-bar-base"></span></span>';
    item.addEventListener("pointerenter", () => setHover(layer.key));
    item.addEventListener("pointerleave", () => setHover(null));
    status.legend.append(item);
    layer.item = item;
    layer.baseline = DATA.series[layer.key].trend?.[ANCHOR_INDEX] ?? 0;
  }
  const note = document.createElement("li");
  note.className = "sim-3d-legend-note";
  status.legendNote = note;
  status.legend.append(note);
}

function layerOf(perigee) {
  return LAYERS.find((layer) => perigee >= layer.inner && perigee < layer.outer) || null;
}

function apply() {
  pending = 0;
  const { year, scenario } = readState();
  const index = YEARS.indexOf(year);
  const scenarioLabel = SCENARIOS.find((item) => item.key === scenario)?.label || scenario;
  const observed = index <= ANCHOR_INDEX;
  for (const layer of LAYERS) {
    const value = DATA.series[layer.key][scenario]?.[index] ?? 0;
    layer.value = value;
    layer.ratio = layer.baseline > 0 ? value / layer.baseline : 0;
    layer.item.querySelector('[data-role="value"]').textContent = count(value);
    layer.item.querySelector('[data-role="ratio"]').textContent = `×${layer.ratio.toFixed(2)}`;
    layer.item.querySelector('[data-role="fill"]').style.width = `${Math.min(100, layer.ratio / BAR_MAX * 100).toFixed(1)}%`;
    layer.item.classList.toggle("is-up", layer.ratio > 1.005);
    layer.item.classList.toggle("is-down", layer.ratio < 0.995);
    layer.item.classList.toggle("is-hover", hoverKey === layer.key);
    layer.item.classList.toggle("is-dim", view.leo && layer.inner >= 2000);
  }
  const leo = DATA.series["leo-debris"];
  const leoValue = leo?.[scenario]?.[index];
  const leoBase = leo?.trend?.[ANCHOR_INDEX];
  status.readout.innerHTML = `<strong class="mono">${year}</strong>`
    + `<span>${year === ANCHOR ? "观测锚点" : observed ? "观测段回放" : "推演"} · ${scenarioLabel}</span>`
    + (leoValue != null && leoBase
      ? `<span>LEO 碎片 <b class="mono">${count(leoValue)}</b> · ${ANCHOR} 基准 ${count(leoBase)} · ${formatDelta(leoValue / leoBase)}</span>`
      : "");
  status.legendNote.textContent = `透明度 = 该层碎片数 ÷ ${ANCHOR} 基准（线性）· 条形竖线 = 基准`
    + (view.leo ? " · LEO 近景下 L5 / L6 已压暗" : "");
  if (!scene) return;
  const opacity = {};
  for (const layer of LAYERS) {
    let value = BASE_OPACITY * layer.ratio;
    if (hoverKey) value = hoverKey === layer.key ? value * 1.7 + 0.08 : value * 0.5;
    // LEO 近景里镜头在 L5 / L6 壳内部，两层的剖面会糊满背景；把它们压暗，让 L1–L4 读得清。
    if (view.leo && layer.inner >= 2000) value *= 0.28;
    opacity[layer.key] = view.shells ? Math.min(0.92, Math.max(0.05, value)) : 0;
  }
  scene.updateShells(opacity);
}

function schedule() {
  if (pending) return;
  pending = requestAnimationFrame(apply);
}

function setHover(key) {
  if (hoverKey === key) return;
  hoverKey = key;
  schedule();
}

function hideTip() {
  status.tip.hidden = true;
  status.canvas.style.cursor = "";
}

function showTip(layer, radius, x, y) {
  status.tip.textContent = `${layer.code} · ${layer.range} · ${count(layer.value)} 枚 · ×${layer.ratio.toFixed(2)} · 剖面半径 ${count((radius - 1) * EQUATOR_KM)} km`;
  status.tip.hidden = false;
  const { width, height } = scene.size();
  const flipX = x + 14 + 330 > width, flipY = y + 14 + 30 > height;
  status.tip.style.transform = `translate(${(flipX ? x - 14 : x + 14).toFixed(1)}px, ${(flipY ? y - 32 : y + 14).toFixed(1)}px) translate(${flipX ? "-100%" : "0"}, 0)`;
  status.canvas.style.cursor = "crosshair";
}

function writeCloud() {
  if (!scene) return;
  scene.writePoints(view.cloud ? samples : [], null, false);
}

function tintCloud() {
  for (const { object } of samples) {
    object.group = view.tint && object.layer ? object.layer.group : object.neutral;
  }
  writeCloud();
}

// LEO 近景：把镜头推到 2,000 km 以内，L1–L4 四层占满画面；再点一次回到六层全览。
function zoomTo(leo) {
  if (!scene) return;
  const current = scene.view();
  const halfHeight = leo ? 1.6 : scene.halfShort();
  scene.flyTo({
    target: [0, 0, 0], direction: current.direction, distance: scene.cameraRange(),
    zoom: scene.zoomForHalfHeight(halfHeight), halfHeight,
  }, 620);
}

function homeView() {
  const time = Date.parse(window.ORBIT3D.baseTime);
  const angle = earthAngle(time) + 0.9;
  scene.fit(40000, 40000);
  scene.setZoomRange(0.35, scene.halfShort() / 0.24);
  scene.lookFrom({ x: Math.cos(angle), y: Math.sin(angle), z: 0.42 });
  scene.orientEarth(earthAngle(time), sunDirection(time));
  return Math.atan2(-Math.sin(angle), Math.cos(angle));
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.addEventListener("load", () => resolve());
    script.addEventListener("error", () => reject(new Error(`无法载入 ${src}`)));
    document.head.append(script);
  });
}

async function buildScene() {
  if (!window.ORBIT3D) await loadScript("data/ORBIT3D.js");
  if (!window.ORBIT_LAYERS) await loadScript("data/ORBIT_LAYERS.js");
  if (!window.ORBIT_EARTH) await loadScript("data/ORBIT_EARTH.js");
  const payload = window.ORBIT3D;
  const rows = new Map();
  for (const group of payload.groups) for (const row of group.rows) rows.set(row[0], row);
  for (const group of window.ORBIT_LAYERS.groups) {
    if (group.kind !== "DEB") continue;
    for (const row of group.rows) if (!rows.has(row[0])) rows.set(row[0], row);
  }
  const neutral = { label: "2026 观测碎片", color: NEUTRAL, tint: tint(NEUTRAL) };
  for (const layer of LAYERS) layer.group = { label: layer.code, color: layer.color, tint: tint(layer.color) };
  const time = Date.parse(payload.baseTime);
  samples = [];
  for (const row of rows.values()) {
    const object = initialize(row, payload.fields, neutral);
    const state = stateAt(object, time);
    if (!state) continue;
    object.neutral = neutral;
    object.layer = layerOf(row[13]);
    samples.push({ object, state });
  }
  scene = createOrbitScene(status.canvas, window.ORBIT_EARTH, samples.length + 1, () => {});
  const azimuth = homeView();
  scene.writeShells(LAYERS.map((layer) => ({
    key: layer.key, inner: 1 + layer.inner / EQUATOR_KM, outer: 1 + layer.outer / EQUATOR_KM, color: layer.color,
  })), { start: azimuth - Math.PI / 4, cut: view.cut });
  tintCloud();
  apply();
  status.note.hidden = true;
  status.hint.textContent = `点 = ${ANCHOR} 观测碎片 ${count(samples.length)} 枚（${payload.snapshot} 快照）· 壳 = 所选年份 × 情景的推演层 · 拖动旋转 · 滚动缩放 · 悬停剖面读层 · 「LEO 近景」看 L1–L4`;
  status.canvas.addEventListener("pointermove", (event) => {
    const bounds = status.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    const hit = scene.pickShell(x, y);
    const layer = hit && LAYERS.find((item) => item.key === hit.key);
    if (!layer) {
      hideTip();
      setHover(null);
      return;
    }
    setHover(layer.key);
    showTip(layer, hit.radius, x, y);
  });
  status.canvas.addEventListener("pointerleave", () => {
    hideTip();
    setHover(null);
  });
}

function initControls() {
  status.stage.querySelector(".sim-3d-tools").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    const action = button?.dataset.act;
    if (!action) return;
    if (action === "reset") {
      view.leo = false;
      status.stage.querySelector('[data-act="leo"]').setAttribute("aria-pressed", "false");
      if (scene) {
        homeView();
        zoomTo(false);
        apply();
      }
      return;
    }
    view[action] = !view[action];
    button.setAttribute("aria-pressed", String(view[action]));
    if (!scene) return;
    if (action === "cut") {
      scene.setShellCut(view.cut);
      if (!view.cut) hideTip();
    }
    if (action === "cloud") writeCloud();
    if (action === "tint") tintCloud();
    if (action === "shells") apply();
    if (action === "leo") {
      zoomTo(view.leo);
      apply();
    }
  });
  range?.addEventListener("input", schedule);
  if ("MutationObserver" in window) {
    const observer = new MutationObserver(schedule);
    if (yearOutput) observer.observe(yearOutput, { childList: true, characterData: true, subtree: true });
    if (scenarioGroup) observer.observe(scenarioGroup, { attributes: true, attributeFilter: ["aria-pressed"], subtree: true });
  }
}

async function start() {
  buildStage();
  initControls();
  apply();
  try {
    await buildScene();
  } catch (error) {
    console.error(error);
    status.note.hidden = false;
    status.note.textContent = "三维视图不可用（需要 WebGL 2）。右侧图例仍随年份与情景更新。";
    status.canvas.hidden = true;
  }
}

if (panel && LAYERS.length && YEARS.length) {
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start();
    }, { rootMargin: "700px 0px" });
    observer.observe(panel);
  } else {
    start();
  }
}
