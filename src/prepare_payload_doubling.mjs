/*
 * Payload-doubling experiment — baseline half only.
 *
 * Purpose: C1 (payload) and C5 (rocket body) baselines for
 * 设计/视频叙事主线与项目修改说明.md §3.3.  The doubling / cloning half
 * (C2 / C3 / C4) is NOT implemented; --mode doubling is reserved and fails
 * loudly until the cloning convention is reviewed.
 *
 * Inputs (read-only):
 *   data/ORBIT3D.js      8 breakup cohorts, 4,288 debris
 *   data/ORBIT_LAYERS.js extra-debris 6,018 / rocket 432 / payload 17,316
 *   data/raw/station.csv CSS element sets (reference = MENGTIAN, 2022-143A)
 *
 * Method: same convention as src/prepare_conjunctions.mjs; stateAt /
 * coarseScan / localMinima / refine / rtnBasis are copied verbatim.
 *   - candidates: one revolution from baseTime sampled at 128 SGP4 points;
 *     keep objects whose geocentric radius range intersects
 *     [6378.137 + 382.0, 6378.137 + 392.9] km (sampled SGP4, not the SATCAT
 *     peri/apo columns), NORAD-deduplicated, the CSS complex itself and the
 *     docked SZ-20/21/22/23 modules excluded;
 *   - coarse scan 60 s; every local minimum refined over +/-60 s at 10 ms;
 *   - per object keep its global minimum; counts <5 / <20 / <50 km, one
 *     count per object;
 *   - windows: 72 h (aligned with chapter 4) and 30 d from the same baseTime.
 *
 * Runtime: the 30 d window refines roughly 2.4e5 local minima at 1.2e4 samples
 * each, so candidate objects are sharded across worker_threads.  The
 * per-object algorithm (step sizes, refine span, counting) is unchanged; only
 * the task scheduling is parallel.
 *
 * Usage:
 *   node src/prepare_payload_doubling.mjs --mode baseline --windows both
 *   node src/prepare_payload_doubling.mjs --windows 72h --workers 8 --limit 5
 *   node src/prepare_payload_doubling.mjs --windows 72h --events
 *
 * --events writes a second file: every coarse local minimum refined over
 * +/-60 s at 10 ms counts once (the same object may contribute several
 * events), plus the f = 1 payload subset (whole orbit inside the CSS shell).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { sgp4 } from "satellite.js";
import {
  EARTH_RADIUS_KM,
  RADIUS_SAMPLES,
  initializeElementSet,
  keplerHeights,
  orbitRadiusRange,
} from "./screen-bands.mjs";
import { writeConjRate } from "./conj-rate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DATA = path.join(ROOT, "data");
const RAW = path.join(DATA, "raw");

const POLAR_KM = 6356.7523142;
const HOUR_MS = 3600 * 1000;
const COARSE_STEP_MS = 60 * 1000;
const FINE_STEP_MS = 10;
const RTN_HALF_SPAN_S = 10;
const RTN_STEP_S = 0.05;
const RTN_SAMPLES = 401;

const THRESHOLDS_KM = [5, 20, 50];
// The three CSS element sets share the same orbit; 54216 (Mengtian) is the
// reference used by data/CONJUNCTIONS.js (see 设计/实施-数据方.md 4.1).
const CSS_REFERENCE_ID = 54216;
// The CSS complex itself and the docked SZ-20/21/22/23 modules.  WENTIAN
// (53239) and MENGTIAN (54216) only exist in station.csv, not in the pools.
const EXCLUDED_IDS = new Set([48274, 66515, 101575, 67481, 69328]);

const WINDOW_DEFS = [
  { key: "72h", label: "72 h", hours: 72 },
  { key: "30d", label: "30 d", hours: 720 },
];

const POOL_DEFS = [
  { key: "debris", kind: "DEB", label: "碎片" },
  { key: "payload", kind: "PAY", label: "载荷" },
  { key: "rocket", kind: "R/B", label: "火箭体" },
];

/* ------------------------------------------------------------------ */
/* Element-set helpers (copied from src/prepare_conjunctions.mjs)      */
/* ------------------------------------------------------------------ */

function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(header.map((key, index) => [key, cells[index]]));
  });
}

function loadWindow(file) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  return context.window;
}

function gpRow(gp, fields) {
  return [
    Number(gp.NORAD_CAT_ID), gp.OBJECT_NAME, gp.OBJECT_ID, gp.EPOCH,
    ...fields.slice(4).map((key) => Number(gp[key])),
  ];
}

function stateAt(object, time) {
  const propagated = sgp4(object.satrec, (time - object.epoch) / 60000);
  if (!propagated?.position || !propagated?.velocity) return null;
  const { position, velocity } = propagated;
  const radius = Math.hypot(position.x, position.y, position.z);
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (!Number.isFinite(radius + speed) || radius < POLAR_KM) return null;
  return { position, velocity };
}

function distance(a, b) {
  return Math.hypot(
    a.position.x - b.position.x,
    a.position.y - b.position.y,
    a.position.z - b.position.z,
  );
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function rtnBasis(cssState) {
  const { position, velocity } = cssState;
  const rLength = Math.hypot(position.x, position.y, position.z);
  const r = { x: position.x / rLength, y: position.y / rLength, z: position.z / rLength };
  const h = {
    x: position.y * velocity.z - position.z * velocity.y,
    y: position.z * velocity.x - position.x * velocity.z,
    z: position.x * velocity.y - position.y * velocity.x,
  };
  const hLength = Math.hypot(h.x, h.y, h.z);
  const n = { x: h.x / hLength, y: h.y / hLength, z: h.z / hLength };
  const t = {
    x: n.y * r.z - n.z * r.y,
    y: n.z * r.x - n.x * r.z,
    z: n.x * r.y - n.y * r.x,
  };
  return { r, t, n };
}

function rtnTable(debris, css, tca) {
  const r = [];
  const t = [];
  const n = [];
  for (let index = 0; index < RTN_SAMPLES; index += 1) {
    const offsetMs = (index - (RTN_SAMPLES - 1) / 2) * RTN_STEP_S * 1000;
    const time = tca + offsetMs;
    const debrisState = stateAt(debris, time);
    const cssState = stateAt(css, time);
    if (!debrisState || !cssState) throw new Error(`RTN propagation failed at ${time}`);
    const relative = {
      x: debrisState.position.x - cssState.position.x,
      y: debrisState.position.y - cssState.position.y,
      z: debrisState.position.z - cssState.position.z,
    };
    const basis = rtnBasis(cssState);
    r.push(round6(dot(relative, basis.r)));
    t.push(round6(dot(relative, basis.t)));
    n.push(round6(dot(relative, basis.n)));
  }
  return { t0: -RTN_HALF_SPAN_S, dt: RTN_STEP_S, r, t, n };
}

function minimumDistance(table) {
  let value = Infinity;
  for (let index = 0; index < table.r.length; index += 1) {
    value = Math.min(value, Math.hypot(table.r[index], table.t[index], table.n[index]));
  }
  return value;
}

function coarseScan(debris, cssStates, times) {
  const samples = [];
  for (let index = 0; index < times.length; index += 1) {
    const cssState = cssStates[index];
    const debrisState = stateAt(debris, times[index]);
    samples.push({
      time: times[index],
      value: debrisState && cssState ? distance(debrisState, cssState) : Infinity,
    });
  }
  return samples;
}

function localMinima(samples) {
  const centers = [];
  for (let index = 1; index < samples.length - 1; index += 1) {
    if (samples[index].value <= samples[index - 1].value
        && samples[index].value <= samples[index + 1].value) {
      centers.push(samples[index].time);
    }
  }
  if (samples[0].value <= samples[1].value) centers.push(samples[0].time);
  const last = samples.length - 1;
  if (samples[last].value <= samples[last - 1].value) centers.push(samples[last].time);
  return centers;
}

function refine(debris, css, center, start, end) {
  let best = { distance: Infinity, time: center };
  const from = Math.max(start, center - 60000);
  const to = Math.min(end, center + 60000);
  for (let time = from; time <= to; time += FINE_STEP_MS) {
    const debrisState = stateAt(debris, time);
    const cssState = stateAt(css, time);
    if (!debrisState || !cssState) continue;
    const value = distance(debrisState, cssState);
    if (value < best.distance) best = { distance: value, time };
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Pools and candidate selection                                       */
/* ------------------------------------------------------------------ */

function buildPools() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const fields = orbit3d.fields;
  const entries = { DEB: [], PAY: [], "R/B": [] };
  for (const group of orbit3d.groups) {
    for (const row of group.rows) {
      entries.DEB.push({ row, source: "ORBIT3D", group: group.key, breakupDate: group.date });
    }
  }
  for (const group of orbitLayers.groups) {
    const target = entries[group.kind];
    if (!target) throw new Error(`unexpected ORBIT_LAYERS kind ${group.kind}`);
    for (const row of group.rows) {
      target.push({ row, source: "ORBIT_LAYERS", group: group.key, breakupDate: null });
    }
  }
  return { orbit3d, fields, entries };
}

function selectCandidates(entries, cssHeights, fields, anchorTime) {
  const byNorad = new Map();
  for (const entry of entries) {
    if (!byNorad.has(entry.row[0])) byNorad.set(entry.row[0], entry);
  }
  const unique = [...byNorad.values()];
  const rIn = EARTH_RADIUS_KM + cssHeights.peri;
  const rOut = EARTH_RADIUS_KM + cssHeights.apo;
  const screened = [];
  let propagationFailures = 0;
  for (const entry of unique) {
    const object = initializeElementSet(entry.row, fields);
    const range = orbitRadiusRange(object, { startTime: anchorTime, samples: RADIUS_SAMPLES });
    if (!range) {
      propagationFailures += 1;
      continue;
    }
    if (range.rMinKm <= rOut && range.rMaxKm >= rIn) {
      screened.push({ ...entry, object, range });
    }
  }
  const candidates = screened.filter((entry) => !EXCLUDED_IDS.has(entry.row[0]));
  const excludedPresent = [];
  for (const id of EXCLUDED_IDS) {
    const hit = byNorad.get(id);
    if (hit) excludedPresent.push(hit.row[1]);
  }
  return {
    stats: {
      poolRows: entries.length,
      uniqueByNorad: unique.length,
      inRadiusBand: screened.length,
      candidates: candidates.length,
      propagationFailures,
      excludedPresent,
    },
    candidates,
  };
}

/* ------------------------------------------------------------------ */
/* Worker side                                                         */
/* ------------------------------------------------------------------ */

function scanObject(task, fields, css, base, coarseCache) {
  let cache = coarseCache.get(task.windowHours);
  if (!cache) {
    const end = base + task.windowHours * HOUR_MS;
    const times = [];
    const states = [];
    for (let time = base; time <= end; time += COARSE_STEP_MS) {
      times.push(time);
      states.push(stateAt(css, time));
    }
    cache = { times, states, end };
    coarseCache.set(task.windowHours, cache);
  }

  const object = initializeElementSet(task.row, fields);
  const samples = coarseScan(object, cache.states, cache.times);
  const centers = localMinima(samples);
  let best = { distance: Infinity, time: base };
  const minima = task.collectMinima ? [] : null;
  for (const center of centers) {
    const candidate = refine(object, css, center, base, cache.end);
    if (candidate.distance < best.distance) best = candidate;
    if (minima && Number.isFinite(candidate.distance)) {
      minima.push([candidate.distance, candidate.time]);
    }
  }

  return {
    windowKey: task.windowKey,
    windowHours: task.windowHours,
    kind: task.kind,
    norad: task.norad,
    bestDistance: Number.isFinite(best.distance) ? best.distance : null,
    bestTime: best.time,
    minimaCount: centers.length,
    minima,
  };
}

function workerMain() {
  const { fields, baseTime, cssRow } = workerData;
  const base = Date.parse(baseTime);
  const css = initializeElementSet(cssRow, fields);
  const coarseCache = new Map();
  parentPort.on("message", (message) => {
    if (message?.type !== "scan") return;
    const { taskIndex, task } = message;
    const result = scanObject(task, fields, css, base, coarseCache);
    parentPort.postMessage({ type: "result", taskIndex, result });
  });
}

/* ------------------------------------------------------------------ */
/* Worker pool (main side)                                             */
/* ------------------------------------------------------------------ */

function runWorkers(tasks, workerCount, workerPayload, onProgress, onResult) {
  return new Promise((resolve, reject) => {
    if (tasks.length === 0) {
      resolve([]);
      return;
    }
    const count = Math.max(1, Math.min(workerCount, tasks.length));
    const results = new Array(tasks.length);
    const workers = [];
    let nextIndex = 0;
    let completed = 0;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      for (const worker of workers) worker.terminate();
      if (error) reject(error);
      else resolve(results);
    };

    const dispatch = (worker) => {
      if (nextIndex >= tasks.length) return;
      const taskIndex = nextIndex;
      nextIndex += 1;
      worker.postMessage({ type: "scan", taskIndex, task: tasks[taskIndex] });
    };

    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(new URL(import.meta.url), { workerData: workerPayload });
      workers.push(worker);
      worker.on("message", (message) => {
        if (settled || message?.type !== "result") return;
        results[message.taskIndex] = message.result;
        if (onResult) onResult(message.taskIndex, message.result);
        completed += 1;
        if (onProgress) onProgress(completed, tasks.length);
        if (completed === tasks.length) finish();
        else dispatch(worker);
      });
      worker.on("error", (error) => finish(error));
      worker.on("exit", (code) => {
        if (!settled && code !== 0) finish(new Error(`worker exited with code ${code}`));
      });
      dispatch(worker);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Result assembly                                                     */
/* ------------------------------------------------------------------ */

function buildEvents(items, fields, base, css, limit) {
  return items.slice(0, limit).map((item) => {
    const entry = item.entry;
    const object = initializeElementSet(entry.row, fields);
    let tca = item.bestTime;
    // Same 100 ms snap as src/prepare_conjunctions.mjs: keep the rounded
    // value only when it does not cost more than 10 m.
    const rounded = Math.round(tca / 100) * 100;
    if (rounded !== tca) {
      const debrisState = stateAt(object, rounded);
      const cssState = stateAt(css, rounded);
      if (debrisState && cssState) {
        const value = distance(debrisState, cssState);
        if (value - item.bestDistance <= 0.01) tca = rounded;
      }
    }
    const debrisState = stateAt(object, tca);
    const cssState = stateAt(css, tca);
    const relativeSpeedKmS = debrisState && cssState
      ? Math.round(Math.hypot(
        debrisState.velocity.x - cssState.velocity.x,
        debrisState.velocity.y - cssState.velocity.y,
        debrisState.velocity.z - cssState.velocity.z,
      ) * 1000) / 1000
      : null;
    const table = rtnTable(object, css, tca);
    return {
      norad: entry.row[0],
      name: entry.row[1],
      objectId: entry.row[2],
      source: { pool: entry.source, group: entry.group, breakupDate: entry.breakupDate },
      tcaUtc: new Date(tca).toISOString(),
      missDistanceKm: minimumDistance(table),
      globalMinKm: round6(item.bestDistance),
      relativeSpeedKmS,
      epochAgeHours: round2(Math.abs(base - object.epoch) / HOUR_MS),
      rtn: table,
    };
  });
}

function buildClassResult(pool, selection, items, fields, base, css, windowDef) {
  const valid = items.filter((item) => Number.isFinite(item.bestDistance));
  valid.sort((a, b) => a.bestDistance - b.bestDistance || a.norad - b.norad);
  const counts = {};
  for (const threshold of THRESHOLDS_KM) {
    counts[`under${threshold}km`] = valid.filter((item) => item.bestDistance < threshold).length;
  }
  return {
    label: pool.label,
    kind: pool.kind,
    windowHours: windowDef.hours,
    ...selection.stats,
    minimaRefined: items.reduce((total, item) => total + item.minimaCount, 0),
    invalidPropagation: items.length - valid.length,
    counts,
    nearestKm: valid.length > 0 ? round6(valid[0].bestDistance) : null,
    events: buildEvents(valid, fields, base, css, 5),
    objects: valid.map((item) => ({
      norad: item.norad,
      name: item.entry.row[1],
      minKm: round6(item.bestDistance),
      minTcaUtc: new Date(item.bestTime).toISOString(),
    })),
  };
}

function verifyOutput(output) {
  const checks = [];
  const add = (name, pass, measured, expected) => {
    checks.push({ name, pass: Boolean(pass), measured, expected });
  };

  // Hard gates are structural: candidate counts must be identical in both
  // windows (the screen is window-independent), the RTN minimum must equal
  // missDistanceKm, and no excluded object may appear.  Counts and distances
  // are printed as results but not asserted against the old (210-candidate)
  // values — the task forbids tuning them to a target.
  for (const windowKey of ["72h", "30d"]) {
    const windowResult = output.windows[windowKey];
    if (!windowResult) continue;
    const debris = windowResult.classes.debris;
    const payload = windowResult.classes.payload;
    const rocket = windowResult.classes.rocket;
    add(`${windowKey} 碎片候选数 = 206`, debris?.candidates === 206, debris?.candidates ?? null, 206);
    add(`${windowKey} 载荷候选数 = 265`, payload?.candidates === 265, payload?.candidates ?? null, 265);
    add(`${windowKey} 火箭体候选数 = 15`, rocket?.candidates === 15, rocket?.candidates ?? null, 15);
    add(`${windowKey} 无传播失败`,
      debris?.invalidPropagation === 0 && payload?.invalidPropagation === 0
        && rocket?.invalidPropagation === 0,
      {
        debris: debris?.invalidPropagation ?? null,
        payload: payload?.invalidPropagation ?? null,
        rocket: rocket?.invalidPropagation ?? null,
      }, 0);
  }

  // Candidate totals are the same in both windows and match the screen.
  const counts72 = output.windows["72h"];
  const counts30 = output.windows["30d"];
  if (counts72 && counts30) {
    const key = (windowResult) => Object.entries(windowResult.classes)
      .map(([name, value]) => `${name}:${value.candidates}`).join(",");
    add("72 h / 30 d 候选集合一致", key(counts72) === key(counts30),
      key(counts72), key(counts30));
  }

  // 只检查「参与计算」的产物：候选 objects 与 events。excludedPresent 是诊断字段，
  // 它**故意**记录在带内被排除的对象（例如停靠的 SZ-20 MODULE 67481），不能被这条断言判为失败。
  const computed = [];
  for (const windowResult of Object.values(output.windows ?? {})) {
    for (const value of Object.values(windowResult.classes ?? {})) {
      for (const row of value.objects ?? []) computed.push(row.norad);
      for (const row of value.events ?? []) computed.push(row.norad);
    }
  }
  const excludedHits = [...EXCLUDED_IDS].filter((id) => computed.includes(id));
  add("候选与事件不含被排除的 NORAD", excludedHits.length === 0, excludedHits.length, 0);
  if (excludedHits.length > 0) {
    console.log(`WARNING excluded NORAD in candidates/events: ${excludedHits.join(", ")}`);
  }
  const diagnostics = [];
  for (const windowResult of Object.values(output.windows ?? {})) {
    for (const [name, value] of Object.entries(windowResult.classes ?? {})) {
      if ((value.excludedPresent ?? []).length) diagnostics.push(`${name}:${value.excludedPresent.join("/")}`);
    }
  }
  console.log(`info 被排除但落在带内的对象（仅诊断，未参与计算）：${diagnostics.join(" ") || "无"}`);

  let rtnChecked = 0;
  let rtnFailed = 0;
  for (const windowResult of Object.values(output.windows)) {
    for (const classResult of Object.values(windowResult.classes)) {
      for (const event of classResult.events) {
        const minimum = Math.min(...event.rtn.r.map((value, index) => Math.hypot(
          value, event.rtn.t[index], event.rtn.n[index],
        )));
        rtnChecked += 1;
        if (Math.abs(minimum - event.missDistanceKm) >= 1e-6) rtnFailed += 1;
      }
    }
  }
  add("missDistanceKm == rtn 数组距离最小值（< 1e-6）", rtnChecked > 0 && rtnFailed === 0,
    `${rtnChecked - rtnFailed}/${rtnChecked}`, "全部一致");

  return {
    allPassed: checks.every((check) => check.pass),
    checks,
  };
}

/* ------------------------------------------------------------------ */
/* Event-count mode (--events)                                         */
/* ------------------------------------------------------------------ */

function countMinimumEvents(minima) {
  const counts = {};
  for (const threshold of THRESHOLDS_KM) {
    counts[`under${threshold}km`] = minima.filter((minimum) => minimum.distanceKm < threshold).length;
  }
  return counts;
}

function countObjectMinima(items) {
  const counts = {};
  for (const threshold of THRESHOLDS_KM) {
    counts[`under${threshold}km`] = items.filter((item) => (
      Number.isFinite(item.bestDistance) && item.bestDistance < threshold
    )).length;
  }
  return counts;
}

function buildEventOutput({ windows, byWindowClass, selections, baseTime, rIn, rOut, started }) {
  const fluxEntries = selections.PAY.candidates.filter((entry) => (
    entry.range.rMinKm >= rIn && entry.range.rMaxKm <= rOut
  ));
  const fluxNorads = new Set(fluxEntries.map((entry) => entry.row[0]));

  const windowsOut = {};
  for (const windowDef of windows) {
    const classes = {};
    for (const pool of POOL_DEFS) {
      const items = byWindowClass.get(`${windowDef.key}|${pool.kind}`) || [];
      const minima = [];
      for (const item of items) {
        for (const [distanceKm, time] of item.minima || []) {
          minima.push({
            norad: item.norad,
            name: item.entry.row[1],
            distanceKm: round6(distanceKm),
            tcaUtc: new Date(time).toISOString(),
          });
        }
      }
      classes[pool.key] = {
        label: pool.label,
        kind: pool.kind,
        candidates: selections[pool.kind].stats.candidates,
        minimaTotal: minima.length,
        events: countMinimumEvents(minima),
        perObject: countObjectMinima(items),
        eventsUnder50km: minima
          .filter((minimum) => minimum.distanceKm < 50)
          .sort((a, b) => a.distanceKm - b.distanceKm),
      };
    }

    const payloadItems = byWindowClass.get(`${windowDef.key}|PAY`) || [];
    const fluxMinima = [];
    for (const item of payloadItems) {
      if (!fluxNorads.has(item.norad)) continue;
      for (const [distanceKm, time] of item.minima || []) {
        fluxMinima.push({
          norad: item.norad,
          name: item.entry.row[1],
          distanceKm: round6(distanceKm),
          tcaUtc: new Date(time).toISOString(),
        });
      }
    }
    const fluxItems = payloadItems.filter((item) => fluxNorads.has(item.norad));
    windowsOut[windowDef.key] = {
      label: windowDef.label,
      windowHours: windowDef.hours,
      baseTime,
      endTime: new Date(Date.parse(baseTime) + windowDef.hours * HOUR_MS).toISOString(),
      classes,
      fluxFactorOne: {
        definition: "载荷候选中一个周期 128 点 SGP4 采样全程落在 [rIn, rOut] 的近圆载荷（f = 1）",
        note: "f 由 baseTime 起算的 128 点等时 SGP4 采样给出；全部采样都在壳层内才记为 f = 1",
        count: fluxEntries.length,
        candidates: fluxEntries.map((entry) => ({
          norad: entry.row[0],
          name: entry.row[1],
          rMinKm: Math.round(entry.range.rMinKm * 1000) / 1000,
          rMaxKm: Math.round(entry.range.rMaxKm * 1000) / 1000,
          periKm: Math.round((entry.range.rMinKm - EARTH_RADIUS_KM) * 1000) / 1000,
          apoKm: Math.round((entry.range.rMaxKm - EARTH_RADIUS_KM) * 1000) / 1000,
        })),
        minimaTotal: fluxMinima.length,
        events: countMinimumEvents(fluxMinima),
        perObject: countObjectMinima(fluxItems),
        eventsUnder50km: fluxMinima
          .filter((minimum) => minimum.distanceKm < 50)
          .sort((a, b) => a.distanceKm - b.distanceKm),
      },
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    mode: "events",
    baseTime,
    counting: "每个 60 s 粗扫局部极小在 ±60 s 内以 10 ms 细化后计一次事件；同一物体多次穿越各计一次",
    method: "与 prepare_payload_doubling.mjs 的基线搜索完全相同：60 s 粗扫定位全部局部极小，"
      + "每个极小 ±60 s 内 10 ms 细扫；本文件按\"每个局部极小记一次事件\"计数，"
      + "而 baseline 输出按\"每枚物体的全局最小记一次\"计数。",
    runtimeMs: Date.now() - started,
    windows: windowsOut,
  };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const args = {
    mode: "baseline",
    windows: "both",
    workers: Math.max(1, Math.min(12, os.cpus().length - 2)),
    limit: 0,
    events: false,
    verifyOnly: false,
    delta: false,
    writeRate: false,
    checkpoint: null,
    out: path.join(ROOT, "scratch", "payload_doubling", "PAYLOAD_DOUBLING.js"),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === "--mode") {
      args.mode = value;
      index += 1;
    } else if (key === "--windows") {
      args.windows = value;
      index += 1;
    } else if (key === "--workers") {
      args.workers = Number(value);
      index += 1;
    } else if (key === "--limit") {
      args.limit = Number(value);
      index += 1;
    } else if (key === "--events") {
      args.events = true;
    } else if (key === "--verify-only") {
      args.verifyOnly = true;
    } else if (key === "--delta") {
      args.delta = true;
    } else if (key === "--write-rate") {
      args.writeRate = true;
    } else if (key === "--checkpoint") {
      if (!value) throw new Error("--checkpoint needs a path");
      args.checkpoint = path.resolve(ROOT, value);
      index += 1;
    } else if (key === "--out") {
      args.out = path.resolve(ROOT, value);
      args.outExplicit = true;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${key}`);
    }
  }
  // --events 是另一份产物：它有自己的一份清单，绝不能写回基线输出
  // （踩过一次：--events 用同一个默认 --out，把 483 kB 的基线文件覆盖成了 3.6 kB）。
  if (args.events && !args.outExplicit) {
    args.out = path.join(ROOT, "scratch", "payload_doubling", "EVENTS_72H.js");
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode !== "baseline") {
    throw new Error(`--mode ${args.mode} 尚未实现：本脚本当前只交付基线；`
      + "翻倍 / 克隆 / 20 次重复（C2–C4）等审阅结论后再加");
  }

  if (args.verifyOnly) {
    if (!fs.existsSync(args.out)) throw new Error(`missing ${args.out}`);
    const output = loadWindow(args.out).PAYLOAD_DOUBLING;
    const verification = verifyOutput(output);
    console.log(`verification: ${verification.allPassed ? "PASS" : "FAIL"}`);
    for (const check of verification.checks) {
      console.log(`  ${check.pass ? "PASS" : "FAIL"}  ${check.name}  `
        + `measured=${JSON.stringify(check.measured)} expected=${JSON.stringify(check.expected)}`);
    }
    if (!verification.allPassed) process.exitCode = 1;
    return;
  }

  const started = Date.now();
  const { orbit3d, fields, entries } = buildPools();
  const base = Date.parse(orbit3d.baseTime);
  const stationRows = readCsv(path.join(RAW, "station.csv"));
  const cssGp = stationRows.find((row) => Number(row.NORAD_CAT_ID) === CSS_REFERENCE_ID);
  if (!cssGp) throw new Error(`CSS reference ${CSS_REFERENCE_ID} missing from station.csv`);
  const cssHeights = keplerHeights(Number(cssGp.MEAN_MOTION), Number(cssGp.ECCENTRICITY));
  const rIn = EARTH_RADIUS_KM + cssHeights.peri;
  const rOut = EARTH_RADIUS_KM + cssHeights.apo;
  const cssRow = [...gpRow(cssGp, fields), ...Object.values(cssHeights)];
  const css = initializeElementSet(cssRow, fields);
  console.log(`baseTime ${orbit3d.baseTime}; CSS reference ${cssGp.OBJECT_NAME} (${cssGp.OBJECT_ID}) `
    + `peri ${cssHeights.peri} / apo ${cssHeights.apo} km -> shell rIn ${rIn.toFixed(3)} / `
    + `rOut ${rOut.toFixed(3)} km, epoch age ${round2(Math.abs(base - css.epoch) / HOUR_MS)} h`);

  // --delta: run the full 30 d scan on the objects the 128-point screen
  // missed (e > 0.05, E-uniform re-screen), and write their contribution to
  // .../SCREEN_AUDIT.js.  Never merged into windows.d30 silently.
  if (args.delta) {
    const auditFile = path.join(path.dirname(args.out), "SCREEN_AUDIT.js");
    if (!fs.existsSync(auditFile)) throw new Error(`missing ${auditFile}; run src/audit_screening.mjs first`);
    const audit = loadWindow(auditFile).SCREEN_AUDIT;
    if (!audit?.missed?.length) throw new Error("SCREEN_AUDIT has no missed objects");
    const byNorad = new Map();
    for (const pool of POOL_DEFS) {
      for (const entry of entries[pool.kind]) {
        if (!byNorad.has(entry.row[0])) byNorad.set(entry.row[0], { ...entry, kind: pool.kind });
      }
    }
    const tasks = [];
    const meta = [];
    for (const item of audit.missed) {
      const entry = byNorad.get(item.norad);
      if (!entry) throw new Error(`missed object ${item.norad} missing from pools`);
      tasks.push({
        windowKey: "30d",
        windowHours: 720,
        kind: entry.kind,
        norad: entry.row[0],
        row: entry.row,
        collectMinima: true,
      });
      meta.push({ entry, item });
    }
    console.log(`delta scan: ${tasks.length} objects over 30 d, workers ${args.workers}`);
    const results = await runWorkers(
      tasks,
      args.workers,
      { fields, baseTime: orbit3d.baseTime, cssRow },
      (completed, total) => {
        if (completed % 5 === 0 || completed === total) console.log(`delta scanned ${completed}/${total}`);
      },
    );
    const records = results.map((result, index) => {
      const { entry, item } = meta[index];
      if (!result) throw new Error(`missing delta result for ${item.norad}`);
      if (!Number.isFinite(result.bestDistance)) {
        throw new Error(`delta propagation failed for ${item.norad}`);
      }
      return {
        norad: item.norad,
        name: entry.row[1],
        kind: entry.kind,
        e: item.e,
        coarse72hKm: item.coarse72hKm,
        best30dKm: round6(result.bestDistance),
        best30dTcaUtc: new Date(result.bestTime).toISOString(),
        minimaRefined: result.minimaCount,
      };
    });
    records.sort((a, b) => a.best30dKm - b.best30dKm);
    const thresholds = THRESHOLDS_KM;
    const counts = {};
    for (const threshold of thresholds) {
      counts[`under${threshold}km`] = records.filter((record) => record.best30dKm < threshold).length;
    }
    const delta = {
      windowHours: 720,
      count: records.length,
      counts,
      under50km: records.filter((record) => record.best30dKm < 50),
      note: "128 点等时采样漏检的高偏心物体；按 E 均匀 2048 点重筛后补跑 30 d 全套搜索。"
        + "本块不与 windows.d30 合并，供文档按「下界偏差」引用。",
    };
    const updated = { ...audit, delta30d: delta };
    fs.writeFileSync(auditFile, `/*
 * Screening audit for the sampled-SGP4 candidate filter.
 * Generated by src/audit_screening.mjs (+ --delta from prepare_payload_doubling.mjs);
 * do not edit by hand.
 */
window.SCREEN_AUDIT = ${JSON.stringify(updated)};
`, "utf8");
    console.log(`\n[delta 30d] counts ${JSON.stringify(counts)}`);
    for (const record of records) {
      console.log(`  ${record.best30dKm.toFixed(3)} km  ${record.best30dTcaUtc}  `
        + `${record.norad} ${record.name} (${record.kind}) e=${record.e.toFixed(5)}`);
    }
    console.log(`wrote ${auditFile}`);
    console.log(`runtime ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (args.writeRate) {
      const { outPath, payload } = writeConjRate({ baselinePath: args.out, auditPath: auditFile });
      console.log(`wrote ${outPath} (CONJ_RATE ${payload.version})`);
    }
    return;
  }

  const selections = {};
  for (const pool of POOL_DEFS) {
    selections[pool.kind] = selectCandidates(entries[pool.kind], cssHeights, fields, base);
    const stats = selections[pool.kind].stats;
    console.log(`${pool.label} ${pool.kind}: pool ${stats.poolRows} -> unique ${stats.uniqueByNorad} `
      + `-> in radius band ${stats.inRadiusBand} -> candidates ${stats.candidates}`
      + ` (propagation failures ${stats.propagationFailures}; `
      + `excluded present: ${stats.excludedPresent.join(", ") || "none"})`);
  }

  const windows = WINDOW_DEFS.filter((windowDef) => (
    args.windows === "both" || windowDef.key === args.windows
  ));
  if (windows.length === 0) throw new Error(`unknown --windows ${args.windows}`);

  const tasks = [];
  const taskMeta = new Map();
  for (const windowDef of windows) {
    for (const pool of POOL_DEFS) {
      let list = selections[pool.kind].candidates;
      if (args.limit > 0) list = list.slice(0, args.limit);
      for (const entry of list) {
        const taskIndex = tasks.length;
        tasks.push({
          windowKey: windowDef.key,
          windowHours: windowDef.hours,
          kind: pool.kind,
          norad: entry.row[0],
          row: entry.row,
          collectMinima: args.events,
        });
        taskMeta.set(taskIndex, { entry, kind: pool.kind, windowKey: windowDef.key });
      }
    }
  }
  console.log(`tasks ${tasks.length} (${windows.map((windowDef) => windowDef.key).join(" + ")}), `
    + `workers ${args.workers}`);

  // Long runs are resumable: every completed task is appended to a JSONL
  // checkpoint keyed by window|kind|norad.  Killing the process and rerunning
  // the same command skips the completed tasks instead of restarting from 0.
  const taskKey = (task) => `${task.windowKey}|${task.kind}|${task.norad}`;
  const checkpointPath = args.checkpoint ?? `${args.out}.checkpoint.jsonl`;
  const completed = new Map();
  if (fs.existsSync(checkpointPath)) {
    for (const line of fs.readFileSync(checkpointPath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record?.key && record.result) completed.set(record.key, record.result);
      } catch {
        // A killed process can leave a truncated final line; ignore it and
        // rerun that one task.
      }
    }
  }
  const pending = tasks.filter((task) => !completed.has(taskKey(task)));
  console.log(`checkpoint ${checkpointPath}: ${completed.size} done, ${pending.length} pending`);
  fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });

  await runWorkers(
    pending,
    args.workers,
    { fields, baseTime: orbit3d.baseTime, cssRow },
    (done, total) => {
      if (done % 10 === 0 || done === total) {
        console.log(`scanned ${done}/${total} of this run (${completed.size} from checkpoint)`);
      }
    },
    (pendingIndex, result) => {
      const task = pending[pendingIndex];
      const key = taskKey(task);
      fs.appendFileSync(checkpointPath, `${JSON.stringify({ key, result })}\n`, "utf8");
      completed.set(key, result);
    },
  );

  const results = tasks.map((task) => {
    const result = completed.get(taskKey(task));
    if (!result) throw new Error(`missing result for ${taskKey(task)}`);
    return result;
  });

  const byWindowClass = new Map();
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const meta = taskMeta.get(index);
    if (!result || !meta) throw new Error(`missing result for task ${index}`);
    const key = `${result.windowKey}|${result.kind}`;
    if (!byWindowClass.has(key)) byWindowClass.set(key, []);
    byWindowClass.get(key).push({ ...result, entry: meta.entry });
  }

  if (args.events) {
    const eventOutput = buildEventOutput({
      windows,
      byWindowClass,
      selections,
      baseTime: orbit3d.baseTime,
      rIn,
      rOut,
      started,
    });
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    const eventHeader = `/*
 * Event-level (all local minima) counts for the payload-doubling baseline.
 * Generated by src/prepare_payload_doubling.mjs --events; do not edit by hand.
 *
 * Same search as the baseline output: coarse 60 s, every local minimum
 * refined +/-60 s at 10 ms.  Here each local minimum counts once, so one
 * object can contribute several events.
 */
`;
    fs.writeFileSync(args.out, eventHeader + "window.EVENTS_72H = "
      + JSON.stringify(eventOutput, null, 0) + ";\n", "utf8");
    for (const [windowKey, windowResult] of Object.entries(eventOutput.windows)) {
      console.log(`\n[events ${windowKey}]`);
      for (const [classKey, classResult] of Object.entries(windowResult.classes)) {
        console.log(`  ${classKey}: minima ${classResult.minimaTotal}, events `
          + `${JSON.stringify(classResult.events)}, per-object ${JSON.stringify(classResult.perObject)}`);
      }
      const flux = windowResult.fluxFactorOne;
      console.log(`  f=1 (${flux.count} objects): minima ${flux.minimaTotal}, `
        + `events ${JSON.stringify(flux.events)}, per-object ${JSON.stringify(flux.perObject)}`);
    }
    console.log(`\nwrote ${args.out}`);
    console.log(`runtime ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return;
  }

  const outputWindows = {};
  for (const windowDef of windows) {
    const classes = {};
    for (const pool of POOL_DEFS) {
      const items = byWindowClass.get(`${windowDef.key}|${pool.kind}`) || [];
      classes[pool.key] = buildClassResult(
        pool, selections[pool.kind], items, fields, base, css, windowDef,
      );
    }
    outputWindows[windowDef.key] = {
      label: windowDef.label,
      windowHours: windowDef.hours,
      baseTime: orbit3d.baseTime,
      endTime: new Date(base + windowDef.hours * HOUR_MS).toISOString(),
      classes,
    };
  }

  const output = {
    generatedAt: new Date().toISOString(),
    mode: "baseline",
    snapshot: orbit3d.snapshot,
    baseTime: orbit3d.baseTime,
    thresholdsKm: THRESHOLDS_KM,
    css: {
      name: cssGp.OBJECT_NAME,
      objectId: cssGp.OBJECT_ID,
      epochUtc: cssGp.EPOCH + "Z",
      periKm: cssHeights.peri,
      apoKm: cssHeights.apo,
      rInKm: rIn,
      rOutKm: rOut,
      epochAgeHours: round2(Math.abs(base - css.epoch) / HOUR_MS),
    },
    search: {
      coarseStepS: COARSE_STEP_MS / 1000,
      fineStepMs: FINE_STEP_MS,
      refineHalfSpanS: 60000 / 1000,
      counting: "每枚物体的全局最小，同枚只计一次",
      workers: args.workers,
      runtimeMs: null,
      screening: {
        anchorTime: orbit3d.baseTime,
        samplesPerRevolution: RADIUS_SAMPLES,
        rInKm: rIn,
        rOutKm: rOut,
        criterion: "rMin <= rOut && rMax >= rIn",
      },
    },
    exclusions: {
      cssComplex: ["CSS (TIANHE)"],
      dockedModules: ["SZ-20 MODULE", "SZ-21 MODULE", "SZ-22 MODULE", "SZ-23 MODULE"],
    },
    method: "satellite.js 6.0.1 SGP4；天宫参考根数 = data/raw/station.csv 的 MENGTIAN（2022-143A）；"
      + "碎片池 = ORBIT3D 8 个事件组 4,288 枚 + ORBIT_LAYERS extra-debris 6,018 枚，按 NORAD 去重 10,306 枚；"
      + "载荷池 = ORBIT_LAYERS payload 17,316 枚；火箭体池 = ORBIT_LAYERS rocket 432 枚；"
      + `候选 = 从 baseTime 起算一个轨道周期、${RADIUS_SAMPLES} 点等时采样 SGP4 地心距，`
      + `rMin ≤ ${rOut.toFixed(3)} km 且 rMax ≥ ${rIn.toFixed(3)} km，按 NORAD 去重，`
      + "排除天宫舱段与停靠的 SZ-20/21/22/23 模块；"
      + "粗扫 60 s 定位全部局部极小，每个极小 ±60 s 内 10 ms 细扫，取每枚物体的全局最小；"
      + "计数口径 = 每枚物体的全局最小，同枚只计一次；阈值 <5 / <20 / <50 km。",
    windows: outputWindows,
    verification: null,
  };
  output.search.runtimeMs = Date.now() - started;
  output.verification = verifyOutput(output);

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  const header = `/*
 * Baseline payload-doubling conjunctions (C1 / C5) for the CSS story.
 * Generated by src/prepare_payload_doubling.mjs; do not edit by hand.
 *
 * mode: baseline only (doubling / cloning not implemented yet)
 * windows: 72 h and 30 d from the same baseTime
 * candidates: one revolution from baseTime sampled at 128 SGP4 points;
 *             rMin <= rOut && rMax >= rIn (6771.037 / 6760.137 km),
 *             NORAD-deduplicated, CSS complex + docked SZ-20/21/22/23 excluded
 * search: coarse 60 s, every local minimum refined +/-60 s at 10 ms,
 *         global minimum per object, counted once per object
 * rtn: [-10 s, +10 s], 0.05 s, 401 samples, CSS R/T/N frame (km)
 */
`;
  fs.writeFileSync(args.out, header + "window.PAYLOAD_DOUBLING = "
    + JSON.stringify(output, null, 0) + ";\n", "utf8");

  for (const [windowKey, windowResult] of Object.entries(output.windows)) {
    console.log(`\n[${windowKey}] (${windowResult.windowHours} h)`);
    for (const [classKey, classResult] of Object.entries(windowResult.classes)) {
      console.log(`  ${classKey}: candidates ${classResult.candidates}, `
        + `minima ${classResult.minimaRefined}, counts ${JSON.stringify(classResult.counts)}`);
      for (const event of classResult.events.slice(0, 3)) {
        console.log(`    ${event.missDistanceKm.toFixed(3)} km  ${event.tcaUtc}  `
          + `${event.relativeSpeedKmS?.toFixed(3)} km/s  ${event.norad} ${event.name}  `
          + `age=${event.epochAgeHours} h`);
      }
    }
  }
  console.log(`\nverification: ${output.verification.allPassed ? "PASS" : "FAIL"}`);
  for (const check of output.verification.checks) {
    console.log(`  ${check.pass ? "PASS" : "FAIL"}  ${check.name}  `
      + `measured=${JSON.stringify(check.measured)} expected=${JSON.stringify(check.expected)}`);
  }
  console.log(`\nwrote ${args.out}`);
  console.log(`runtime ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (!output.verification.allPassed) process.exitCode = 1;

  // data/CONJ_RATE.js is regenerated from the artifacts, never hand-edited.
  if (args.writeRate) {
    const { outPath, payload } = writeConjRate({ baselinePath: args.out });
    console.log(`wrote ${outPath} (CONJ_RATE ${payload.version}): `
      + `h72 ${JSON.stringify(payload.windows[0].counts.total)}, `
      + `d30 ${JSON.stringify(payload.windows[1].counts.total)}`);
  }
}

if (isMainThread) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  workerMain();
}
