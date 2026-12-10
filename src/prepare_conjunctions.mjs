/*
 * Precompute the CSS (Tiangong) conjunction events used by the 03 page.
 *
 * Data source (read-only):
 *   data/ORBIT3D.js      8 breakup cohorts, 4,288 debris
 *   data/ORBIT_LAYERS.js extra-debris, 6,018 debris
 *   data/raw/station.csv CSS complex element sets
 *
 * Method (see 设计/主线重构与模拟系统设计方案.md 6.4):
 *   - keep DEB only, de-duplicate by NORAD, drop the CSS complex itself
 *   - candidates: one revolution from baseTime sampled at 128 SGP4 points,
 *     keep objects whose sampled geocentric radius range intersects the CSS
 *     shell [6378.137 + 382.0, 6378.137 + 392.9] km.  This replaces the old
 *     SATCAT peri <= CSS.apo / apo >= CSS.peri test, which mixed epochs.
 *   - coarse scan 60 s over [baseTime, baseTime + 72 h]
 *   - refine every local minimum over +/-60 s at 10 ms, keep the global
 *     minimum per debris object, then take the five closest objects
 *   - emit a +/-10 s RTN table at 0.05 s (401 samples) for each event
 *   - missDistanceKm is recomputed from the stored RTN arrays
 *
 * Run from the project root:
 *   node src/prepare_conjunctions.mjs
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { sgp4 } from "satellite.js";
import { initialize as modelInitialize, stateAt as modelStateAt } from "./orbit3d-model.js";
import {
  EARTH_RADIUS_KM,
  RADIUS_SAMPLES,
  initializeElementSet,
  keplerHeights,
  orbitRadiusRange,
} from "./screen-bands.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../data");
const RAW = path.join(DATA, "raw");

const POLAR_KM = 6356.7523142;
const HOUR_MS = 3600 * 1000;
const WINDOW_HOURS = 72;
const COARSE_STEP_MS = 60 * 1000;
const FINE_STEP_MS = 10;
const RTN_HALF_SPAN_S = 10;
const RTN_STEP_S = 0.05;
const RTN_SAMPLES = 401;

// Objects that must never be candidates: the CSS complex itself (TIANHE) and
// the docked SZ-20/21/22/23 modules.  WENTIAN (53239) and MENGTIAN (54216)
// only exist in data/raw/station.csv, not in ORBIT3D/ORBIT_LAYERS, so they do
// not need an exclusion entry; 54216 is the shell reference element set.
const EXCLUDED_IDS = new Set([48274, 66515, 101575, 67481, 69328]);
// The three CSS element sets share the same orbit; 54216 (Mengtian) is the
// one whose RTN at 2026-12-08T10:10:08.900Z reproduces the 6.4 table's
// R +8.722 / T -9.913 / N +10.730.  48274 differs by only 3.6 m at TCA.
const CSS_REFERENCE_ID = 54216;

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

function main() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const fields = orbit3d.fields;
  const base = Date.parse(orbit3d.baseTime);
  const end = base + WINDOW_HOURS * HOUR_MS;

  const stationRows = readCsv(path.join(RAW, "station.csv"));
  const cssGp = stationRows.find((row) => Number(row.NORAD_CAT_ID) === CSS_REFERENCE_ID);
  if (!cssGp) throw new Error(`CSS ${CSS_REFERENCE_ID} missing from station.csv`);
  const cssHeights = keplerHeights(Number(cssGp.MEAN_MOTION), Number(cssGp.ECCENTRICITY));
  const rIn = EARTH_RADIUS_KM + cssHeights.peri;
  const rOut = EARTH_RADIUS_KM + cssHeights.apo;
  const cssRow = [...gpRow(cssGp, fields), ...Object.values(cssHeights)];
  const css = initializeElementSet(cssRow, fields);
  console.log(`CSS ${CSS_REFERENCE_ID}: peri ${cssHeights.peri} / apo ${cssHeights.apo} km `
    + `-> shell rIn ${rIn.toFixed(3)} / rOut ${rOut.toFixed(3)} km`);

  const entries = [];
  for (const group of orbit3d.groups) {
    for (const row of group.rows) {
      entries.push({ row, kind: "DEB", source: "ORBIT3D", group: group.key, date: group.date });
    }
  }
  for (const group of orbitLayers.groups) {
    for (const row of group.rows) {
      entries.push({ row, kind: group.kind, source: "ORBIT_LAYERS", group: group.key, date: null });
    }
  }

  const byNorad = new Map();
  for (const entry of entries) {
    if (!byNorad.has(entry.row[0])) byNorad.set(entry.row[0], entry);
  }
  const debris = [...byNorad.values()].filter((entry) => entry.kind === "DEB");
  if (debris.length !== 10306) throw new Error(`expected 10,306 unique debris, got ${debris.length}`);

  // Screen with the SGP4 radius range over one revolution from baseTime, not
  // with the SATCAT peri/apo columns.  The element set built here is reused
  // by the conjunction scan below.
  const candidates = [];
  let propagationFailures = 0;
  for (const entry of debris) {
    if (EXCLUDED_IDS.has(entry.row[0])) continue;
    const object = initializeElementSet(entry.row, fields);
    const range = orbitRadiusRange(object, { startTime: base, samples: RADIUS_SAMPLES });
    if (!range) {
      propagationFailures += 1;
      continue;
    }
    if (range.rMinKm <= rOut && range.rMaxKm >= rIn) {
      candidates.push({ ...entry, object, rMinKm: range.rMinKm, rMaxKm: range.rMaxKm });
    }
  }
  console.log(`candidates: ${candidates.length} DEB (${RADIUS_SAMPLES}-point SGP4 radius from `
    + `${orbit3d.baseTime}: rMin <= ${rOut.toFixed(3)} km and rMax >= ${rIn.toFixed(3)} km; `
    + `${propagationFailures} propagation failures)`);
  if (propagationFailures > 0) {
    throw new Error(`${propagationFailures} debris failed SGP4 screening`);
  }

  const coarseTimes = [];
  const cssCoarse = [];
  for (let time = base; time <= end; time += COARSE_STEP_MS) {
    coarseTimes.push(time);
    cssCoarse.push(stateAt(css, time));
  }

  const bestByObject = [];
  let index = 0;
  for (const entry of candidates) {
    const object = entry.object;
    const samples = coarseScan(object, cssCoarse, coarseTimes);
    const centers = localMinima(samples);
    let best = { distance: Infinity, time: base };
    for (const center of centers) {
      const candidate = refine(object, css, center, base, end);
      if (candidate.distance < best.distance) best = candidate;
    }
    bestByObject.push({ ...entry, ...best });
    index += 1;
    if (index % 25 === 0) console.log(`scanned ${index}/${candidates.length}`);
  }

  bestByObject.sort((a, b) => a.distance - b.distance);
  const top = bestByObject.slice(0, 5);
  console.log("top five objects:");
  for (const event of top) {
    console.log(`  ${event.distance.toFixed(3)} km  ${new Date(event.time).toISOString()}  `
      + `${event.row[0]} ${event.row[1]} (${event.source}/${event.group})`);
  }

  const events = top.map((event) => {
    // Round the TCA to the nearest 100 ms when that does not change the
    // distance by more than 10 m; this keeps 33687 at the 6.4 table's
    // .900Z sample while leaving the other minima on their 10 ms grid.
    let tca = event.time;
    let distanceKm = event.distance;
    const rounded = Math.round(tca / 100) * 100;
    if (rounded !== tca) {
      const debrisState = stateAt(event.object, rounded);
      const cssState = stateAt(css, rounded);
      if (debrisState && cssState) {
        const value = distance(debrisState, cssState);
        if (value - distanceKm <= 0.01) {
          tca = rounded;
          distanceKm = value;
        }
      }
    }
    const debrisState = stateAt(event.object, tca);
    const cssState = stateAt(css, tca);
    const relativeVelocity = {
      x: debrisState.velocity.x - cssState.velocity.x,
      y: debrisState.velocity.y - cssState.velocity.y,
      z: debrisState.velocity.z - cssState.velocity.z,
    };
    const table = rtnTable(event.object, css, tca);
    const rtnMinimum = minimumDistance(table);
    const sourceEvent = event.source === "ORBIT3D" ? event.group : null;
    const breakupYear = event.date ? Number(event.date.slice(0, 4)) : null;
    // |epoch - baseTime|; 40507's epoch is 5.87 h after baseTime, so keep
    // the magnitude (the 3D scene's freshness filter also uses abs()).
    const epochAgeHours = round2(Math.abs(base - event.object.epoch) / HOUR_MS);
    return {
      tcaUtc: new Date(tca).toISOString(),
      missDistanceKm: rtnMinimum,
      relativeSpeedKmS: Math.round(Math.hypot(
        relativeVelocity.x, relativeVelocity.y, relativeVelocity.z,
      ) * 1000) / 1000,
      debris: {
        norad: event.row[0],
        name: event.row[1],
        group: event.group,
      },
      sourceEvent,
      breakupYear,
      epochAgeHours,
      rtn: table,
    };
  });

  // Store chronologically so the five TCA values are strictly increasing.
  events.sort((a, b) => Date.parse(a.tcaUtc) - Date.parse(b.tcaUtc));

  const under20km = events.filter((event) => event.missDistanceKm < 20).length;
  const under50km = events.filter((event) => event.missDistanceKm < 50).length;

  const within48h = candidates.filter(
    (entry) => Math.abs(base - entry.object.epoch) <= 48 * HOUR_MS,
  ).length;
  const earlierThanBase = candidates.filter((entry) => entry.object.epoch < base).length;

  // Boundary-case diagnostic requested for the design document: 33687 is
  // 1.8 km below the 392.9 km shell edge at baseTime, but 1.3 km above it at
  // its own (125 h older) element epoch.  Computing both here keeps the note
  // tied to the actual 128-point function instead of a hand-copied number.
  let screenNote = "锚点与 72 h 搜索一致（baseTime）";
  const probe = debris.find((entry) => entry.row[0] === 33687);
  if (probe) {
    const probeObject = initializeElementSet(probe.row, fields);
    const atBase = orbitRadiusRange(probeObject, { startTime: base, samples: RADIUS_SAMPLES });
    const atEpoch = orbitRadiusRange(probeObject, {
      startTime: probeObject.epoch,
      samples: RADIUS_SAMPLES,
    });
    screenNote = `33687 在 baseTime 下 rMin=${(atBase.rMinKm - EARTH_RADIUS_KM).toFixed(2)} km；`
      + `在其自身历元 ${new Date(probeObject.epoch).toISOString().slice(0, 10)} 下为 `
      + `${(atEpoch.rMinKm - EARTH_RADIUS_KM).toFixed(2)} km，会掉出候选带。故锚点必须与搜索一致`;
  }
  const screen = {
    method: `sgp4-${RADIUS_SAMPLES}pt`,
    anchor: `baseTime ${orbit3d.baseTime}`,
    criterion: `rMin <= ${rOut.toFixed(3)} && rMax >= ${rIn.toFixed(3)}`,
    note: screenNote,
  };

  const payload = {
    snapshot: orbit3d.snapshot,
    actor: "css",
    windowHours: WINDOW_HOURS,
    baseTime: orbit3d.baseTime,
    screen,
    actorEpochAgeHours: round2(Math.abs(base - css.epoch) / HOUR_MS),
    method: "satellite.js 6.0.1 SGP4；数据源 ORBIT3D 8 个事件组 4,288 枚 + ORBIT_LAYERS extra-debris 6,018 枚，"
      + "按 NORAD 去重得 10,306 枚 DEB；候选 = 从基准时刻起算一个轨道周期、128 点等时采样 SGP4 地心距，"
      + `rMin ≤ ${rOut.toFixed(3)} km 且 rMax ≥ ${rIn.toFixed(3)} km 的碎片 ${candidates.length} 枚`
      + "（天宫三舱与停靠的 SZ-20/21/22/23 模块按 NORAD 排除；壳层 382.0/392.9 km 由 54216 的 GP 根数现算）；"
      + "粗扫 60 s 定位全部局部极小，每个极小 ±60 s 内 10 ms 细扫，取每枚碎片全局最小；"
      + `按场景同款 |Δ|≤48 h 只剩 ${within48h} 枚，若只算早于基点则 ${earlierThanBase} 枚；`
      + "计数口径 = 每枚碎片的全局最小，同枚只计一次。",
    counts: { under20km, under50km },
    events,
  };

  const header = `/*
 * CSS (Tiangong) conjunction precomputation for 03-避碰演示.html.
 * Generated by src/prepare_conjunctions.mjs; do not edit by hand.
 *
 * candidates: ${candidates.length} DEB, one revolution from ${orbit3d.baseTime}
 *             sampled at ${RADIUS_SAMPLES} SGP4 points; rMin <= ${rOut.toFixed(3)} km
 *             and rMax >= ${rIn.toFixed(3)} km; NORAD-deduplicated; CSS complex
 *             and docked SZ-20/21/22/23 modules excluded.
 * search: coarse 60 s over 72 h, then every local minimum refined over
 *         +/-60 s at 10 ms; five closest debris objects are kept.
 * rtn:    [-10 s, +10 s], 0.05 s, 401 samples, CSS R/T/N frame (km).
 */
`;
  const text = header + "window.CONJUNCTIONS = "
    + JSON.stringify(payload, null, 0) + ";\n";
  fs.writeFileSync(path.join(DATA, "CONJUNCTIONS.js"), text, "utf8");
  console.log(`wrote ${path.join(DATA, "CONJUNCTIONS.js")}`);
  console.log(`counts: under20km=${under20km} under50km=${under50km}`);
}

function verify() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const actors = loadWindow(path.join(DATA, "ORBIT_ACTORS.js")).ORBIT_ACTORS;
  assert.equal(JSON.stringify(actors.fields), JSON.stringify(orbit3d.fields));
  assert.equal(actors.fields.length, 13);
  assert.equal(actors.snapshot, "2026-12-05");
  const actorRows = [
    ...actors.station.rows.map((row) => ["station", row]),
    ...actors.iss.rows.map((row) => ["iss", row]),
    ...actors.beidou.groups.flatMap((group) => group.rows.map((row) => [group.key, row])),
  ];
  for (const [where, row] of actorRows) {
    assert.equal(row.length, 15, `${where} ${row[0]} row length`);
    const object = modelInitialize(row, actors.fields, { key: where });
    assert.ok(modelStateAt(object, Date.parse(orbit3d.baseTime)), `${where} ${row[0]} state`);
  }
  assert.equal(actors.station.rows.length, 3);
  assert.equal(actors.iss.rows.length, 1);
  assert.equal(JSON.stringify(actors.beidou.groups.map((group) => [group.key, group.rows.length])),
    JSON.stringify([["beidou-meo", 28], ["beidou-igso", 5], ["beidou-geo", 6]]));
  assert.ok(!actorRows.some(([, row]) => row[0] === 66515));
  console.log(`ORBIT_ACTORS fields=${actors.fields.length} rows=${actorRows.length}`);
  console.log(`station rows=${actors.station.rows.length} (modelled as 1 point), iss rows=${actors.iss.rows.length}`);
  console.log("beidou " + actors.beidou.groups.map((group) => `${group.key}=${group.rows.length}`).join(" "));
  console.log("all ORBIT_ACTORS rows initialize() + stateAt() OK; 66515 excluded from station.rows");

  const conjunctions = loadWindow(path.join(DATA, "CONJUNCTIONS.js")).CONJUNCTIONS;
  assert.equal(conjunctions.actor, "css");
  assert.equal(conjunctions.windowHours, 72);
  assert.equal(conjunctions.events.length, 5);
  assert.ok(!("years" in conjunctions));
  assert.ok(!conjunctions.events.some((event) => "years" in event));
  for (let index = 1; index < conjunctions.events.length; index += 1) {
    assert.ok(Date.parse(conjunctions.events[index].tcaUtc)
      > Date.parse(conjunctions.events[index - 1].tcaUtc), "TCA must increase");
  }
  for (const event of conjunctions.events) {
    assert.equal(event.rtn.r.length, 401);
    assert.equal(event.rtn.t.length, 401);
    assert.equal(event.rtn.n.length, 401);
    assert.equal(event.rtn.t0, -10);
    assert.equal(event.rtn.dt, 0.05);
    const minimum = Math.min(...event.rtn.r.map((value, index) => Math.hypot(
      value, event.rtn.t[index], event.rtn.n[index],
    )));
    assert.ok(Math.abs(minimum - event.missDistanceKm) < 1e-6, "miss != RTN minimum");
    assert.ok(!EXCLUDED_IDS.has(event.debris.norad), "excluded object in conjunctions");
  }
  assert.equal(conjunctions.counts.under20km,
    conjunctions.events.filter((event) => event.missDistanceKm < 20).length);
  assert.equal(conjunctions.counts.under50km,
    conjunctions.events.filter((event) => event.missDistanceKm < 50).length);
  const orbitGroups = new Map(orbit3d.groups.map((group) => [group.key, group.date]));
  for (const event of conjunctions.events) {
    if (event.sourceEvent !== null) {
      assert.ok(orbitGroups.has(event.sourceEvent), `${event.debris.norad} sourceEvent`);
      assert.equal(event.breakupYear,
        Number(orbitGroups.get(event.sourceEvent).slice(0, 4)),
        `${event.debris.norad} breakupYear`);
    } else {
      assert.equal(event.breakupYear, null, `${event.debris.norad} breakupYear`);
    }
    assert.ok(Number.isFinite(event.epochAgeHours) && event.epochAgeHours > 0,
      `${event.debris.norad} epochAgeHours`);
  }
  assert.ok(Number.isFinite(conjunctions.actorEpochAgeHours)
    && conjunctions.actorEpochAgeHours > 0, "actorEpochAgeHours");
  const rankedDistances = [...conjunctions.events]
    .sort((a, b) => a.missDistanceKm - b.missDistanceKm)
    .map((event) => event.missDistanceKm.toFixed(3));
  const mainEvent = conjunctions.events.find((event) => event.debris.norad === 33687);
  if (mainEvent) {
    assert.ok(Math.abs(mainEvent.epochAgeHours - 125.18) < 0.01, "33687 epoch age");
  }
  assert.ok(Math.abs(conjunctions.actorEpochAgeHours - 20.57) < 0.01, "actor epoch age");
  console.log(`CONJUNCTIONS events=${conjunctions.events.length}, `
    + `counts=${JSON.stringify(conjunctions.counts)}, `
    + `actorEpochAgeHours=${conjunctions.actorEpochAgeHours}, `
    + `ranked=${rankedDistances.join("/")}`);
  for (const event of conjunctions.events) {
    console.log(`  ${event.tcaUtc}  ${event.missDistanceKm.toFixed(3)} km  `
      + `${event.relativeSpeedKmS.toFixed(3)} km/s  ${event.debris.norad} ${event.debris.name} `
      + `age=${event.epochAgeHours.toFixed(2)} h source=${event.sourceEvent} year=${event.breakupYear}`);
  }
  console.log("all CONJUNCTIONS assertions passed: 401 samples, RTN min == miss, TCA increasing, "
    + "no excluded object, no years, epoch ages > 0");
}

function annotate() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const fields = orbit3d.fields;
  const base = Date.parse(orbit3d.baseTime);

  const stationRows = readCsv(path.join(RAW, "station.csv"));
  const cssGp = stationRows.find((row) => Number(row.NORAD_CAT_ID) === CSS_REFERENCE_ID);
  if (!cssGp) throw new Error(`CSS ${CSS_REFERENCE_ID} missing from station.csv`);
  const cssHeights = keplerHeights(Number(cssGp.MEAN_MOTION), Number(cssGp.ECCENTRICITY));
  const cssRow = [...gpRow(cssGp, fields), ...Object.values(cssHeights)];
  const css = initializeElementSet(cssRow, fields);

  const byNorad = new Map();
  for (const group of orbit3d.groups) {
    for (const row of group.rows) if (!byNorad.has(row[0])) byNorad.set(row[0], row);
  }
  for (const group of orbitLayers.groups) {
    for (const row of group.rows) if (!byNorad.has(row[0])) byNorad.set(row[0], row);
  }

  const file = path.join(DATA, "CONJUNCTIONS.js");
  const text = fs.readFileSync(file, "utf8");
  const marker = "window.CONJUNCTIONS = ";
  const markerIndex = text.indexOf(marker);
  if (markerIndex < 0) throw new Error("CONJUNCTIONS.js marker not found");
  const prefix = text.slice(0, markerIndex + marker.length);
  const json = text.slice(markerIndex + marker.length).trim().replace(/;\s*$/, "");
  const existing = JSON.parse(json);

  const events = existing.events.map((event) => {
    const row = byNorad.get(event.debris.norad);
    if (!row) throw new Error(`NORAD ${event.debris.norad} missing from data`);
    const object = initializeElementSet(row, fields);
    return {
      tcaUtc: event.tcaUtc,
      missDistanceKm: event.missDistanceKm,
      relativeSpeedKmS: event.relativeSpeedKmS,
      debris: event.debris,
      sourceEvent: event.sourceEvent,
      breakupYear: event.breakupYear,
      epochAgeHours: round2(Math.abs(base - object.epoch) / HOUR_MS),
      rtn: event.rtn,
    };
  });

  const sentence = "；计数口径 = 每枚碎片的全局最小，同枚只计一次。";
  const method = existing.method.includes("计数口径")
    ? existing.method
    : existing.method.replace(/。$/, "") + sentence;

  const updated = {
    snapshot: existing.snapshot,
    actor: existing.actor,
    windowHours: existing.windowHours,
    baseTime: existing.baseTime,
    actorEpochAgeHours: round2(Math.abs(base - css.epoch) / HOUR_MS),
    method,
    counts: existing.counts,
    events,
  };
  fs.writeFileSync(file, prefix + JSON.stringify(updated) + ";\n", "utf8");
  console.log(`annotated ${file}`);
}

if (process.argv.includes("--verify-only")) {
  verify();
} else if (process.argv.includes("--annotate")) {
  annotate();
  verify();
} else {
  main();
  verify();
}
