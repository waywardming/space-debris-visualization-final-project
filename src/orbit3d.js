import {
  EQUATOR_KM, HOUR, MINUTE, earthAngle, earthPoint, initialize, orbitArc, sceneCoordinates, stateAt, sunDirection,
} from "./orbit3d-model.js";
import { createOrbitScene, tint } from "./orbit3d-scene.js";
import { createStationModel, createNavsatModel } from "./orbit3d-station.js";
import { createTrackMap } from "./orbit3d-ground.js";

const byId = (id) => document.getElementById(id);
const formatCount = new Intl.NumberFormat("zh-CN");
const colors = ["#f7c473", "#65dadc", "#85b8ff", "#b5a5ff", "#f98f9a", "#c4e88a", "#eaa9f2", "#fa9c6f"];
const layerColors = ["#7095be", "#e88a75", "#6cbbb3"];
// 3.4 主角配色：空间站 = 白 + 青色光环；北斗 = 暖黄，同一色相的三个明度档区分 MEO / IGSO / GEO。
const ACTOR_COLORS = { tiangong: "#f4f8ff", "beidou-meo": "#ffd24a", "beidou-igso": "#ffe9a6", "beidou-geo": "#f2a33a" };
const NEAR = { enter: 0.78, exit: 1.08, rearm: 0.95, halfHeight: 0.62, min: 0.2, pixels: 250, elevation: Math.PI / 6 };
const LAYER_EDGES = [100, 400, 600, 900, 2000, 21000, 40000];
const ICONS = {
  station: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="#8fe8e0" stroke-width="1.6"/>'
    + '<path d="M12 1.4v3.4M12 19.2v3.4M1.4 12h3.4M19.2 12h3.4" stroke="#8fe8e0" stroke-width="1.5" stroke-linecap="round"/>'
    + '<circle cx="12" cy="12" r="4.3" fill="#f4f8ff"/></svg>',
  meo: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="var(--c)" stroke-width="1.5" opacity=".9"/>'
    + '<circle cx="12" cy="12" r="3.9" fill="var(--c)"/></svg>',
  igso: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 20.8 12 12 20.8 3.2 12Z" fill="none" stroke="var(--c)" stroke-width="1.5" opacity=".9"/>'
    + '<path d="M12 7.4 16.6 12 12 16.6 7.4 12Z" fill="var(--c)"/></svg>',
  geo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.8" y="3.8" width="16.4" height="16.4" rx="1.6" fill="none" stroke="var(--c)" stroke-width="1.5" opacity=".9"/>'
    + '<rect x="8.2" y="8.2" width="7.6" height="7.6" rx="1" fill="var(--c)"/></svg>',
};
const ARROW = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h7.4M6.4 2.8 9.6 6 6.4 9.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const v = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  unit: (a) => { const length = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / length, a[1] / length, a[2] / length]; },
};

const payload = window.ORBIT3D;
const years = window.ORBIT_BIRTH_YEARS;
const actorSource = window.ORBIT_ACTORS || null;
const stationGroup = { label: "轨道参照 · 国际空间站", color: "#f4f8ff", tint: tint("#f4f8ff") };
const groups = payload.groups.map((source, index) => {
  const group = { key: source.key, label: source.label, date: source.date, color: colors[index], tint: tint(colors[index]) };
  group.objects = source.rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const station = initialize(payload.station, payload.fields, stationGroup);
const totalDebris = groups.reduce((total, group) => total + group.objects.length, 0);

// ---- 本页主角：天宫组合体（3 舱按 1 个点计）与北斗 39 颗 active ----
const actorGroups = {
  tiangong: { key: "tiangong", label: "主角 · 中国空间站（天宫）", short: "天宫", color: ACTOR_COLORS.tiangong, tint: tint(ACTOR_COLORS.tiangong), shape: "station", model: "station" },
  "beidou-meo": { key: "beidou-meo", label: "主角 · 北斗 MEO", short: "北斗 MEO", color: ACTOR_COLORS["beidou-meo"], tint: tint(ACTOR_COLORS["beidou-meo"]), shape: "meo", model: "meo" },
  "beidou-igso": { key: "beidou-igso", label: "主角 · 北斗 IGSO", short: "北斗 IGSO", color: ACTOR_COLORS["beidou-igso"], tint: tint(ACTOR_COLORS["beidou-igso"]), shape: "igso", model: "high" },
  "beidou-geo": { key: "beidou-geo", label: "主角 · 北斗 GEO", short: "北斗 GEO", color: ACTOR_COLORS["beidou-geo"], tint: tint(ACTOR_COLORS["beidou-geo"]), shape: "geo", model: "high" },
};
const actors = [];
if (actorSource) {
  const stationRows = actorSource.station?.rows || [];
  if (stationRows.length) {
    const object = initialize(stationRows[0], actorSource.fields, actorGroups.tiangong);
    object.name = "中国空间站（天宫）";
    object.members = stationRows.map((row) => ({ id: row[0], name: row[1], designation: row[2] }));
    object.keywords = `天宫 中国空间站 天和 问天 梦天 CSS TIANHE WENTIAN MENGTIAN ${stationRows.map((row) => row[0]).join(" ")}`;
    actors.push(object);
  }
  for (const source of actorSource.beidou?.groups || []) {
    const group = actorGroups[source.key];
    if (!group) continue;
    for (const row of source.rows) {
      const object = initialize(row, actorSource.fields, group);
      object.keywords = `北斗 BEIDOU ${source.label}`;
      actors.push(object);
    }
  }
}
for (const object of actors) {
  object.actor = true;
  object.model = object.group.model;
}
const tiangong = actors.find((object) => object.group.key === "tiangong") || null;
const beidou = actors.filter((object) => object !== tiangong);
const actorGroupList = Object.values(actorGroups).filter((group) => actors.some((object) => object.group === group));
const membersByGroup = new Map(actorGroupList.map((group) => [group.key, actors.filter((object) => object.group === group)]));

// 主角按 NORAD 与目录层去重：48274 同时在 ORBIT_LAYERS 载荷层与 station.csv 中，
// 同时开主角层与载荷层时不得重复计数；组合体三舱按 1 个点算。
const actorIds = new Set([station.id, ...actors.flatMap((object) => [object.id, ...(object.members?.map((member) => member.id) || [])])]);
const layers = window.ORBIT_LAYERS.groups.map((source, index) => {
  const group = {
    key: source.key, label: source.label, kind: source.kind, color: layerColors[index],
    tint: tint(layerColors[index]), enabled: source.kind === "DEB",
  };
  const rows = source.rows.filter((row) => !actorIds.has(row[0]));
  group.duplicateIds = source.rows.filter((row) => actorIds.has(row[0])).map((row) => row[0]);
  group.objects = rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const extraObjects = layers.reduce((total, group) => total + group.objects.length, 0);
const extraDebris = layers.find((group) => group.kind === "DEB").objects.length;
const duplicatedActors = layers.reduce((total, group) => total + group.duplicateIds.length, 0);
const stationIds = new Set(tiangong ? [tiangong.id, ...(tiangong.members || []).map((member) => member.id)] : []);
const duplicateStation = layers.reduce((total, group) => total + group.duplicateIds.filter((id) => stationIds.has(id)).length, 0);
const rocketBodies = layers.find((group) => group.kind === "R/B");
const rocketBodiesLow = rocketBodies ? rocketBodies.objects.filter((object) => object.apo < 2000).length : 0;

// 近地点口径的分层存量（28,055 个物体，含主角），用于主角面板的结论性读数。
const layerTally = (() => {
  const total = new Array(LAYER_EDGES.length + 2).fill(0);
  const debris = new Array(LAYER_EDGES.length + 2).fill(0);
  const bin = (peri) => { const index = LAYER_EDGES.findIndex((edge) => peri < edge); return index < 0 ? LAYER_EDGES.length + 1 : index; };
  const add = (rows, isDebris) => {
    for (const row of rows) { const index = bin(row[13]); total[index]++; if (isDebris) debris[index]++; }
  };
  for (const source of payload.groups) add(source.rows, true);
  for (const source of window.ORBIT_LAYERS.groups) add(source.rows, source.kind === "DEB");
  add([payload.station], false);
  return { total, debris };
})();

const baseTime = Date.parse(payload.baseTime);
const view = byId("orbit-view");
const timeSlider = byId("time-slider");
const objectSearch = byId("object-search");
const searchResults = byId("search-results");
const marker = byId("object-marker");
const sceneMessage = byId("scene-message");
const stage = byId("stage");
const mapCanvas = byId("ground-view");
const dataStatus = {
  group: null, region: "all", maxAge: 48, selected: tiangong || station, minutes: 0, trails: true, planes: true, birthYear: null, widened: null,
};
let results = [];
let selectedState;
let trackKey = "";
let profileData;
let playing = false;
let animationFrame = 0;
let lastUpdate = 0;
let pointerStart = null;
let hoverPoint = null;
let hoverFrame = 0;
let scene;
let sceneReady = false;
let fallbackActive = false;
let viewMode = "far";
let nearActor = null;
let model = null;
let modelTimer = 0;
let autoNear = true;
let nearReady = false;
let nearLockUntil = 0;
let nearView = null;
let farZoom = 1;
let iconLayer;
let iconNodes = new Map();
let labelNodes = new Map();
let edgeNodes = new Map();
// 标签宽度缓存（键为分组，另存 width 表示它对应的舞台宽度），及标签行高。
const LABEL_HEIGHT = 18;
const labelWidths = new Map();
let tipNode;
let hudNode;
let hudScale;
let hudNote;
let hudModel = null;
let nearButton;
let eventNote;
const updateMap = createTrackMap(mapCanvas, window.ORBIT_EARTH);

function labelTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function count(number) {
  return formatCount.format(number);
}

function text(id, value) {
  byId(id).textContent = value;
}

function buildStars() {
  let seed = 21704;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const lights = Array.from({ length: 76 }, () => {
    const x = (next() * 100).toFixed(2);
    const y = (next() * 100).toFixed(2);
    const size = (0.4 + next() * 0.85).toFixed(2);
    return `radial-gradient(circle at ${x}% ${y}%, #b5cae6 ${size}px, transparent calc(${size}px + .45px))`;
  });
  stage.style.setProperty("--stars", lights.join(","));
}

function setMessage(message) {
  sceneMessage.textContent = message;
  sceneMessage.hidden = !message;
}

function superscript(value) {
  return String(value).replace(/-/g, "⁻").replace(/\d/g, (digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[digit]);
}

function formatMagnification(value) {
  if (value >= 1e8) return `约 ${(value / 1e8).toFixed(value >= 1e9 ? 0 : 1)} 亿倍`;
  if (value >= 1e4) return `约 ${(value / 1e4).toFixed(value >= 1e6 ? 0 : 1)} 万倍`;
  return `约 ${count(Math.round(value))} 倍`;
}

// ---- 北斗星座轨道面：MEO 三个轨道面、IGSO 三个倾斜面、GEO 赤道面 ----
// 按升交点赤经的最大间隙聚类成若干轨道面。先在最大间隙处把环断开，
// 再在剩下的最大间隙处切分，保证每个轨道面都非空。
function splitByRaan(rows, planeCount) {
  if (rows.length <= planeCount) return rows.map((row) => [row]);
  const sorted = [...rows].sort((a, b) => a[7] - b[7]);
  const gaps = sorted.map((row, index) => ({
    index,
    gap: (sorted[(index + 1) % sorted.length][7] - row[7] + 360) % 360,
  })).sort((a, b) => b.gap - a.gap);
  const origin = gaps[0].index;
  const rotated = [...sorted.slice(origin + 1), ...sorted.slice(0, origin + 1)];
  const cuts = gaps.slice(1, planeCount)
    .map((gap) => (gap.index - origin - 1 + sorted.length) % sorted.length)
    .sort((a, b) => a - b);
  const planes = [];
  let start = 0;
  for (const cut of [...cuts, rotated.length - 1]) {
    if (cut >= start) planes.push(rotated.slice(start, cut + 1));
    start = cut + 1;
  }
  return planes;
}

function buildConstellationRings() {
  if (!actorSource) return [];
  const radians = Math.PI / 180;
  const rings = [];
  const ring = (rows, color, opacity, tilt) => {
    const mean = (index) => rows.reduce((total, row) => total + row[index], 0) / rows.length;
    const raan = Math.atan2(rows.reduce((total, row) => total + Math.sin(row[7] * radians), 0),
      rows.reduce((total, row) => total + Math.cos(row[7] * radians), 0));
    const semiMajor = EQUATOR_KM + rows.reduce((total, row) => total + (row[13] + row[14]) / 2, 0) / rows.length;
    const inclination = (tilt ?? mean(6)) * radians;
    const points = [];
    for (let step = 0; step <= 240; step++) {
      const u = 2 * Math.PI * step / 240;
      const cosU = Math.cos(u), sinU = Math.sin(u);
      points.push(sceneCoordinates({
        x: semiMajor * (Math.cos(raan) * cosU - Math.sin(raan) * sinU * Math.cos(inclination)),
        y: semiMajor * (Math.sin(raan) * cosU + Math.cos(raan) * sinU * Math.cos(inclination)),
        z: semiMajor * sinU * Math.sin(inclination),
      }));
    }
    rings.push({ points, color, opacity, order: 1 });
  };
  for (const source of actorSource.beidou?.groups || []) {
    const group = actorGroups[source.key];
    if (!group) continue;
    if (source.key === "beidou-geo") ring(source.rows, group.color, 0.5, 0);
    else for (const plane of splitByRaan(source.rows, 3)) ring(plane, group.color, 0.42);
  }
  return rings;
}
const constellationRings = buildConstellationRings();

function setRulerAndMarker() {
  const perPixel = scene.kilometersPerPixel();
  const target = perPixel * 95;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((value) => value * magnitude >= target * 0.71);
  const distance = step * magnitude;
  byId("scale-ruler").querySelector("i").style.width = `${distance / perPixel}px`;
  text("ruler-number", `${count(distance)} km`);
  if (mapCanvas.hidden || !selectedState || dataStatus.selected?.actor || !scene.unobstructed(selectedState.position)) {
    marker.hidden = true;
    return;
  }
  const point = scene.project(selectedState.position);
  marker.hidden = point.x < 12 || point.x > view.clientWidth - 12 || point.y < 12 || point.y > view.clientHeight - 12;
  marker.style.left = `${point.x}px`;
  marker.style.top = `${point.y}px`;
  marker.classList.toggle("flipped", point.x > view.clientWidth * 0.72);
}

// ---- 图标模式：屏幕空间固定像素的矢量图标 + 常驻标签（不随事件 / 图层筛选消失） ----
function initIconLayer() {
  if (!actors.length) return;
  iconLayer = document.createElement("div");
  iconLayer.className = "actor-layer";
  iconLayer.setAttribute("aria-hidden", "true");
  for (const actor of actors) {
    const node = document.createElement("div");
    node.className = `actor-icon is-${actor.group.shape}`;
    node.style.setProperty("--c", actor.group.color);
    node.innerHTML = ICONS[actor.group.shape];
    iconLayer.append(node);
    iconNodes.set(actor, node);
  }
  for (const group of actorGroupList) {
    const members = membersByGroup.get(group.key);
    const label = document.createElement("div");
    label.className = `actor-label is-${group.shape}`;
    label.style.setProperty("--c", group.color);
    label.textContent = group.key === "tiangong" ? "中国空间站（天宫）" : `${group.short} · ${members.length}`;
    iconLayer.append(label);
    labelNodes.set(group.key, label);
    const edge = document.createElement("div");
    edge.className = `actor-edge is-${group.shape}`;
    edge.style.setProperty("--c", group.color);
    edge.innerHTML = `<i>${ARROW}</i><span>${group.short}</span>`;
    edge.hidden = true;
    iconLayer.append(edge);
    edgeNodes.set(group.key, edge);
  }
  tipNode = document.createElement("div");
  tipNode.className = "actor-tip";
  tipNode.hidden = true;
  stage.insertBefore(iconLayer, view.nextSibling);
  stage.append(tipNode);
  // 无 WebGL 时没有帧回调来摆放图标，整层隐藏，交给文字说明。
  if (fallbackActive) iconLayer.hidden = true;
}

function layoutIcons() {
  if (!iconLayer) return;
  iconLayer.hidden = !mapCanvas.hidden;
  if (iconLayer.hidden || !actors[0].state) return;
  const { width, height } = scene.size();
  const shown = new Map();
  for (const actor of actors) {
    const node = iconNodes.get(actor);
    const point = scene.project(actor.state.position);
    const modelled = viewMode === "near" && actor === nearActor && !node.classList.contains("is-fading");
    const visible = !modelled && point.depth < 1 && scene.unobstructed(actor.state.position)
      && point.x > -8 && point.x < width + 8 && point.y > -8 && point.y < height + 8;
    node.hidden = !visible;
    if (!visible) continue;
    node.style.transform = `translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px)`;
    node.classList.toggle("is-selected", actor === dataStatus.selected);
    shown.set(actor, point);
  }
  const placed = [];
  // 标签宽度只随舞台宽度变化，测一次缓存住，避免每帧读 offsetWidth 触发重排。
  if (labelWidths.width !== width) { labelWidths.clear(); labelWidths.width = width; }
  for (const group of actorGroupList) {
    const label = labelNodes.get(group.key);
    const edge = edgeNodes.get(group.key);
    const members = membersByGroup.get(group.key);
    const first = members.find((actor) => shown.has(actor));
    if (first && !label.classList.contains("is-fading")) {
      const point = shown.get(first);
      let y = point.y;
      for (const box of placed) if (Math.abs(box.y - y) < 17 && Math.abs(box.x - point.x) < 170) y = box.y + 18;
      placed.push({ x: point.x, y });
      label.hidden = false;
      let labelWidth = labelWidths.get(group.key);
      if (labelWidth === undefined) { labelWidth = label.offsetWidth || 80; labelWidths.set(group.key, labelWidth); }
      // 右侧放不下就翻到锚点左边，整块标签不许越出舞台——窄屏时 GEO 牌会顶到右边界被裁掉一角。
      let lx = point.x + 14;
      if (lx + labelWidth > width - 4) lx = point.x - 14 - labelWidth;
      if (lx < 4) lx = 4;
      if (lx + labelWidth > width - 4) lx = width - 4 - labelWidth;
      let ly = y - 9;
      if (ly < 4) ly = 4;
      if (ly + LABEL_HEIGHT > height - 4) ly = height - 4 - LABEL_HEIGHT;
      label.style.transform = `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px)`;
      edge.hidden = true;
      continue;
    }
    label.hidden = true;
    const reference = members.find((actor) => scene.unobstructed(actor.state.position));
    const point = reference ? scene.project(reference.state.position) : null;
    const outside = point && (point.x < 0 || point.x > width || point.y < 0 || point.y > height);
    edge.hidden = !outside;
    if (!outside) continue;
    const dx = point.x - width / 2, dy = point.y - height / 2;
    const scale = Math.min((width / 2 - 34) / Math.max(Math.abs(dx), 1e-6), (height / 2 - 34) / Math.max(Math.abs(dy), 1e-6));
    let x = width / 2 + dx * scale;
    let y = height / 2 + dy * scale;
    // 让开左上角的视图切换器、右上角的按钮和底部标尺。
    if (y < 62) y = 62;
    if (y > height - 62) y = height - 62;
    if (x > width - 74 && y < 196) y = 196;
    // 指示牌整体留在舞台内：锚点在箭头图标上，右侧的要按自身宽度回退。
    const chipWidth = edge.offsetWidth || 88;
    if (x > width - chipWidth + 11) x = width - chipWidth + 11;
    if (x < 11) x = 11;
    edge.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    edge.style.setProperty("--angle", `${Math.atan2(dy, dx).toFixed(3)}rad`);
  }
}

function hideTip() {
  if (!tipNode) return;
  tipNode.hidden = true;
  view.style.cursor = "";
}

function showTip(actor, x, y) {
  const height = earthPoint(actor.state.position, earthAngle(baseTime + dataStatus.minutes * MINUTE)).height;
  tipNode.textContent = `${actor.name} · NORAD ${actor.id} · ${height.toFixed(0)} km`;
  tipNode.hidden = false;
  const { width, height: stageHeight } = scene.size();
  const flipX = x + 14 + 250 > width, flipY = y + 14 + 30 > stageHeight;
  tipNode.style.transform = `translate(${(flipX ? x - 14 : x + 14).toFixed(1)}px, ${(flipY ? y - 32 : y + 14).toFixed(1)}px) translate(${flipX ? "-100%" : "0"}, 0)`;
  view.style.cursor = "pointer";
}

function pickActor(x, y) {
  let best = null;
  let bestDistance = 14;
  for (const actor of actors) {
    if (viewMode === "near" && actor === nearActor) continue;
    const point = scene.project(actor.state.position);
    if (point.depth >= 1 || !scene.unobstructed(actor.state.position)) continue;
    const distance = Math.hypot(x - point.x, y - point.y);
    if (distance < bestDistance) { best = actor; bestDistance = distance; }
  }
  return best;
}

// ---- 模型模式：近景镜头下按屏幕空间恒定像素尺寸绘制，HUD 明写放大倍数 ----
const modelCache = new Map();
function modelFor(kind) {
  if (!modelCache.has(kind)) modelCache.set(kind, kind === "station" ? createStationModel() : createNavsatModel(kind));
  return modelCache.get(kind);
}

function nearFrame(actor) {
  const position = sceneCoordinates(actor.state.position);
  const velocity = sceneCoordinates(actor.state.velocity);
  const zenith = v.unit(position);
  const along = v.unit(v.sub(velocity, v.scale(zenith, v.dot(velocity, zenith))));
  const nadir = v.scale(zenith, -1);
  const basis = { x: along, y: v.cross(nadir, along), z: nadir };
  const sun = v.unit(sunDirection(baseTime + dataStatus.minutes * MINUTE));
  const side = v.sub(sun, v.scale(zenith, v.dot(sun, zenith)));
  const horizontal = Math.hypot(side[0], side[1], side[2]) > 0.2 ? v.unit(side) : along;
  const direction = v.add(v.scale(horizontal, Math.cos(NEAR.elevation)), v.scale(zenith, Math.sin(NEAR.elevation)));
  return { position, basis, direction };
}

function syncModel() {
  if (viewMode !== "near" || !model || !nearActor) return;
  const frame = nearFrame(nearActor);
  scene.updateModelFrame(frame.position, frame.basis);
  const sun = v.unit(sunDirection(baseTime + dataStatus.minutes * MINUTE));
  model.update([v.dot(sun, frame.basis.x), v.dot(sun, frame.basis.y), v.dot(sun, frame.basis.z)]);
}

function fadeIcon(actor, faded) {
  const group = actor.group;
  const label = labelNodes.get(group.key);
  const elements = [iconNodes.get(actor), membersByGroup.get(group.key).length === 1 ? label : null];
  for (const element of elements) {
    if (!element) continue;
    clearTimeout(element.fadeTimer);
    if (faded) {
      element.classList.add("is-fading");
      element.fadeTimer = setTimeout(() => { element.hidden = true; }, 270);
    } else {
      element.hidden = false;
      requestAnimationFrame(() => element.classList.remove("is-fading"));
    }
  }
}

function enterNear(actor) {
  if (!sceneReady || !actor?.actor) return;
  if (viewMode === "near" && nearActor === actor) return;
  const next = modelFor(actor.model);
  if (viewMode === "far") farZoom = scene.view().zoom;
  model = next;
  nearActor = actor;
  viewMode = "near";
  // 镜头落位之前不判定退出：慢帧下补间可能跨过锁定期，但相机还没推近。
  nearReady = false;
  nearLockUntil = performance.now() + 4000;
  dataStatus.selected = actor;
  update();
  const frame = nearFrame(actor);
  scene.writeModels([{ node: next.node, position: frame.position, basis: frame.basis, pixels: NEAR.pixels, span: next.span }]);
  scene.setModelFade(0);
  scene.setModelFade(1, true);
  fadeIcon(actor, true);
  nearView = {
    target: frame.position, direction: frame.direction, distance: 24,
    zoom: scene.zoomForHalfHeight(NEAR.halfHeight), halfHeight: NEAR.halfHeight,
  };
  scene.flyTo(nearView, 760, () => {
    nearReady = true;
    if (viewMode === "near" && nearActor === actor) scene.setZoomRange(NEAR.min, NEAR.exit);
  });
  syncModel();
  syncStage();
}

function exitNear({ instant = false } = {}) {
  if (viewMode !== "near") return;
  const actor = nearActor;
  viewMode = "far";
  nearActor = null;
  autoNear = false;
  nearReady = false;
  nearView = null;
  model = null;
  scene.setModelFade(0, !instant);
  clearTimeout(modelTimer);
  modelTimer = setTimeout(() => scene.writeModels([]), instant ? 0 : 320);
  if (actor) fadeIcon(actor, false);
  if (instant) return syncStage();
  const current = scene.view();
  scene.flyTo({
    target: [0, 0, 0], direction: current.direction, distance: scene.cameraRange(),
    zoom: scene.zoomForHalfHeight(Math.max(scene.halfShort() / farZoom, NEAR.rearm)),
  }, 720, () => {
    if (viewMode === "far") scene.setZoomRange(0.5, scene.halfShort() / 0.24);
  });
  syncStage();
}

function syncNearMode() {
  if (!sceneReady) return;
  const half = scene.viewHalfHeight();
  if (half > NEAR.rearm) autoNear = true;
  if (viewMode === "near") {
    if (!nearReady) {
      if (performance.now() < nearLockUntil) return;
      // 兜底：慢帧把补间拖过了锁定期，镜头还没落位。此时直接把镜头放到目标视角，
      // 而不是拿"还没推近"的状态去判定退出（那会让近景刚进入就退回远景）。
      nearReady = true;
      if (nearView) scene.applyView(nearView);
      scene.setZoomRange(NEAR.min, NEAR.exit);
      return;
    }
    if (half >= NEAR.exit - 0.004) exitNear();
    return;
  }
  if (!autoNear || half > NEAR.enter || !tiangong) return;
  const actor = dataStatus.selected?.actor ? dataStatus.selected : tiangong;
  const point = scene.project(actor.state.position);
  const { width, height } = scene.size();
  const centred = Math.abs(point.x - width / 2) < width * 0.3 && Math.abs(point.y - height / 2) < height * 0.3;
  if (centred && scene.unobstructed(actor.state.position)) enterNear(actor);
}

function syncHud() {
  if (!hudNode) return;
  const near = viewMode === "near" && model;
  hudNode.hidden = !near;
  if (!near) return;
  const label = `模型未按比例 · 放大${formatMagnification(NEAR.pixels * scene.kilometersPerPixel() / model.spanKm)}`;
  if (hudScale.textContent !== label) hudScale.textContent = label;
  if (hudModel !== model) {
    hudModel = model;
    const [mantissa, exponent] = (model.spanKm / EQUATOR_KM).toExponential(1).split("e");
    hudNote.textContent = `真实跨度${model.spanLabel} ≈ ${mantissa}×10${superscript(exponent)} 地球半径 · 真实比例下在默认视野不可见`;
  }
}

function syncStage() {
  if (!nearButton) return;
  const near = viewMode === "near";
  nearButton.textContent = near ? "远景" : "近景";
  nearButton.title = near ? "返回远景：图标模式" : "近景：按模型查看主角（模型不按比例）";
  nearButton.setAttribute("aria-pressed", near);
  text("stage-hint", !mapCanvas.hidden
    ? "虚线为此前半圈 · 实线为随后半圈 · 点为当前星下点"
    : near
      ? "LVLH 姿态 · +X 沿速度 · +Z 指向地心 · 太阳翼对日定向"
      : "TEME · 图标为屏幕固定像素，不按比例 · 拖动旋转 · 滚动缩放");
}

function applyZoomRange() {
  if (!sceneReady) return;
  if (viewMode === "near") scene.setZoomRange(NEAR.min, NEAR.exit);
  else scene.setZoomRange(0.5, scene.halfShort() / 0.24);
}

function onFrame() {
  setRulerAndMarker();
  layoutIcons();
  syncHud();
  syncNearMode();
}

function passesRegion(object) {
  return dataStatus.region === "all" || object.apo < 2000;
}

function stateIfFresh(object, time) {
  if (Math.abs(time - object.epoch) > dataStatus.maxAge * HOUR) return null;
  return stateAt(object, time);
}

function profile(arc, object, time) {
  const canvas = byId("profile-chart");
  const context = canvas.getContext("2d");
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth || 232;
  const height = canvas.clientHeight || 73;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.scale(ratio, ratio);
  context.clearRect(0, 0, width, height);
  if (!arc.length) {
    text("profile-duration", "");
    return;
  }
  const elevations = arc.map((point, index) =>
    earthPoint(point, earthAngle(time + object.period * MINUTE * index / (arc.length - 1))).height);
  const low = Math.min(...elevations);
  const high = Math.max(...elevations);
  const gap = Math.max(high - low, 0.1);
  const top = 15;
  const bottom = height - 13;
  context.strokeStyle = "#31435c";
  context.beginPath();
  context.moveTo(0, top);
  context.lineTo(width, top);
  context.moveTo(0, bottom);
  context.lineTo(width, bottom);
  context.stroke();
  const x = (i) => 1 + i * (width - 2) / (arc.length - 1);
  const y = (value) => bottom - (value - low) / gap * (bottom - top);
  context.beginPath();
  context.moveTo(x(0), y(elevations[0]));
  for (let i = 1; i < elevations.length; i++) context.lineTo(x(i), y(elevations[i]));
  context.lineTo(x(elevations.length - 1), bottom);
  context.lineTo(x(0), bottom);
  context.closePath();
  const fill = context.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, object.group.color + "50");
  fill.addColorStop(1, object.group.color + "06");
  context.fillStyle = fill;
  context.fill();
  context.beginPath();
  context.moveTo(x(0), y(elevations[0]));
  for (let i = 1; i < elevations.length; i++) context.lineTo(x(i), y(elevations[i]));
  context.strokeStyle = object.group.color;
  context.lineWidth = 1.25;
  context.stroke();
  context.font = '9px "Cascadia Mono", monospace';
  context.fillStyle = "#a4b6ca";
  context.textAlign = "right";
  context.fillText(`${count(Math.round(high))} km`, width - 1, top - 4);
  context.fillText(`${count(Math.round(low))} km`, width - 1, bottom + 11);
  canvas.setAttribute("aria-label", `高度剖面，范围 ${low.toFixed(1)} 到 ${high.toFixed(1)} 公里`);
  text("profile-duration", `+${object.period.toFixed(1)} min`);
}

function updateDetails(object, state, angle, time) {
  const subpoint = state && earthPoint(state.position, angle);
  const degrees = (radians) => (radians * 180 / Math.PI).toFixed(2);
  const epochOffset = (time - object.epoch) / HOUR;
  text("object-type", object.group.label);
  byId("object-type").style.color = object.group.color;
  text("object-name", object === station ? "国际空间站" : object.name);
  text("object-id", object.members
    ? `NORAD ${object.id} · ${object.designation} · 组合体 ${object.members.length} 舱，按 1 个点计`
    : `NORAD ${object.id} · ${object.designation}`);
  text("object-height", subpoint ? subpoint.height.toFixed(1) : "—");
  text("object-speed", state ? state.speed.toFixed(3) : "—");
  text("object-inclination", object.inclination.toFixed(2));
  text("object-period", object.period.toFixed(1));
  text("object-envelope", `${count(object.peri)} / ${count(object.apo)} km`);
  text("object-subpoint", subpoint ? `${degrees(subpoint.latitude)}°, ${degrees(subpoint.longitude)}°` : "—");
  text("object-epoch", object.epochLabel.slice(0, 19).replace("T", " "));
  text("epoch-offset", `历元${epochOffset < 0 ? "前" : "后"} ${Math.abs(epochOffset).toFixed(1)} 小时`);
  text("marker-label", object === station ? "ISS · 25544" : `NORAD ${object.id}`);
  marker.style.setProperty("--marker-color", object.group.color);
  byId("locate-object").disabled = !state;
  byId("object-source").href = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${object.id}&FORMAT=CSV`;
}

function updateTracks(time, lists) {
  const key = [Math.floor(time / MINUTE), dataStatus.group, dataStatus.region, dataStatus.maxAge,
    dataStatus.selected.id, dataStatus.trails, dataStatus.birthYear, ...layers.map((group) => group.enabled)].join(":");
  if (key === trackKey) return;
  trackKey = key;
  const trackTime = Math.floor(time / MINUTE) * MINUTE;
  const tracks = [];
  if (dataStatus.trails) {
    for (const { objects, group } of lists) {
      const length = Math.min(objects.length, 3);
      for (let i = 0; i < length; i++) {
        const object = objects[Math.floor((i + 0.5) * objects.length / length)].object;
        if (object !== dataStatus.selected) {
          tracks.push({ arc: orbitArc(object, trackTime, 720), color: group.color, opacity: 0.24, order: 2 });
        }
      }
    }
  }
  const orbit = selectedState ? orbitArc(dataStatus.selected, trackTime, 720) : [];
  tracks.push({ arc: orbit, color: dataStatus.selected.group.color, opacity: 0.88, order: 2 });
  scene.writeTracks(tracks);
  profileData = [orbit, dataStatus.selected, trackTime];
  profile(...profileData);
}

// 计数为 0 的事件给出原因：区域、历元窗口还是分离年份。
function explainEmpty(group, time) {
  const total = group.objects.length;
  if (!group.objects.some(passesRegion)) {
    return `「${group.label}」的 ${count(total)} 枚碎片都在 2,000 km 以上，「低于 2,000 km」下为 0；切到「全部高度」可见。`;
  }
  const fresh = group.objects.filter(passesRegion).filter((object) => Math.abs(time - object.epoch) <= dataStatus.maxAge * HOUR);
  if (!fresh.length) {
    return `「${group.label}」的 ${count(total)} 枚碎片距根数历元超过 ${dataStatus.maxAge} 小时，调大「最大历元偏差」可见。`;
  }
  if (dataStatus.birthYear !== null && !fresh.some((object) => years[object.id] <= dataStatus.birthYear)) {
    return `「${group.label}」的碎片分离年份晚于 ${dataStatus.birthYear}，调大「碎片分离年份」可见。`;
  }
  return `「${group.label}」的 ${count(total)} 枚碎片在当前时刻无法传播（SGP4 未收敛），可拖动观测时刻再试。`;
}

function update({ refit = false, relocate = false, selectFragment = false, actors: frameActors = false } = {}) {
  const time = baseTime + dataStatus.minutes * MINUTE;
  const angle = earthAngle(time);
  // 所有图层的计数都按同一口径给出（当前区域 + 历元窗口内可传播），未勾选时显示总数而不是"—"。
  const lists = [...groups, ...layers].map((group) => {
    const objects = [];
    for (const object of group.objects) {
      if (!passesRegion(object)) continue;
      const isDebris = !group.kind || group.kind === "DEB";
      if (dataStatus.birthYear !== null && isDebris && !(years[object.id] <= dataStatus.birthYear)) continue;
      const state = stateIfFresh(object, time);
      if (state) objects.push({ object, state });
    }
    group.counter.textContent = count(objects.length);
    group.button?.classList.toggle("empty", !objects.length);
    return { group, objects };
  });
  const active = lists.filter(({ group }) =>
    (dataStatus.group ? dataStatus.group === group.key : !group.kind || group.enabled));
  const fragments = active.flatMap(({ objects }) => objects);
  const debrisCount = fragments.reduce((total, { object }) => total + Number(!object.group.kind || object.group.kind === "DEB"), 0);
  const stationState = stateIfFresh(station, time);
  results = stationState ? [...fragments, { object: station, state: stationState }] : fragments;
  for (const actor of actors) {
    const state = stateAt(actor, time);
    if (state) actor.state = state;
  }
  if (selectFragment && fragments.length) dataStatus.selected = fragments[Math.floor(fragments.length / 2)].object;
  const find = (object) => (object?.actor
    ? (object.state ? { object, state: object.state } : null)
    : results.find(({ object: candidate }) => candidate === object));
  let selected = find(dataStatus.selected);
  if (!selected) {
    dataStatus.selected = stationState ? station : (results[0]?.object || station);
    selected = find(dataStatus.selected);
  }
  selectedState = selected?.state || null;
  // 概览"场景物体"与页脚"场景 N 个物体"同源；主角单列，不混进编目计数。
  text("overview-debris", count(results.length));
  text("overview-events", `${active.filter(({ group, objects }) => !group.kind && objects.length).length} / ${groups.length}`);
  if (byId("overview-actors")) text("overview-actors", count(actors.length));
  const birthNote = dataStatus.birthYear === null ? "" : ` · 碎片分离年 ≤ ${dataStatus.birthYear}`;
  text("coverage-note", `场景 ${count(results.length)} 个物体（碎片 ${count(debrisCount)} · 国际空间站 ${stationState ? 1 : 0}）${birthNote}`
    + ` · 主角 ${count(actors.length)}（天宫 ${tiangong ? 1 : 0} · 北斗 ${count(beidou.length)}）`
    + ` · 已匹配 ${count(totalDebris + extraDebris)} 枚碎片 · SATCAT ${payload.snapshot}`);
  const notes = lists.filter(({ group, objects }) => !group.kind && !objects.length && group.objects.length)
    .map(({ group }) => explainEmpty(group, time));
  if (dataStatus.widened) notes.unshift(`「${dataStatus.widened}」的碎片都在 2,000 km 以上，已自动切回「全部高度」。`);
  eventNote.hidden = !notes.length;
  eventNote.textContent = notes.join(" ");
  setMessage(!debrisCount ? "当前筛选下没有匹配碎片。可以调整分离年份、高度或历元范围。" : "");
  text("time-stamp", labelTime(time));
  timeSlider.value = Math.round(dataStatus.minutes);
  timeSlider.setAttribute("aria-valuetext", labelTime(time) + " UTC");
  scene.orientEarth(angle, sunDirection(time));
  if (refit) {
    const envelope = results.reduce((highest, { object, state }) => Math.max(highest, object.apo,
      Math.hypot(state.position.x, state.position.y, state.position.z) - EQUATOR_KM), 500);
    if (frameActors) scene.fit(Math.max(envelope, 36000), 38000);
    else scene.fit(envelope, dataStatus.region === "all" && !dataStatus.group ? 38000 : undefined);
    applyZoomRange();
  }
  scene.writePoints(results, dataStatus.selected, Boolean(dataStatus.group));
  updateDetails(dataStatus.selected, selectedState, angle, time);
  updateTracks(time, active);
  updateMap(dataStatus.selected, selectedState, time);
  syncModel();
  if (relocate && selectedState) scene.lookFrom(selectedState.position);
}

function cameraHome() {
  const angle = earthAngle(baseTime + dataStatus.minutes * MINUTE) + 55 * Math.PI / 180;
  scene.lookFrom({ x: Math.cos(angle), y: Math.sin(angle), z: 0.48 });
}

function setSelected(object, relocate = false) {
  dataStatus.selected = object;
  update({ relocate });
}

function ensureVisible(object) {
  if (!sceneReady || !object || viewMode === "near") return;
  const state = object.actor ? object.state : results.find(({ object: candidate }) => candidate === object)?.state;
  if (!state) return;
  const point = scene.project(state.position);
  const { width, height } = scene.size();
  if (point.x > 24 && point.x < width - 24 && point.y > 24 && point.y < height - 24) return;
  update({ refit: true, actors: Boolean(object.actor && object !== tiangong), relocate: true });
}

function focusActor(actor, { near = false } = {}) {
  if (!actor) return;
  activateView("orbit");
  dataStatus.selected = actor;
  if (near) enterNear(actor);
  else {
    if (viewMode === "near") exitNear({ instant: true });
    update({ relocate: true });
    ensureVisible(actor);
  }
}

function focusConstellation() {
  if (!beidou.length) return;
  activateView("orbit");
  if (viewMode === "near") exitNear({ instant: true });
  if (!dataStatus.selected?.actor || dataStatus.selected === tiangong) dataStatus.selected = beidou[0];
  update({ refit: true, actors: true, relocate: true });
}

function setGroup(key) {
  const group = groups.find((candidate) => candidate.key === key);
  dataStatus.group = group?.key || null;
  dataStatus.widened = null;
  if (group && group.objects.every((object) => !passesRegion(object))) {
    // 高轨事件在"低于 2,000 km"下一个都不剩：自动展宽回全部高度，并把这件事写在事件列表下方。
    dataStatus.region = "all";
    dataStatus.widened = group.label;
    syncRegion();
  }
  for (const event of groups) event.button.setAttribute("aria-pressed", event === group);
  byId("all-events").setAttribute("aria-pressed", !group);
  for (const layer of layers) layer.input.checked = !group && layer.enabled;
  closeSearch();
  exitNear({ instant: true });
  update({ refit: true, selectFragment: Boolean(group) });
}

function syncRegion() {
  for (const button of byId("region").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.region === dataStatus.region);
  }
}

function initEvents() {
  for (const group of groups) {
    const button = document.createElement("button");
    button.className = "event";
    button.type = "button";
    button.setAttribute("aria-pressed", false);
    button.style.setProperty("--event-color", group.color);
    button.innerHTML = '<span class="event-dot" aria-hidden="true"></span><span class="event-name"></span><span class="event-count mono"></span>';
    button.querySelector(".event-name").textContent = group.label;
    group.counter = button.querySelector(".event-count");
    button.addEventListener("click", () => setGroup(dataStatus.group === group.key ? null : group.key));
    group.button = button;
    byId("event-list").append(button);
  }
  byId("all-events").addEventListener("click", () => setGroup(null));
  eventNote = document.createElement("p");
  eventNote.className = "hint actor-note";
  eventNote.hidden = true;
  byId("event-list").after(eventNote);

  for (const group of layers) {
    const label = document.createElement("label");
    label.className = "layer-row";
    label.style.setProperty("--layer-color", group.color);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = group.enabled;
    const name = document.createElement("span");
    name.textContent = group.label;
    const counter = document.createElement("span");
    counter.className = "event-count mono";
    counter.textContent = "—";
    label.append(input, name, counter);
    byId("catalog-layers").append(label);
    group.input = input;
    group.counter = counter;
    input.addEventListener("change", () => {
      group.enabled = input.checked;
      setGroup(null);
    });
  }
  const layerNote = document.createElement("p");
  layerNote.className = "hint actor-note";
  const rocketWindow = rocketBodies
    ? rocketBodies.objects.filter((object) => Math.abs(baseTime - object.epoch) <= 48 * HOUR).length
    : 0;
  layerNote.textContent = "计数 = 当前区域与历元窗口内 SGP4 可传播的物体数，未勾选时显示同一口径的总数。"
    + (rocketBodies && rocketBodiesLow < rocketBodies.objects.length
      ? `火箭体目录内共 ${count(rocketBodies.objects.length)} 枚（默认 48 小时窗口内可传播 ${count(rocketWindow)} 枚），`
        + `其中只有 ${count(rocketBodiesLow)} 枚的远地点低于 2,000 km，所以「低于 2,000 km」下只剩 ${count(rocketBodiesLow)} 枚。`
      : "")
    + (duplicatedActors
      ? `载荷层已按 NORAD 排除 ${count(duplicatedActors)} 个与主角重复的物体（${duplicateStation ? `天宫 ${count(duplicateStation)} · ` : ""}北斗 ${count(duplicatedActors - duplicateStation)}），不重复计数。`
      : "");
  byId("catalog-layers").after(layerNote);

  const planes = document.createElement("label");
  planes.className = "switch-row";
  planes.innerHTML = '<input id="show-planes" type="checkbox" checked> 北斗轨道面';
  byId("show-trails").after(planes);
  planes.querySelector("input").addEventListener("change", (event) => {
    dataStatus.planes = event.target.checked;
    scene.writeRings(dataStatus.planes ? constellationRings : []);
  });
}

function initActorPanel() {
  const panel = byId("actor-panel");
  if (!panel) return;
  const readout = byId("actor-readout");
  if (readout) {
    readout.textContent = `天宫所在层（100–400 km）有 ${count(layerTally.total[1])} 个物体（其中碎片 ${count(layerTally.debris[1])}），`
      + `紧邻的 400–600 km 有 ${count(layerTally.total[2])} 个（其中碎片 ${count(layerTally.debris[2])}）`;
  }
  if (!actors.length) return;
  const bind = (chip, action) => {
    if (!chip) return;
    chip.setAttribute("role", "button");
    chip.tabIndex = 0;
    chip.addEventListener("click", action);
    chip.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
    });
  };
  bind(panel.querySelector(".actor-chip.is-station"), () => focusActor(tiangong));
  bind(panel.querySelector(".actor-chip.is-beidou"), focusConstellation);
  const actions = document.createElement("div");
  actions.className = "actor-actions";
  const button = (label, title, action) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "text-button";
    element.textContent = label;
    element.title = title;
    element.addEventListener("click", action);
    actions.append(element);
  };
  button("定位天宫", "把视角转到天宫上方", () => focusActor(tiangong));
  button("近景看模型", "进入近景：按模型查看天宫（模型不按比例）", () => focusActor(tiangong, { near: true }));
  button("看北斗星座", "取景到北斗星座：MEO 三个轨道面、IGSO 倾斜面、GEO 赤道面", focusConstellation);
  panel.append(actions);
  const legend = document.createElement("p");
  legend.className = "actor-legend";
  const counts = Object.fromEntries(actorGroupList.map((group) => [group.key, membersByGroup.get(group.key).length]));
  legend.innerHTML = `<span class="actor-key is-meo"></span>MEO ${counts["beidou-meo"] || 0} · 3 个轨道面`
    + `<span class="actor-key is-igso"></span>IGSO ${counts["beidou-igso"] || 0} · 3 个倾斜面`
    + `<span class="actor-key is-geo"></span>GEO ${counts["beidou-geo"] || 0} · 赤道面`
    + `<span class="actor-key is-station"></span>天宫 · 图标不按比例`;
  panel.append(legend);
  const overview = document.querySelector(".overview");
  if (overview && !byId("overview-actors")) {
    const cell = document.createElement("div");
    cell.title = `天宫 1 · 北斗 ${count(beidou.length)}：常驻高亮，不随事件或图层筛选消失`;
    const label = document.createElement("span");
    label.textContent = "本页主角";
    const value = document.createElement("strong");
    value.id = "overview-actors";
    value.textContent = count(actors.length);
    cell.append(label, value);
    overview.append(cell);
  }
}

function initStageControls() {
  nearButton = document.createElement("button");
  nearButton.id = "near-toggle";
  nearButton.type = "button";
  nearButton.disabled = !sceneReady || !tiangong;
  nearButton.addEventListener("click", () => {
    if (viewMode === "near") exitNear();
    else enterNear(dataStatus.selected?.actor ? dataStatus.selected : tiangong);
  });
  byId("stage-actions").append(nearButton);
  hudNode = document.createElement("div");
  hudNode.className = "actor-hud";
  hudNode.hidden = true;
  hudNode.innerHTML = '<p><strong id="actor-hud-scale"></strong></p><p id="actor-hud-note"></p>'
    + '<button type="button" class="text-button" id="actor-hud-back">返回远景</button>';
  stage.append(hudNode);
  hudScale = byId("actor-hud-scale");
  hudNote = byId("actor-hud-note");
  byId("actor-hud-back").addEventListener("click", () => exitNear());
  syncStage();
}

function closeSearch() {
  searchResults.hidden = true;
  objectSearch.setAttribute("aria-expanded", false);
}

function matches(object, query) {
  return [object.name, object.id, object.designation, object.keywords, object === station ? "国际空间站" : ""]
    .join(" ").toUpperCase().includes(query);
}

function search() {
  const query = objectSearch.value.trim().toUpperCase();
  if (!query) return closeSearch();
  const candidates = [...actors.filter((object) => matches(object, query)), ...results.filter(({ object }) => matches(object, query))];
  candidates.sort((a, b) => Number(String(b.id) === query) - Number(String(a.id) === query));
  searchResults.replaceChildren();
  for (const object of candidates.slice(0, 6)) {
    const button = document.createElement("button");
    button.textContent = object === station ? "国际空间站" : object.name;
    const extra = document.createElement("span");
    extra.textContent = `NORAD ${object.id}${object.actor ? " · 主角" : ""}`;
    button.append(extra);
    button.addEventListener("click", () => {
      objectSearch.value = object.id;
      closeSearch();
      setSelected(object, true);
      ensureVisible(object);
    });
    searchResults.append(button);
  }
  if (!candidates.length) {
    const empty = document.createElement("p");
    empty.textContent = "当前筛选下没有匹配物体";
    searchResults.append(empty);
  }
  searchResults.hidden = false;
  objectSearch.setAttribute("aria-expanded", true);
}

function setPlaying(value) {
  playing = value;
  const button = byId("play-time");
  button.textContent = value ? "Ⅱ" : "▶";
  button.title = value ? "暂停时间" : "播放时间";
  button.setAttribute("aria-label", button.title);
  if (value) {
    lastUpdate = performance.now();
    closeSearch();
    animationFrame = requestAnimationFrame(animateTime);
  } else {
    cancelAnimationFrame(animationFrame);
  }
}

function animateTime(now) {
  if (!playing) return;
  if (now - lastUpdate >= 85) {
    // Three simulated minutes per second. No catch-up jump after a suspended tab.
    dataStatus.minutes = Math.min(180, dataStatus.minutes + Math.min(220, now - lastUpdate) * 0.003);
    lastUpdate = now;
    update();
    if (dataStatus.minutes >= 180) {
      setPlaying(false);
      return;
    }
  }
  animationFrame = requestAnimationFrame(animateTime);
}

function pick(event) {
  const bounds = view.getBoundingClientRect();
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
  const actor = pickActor(x, y);
  if (actor) return setSelected(actor);
  let best = null, score = Infinity;
  for (const item of results) {
    const point = scene.project(item.state.position);
    const distance = Math.hypot(x - point.x, y - point.y);
    if (distance <= 9 && distance + point.depth * 1.6 < score && scene.unobstructed(item.state.position)) {
      best = item.object;
      score = distance + point.depth * 1.6;
    }
  }
  if (best) setSelected(best);
}

function activateView(mode) {
  const ground = mode === "ground";
  for (const button of byId("stage-views").children) button.setAttribute("aria-pressed", button.dataset.view === mode);
  mapCanvas.hidden = !ground;
  view.classList.toggle("orbit-hidden", ground);
  view.tabIndex = ground ? -1 : 0;
  byId("stage-actions").hidden = ground;
  byId("scale-ruler").hidden = ground;
  if (ground) hideTip();
  syncStage();
  updateMap(dataStatus.selected, selectedState, baseTime + dataStatus.minutes * MINUTE);
  scene.requestRender();
}

function initControls() {
  byId("stage-views").addEventListener("click", (event) => {
    if (event.target.dataset.view) activateView(event.target.dataset.view);
  });
  byId("region").addEventListener("click", (event) => {
    const mode = event.target.dataset.region;
    if (!mode || mode === dataStatus.region) return;
    dataStatus.region = mode;
    dataStatus.widened = null;
    syncRegion();
    closeSearch();
    exitNear({ instant: true });
    update({ refit: true });
  });
  byId("show-trails").addEventListener("change", (event) => {
    dataStatus.trails = event.target.checked;
    update();
  });
  byId("birth-year").addEventListener("input", (event) => {
    setBirthYear(Number(event.target.value));
    update();
  });
  byId("clear-year-cut").addEventListener("click", () => {
    setBirthYear(null);
    update();
  });
  byId("max-age").addEventListener("change", (event) => {
    dataStatus.maxAge = Number(event.target.value);
    closeSearch();
    exitNear({ instant: true });
    update({ refit: true });
  });
  timeSlider.addEventListener("input", () => {
    setPlaying(false);
    dataStatus.minutes = Number(timeSlider.value);
    closeSearch();
    update();
  });
  byId("play-time").addEventListener("click", () => {
    if (!playing && dataStatus.minutes >= 180) dataStatus.minutes = -180;
    setPlaying(!playing);
  });
  byId("reset-time").addEventListener("click", () => {
    setPlaying(false);
    dataStatus.minutes = 0;
    closeSearch();
    update();
  });
  byId("zoom-in").addEventListener("click", () => scene.zoom(1.23));
  byId("zoom-out").addEventListener("click", () => scene.zoom(1 / 1.23));
  byId("reset-view").addEventListener("click", () => {
    exitNear({ instant: true });
    cameraHome();
    update({ refit: true });
  });
  byId("locate-object").addEventListener("click", () => {
    if (!selectedState) return;
    activateView("orbit");
    exitNear({ instant: true });
    update({ relocate: true });
    ensureVisible(dataStatus.selected);
  });
  view.addEventListener("pointerdown", (event) => {
    pointerStart = event.isPrimary && event.button === 0 ? [event.clientX, event.clientY] : null;
  });
  view.addEventListener("pointerup", (event) => {
    if (pointerStart && Math.hypot(event.clientX - pointerStart[0], event.clientY - pointerStart[1]) < 4) pick(event);
    pointerStart = null;
  });
  view.addEventListener("pointercancel", () => { pointerStart = null; });
  view.addEventListener("pointermove", (event) => {
    const bounds = view.getBoundingClientRect();
    hoverPoint = [event.clientX - bounds.left, event.clientY - bounds.top];
    if (hoverFrame || pointerStart) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const actor = hoverPoint && !pointerStart ? pickActor(hoverPoint[0], hoverPoint[1]) : null;
      if (actor) showTip(actor, hoverPoint[0], hoverPoint[1]);
      else hideTip();
    });
  });
  view.addEventListener("pointerleave", () => { hoverPoint = null; hideTip(); });
  view.addEventListener("dblclick", (event) => {
    const bounds = view.getBoundingClientRect();
    const actor = pickActor(event.clientX - bounds.left, event.clientY - bounds.top);
    if (actor) enterNear(actor);
  });
  view.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: [-0.14, 0], ArrowRight: [0.14, 0], ArrowUp: [0, -0.14], ArrowDown: [0, 0.14] };
    if (event.key in moves) {
      event.preventDefault();
      scene.rotate(...moves[event.key]);
    } else if (event.key === "+" || event.key === "-" || event.key === "=") {
      event.preventDefault();
      scene.zoom(event.key === "-" ? 1 / 1.23 : 1.23);
    } else if (event.key === "Escape") {
      exitNear();
    }
  });
  objectSearch.addEventListener("input", search);
  objectSearch.addEventListener("focus", search);
  objectSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeSearch();
    if (event.key === "Enter") searchResults.querySelector("button")?.click();
    if (event.key === "ArrowDown") searchResults.querySelector("button")?.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".search-group")) closeSearch();
  });
  const profileResize = new ResizeObserver(() => {
    if (profileData) profile(...profileData);
  });
  profileResize.observe(byId("profile-chart"));
  byId("open-method").addEventListener("click", () => byId("method-dialog").showModal());
  view.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    setPlaying(false);
    setMessage("三维渲染暂时中断。请刷新此页恢复场景。");
  });
  view.addEventListener("webglcontextrestored", () => update({ refit: true }));
}

function setBirthYear(year) {
  dataStatus.birthYear = year;
  text("year-cut-value", year === null ? "不限" : `≤ ${year}`);
  byId("birth-year").value = year ?? 2026;
  byId("clear-year-cut").disabled = year === null;
  closeSearch();
}

// 无 WebGL 时降级：侧栏、详情与地面轨迹照常工作，三维区给出文字说明而不是白屏。
function fallbackScene() {
  const noop = () => {};
  return {
    writePoints: noop, writeTracks: noop, writeRings: noop, writeModels: noop, updateModelFrame: noop,
    setModelFade: noop, warmModels: noop, pickShell: () => null, requestRender: noop, zoom: noop, rotate: noop, flyTo: noop, applyView: noop,
    setZoomRange: noop, orientEarth: noop, fit: noop, lookFrom: noop,
    project: () => ({ x: -999, y: -999, depth: 2 }), unobstructed: () => false,
    viewHalfHeight: () => 1, kilometersPerPixel: () => 1, halfShort: () => 1, cameraRange: () => 20,
    zoomForHalfHeight: () => 1, size: () => ({ width: 1, height: 1 }),
    view: () => ({ target: [0, 0, 0], direction: [0, 0, 1], distance: 20, zoom: 1 }),
  };
}

function showFallback(error) {
  console.error(error);
  fallbackActive = true;
  setMessage("无法启动三维渲染。请使用支持 WebGL 2 的浏览器，或返回实验总览。");
  if (iconLayer) iconLayer.hidden = true;
  const box = document.createElement("div");
  box.className = "actor-fallback";
  const title = document.createElement("p");
  title.textContent = "三维视图不可用，以下主角仍可用侧栏与地面轨迹查看：";
  const list = document.createElement("ul");
  for (const group of actorGroupList) {
    const item = document.createElement("li");
    item.textContent = `${group.short} · ${membersByGroup.get(group.key).length} 个点`;
    list.append(item);
  }
  box.append(title, list);
  stage.append(box);
}

buildStars();
try {
  scene = createOrbitScene(view, window.ORBIT_EARTH, totalDebris + extraObjects + 1, onFrame);
  sceneReady = true;
} catch (error) {
  scene = fallbackScene();
  showFallback(error);
}
initEvents();
initActorPanel();
initIconLayer();
initStageControls();
initControls();
if (sceneReady) {
  cameraHome();
  scene.writeRings(constellationRings);
}
const params = new URLSearchParams(location.search);
const year = Number(params.get("by"));
const cut = Number.isInteger(year) && year >= 1957 && year <= 2026 ? year : null;
setBirthYear(cut);
byId("year-cut").open = cut !== null;
syncRegion();
setGroup(params.get("event"));
// 首屏之后预编译主角模型的材质，第一次进入近景时不再卡顿。
if (sceneReady && actors.length) {
  setTimeout(() => {
    try {
      const kinds = [...new Set(actors.map((actor) => actor.model))];
      scene.warmModels(kinds.map((kind) => modelFor(kind).node));
    } catch (error) {
      console.warn(error);
    }
  }, 1200);
}
