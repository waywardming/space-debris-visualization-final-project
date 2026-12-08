import {
  EQUATOR_KM, HOUR, MINUTE, earthAngle, earthPoint, initialize, orbitArc, stateAt, sunDirection,
} from "./orbit3d-model.js";
import { createOrbitScene, tint } from "./orbit3d-scene.js";
import { createTrackMap } from "./orbit3d-ground.js";

const byId = (id) => document.getElementById(id);
const formatCount = new Intl.NumberFormat("zh-CN");
const colors = ["#f7c473", "#65dadc", "#85b8ff", "#b5a5ff", "#f98f9a", "#c4e88a", "#eaa9f2", "#fa9c6f"];
const layerColors = ["#7095be", "#e88a75", "#6cbbb3"];
const stationGroup = { label: "轨道参照 · 国际空间站", color: "#f4f8ff", tint: tint("#f4f8ff") };
const payload = window.ORBIT3D;
const years = window.ORBIT_BIRTH_YEARS;
const groups = payload.groups.map((source, index) => {
  const group = { key: source.key, label: source.label, date: source.date, color: colors[index], tint: tint(colors[index]) };
  group.objects = source.rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const station = initialize(payload.station, payload.fields, stationGroup);
const totalDebris = groups.reduce((total, group) => total + group.objects.length, 0);
const layers = window.ORBIT_LAYERS.groups.map((source, index) => {
  const group = {
    key: source.key, label: source.label, kind: source.kind, color: layerColors[index],
    tint: tint(layerColors[index]), enabled: source.kind === "DEB",
  };
  group.objects = source.rows.map((row) => initialize(row, payload.fields, group));
  return group;
});
const extraObjects = layers.reduce((total, group) => total + group.objects.length, 0);
const extraDebris = layers.find((group) => group.kind === "DEB").objects.length;
const baseTime = Date.parse(payload.baseTime);
const view = byId("orbit-view");
const timeSlider = byId("time-slider");
const objectSearch = byId("object-search");
const searchResults = byId("search-results");
const marker = byId("object-marker");
const sceneMessage = byId("scene-message");
const stage = byId("stage");
const mapCanvas = byId("ground-view");
const dataStatus = { group: null, region: "near", maxAge: 48, selected: station, minutes: 0, trails: true, birthYear: null };
let results = [];
let selectedState;
let trackKey = "";
let profileData;
let playing = false;
let animationFrame = 0;
let lastUpdate = 0;
let pointerStart = null;
let scene;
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
  if (!mapCanvas.hidden || !selectedState || !scene.unobstructed(selectedState.position)) {
    marker.hidden = true;
    return;
  }
  const point = scene.project(selectedState.position);
  marker.hidden = point.x < 12 || point.x > view.clientWidth - 12 || point.y < 12 || point.y > view.clientHeight - 12;
  marker.style.left = `${point.x}px`;
  marker.style.top = `${point.y}px`;
  marker.classList.toggle("flipped", point.x > view.clientWidth * 0.72);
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

function update({ refit = false, relocate = false, selectFragment = false } = {}) {
  const time = baseTime + dataStatus.minutes * MINUTE;
  const angle = earthAngle(time);
  const activeLayers = dataStatus.group ? [] : layers.filter((group) => group.enabled);
  const lists = [...groups, ...activeLayers].map((group) => {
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
  const active = lists.filter(({ group }) => !dataStatus.group || dataStatus.group === group.key);
  const fragments = active.flatMap(({ objects }) => objects);
  const debrisCount = fragments.reduce((total, { object }) => total + Number(!object.group.kind || object.group.kind === "DEB"), 0);
  const stationState = stateIfFresh(station, time);
  results = stationState ? [...fragments, { object: station, state: stationState }] : fragments;
  if (selectFragment && fragments.length) dataStatus.selected = fragments[Math.floor(fragments.length / 2)].object;
  const selected = results.find(({ object }) => object === dataStatus.selected);
  if (!selected) dataStatus.selected = stationState ? station : (results[0]?.object || station);
  selectedState = selected?.state || results.find(({ object }) => object === dataStatus.selected)?.state;
  text("overview-debris", count(debrisCount));
  text("overview-events", `${active.filter(({ group, objects }) => !group.kind && objects.length).length} / ${groups.length}`);
  const birthNote = dataStatus.birthYear === null ? "" : ` · 碎片分离年 ≤ ${dataStatus.birthYear}`;
  text("coverage-note", `场景 ${count(results.length)} 个物体${birthNote} · 已匹配 ${count(totalDebris + extraDebris)} 枚碎片 · SATCAT ${payload.snapshot}`);
  setMessage(!debrisCount ? "当前筛选下没有匹配碎片。可以调整分离年份、高度或历元范围。" : "");
  text("time-stamp", labelTime(time));
  timeSlider.value = Math.round(dataStatus.minutes);
  timeSlider.setAttribute("aria-valuetext", labelTime(time) + " UTC");
  scene.orientEarth(angle, sunDirection(time));
  if (refit) {
    const envelope = results.reduce((highest, { object, state }) => Math.max(highest, object.apo,
      Math.hypot(state.position.x, state.position.y, state.position.z) - EQUATOR_KM), 500);
    scene.fit(envelope, dataStatus.region === "all" && !dataStatus.group ? 38000 : undefined);
  }
  scene.writePoints(results, dataStatus.selected, Boolean(dataStatus.group));
  updateDetails(dataStatus.selected, selectedState, angle, time);
  updateTracks(time, active);
  updateMap(dataStatus.selected, selectedState, time);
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

function setGroup(key) {
  const group = groups.find((candidate) => candidate.key === key);
  dataStatus.group = group?.key || null;
  if (group && group.objects.every((object) => !passesRegion(object))) {
    dataStatus.region = "all";
    syncRegion();
  }
  for (const event of groups) event.button.setAttribute("aria-pressed", event === group);
  byId("all-events").setAttribute("aria-pressed", !group);
  for (const layer of layers) {
    layer.input.checked = !group && layer.enabled;
    if (group || !layer.enabled) layer.counter.textContent = "—";
  }
  closeSearch();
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
}

function closeSearch() {
  searchResults.hidden = true;
  objectSearch.setAttribute("aria-expanded", false);
}

function search() {
  const query = objectSearch.value.trim().toUpperCase();
  if (!query) return closeSearch();
  const candidates = results.filter(({ object }) =>
    String(object.id).includes(query) || object.name.includes(query) ||
    object.designation.includes(query) || (object === station && "国际空间站".includes(query)));
  const exact = candidates.findIndex(({ object }) => String(object.id) === query);
  if (exact > 0) candidates.unshift(...candidates.splice(exact, 1));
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
      setSelected(object, true);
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
  text("stage-hint", ground ? "虚线为此前半圈 · 实线为随后半圈 · 点为当前星下点" : "TEME · 拖动旋转 · 滚动缩放");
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
    syncRegion();
    closeSearch();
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
    update({ refit: true });
  });
  byId("locate-object").addEventListener("click", () => {
    if (selectedState) {
      activateView("orbit");
      scene.lookFrom(selectedState.position);
    }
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

try {
  buildStars();
  scene = createOrbitScene(view, window.ORBIT_EARTH, totalDebris + extraObjects + 1, setRulerAndMarker);
  initEvents();
  initControls();
  cameraHome();
  const params = new URLSearchParams(location.search);
  const year = Number(params.get("by"));
  const cut = Number.isInteger(year) && year >= 1957 && year <= 2026 ? year : null;
  setBirthYear(cut);
  byId("year-cut").open = cut !== null;
  setGroup(params.get("event"));
} catch (error) {
  console.error(error);
  setMessage("无法启动三维渲染。请使用支持 WebGL 2 的浏览器，或返回实验总览。");
}
