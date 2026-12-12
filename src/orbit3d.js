import {
  EQUATOR_KM, HOUR, MINUTE, earthAngle, earthPoint, initialize, orbitArc, stateAt, sunDirection,
} from "./orbit3d-model.js";
import { createOrbitScene, tint } from "./orbit3d-scene.js";
import { createTrackMap } from "./orbit3d-ground.js";

const byId = (id) => document.getElementById(id);
const formatCount = new Intl.NumberFormat("zh-CN");
const colors = ["#f7c473", "#65dadc", "#85b8ff", "#b5a5ff", "#f98f9a", "#c4e88a", "#eaa9f2", "#fa9c6f"];
const layerColors = ["#7095be", "#e88a75", "#6cbbb3"];

const payload = window.ORBIT3D;
const years = window.ORBIT_BIRTH_YEARS;
const specialCatalog = window.ORBIT_ACTORS;
const stationGroup = { label: "轨道参照 · 国际空间站", color: "#f4f8ff", tint: tint("#f4f8ff") };
const groups = payload.groups.map((source, index) => {
  const group = { key: source.key, label: source.label, date: source.date, color: colors[index], tint: tint(colors[index]) };
  group.objects = source.rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const station = initialize(payload.station, payload.fields, stationGroup);
const totalDebris = groups.reduce((total, group) => total + group.objects.length, 0);

// 同一空间站只计一个点。天宫与北斗从当前图谱的点层中排除。
const hiddenIds = new Set([
  station.id,
  ...(specialCatalog?.station?.rows || []).map((row) => row[0]),
  ...(specialCatalog?.beidou?.groups || []).flatMap((group) => group.rows.map((row) => row[0])),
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
  group: null, region: "all", maxAge: 48, selected: null, minutes: 0, trails: false, birthYear: null, widened: null,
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
let referenceAltitude = 35786;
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

function setRulerAndMarker() {
  const perPixel = scene.kilometersPerPixel();
  const target = perPixel * 95;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((value) => value * magnitude >= target * 0.71);
  const distance = step * magnitude;
  byId("scale-ruler").querySelector("i").style.width = `${distance / perPixel}px`;
  text("ruler-number", `${count(distance)} km`);
  if (displayMode !== "orbit" || !selectedState || !scene.unobstructed(selectedState.position)) {
    marker.hidden = true;
    return;
  }
  const point = scene.project(selectedState.position);
  marker.hidden = point.x < 12 || point.x > view.clientWidth - 12 || point.y < 12 || point.y > view.clientHeight - 12;
  marker.style.left = `${point.x}px`;
  marker.style.top = `${point.y}px`;
  marker.classList.toggle("flipped", point.x > view.clientWidth * 0.72);
}

function syncStage() {
  const proportion = displayMode === "scale";
  stage.classList.toggle("is-proportion", proportion);
  scaleOverlay.hidden = !proportion;
  byId("orbit-demo").hidden = displayMode !== "orbit";
  text("stage-hint", displayMode === "ground"
    ? "虚线为此前半圈 · 实线为随后半圈 · 点为当前星下点"
    : "TEME · 拖动旋转 · 滚动缩放");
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

function onFrame() {
  setRulerAndMarker();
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
  text("object-name", object === station ? "国际空间站" : object.name);
  text("object-id", `NORAD ${object.id} · ${object.designation}`);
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
  byId("object-source").href = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${object.id}&FORMAT=CSV`;
}

function referenceObjects(active, lists) {
  if (!dataStatus.trails) return [];
  const pointLayers = active.length ? active : lists.filter(({ group }) => group.kind);
  const samples = [];
  for (const { objects } of pointLayers) {
    const limit = Math.min(objects.length, active.length ? 3 : 1);
    for (let i = 0; i < limit; i++) {
      samples.push(objects[Math.floor((i + 0.5) * objects.length / limit)].object);
    }
  }
  return samples;
}

function updateTracks(time, references) {
  const selected = dataStatus.selected;
  const trackTime = Math.floor(time / MINUTE) * MINUTE;
  const key = [trackTime, selected?.id, dataStatus.trails, ...references.map((object) => object.id)].join(":");
  if (key === trackKey) return;
  trackKey = key;
  const orbit = selected ? orbitArc(selected, trackTime, 720) : [];
  if (dataStatus.trails) {
    const lines = references.filter((object) => object !== selected).map((object) => ({
      arc: orbitArc(object, trackTime, 720), color: object.group.color, opacity: 0.54, order: 2,
    }));
    if (selected) lines.push({ arc: orbit, color: selected.group.color, opacity: 0.92, order: 2 });
    scene.writeTracks(lines);
  } else {
    scene.writeTracks([]);
  }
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
  const stationState = stateIfFresh(station, time);
  const stationSample = stationState ? [{ object: station, state: stationState }] : [];
  searchable = lists.flatMap(({ objects }) => objects).concat(stationSample);
  results = visibleKinds.has("PAY") ? fragments.concat(stationSample) : fragments;
  for (const [kind, control] of layerControls) {
    const available = lists.filter(({ group }) => (group.kind || "DEB") === kind)
      .reduce((sum, { objects }) => sum + objects.length, 0);
    control.counter.textContent = count(available + (kind === "PAY" ? stationSample.length : 0));
  }
  if (selectFragment && focused?.objects.length) {
    dataStatus.selected = focused.objects[Math.floor(focused.objects.length / 2)].object;
  }
  const selected = results.find(({ object }) => object === dataStatus.selected) || results[0];
  dataStatus.selected = selected?.object || null;
  selectedState = selected?.state || null;
  const references = referenceObjects(active, lists);
  stage.classList.toggle("is-empty-orbit", displayMode === "orbit" && !results.length && !references.length);
  text("overview-debris", count(results.length));
  const visibleEvents = active.filter(({ group, objects }) => !group.kind && objects.length).length;
  text("overview-events", `${visibleEvents} / ${groups.length}`);
  const birthNote = dataStatus.birthYear === null ? "" : ` · 碎片分离年 ≤ ${dataStatus.birthYear}`;
  text("coverage-note", `图层 ${count(results.length)} 个物体（碎片 ${count(debrisCount)} · 国际空间站 ${visibleKinds.has("PAY") && stationState ? 1 : 0}）${birthNote}`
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
    const emptyHint = visibleKinds.size || dataStatus.trails
      ? "当前筛选下暂无可绘制的物体或轨道。"
      : "点击图层添加物体，或选择左侧的碎裂事件。";
    setMessage(results.length || references.length ? "" : emptyHint);
  } else {
    setMessage(displayMode === "ground" && !selected ? "选择图层或事件后可查看物体的地面轨迹。" : "");
  }
  text("time-stamp", labelTime(time));
  timeSlider.value = Math.round(dataStatus.minutes);
  timeSlider.setAttribute("aria-valuetext", labelTime(time) + " UTC");
  scene.orientEarth(angle, sunDirection(time));
  if (refit && displayMode !== "scale") {
    const envelope = results.reduce((highest, { object, state }) => Math.max(highest, object.apo,
      Math.hypot(state.position.x, state.position.y, state.position.z) - EQUATOR_KM), 500);
    const farthest = Math.max(envelope, ...references.map((object) => object.apo));
    scene.fit(farthest, dataStatus.region === "all" && !dataStatus.group ? 38000 : undefined);
    if (sceneReady) scene.setZoomRange(0.5, scene.halfShort() / 0.24);
  }
  scene.writePoints(results, dataStatus.selected, Boolean(dataStatus.group));
  updateDetails(dataStatus.selected, selectedState, angle, time);
  updateTracks(time, references);
  updateMap(dataStatus.selected, selectedState, time);
  if (relocate && displayMode !== "scale" && selectedState) scene.lookFrom(selectedState.position);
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
  if (!sceneReady || !object || displayMode !== "orbit") return;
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
  byId("show-trails").setAttribute("aria-pressed", String(dataStatus.trails));
  byId("clear-orbit").disabled = !visibleKinds.size && !dataStatus.trails;
}

function refreshLayers(selectFragment = false) {
  syncLayerControls();
  closeSearch();
  update({ refit: true, selectFragment });
}

function setLayer(kind, visible) {
  if (visible) visibleKinds.add(kind);
  else visibleKinds.delete(kind);
  if (kind === "DEB" && !visible) {
    dataStatus.group = null;
    dataStatus.widened = null;
  }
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
  return [object.name, object.id, object.designation, object === station ? "国际空间站" : ""]
    .join(" ").toUpperCase().includes(query);
}

function search() {
  const query = objectSearch.value.trim().toUpperCase();
  if (!query) return closeSearch();
  const candidates = searchable.filter(({ object }) => matches(object, query));
  candidates.sort((a, b) => Number(String(b.object.id) === query) - Number(String(a.object.id) === query));
  searchResults.replaceChildren();
  for (const { object } of candidates.slice(0, 6)) {
    const button = document.createElement("button");
    button.textContent = object === station ? "国际空间站" : object.name;
    const extra = document.createElement("span");
    extra.textContent = `NORAD ${object.id}`;
    button.append(extra);
    button.addEventListener("click", () => {
      objectSearch.value = object.id;
      closeSearch();
      const kind = object === station ? "PAY" : object.group.kind || "DEB";
      if (kind === "DEB" && dataStatus.group && dataStatus.group !== object.group.key) {
        dataStatus.group = null;
        dataStatus.widened = null;
      }
      visibleKinds.add(kind);
      syncLayerControls();
      dataStatus.selected = object;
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

function pick(event) {
  if (displayMode !== "orbit") return;
  const bounds = view.getBoundingClientRect();
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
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
  if (mode === displayMode || (mode === "scale" && !sceneReady)) return;
  const ground = mode === "ground";
  const proportion = mode === "scale";
  const refit = displayMode === "scale";
  displayMode = mode;
  for (const button of byId("stage-views").children) button.setAttribute("aria-pressed", String(button.dataset.view === mode));
  mapCanvas.hidden = !ground;
  view.classList.toggle("orbit-hidden", ground);
  view.tabIndex = ground ? -1 : 0;
  view.setAttribute("aria-label", proportion
    ? "地球与参考高度圈的同尺度对比。使用方向键旋转，加减键缩放。"
    : "可旋转和缩放的三维地球和轨道。使用方向键旋转，加减键缩放。");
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
  byId("show-trails").addEventListener("click", () => {
    dataStatus.trails = !dataStatus.trails;
    refreshLayers();
  });
  byId("clear-orbit").addEventListener("click", () => {
    visibleKinds.clear();
    dataStatus.group = null;
    dataStatus.widened = null;
    dataStatus.trails = false;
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
    cameraHome();
    if (displayMode === "scale") fitScale();
    else update({ refit: true });
  });
  byId("locate-object").addEventListener("click", () => {
    if (!selectedState) return;
    activateView("orbit");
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
  view.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: [-0.14, 0], ArrowRight: [0.14, 0], ArrowUp: [0, -0.14], ArrowDown: [0, 0.14] };
    if (event.key in moves) {
      event.preventDefault();
      scene.rotate(...moves[event.key]);
    } else if (event.key === "+" || event.key === "-" || event.key === "=") {
      event.preventDefault();
      scene.zoom(event.key === "-" ? 1 / 1.23 : 1.23);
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
    writePoints: noop, writeTracks: noop, setOrbitVisible: noop, requestRender: noop,
    zoom: noop, rotate: noop, orientEarth: noop, fit: noop, lookFrom: noop,
    project: () => ({ x: -999, y: -999, depth: 2 }), unobstructed: () => false,
    kilometersPerPixel: () => 1,
  };
}

buildStars();
try {
  scene = createOrbitScene(view, window.ORBIT_EARTH, totalDebris + extraObjects + 1, onFrame);
  sceneReady = true;
} catch (error) {
  console.warn(error);
  scene = fallbackScene();
  byId("stage-views").querySelector('[data-view="scale"]').disabled = true;
}
initEvents();
initControls();
syncStage();
if (sceneReady) cameraHome();
const params = new URLSearchParams(location.search);
const year = Number(params.get("by"));
const cut = Number.isInteger(year) && year >= 1957 && year <= 2026 ? year : null;
setBirthYear(cut);
if (cut !== null) visibleKinds.add("DEB");
byId("year-cut").open = cut !== null;
syncRegion();
setGroup(params.get("event"));
