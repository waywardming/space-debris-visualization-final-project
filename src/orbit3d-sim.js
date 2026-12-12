/* 第 5 章 · 三维推演点云（05-未来模拟.html 的 #sim-3d）
   点云 = 每一层按 SIM_FUTURE 的该年该情景计数取点；超出 2026 快照存量的部分沿迹合成。
   环 = 层界（L3–L6 全览显示，L1–L2 由「LEO 近景」补出）。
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
const BAR_MAX = 2.8;
const NEUTRAL = "#b8c7d7";
const RING_SAMPLES = 144;

const range = byId("sim-year-range");
const yearOutput = byId("sim-year-output");
const scenarioGroup = byId("sim-scenario-group");
const status = { stage: null, canvas: null, legend: null, readout: null, tip: null, hint: null, note: null };
const view = { cloud: true, bounds: true, tint: false, leo: false };
let scene = null;
let samples = [];
let hoverKey = null;
let pending = 0;

// Fixed-seed PRNG: the same 2026 sample is displaced by the same amount on every visit.
function mulberry32(seed) {
  let state = seed;
  function random() {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  random.reset = () => { state = seed; };
  return random;
}

function layerTarget(layer, yearIndex, scenario) {
  return Math.max(0, Math.round(DATA.series[layer.key]?.[scenario]?.[yearIndex] ?? 0));
}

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
    + ' aria-label="六层碎片推演的三维视图：每层的点数等于该年该情景的推演计数；四条虚线环标出 900、2,000、21,000、40,000 km 的层界，LEO 近景时补出 400、600 km 两条。"></canvas>'
    + '<div class="sim-3d-top"><span class="sim-badge">推演 · 非观测</span>'
    + '<p class="sim-3d-readout" id="sim-3d-readout">—</p></div>'
    + '<div class="sim-3d-tools" role="group" aria-label="三维视图开关">'
    + '<button type="button" data-act="cloud" aria-pressed="true">观测点云</button>'
    + '<button type="button" data-act="bounds" aria-pressed="true">界限环</button>'
    + '<button type="button" data-act="tint" aria-pressed="false">点云按层着色</button>'
    + '<button type="button" data-act="leo" aria-pressed="false">LEO 近景</button>'
    + '<button type="button" data-act="reset">重置视角</button></div>'
    + '<ul class="sim-3d-legend" id="sim-3d-legend" aria-label="六层界限环读数"></ul>'
    + '<p class="sim-3d-hint" id="sim-3d-hint"></p>'
    + '<div class="sim-3d-tip" id="sim-3d-tip" hidden></div>'
    + `<p class="sim-3d-status" id="sim-3d-status">正在载入 ${ANCHOR} 观测快照…</p>`;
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
  status.legendNote.textContent = `点 = 该层该年计数 ÷ ${ANCHOR} 基准 · 条形竖线 = 基准 · 环 = 层界（全览 4 条，近景 6 条）`;
  if (!scene) return;
  scene.setBoundsVisible(view.bounds);
  scene.setBoundsDetail(view.leo);
  writeCloud();
}

function schedule() {
  if (pending) return;
  pending = requestAnimationFrame(apply);
}

function setHover(key) {
  if (hoverKey === key) return;
  hoverKey = key;
  scene?.setBoundsFocus(key);
  schedule();
}

function hideTip() {
  status.tip.hidden = true;
  status.canvas.style.cursor = "";
}

function showTip(layer, x, y) {
  status.tip.textContent = `${layer.code} · ${layer.range} · ${count(layer.value)} 枚 · ×${layer.ratio.toFixed(2)}`;
  status.tip.hidden = false;
  const { width, height } = scene.size();
  const flipX = x + 14 + 330 > width, flipY = y + 14 + 30 > height;
  status.tip.style.transform = `translate(${(flipX ? x - 14 : x + 14).toFixed(1)}px, ${(flipY ? y - 32 : y + 14).toFixed(1)}px) translate(${flipX ? "-100%" : "0"}, 0)`;
  status.canvas.style.cursor = "crosshair";
}

function composeCloud(yearIndex, scenario) {
  const list = [];
  for (const layer of LAYERS) {
    const avail = layer.avail || 0;
    if (!avail) continue;
    const target = layerTarget(layer, yearIndex, scenario);
    if (target <= avail) {
      for (let i = 0; i < target; i++) list.push(layer.points[layer.order[i]]);
      continue;
    }
    for (let i = 0; i < avail; i++) list.push(layer.points[layer.order[i]]);
    layer.random.reset();
    for (let j = 0; j < target - avail; j++) {
      const source = layer.points[layer.order[j % avail]];
      const { velocity, speed } = source.state;
      const distance = (8 + 82 * layer.random()) / EQUATOR_KM;
      const scale = speed > 0 ? distance / speed : 0;
      list.push({
        object: source.object,
        state: source.state,
        offset: [velocity.x * scale, velocity.z * scale, -velocity.y * scale],
      });
    }
  }
  return list;
}

function countSynthetic(yearIndex, scenario) {
  let total = 0;
  for (const layer of LAYERS) total += Math.max(0, layerTarget(layer, yearIndex, scenario) - (layer.avail || 0));
  return total;
}

function writeCloud() {
  if (!scene) return;
  const { year, scenario } = readState();
  const index = YEARS.indexOf(year);
  const list = composeCloud(index, scenario);
  const drawn = view.cloud ? list : [];
  scene.writePoints(drawn, null, false);
  status.canvas.dataset.points = String(drawn.length);
  const synthetic = countSynthetic(index, scenario);
  status.hint.textContent = `点 = 该层该年计数（位置取自 ${ANCHOR} 快照）· 环 = 层界 · 拖动旋转 · 滚动缩放 · 悬停环读层 · 「LEO 近景」补出 400 / 600 km`
    + (synthetic ? ` · 其中 ${count(synthetic)} 枚为同层点沿迹位移 ≤ 90 km 合成（非观测）` : "");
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
}

// Capacity covers the densest scenario-year combination across all six layers.
function cloudCapacity() {
  const scenarios = SCENARIOS.length ? SCENARIOS.map((item) => item.key) : Object.keys(DATA.series[LAYERS[0].key] || {});
  let max = 0;
  for (const scenario of scenarios) {
    for (let index = 0; index < YEARS.length; index++) {
      let total = 0;
      for (const layer of LAYERS) total += layerTarget(layer, index, scenario);
      max = Math.max(max, total);
    }
  }
  return max + 1;
}

// The visible ring nearest to the cursor, within 16 px.
function pickRing(x, y) {
  if (!scene || !view.bounds) return null;
  let best = null;
  for (const layer of LAYERS) {
    if (layer.detail === "leo" && !view.leo) continue;
    const radius = 1 + layer.outer / EQUATOR_KM;
    for (let i = 0; i < RING_SAMPLES; i++) {
      const angle = Math.PI * 2 * i / RING_SAMPLES;
      const point = scene.projectScene([radius * Math.cos(angle), 0, radius * Math.sin(angle)]);
      const distance = Math.hypot(point.x - x, point.y - y);
      if (!best || distance < best.distance) best = { key: layer.key, distance };
    }
  }
  return best && best.distance <= 16 ? best.key : null;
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
  LAYERS.forEach((layer, index) => {
    layer.points = [];
    layer.avail = 0;
    layer.detail = layer.outer >= 900 ? "overview" : "leo";
    layer.random = mulberry32(2026 + index * 7919);
    layer.order = [];
  });
  for (const sample of samples) sample.object.layer?.points.push(sample);
  for (const layer of LAYERS) {
    layer.avail = layer.points.length;
    layer.order = layer.points.map((_, index) => index);
    for (let i = layer.order.length - 1; i > 0; i--) {
      const j = Math.floor(layer.random() * (i + 1));
      [layer.order[i], layer.order[j]] = [layer.order[j], layer.order[i]];
    }
  }
  scene = createOrbitScene(status.canvas, window.ORBIT_EARTH, cloudCapacity(), () => {});
  homeView();
  scene.writeBounds(LAYERS.map((layer) => ({
    key: layer.key,
    radius: 1 + layer.outer / EQUATOR_KM,
    color: layer.color,
    detail: layer.detail,
  })));
  scene.setBoundsDetail(view.leo);
  scene.setBoundsVisible(view.bounds);
  scene.setBoundsFocus(hoverKey);
  tintCloud();
  apply();
  status.note.hidden = true;
  status.canvas.addEventListener("pointermove", (event) => {
    const bounds = status.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    const key = pickRing(x, y);
    const layer = key && LAYERS.find((item) => item.key === key);
    if (!layer) {
      hideTip();
      setHover(null);
      return;
    }
    setHover(layer.key);
    showTip(layer, x, y);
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
        scene.setBoundsDetail(false);
        homeView();
        zoomTo(false);
        apply();
      }
      return;
    }
    view[action] = !view[action];
    button.setAttribute("aria-pressed", String(view[action]));
    if (!scene) return;
    if (action === "cloud") {
      schedule();
    } else if (action === "tint") {
      tintCloud();
    } else if (action === "bounds") {
      scene.setBoundsVisible(view.bounds);
      apply();
    } else if (action === "leo") {
      scene.setBoundsDetail(view.leo);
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
