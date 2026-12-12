import {
  EQUATOR_KM, HOUR, MINUTE, earthAngle, earthPoint, initialize, orbitArc, sceneCoordinates, stateAt, sunDirection,
} from "./orbit3d-model.js";
import { createOrbitScene, tint } from "./orbit3d-scene.js";
import { createStationModel } from "./orbit3d-station.js";
import { createTrackMap } from "./orbit3d-ground.js";

const byId = (id) => document.getElementById(id);
const formatCount = new Intl.NumberFormat("zh-CN");
const colors = ["#f7c473", "#65dadc", "#85b8ff", "#b5a5ff", "#f98f9a", "#c4e88a", "#eaa9f2", "#fa9c6f"];
const layerColors = ["#7095be", "#e88a75", "#6cbbb3"];
// 近景阈值沿用旧版：进入与退出之间留滞回区，避免滚轮在阈值上抖动。
const NEAR = { enter: 0.78, exit: 1.08, rearm: 0.95, halfHeight: 0.62, min: 0.2, pixels: 250, elevation: Math.PI / 6 };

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
const tiangongGroup = {
  key: "tiangong", label: "主角 · 中国空间站（天宫）", short: "天宫",
  color: "#f4f8ff", tint: tint("#f4f8ff"), shape: "station", model: "station",
};
const groups = payload.groups.map((source, index) => {
  const group = { key: source.key, label: source.label, date: source.date, color: colors[index], tint: tint(colors[index]) };
  group.objects = source.rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const totalDebris = groups.reduce((total, group) => total + group.objects.length, 0);

// 天宫三舱共用一组根数：组合体按 1 个点绘制，members 保留三舱 NORAD 以便详情与检索。
const tiangong = (() => {
  const rows = actorSource?.station?.rows || [];
  if (!rows.length) return null;
  const object = initialize(rows[0], actorSource.fields, tiangongGroup);
  object.name = "中国空间站（天宫）";
  object.members = rows.map((row) => ({ id: row[0], name: row[1], designation: row[2] }));
  object.keywords = `天宫 中国空间站 天和 问天 梦天 CSS TIANHE WENTIAN MENGTIAN ${object.members.map((member) => member.id).join(" ")}`;
  object.actor = true;
  object.model = tiangongGroup.model;
  return object;
})();

// 天宫与北斗的目录行仍留在 ORBIT_LAYERS 里，点层里按 NORAD 去重，避免与组合体重复计数。
const hiddenIds = new Set([
  ...(tiangong?.members || []).map((member) => member.id),
  ...(actorSource?.beidou?.groups || []).flatMap((group) => group.rows.map((row) => row[0])),
]);
function isVisibleCatalogRow(row) {
  return !hiddenIds.has(row[0]) && !/\bBEIDOU\b/i.test(row[1]);
}

const layers = window.ORBIT_LAYERS.groups.map((source, index) => {
  const group = {
    key: source.key, label: source.label, kind: source.kind, color: layerColors[index],
    tint: tint(layerColors[index]),
  };
  group.objects = source.rows
    .filter(isVisibleCatalogRow)
    .map((row) => initialize(row, payload.fields, group));
  return group;
});
const extraObjects = layers.reduce((total, group) => total + group.objects.length, 0);
const extraDebris = layers.find((group) => group.kind === "DEB").objects.length;
const layerLabels = { DEB: "碎片", "R/B": "火箭体", PAY: "在轨载荷" };
const layerControls = new Map();

const baseTime = Date.parse(payload.baseTime);
const view = byId("orbit-view");
const timeSlider = byId("time-slider");
const objectSearch = byId("object-search");
const searchResults = byId("search-results");
const marker = byId("object-marker");
const sceneMessage = byId("scene-message");
const stage = byId("stage");
const mapCanvas = byId("ground-view");
const scaleOverlay = byId("orbit-proportion");
const scaleOutline = byId("proportion-outline");
const scalePresets = byId("proportion-presets");
const dataStatus = {
  group: null, region: "all", maxAge: 48, selected: null, deselected: false, minutes: 0, tiangong: false,
  birthYear: null, widened: null,
};
const visibleKinds = new Set();
let results = [];
let searchable = [];
let selectedState;
let trackKey = "";
let profileData;
let playing = false;
let animationFrame = 0;
let lastUpdate = 0;
let pointerStart = null;
let scene;
let sceneReady = false;
let displayMode = "orbit";
let viewMode = "far";
let nearActor = null;
let model = null;
let modelTimer = 0;
let autoNear = true;
let nearReady = false;
let nearLockUntil = 0;
let nearView = null;
let farZoom = 1;
let nearButton;
let hudNode;
let hudScale;
let hudNote;
let hudModel = null;
let referenceAltitude = 35786;
let eventNote;
const updateMap = createTrackMap(mapCanvas, window.ORBIT_EARTH);

function labelTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function count(number) {
  return formatCount.format(number);
}

function superscript(value) {
  return String(value).replace(/-/g, "⁻").replace(/\d/g, (digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[digit]);
}

function formatMagnification(value) {
  if (value >= 1e8) return `约 ${(value / 1e8).toFixed(value >= 1e9 ? 0 : 1)} 亿倍`;
  if (value >= 1e4) return `约 ${(value / 1e4).toFixed(value >= 1e6 ? 0 : 1)} 万倍`;
  return `约 ${count(Math.round(value))} 倍`;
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

function setRulerAndMarker() {
  const perPixel = scene.kilometersPerPixel();
  const target = perPixel * 95;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((value) => value * magnitude >= target * 0.71);
  const distance = step * magnitude;
  byId("scale-ruler").querySelector("i").style.width = `${distance / perPixel}px`;
  text("ruler-number", `${count(distance)} km`);
  // 近景里模型占据画面中心，再叠一个标记只会挡住太阳翼。
  if (displayMode !== "orbit" || viewMode === "near" || !selectedState || !scene.unobstructed(selectedState.position)) {
    marker.hidden = true;
    return;
  }
  const point = scene.project(selectedState.position);
  marker.hidden = point.x < 12 || point.x > view.clientWidth - 12 || point.y < 12 || point.y > view.clientHeight - 12;
  marker.style.left = `${point.x}px`;
  marker.style.top = `${point.y}px`;
  marker.classList.toggle("flipped", point.x > view.clientWidth * 0.72);
}

// 近景按钮的可用性同时受视图模式与天宫开关约束：空地球和实际比例图里都不该推近。
function syncNearButton() {
  if (!nearButton) return;
  const near = viewMode === "near";
  nearButton.textContent = near ? "远景" : "近景";
  nearButton.title = near ? "返回远景：轨道视图" : "近景：按模型查看天宫（模型不按比例）";
  nearButton.setAttribute("aria-pressed", String(near));
  nearButton.disabled = !sceneReady || !tiangong || !dataStatus.tiangong || displayMode !== "orbit";
}

function syncStage() {
  const proportion = displayMode === "scale";
  stage.classList.toggle("is-proportion", proportion);
  scaleOverlay.hidden = !proportion;
  byId("orbit-demo").hidden = displayMode !== "orbit";
  text("stage-hint", displayMode === "ground"
    ? "虚线为此前半圈 · 实线为随后半圈 · 点为当前星下点"
    : viewMode === "near"
      ? "LVLH 姿态 · +X 沿速度 · +Z 指向地心 · 太阳翼对日定向"
      : "TEME · 拖动旋转 · 滚动缩放");
  syncNearButton();
}

function updateScaleReadout() {
  for (const button of scalePresets.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.altitude) === referenceAltitude));
  }
  const radius = EQUATOR_KM + referenceAltitude;
  const share = EQUATOR_KM / radius * 100;
  text("proportion-earth-diameter", `${count(Math.round(EQUATOR_KM * 2))} km`);
  text("proportion-orbit-diameter", `${count(Math.round(radius * 2))} km`);
  text("proportion-share", `${share.toFixed(1)}%`);
  byId("proportion-fill").style.width = `${share}%`;
}

function fitScale() {
  const shortSide = Math.min(view.clientWidth, view.clientHeight);
  const frameWidth = Math.max(1, Math.min(view.clientWidth - 28, view.clientHeight - 140));
  scene.fit(referenceAltitude, referenceAltitude, Math.max(1.18, shortSide / frameWidth));
  scene.setZoomRange(0.5, scene.halfShort() / 0.24);
}

// ---- 近景模型：屏幕空间恒定像素尺寸，HUD 明写放大倍数与"不按比例" ----
const modelCache = new Map();
function modelFor(kind = "station") {
  if (!modelCache.has(kind)) modelCache.set(kind, createStationModel());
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
  if (viewMode !== "near" || !model || !nearActor?.state) return;
  const frame = nearFrame(nearActor);
  scene.updateModelFrame(frame.position, frame.basis);
  const sun = v.unit(sunDirection(baseTime + dataStatus.minutes * MINUTE));
  model.update([v.dot(sun, frame.basis.x), v.dot(sun, frame.basis.y), v.dot(sun, frame.basis.z)]);
}

function enterNear(actor = tiangong) {
  if (!sceneReady || !actor || actor !== tiangong || displayMode !== "orbit" || !dataStatus.tiangong || !actor.state) return;
  if (viewMode === "near" && nearActor === actor) return;
  const next = modelFor(actor.model);
  if (viewMode === "far") farZoom = scene.view().zoom;
  // 上一次退出排了清空模型的定时器；重进时先撤销，否则会把新模型一起清掉。
  clearTimeout(modelTimer);
  model = next;
  nearActor = actor;
  viewMode = "near";
  // 镜头落位之前不判定退出：慢帧下补间可能跨过锁定期，但相机还没推近。
  nearReady = false;
  nearLockUntil = performance.now() + 4000;
  dataStatus.selected = actor;
  dataStatus.deselected = false;
  update();
  const frame = nearFrame(actor);
  scene.writeModels([{ node: next.node, position: frame.position, basis: frame.basis, pixels: NEAR.pixels, span: next.span }]);
  scene.setModelFade(0);
  scene.setModelFade(1, true);
  nearView = {
    target: frame.position, direction: frame.direction, distance: 24,
    zoom: scene.zoomForHalfHeight(NEAR.halfHeight), halfHeight: NEAR.halfHeight,
  };
  scene.flyTo(nearView, 760, () => {
    nearReady = true;
    if (viewMode === "near" && nearActor === actor) scene.setZoomRange(NEAR.min, NEAR.exit);
  });
  syncModel();
  syncHud();
  syncStage();
}

function exitNear({ instant = false } = {}) {
  if (viewMode !== "near") return;
  viewMode = "far";
  nearActor = null;
  autoNear = false;
  nearReady = false;
  nearView = null;
  model = null;
  scene.setModelFade(0, !instant);
  clearTimeout(modelTimer);
  modelTimer = setTimeout(() => scene.writeModels([]), instant ? 0 : 320);
  syncHud();
  if (instant) {
    // 进入近景的补间可能还没落位；先把镜头补间取消，再恢复远景观测范围。
    scene.cancelFly?.();
    applyZoomRange();
    return syncStage();
  }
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
  if (!sceneReady || displayMode !== "orbit" || !tiangong || !dataStatus.tiangong) return;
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
  if (!autoNear || half > NEAR.enter || !tiangong.state) return;
  const point = scene.project(tiangong.state.position);
  const { width, height } = scene.size();
  const centred = Math.abs(point.x - width / 2) < width * 0.3 && Math.abs(point.y - height / 2) < height * 0.3;
  if (centred && scene.unobstructed(tiangong.state.position)) enterNear(tiangong);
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

function applyZoomRange() {
  if (!sceneReady) return;
  if (viewMode === "near") scene.setZoomRange(NEAR.min, NEAR.exit);
  else scene.setZoomRange(0.5, scene.halfShort() / 0.24);
}

function onFrame() {
  setRulerAndMarker();
  syncHud();
  syncNearMode();
  if (displayMode !== "scale") return;
  const center = scene.project({ x: 0, y: 0, z: 0 });
  const diameter = (EQUATOR_KM + referenceAltitude) * 2 / scene.kilometersPerPixel();
  scaleOutline.style.left = `${center.x}px`;
  scaleOutline.style.top = `${center.y}px`;
  scaleOutline.style.width = `${diameter}px`;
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
  byId("object-details").hidden = !object;
  byId("object-placeholder").hidden = Boolean(object);
  byId("locate-object").disabled = !state;
  if (!object) return;
  const subpoint = state && earthPoint(state.position, angle);
  const degrees = (radians) => (radians * 180 / Math.PI).toFixed(2);
  const epochOffset = (time - object.epoch) / HOUR;
  text("object-type", object.group.label);
  byId("object-type").style.color = object.group.color;
  text("object-name", object === tiangong ? "天宫" : object.name);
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
  text("marker-label", object === tiangong ? `天宫 · ${object.id}` : `NORAD ${object.id}`);
  marker.style.setProperty("--marker-color", object.group.color);
  byId("object-source").href = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${object.id}&FORMAT=CSV`;
}

function updateTracks(time) {
  const selected = dataStatus.selected;
  const trackTime = Math.floor(time / MINUTE) * MINUTE;
  const key = [trackTime, selected?.id ?? "-", dataStatus.tiangong ? tiangong?.id ?? "t" : "-"].join(":");
  if (key === trackKey) return;
  trackKey = key;
  const tracks = [];
  // order 3.6 而不是 2：点云的 renderOrder 是 3 且 depthWrite=false，轨道线画在 2
  // 会被压在一万多个点下面（远景观测区域里根本看不见）。轨道是本页的读图对象，
  // 必须压在点云之上；地球仍然能挡住它背面的一半（线的 depthTest 打开）。
  const TRACK_ORDER = 3.6;
  // 天宫"开着"就该有线：它不是选中态的附属品，而是"天宫"开关承诺的画面内容。
  // 只有它自己就是当前选中时才不重复画（下面按选中色画一条更亮的）。
  // selected 为 null（用户点空白取消选中）时也同样保留这条白轨。
  if (dataStatus.tiangong && tiangong && selected !== tiangong) {
    tracks.push({ arc: orbitArc(tiangong, trackTime, 720), color: tiangong.group.color, opacity: 0.8, order: TRACK_ORDER });
  }
  const orbit = selected ? orbitArc(selected, trackTime, 720) : [];
  if (selected) tracks.push({ arc: orbit, color: selected.group.color, opacity: 0.92, order: TRACK_ORDER });
  scene.writeTracks(tracks);
  profileData = [orbit, selected, trackTime];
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

function update({ refit = false, relocate = false, selectFragment = false } = {}) {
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
    if (group.counter) group.counter.textContent = count(objects.length);
    group.button?.classList.toggle("empty", !objects.length);
    return { group, objects };
  });
  const active = lists.filter(({ group }) => {
    const kind = group.kind || "DEB";
    return visibleKinds.has(kind) && (kind !== "DEB" || !dataStatus.group || dataStatus.group === group.key);
  });
  const focused = dataStatus.group && lists.find(({ group }) => group.key === dataStatus.group);
  const fragments = active.flatMap(({ objects }) => objects);
  const debrisCount = fragments.reduce((total, { object }) => total + Number(!object.group.kind || object.group.kind === "DEB"), 0);
  // 天宫不受区域与历元窗口筛选：组合体始终在地球附近，旧版主角也按同一口径常驻。
  const tiangongState = tiangong ? stateAt(tiangong, time) : null;
  if (tiangongState) tiangong.state = tiangongState;
  const tiangongSample = tiangongState ? [{ object: tiangong, state: tiangongState }] : [];
  const visibleTiangong = dataStatus.tiangong ? tiangongSample : [];
  searchable = lists.flatMap(({ objects }) => objects).concat(tiangongSample);
  results = visibleTiangong.concat(fragments);
  for (const [kind, control] of layerControls) {
    const available = lists.filter(({ group }) => (group.kind || "DEB") === kind)
      .reduce((sum, { objects }) => sum + objects.length, 0);
    // 天宫的目录行已从载荷层剔除，这里补回 1 个组合体。只在"天宫"打开时补，
    // 否则计数器会比画面上多 1 个——这一页的读数必须与画面数得一致。
    control.counter.textContent = count(available + (kind === "PAY" && dataStatus.tiangong ? 1 : 0));
  }
  if (selectFragment && focused?.objects.length) {
    dataStatus.selected = focused.objects[Math.floor(focused.objects.length / 2)].object;
    dataStatus.deselected = false;
  }
  // 取消选中要能存住：results 为空或当前物体被筛掉时保持 null，不再回落到 results[0]。
  // 其余情况沿用旧口径：当前物体不在结果里时退到第一个可见物体。
  const selected = dataStatus.deselected
    ? results.find(({ object }) => object === dataStatus.selected) || null
    : results.find(({ object }) => object === dataStatus.selected) || results[0];
  dataStatus.selected = selected?.object || null;
  selectedState = selected?.state || null;
  stage.classList.toggle("is-empty-orbit", displayMode === "orbit" && !results.length);
  text("overview-debris", count(results.length));
  const visibleEvents = active.filter(({ group, objects }) => !group.kind && objects.length).length;
  text("overview-events", `${visibleEvents} / ${groups.length}`);
  const birthNote = dataStatus.birthYear === null ? "" : ` · 碎片分离年 ≤ ${dataStatus.birthYear}`;
  text("coverage-note", `图层 ${count(results.length)} 个物体（碎片 ${count(debrisCount)} · 天宫 ${visibleTiangong.length ? 1 : 0}）${birthNote}`
      + ` · 已匹配 ${count(totalDebris + extraDebris)} 枚碎片 · SATCAT ${payload.snapshot}`);
  const notes = focused && !focused.objects.length ? [explainEmpty(focused.group, time)] : [];
  if (dataStatus.widened) notes.unshift(`「${dataStatus.widened}」位于高轨，已切换到全部高度。`);
  eventNote.hidden = notes.length === 0;
  eventNote.textContent = notes.join(" ");
  byId("focused-event").hidden = !focused;
  if (focused) {
    text("focused-event", `${focused.group.label} · ${focused.group.date} · 快照可见 ${count(focused.objects.length)} 枚`);
  }
  if (!sceneReady && displayMode !== "ground") {
    setMessage("三维渲染不可用，可切换到地面轨迹。");
  } else if (displayMode === "orbit") {
    const emptyHint = visibleKinds.size || dataStatus.tiangong
      ? "当前筛选下暂无可绘制的物体或轨道。"
      : "点击图层添加物体，或选择左侧的碎裂事件。";
    setMessage(results.length ? "" : emptyHint);
  } else {
    setMessage(displayMode === "ground" && !selected ? "选择图层或事件后可查看物体的地面轨迹。" : "");
  }
  text("time-stamp", labelTime(time));
  timeSlider.value = Math.round(dataStatus.minutes);
  timeSlider.setAttribute("aria-valuetext", labelTime(time) + " UTC");
  scene.orientEarth(angle, sunDirection(time));
  // 近景里重取景会把相机从模型上拽走；此时只更新时间，不重设远景观测范围。
  if (refit && displayMode !== "scale" && viewMode !== "near") {
    const envelope = results.reduce((highest, { object, state }) => Math.max(highest, object.apo,
      Math.hypot(state.position.x, state.position.y, state.position.z) - EQUATOR_KM), 500);
    scene.fit(envelope, dataStatus.region === "all" && !dataStatus.group ? 38000 : undefined);
    applyZoomRange();
  }
  scene.writePoints(results, dataStatus.selected, Boolean(dataStatus.group));
  updateDetails(dataStatus.selected, selectedState, angle, time);
  updateTracks(time);
  updateMap(dataStatus.selected, selectedState, time);
  syncModel();
  if (relocate && displayMode !== "scale" && selectedState) scene.lookFrom(selectedState.position);
}

function cameraHome() {
  const angle = earthAngle(baseTime + dataStatus.minutes * MINUTE) + 55 * Math.PI / 180;
  scene.lookFrom({ x: Math.cos(angle), y: Math.sin(angle), z: 0.48 });
}

function setSelected(object, relocate = false) {
  // 显式选中 = 用户重新建立了选择意图，取消选中的标志到此为止。
  dataStatus.selected = object;
  dataStatus.deselected = false;
  update({ relocate });
}

// 点空白 / Esc 的取消选中入口：update() 在 deselected 为真时不会回落到 results[0]。
function clearSelection() {
  dataStatus.deselected = true;
  dataStatus.selected = null;
  update();
}

function ensureVisible(object) {
  if (!sceneReady || !object || displayMode !== "orbit" || viewMode === "near") return;
  const state = results.find(({ object: candidate }) => candidate === object)?.state;
  if (!state) return;
  const point = scene.project(state.position);
  const { width, height } = scene.size();
  if (point.x > 24 && point.x < width - 24 && point.y > 24 && point.y < height - 24) return;
  update({ refit: true, relocate: true });
}

function syncLayerControls() {
  for (const [kind, control] of layerControls) {
    control.input.checked = visibleKinds.has(kind);
  }
  for (const button of byId("orbit-demo").querySelectorAll("[data-orbit-layer]")) {
    button.setAttribute("aria-pressed", String(visibleKinds.has(button.dataset.orbitLayer)));
  }
  for (const event of groups) {
    event.button.setAttribute("aria-pressed", String(event.key === dataStatus.group));
  }
  byId("all-events").setAttribute("aria-pressed", String(visibleKinds.has("DEB") && !dataStatus.group));
  byId("show-tiangong").setAttribute("aria-pressed", String(dataStatus.tiangong));
  byId("clear-orbit").disabled = !visibleKinds.size && !dataStatus.tiangong;
  syncNearButton();
}

function refreshLayers(selectFragment = false) {
  syncLayerControls();
  closeSearch();
  update({ refit: true, selectFragment });
}

// 天宫是独立开关：载荷按钮只负责"顺带打开"，关闭载荷不会把天宫一起关掉。
function setTiangong(on, { refresh = true, select = false } = {}) {
  dataStatus.tiangong = Boolean(on);
  if (dataStatus.tiangong) {
    // select=true 是"点载荷"那条路径：按用户口径，点载荷后默认就选中天宫。
    // 单独点"天宫"开关时不抢用户正在看的其它物体。
    if (tiangong && (select || !dataStatus.selected || dataStatus.selected === tiangong)) {
      dataStatus.selected = tiangong;
      dataStatus.deselected = false;
    }
  } else {
    if (viewMode === "near") exitNear({ instant: true });
    // 退近景的补间也可能在跑；这里一并取消，避免它把镜头从新视图上拽走。
    scene.cancelFly?.();
    if (dataStatus.selected === tiangong) dataStatus.selected = null;
  }
  if (refresh) refreshLayers();
}

function setLayer(kind, visible) {
  if (visible) visibleKinds.add(kind);
  else visibleKinds.delete(kind);
  if (kind === "DEB" && !visible) {
    dataStatus.group = null;
    dataStatus.widened = null;
  }
  // 打开载荷时天宫随之出现并成为默认选中；用户之后仍可用"天宫"按钮单独关掉它。
  if (kind === "PAY" && visible) setTiangong(true, { select: true, refresh: false });
  refreshLayers();
}

function setGroup(key) {
  const group = groups.find((candidate) => candidate.key === key);
  if (group && dataStatus.group === group.key) {
    setLayer("DEB", false);
    return;
  }
  dataStatus.group = group?.key || null;
  dataStatus.widened = null;
  if (group) {
    visibleKinds.add("DEB");
    if (group.objects.every((object) => !passesRegion(object))) {
      dataStatus.region = "all";
      dataStatus.widened = group.label;
      syncRegion();
    }
  }
  if (viewMode === "near") exitNear({ instant: true });
  scene.cancelFly?.();
  refreshLayers(Boolean(group));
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
    button.addEventListener("click", () => {
      activateView("orbit");
      setGroup(group.key);
    });
    group.button = button;
    byId("event-list").append(button);
  }
  byId("all-events").addEventListener("click", () => {
    activateView("orbit");
    dataStatus.group = null;
    dataStatus.widened = null;
    setLayer("DEB", true);
  });
  eventNote = document.createElement("p");
  eventNote.className = "hint catalog-note";
  eventNote.hidden = true;
  byId("event-list").after(eventNote);

  for (const [kind, name] of Object.entries(layerLabels)) {
    const label = document.createElement("label");
    label.className = "layer-row";
    label.style.setProperty("--layer-color", layers.find((group) => group.kind === kind).color);
    const input = document.createElement("input");
    input.type = "checkbox";
    const caption = document.createElement("span");
    caption.textContent = name;
    const counter = document.createElement("span");
    counter.className = "event-count mono";
    label.append(input, caption, counter);
    byId("catalog-layers").append(label);
    layerControls.set(kind, { input, counter });
    input.addEventListener("change", () => setLayer(kind, input.checked));
  }
}

function closeSearch() {
  searchResults.hidden = true;
  objectSearch.setAttribute("aria-expanded", false);
}

function matches(object, query) {
  return [object.name, object.id, object.designation, object.keywords].join(" ").toUpperCase().includes(query);
}

function search() {
  const query = objectSearch.value.trim().toUpperCase();
  if (!query) return closeSearch();
  const candidates = searchable.filter(({ object }) => matches(object, query));
  candidates.sort((a, b) => Number(String(b.object.id) === query) - Number(String(a.object.id) === query));
  searchResults.replaceChildren();
  for (const { object } of candidates.slice(0, 6)) {
    const button = document.createElement("button");
    button.textContent = object === tiangong ? "天宫 · 中国空间站" : object.name;
    const extra = document.createElement("span");
    extra.textContent = `NORAD ${object.id}${object === tiangong ? " · 主角" : ""}`;
    button.append(extra);
    button.addEventListener("click", () => {
      objectSearch.value = object.id;
      closeSearch();
      if (object === tiangong) {
        activateView("orbit");
        dataStatus.tiangong = true;
        dataStatus.selected = tiangong;
        dataStatus.deselected = false;
        syncLayerControls();
        update({ refit: true, relocate: true });
        ensureVisible(tiangong);
        return;
      }
      const kind = object.group.kind || "DEB";
      if (kind === "DEB" && dataStatus.group && dataStatus.group !== object.group.key) {
        dataStatus.group = null;
        dataStatus.widened = null;
      }
      visibleKinds.add(kind);
      syncLayerControls();
      dataStatus.selected = object;
      dataStatus.deselected = false;
      update({ refit: true, relocate: true });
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

function localPoint(event) {
  const bounds = view.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function pick(event) {
  if (displayMode !== "orbit") return;
  const { x, y } = localPoint(event);
  // 天宫是这一页的主角，但组合体只画一个点，和上万个碎片挤在一起时按统一半径几乎点不中。
  // 先单独按 26 px 判定；命中就直接返回，不再拿它去和其它物体比较分数。
  if (tiangong && dataStatus.tiangong && tiangong.state) {
    const point = scene.project(tiangong.state.position);
    if (Math.hypot(x - point.x, y - point.y) <= 26 && scene.unobstructed(tiangong.state.position)) {
      setSelected(tiangong);
      return;
    }
  }
  let best = null, score = Infinity;
  for (const item of results) {
    const point = scene.project(item.state.position);
    const distance = Math.hypot(x - point.x, y - point.y);
    // 9 px 对密集点云来说太苛刻；12 px 让普通碎片也更容易点中。
    if (distance <= 12 && distance + point.depth * 1.6 < score && scene.unobstructed(item.state.position)) {
      best = item.object;
      score = distance + point.depth * 1.6;
    }
  }
  if (best) setSelected(best);
  // 没命中任何东西 = 点空白，取消选中。之前这里什么都不做，选中永远回落到 results[0]。
  else clearSelection();
}

// 双击天宫附近直接进近景：判定半径比单击更宽（60 px），作为“点不中”时的兜底入口。
function nearTiangong(event) {
  // 没有投影点就无从判断“附近”，也绝不因为一次随手的双击把天宫打开。
  if (displayMode !== "orbit" || !tiangong?.state) return;
  const { x, y } = localPoint(event);
  const point = scene.project(tiangong.state.position);
  if (Math.hypot(x - point.x, y - point.y) > 60) return;
  // 先亮出天宫再选中，避免 enterNear 因 dataStatus.tiangong 为 false 直接返回。
  if (!dataStatus.tiangong) setTiangong(true);
  setSelected(tiangong);
  enterNear(tiangong);
}

function activateView(mode) {
  if (mode === displayMode || (mode === "scale" && !sceneReady)) return;
  const ground = mode === "ground";
  const proportion = mode === "scale";
  const refit = displayMode === "scale";
  displayMode = mode;
  // 近景只属于轨道视图：切到实际比例图或地面轨迹时立刻收掉模型与 HUD。
  if (mode !== "orbit") {
    exitNear({ instant: true });
    scene.cancelFly?.();
    if (mode === "ground") applyZoomRange();
  }
  for (const button of byId("stage-views").children) button.setAttribute("aria-pressed", String(button.dataset.view === mode));
  mapCanvas.hidden = !ground;
  view.classList.toggle("orbit-hidden", ground);
  view.tabIndex = ground ? -1 : 0;
  view.setAttribute("aria-label", proportion
    ? "地球与参考高度圈的同尺度对比。使用方向键旋转，加减键缩放。"
    : "可旋转和缩放的三维地球和轨道。使用方向键旋转，加减键缩放；双击天宫附近进入近景，点击空白处取消选中。");
  byId("stage-actions").hidden = ground;
  byId("scale-ruler").hidden = ground;
  closeSearch();
  syncStage();
  scene.setOrbitVisible(!proportion);
  if (proportion) {
    updateScaleReadout();
    fitScale();
  }
  update({ refit });
}

function initControls() {
  byId("stage-views").addEventListener("click", (event) => {
    if (event.target.dataset.view) activateView(event.target.dataset.view);
  });
  scalePresets.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-altitude]");
    if (!button) return;
    referenceAltitude = Number(button.dataset.altitude);
    updateScaleReadout();
    fitScale();
  });
  byId("region").addEventListener("click", (event) => {
    const mode = event.target.dataset.region;
    if (!mode || mode === dataStatus.region) return;
    dataStatus.region = mode;
    dataStatus.widened = null;
    syncRegion();
    closeSearch();
    update({ refit: true });
  });
  byId("orbit-demo").addEventListener("click", (event) => {
    const button = event.target.closest("[data-orbit-layer]");
    if (!button) return;
    const kind = button.dataset.orbitLayer;
    setLayer(kind, !visibleKinds.has(kind));
  });
  byId("show-tiangong").addEventListener("click", () => {
    activateView("orbit");
    setTiangong(!dataStatus.tiangong);
  });
  byId("clear-orbit").addEventListener("click", () => {
    visibleKinds.clear();
    dataStatus.group = null;
    dataStatus.widened = null;
    setTiangong(false, { refresh: false });
    refreshLayers();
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
    scene.cancelFly?.();
    cameraHome();
    if (displayMode === "scale") fitScale();
    else update({ refit: true });
  });
  byId("locate-object").addEventListener("click", () => {
    if (!selectedState) return;
    activateView("orbit");
    exitNear({ instant: true });
    scene.cancelFly?.();
    applyZoomRange();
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
  // 双击的第一下会先走 pointerup → pick()，可能选中天宫或邻近碎片；这里再覆盖为天宫并进近景。
  view.addEventListener("dblclick", nearTiangong);
  view.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: [-0.14, 0], ArrowRight: [0.14, 0], ArrowUp: [0, -0.14], ArrowDown: [0, 0.14] };
    if (event.key in moves) {
      event.preventDefault();
      scene.rotate(...moves[event.key]);
    } else if (event.key === "+" || event.key === "-" || event.key === "=") {
      event.preventDefault();
      scene.zoom(event.key === "-" ? 1 / 1.23 : 1.23);
    } else if (event.key === "Escape") {
      // Esc 同时承担“退出近景”和“取消选中”；远景下第二句才是有效动作。
      exitNear();
      clearSelection();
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

function initStageControls() {
  nearButton = document.createElement("button");
  nearButton.id = "near-toggle";
  nearButton.type = "button";
  nearButton.addEventListener("click", () => {
    if (viewMode === "near") exitNear();
    else if (tiangong && dataStatus.tiangong) enterNear(tiangong);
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

// 无 WebGL 时降级：侧栏、详情与地面轨迹照常工作，三维区给出文字说明而不是白屏。
function fallbackScene() {
  const noop = () => {};
  return {
    writePoints: noop, writeTracks: noop, writeModels: noop, updateModelFrame: noop,
    setModelFade: noop, warmModels: noop, setOrbitVisible: noop, requestRender: noop,
    zoom: noop, rotate: noop, orientEarth: noop, fit: noop, lookFrom: noop,
    applyView: noop, setZoomRange: noop, flyTo: noop,
    project: () => ({ x: -999, y: -999, depth: 2 }), unobstructed: () => false,
    kilometersPerPixel: () => 1, viewHalfHeight: () => 1, halfShort: () => 1,
    cameraRange: () => 20, zoomForHalfHeight: () => 1, size: () => ({ width: 1, height: 1 }),
    view: () => ({ target: [0, 0, 0], direction: [0, 0, 1], distance: 20, zoom: 1 }),
  };
}

buildStars();
try {
  scene = createOrbitScene(view, window.ORBIT_EARTH, totalDebris + extraObjects + (tiangong ? 1 : 0), onFrame);
  sceneReady = true;
} catch (error) {
  console.warn(error);
  scene = fallbackScene();
  byId("stage-views").querySelector('[data-view="scale"]').disabled = true;
}
initEvents();
initStageControls();
initControls();
syncStage();
if (sceneReady) {
  cameraHome();
  // 首屏之后预编译模型材质，第一次进入近景时不再卡顿。
  if (tiangong) {
    setTimeout(() => {
      try {
        scene.warmModels([modelFor("station").node]);
      } catch (error) {
        console.warn(error);
      }
    }, 1200);
  }
}
const params = new URLSearchParams(location.search);
const year = Number(params.get("by"));
const cut = Number.isInteger(year) && year >= 1957 && year <= 2026 ? year : null;
setBirthYear(cut);
if (cut !== null) visibleKinds.add("DEB");
byId("year-cut").open = cut !== null;
syncRegion();
setGroup(params.get("event"));

// 自检出口：与 04 页 window.Profile3DPanel 的做法一致，保留在 bundle 里便于复现近景与选中状态。
window.Orbit3DDebug = {
  state() {
    const selected = dataStatus.selected;
    return {
      displayMode,
      viewMode,
      tiangongOn: dataStatus.tiangong,
      deselected: dataStatus.deselected,
      selected: selected ? { id: selected.id, name: selected.name, isTiangong: selected === tiangong } : null,
      resultCount: results.length,
      firstResult: results[0]?.object.id ?? null,
      tiangongInResults: results.some(({ object }) => object === tiangong),
      detailName: byId("object-name").textContent,
      coverage: byId("coverage-note").textContent,
      nearButton: nearButton
        ? { text: nearButton.textContent, disabled: nearButton.disabled, pressed: nearButton.getAttribute("aria-pressed") }
        : null,
      hud: hudNode ? { hidden: hudNode.hidden, scale: hudScale.textContent, note: hudNote.textContent } : null,
      modelActive: Boolean(model),
      halfHeight: sceneReady ? scene.viewHalfHeight() : null,
    };
  },
  enterNear() {
    if (!tiangong) return false;
    if (!dataStatus.tiangong) {
      dataStatus.tiangong = true;
      syncLayerControls();
      update({ refit: true });
    }
    enterNear(tiangong);
    return viewMode === "near";
  },
  exitNear(instant = true) {
    exitNear({ instant });
  },
  setTiangong(on) {
    setTiangong(Boolean(on));
  },
  selectTiangong() {
    if (!tiangong) return false;
    dataStatus.tiangong = true;
    dataStatus.selected = tiangong;
    dataStatus.deselected = false;
    syncLayerControls();
    update({ refit: true, relocate: true });
    return true;
  },
  // 供 CDP 自检复现“点空白取消选中”，避免只能靠屏幕坐标碰运气。
  deselect() {
    clearSelection();
    return dataStatus.deselected && dataStatus.selected === null;
  },
  scene: () => scene,
  tiangongState: () => (tiangong?.state ? { position: tiangong.state.position, speed: tiangong.state.speed } : null),
};
