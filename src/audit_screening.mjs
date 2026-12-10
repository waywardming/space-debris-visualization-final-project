/*
 * Screening audit: does 128-point uniform-in-time SGP4 sampling miss
 * high-eccentricity objects whose perigee passage is short?
 *
 * A uniform time grid spends almost no samples near perigee when e is large,
 * so a single revolution can step over the entire low-radius arc.  This audit
 * re-screens every e > 0.05 object with 2048 points uniform in eccentric
 * anomaly E (so the time grid clusters near perigee) and reports:
 *
 *   - how many objects the time-uniform screen missed;
 *   - their NORAD / e / E-uniform rMin;
 *   - for the newly admitted objects only, a 72 h coarse scan (60 s) against
 *     the CSS to see whether any of them comes within 50 km.
 *
 * It reads the same data and uses the same SGP4 path as the preparation
 * scripts.  It does not modify any data file.
 *
 * Usage:
 *   node src/audit_screening.mjs
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { sgp4 } from "satellite.js";
import { initializeElementSet, orbitRadiusProfile, EARTH_RADIUS_KM } from "./screen-bands.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../data");
// 与 prepare_payload_doubling.mjs 的产物放在一起：--delta 直接读这个目录，
// 两边路径不一致时它会找不到文件（踩过一次）。
const OUT_DIR = path.resolve(HERE, "../scratch/payload_doubling");
const OUT_FILE = path.join(OUT_DIR, "SCREEN_AUDIT.js");
const OUT_JSON = path.join(OUT_DIR, "SCREEN_AUDIT.json");

const ECCENTRICITY_FLOOR = 0.05;
const E_SAMPLES = 2048;
const TIME_SAMPLES = 128;
const COARSE_STEP_MS = 60000;
const CSS_REFERENCE_ID = 54216;
const EXCLUDED_IDS = new Set([48274, 66515, 101575, 67481, 69328]);
const THRESHOLD_KM = 50;
const POLAR_KM = 6356.7523142;
const SECONDS_PER_DAY = 86400;
// Recorded value from the 2026-12-10 run.  --verify-only fails if the current
// data or code no longer reproduces it.
const EXPECTED_MISSED = 17;

function loadWindow(file) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  return context.window;
}

function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(header.map((key, index) => [key, cells[index]]));
  });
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

// Times uniform in E over one revolution starting at baseTime.  M = E - e sin E,
// so the time offset from a reference mean anomaly is (M - M0) / n.  This is
// not an SGP4 model of the anomaly; it is only a sample-placement rule, and
// every radius still comes from sgp4().
function eccentricAnomalyTimes(object, row, base, samples) {
  const meanMotion = Number(row[4]); // rev / day
  const e = Number(row[5]);
  const n = meanMotion * 2 * Math.PI / SECONDS_PER_DAY; // rad / s
  const periodS = SECONDS_PER_DAY / meanMotion;
  const M0 = Number(row[9]) * Math.PI / 180;
  const shift = n * (base - object.epoch) / 1000;
  const times = new Float64Array(samples);
  for (let index = 0; index < samples; index += 1) {
    const E = 2 * Math.PI * index / samples;
    const M = E - e * Math.sin(E);
    let offset = (M - M0 - shift) % (2 * Math.PI);
    if (offset < 0) offset += 2 * Math.PI;
    times[index] = base + (offset / n) * 1000;
  }
  return { times, periodS };
}

function eUniformRange(object, row, base, samples) {
  const { times } = eccentricAnomalyTimes(object, row, base, samples);
  let rMinKm = Infinity;
  let rMaxKm = -Infinity;
  for (const time of times) {
    const state = stateAt(object, time);
    if (!state) return null;
    const radius = Math.hypot(state.position.x, state.position.y, state.position.z);
    if (radius < rMinKm) rMinKm = radius;
    if (radius > rMaxKm) rMaxKm = radius;
  }
  return { rMinKm, rMaxKm, samples };
}

function main() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const fields = orbit3d.fields;
  const base = Date.parse(orbit3d.baseTime);

  const stationRows = readCsv(path.join(DATA, "raw", "station.csv"));
  const cssGp = stationRows.find((row) => Number(row.NORAD_CAT_ID) === CSS_REFERENCE_ID);
  if (!cssGp) throw new Error(`CSS ${CSS_REFERENCE_ID} missing from station.csv`);
  const cssObject = initializeElementSet(gpRow(cssGp, fields), fields);
  const rIn = EARTH_RADIUS_KM + 382.0;
  const rOut = EARTH_RADIUS_KM + 392.9;

  const entries = [];
  for (const group of orbit3d.groups) {
    for (const row of group.rows) entries.push({ row, kind: "DEB", source: "ORBIT3D", group: group.key });
  }
  for (const group of orbitLayers.groups) {
    const kind = group.kind === "R/B" ? "RB" : group.kind;
    for (const row of group.rows) entries.push({ row, kind, source: "ORBIT_LAYERS", group: group.key });
  }
  const byNorad = new Map();
  for (const entry of entries) {
    if (!byNorad.has(entry.row[0])) byNorad.set(entry.row[0], entry);
  }
  const unique = [...byNorad.values()];

  const counts = {
    total: 0, timeUniform: 0, eGtFloor: 0, eUniform: 0, missed: 0,
  };
  const missed = [];
  const started = Date.now();
  for (const entry of unique) {
    if (EXCLUDED_IDS.has(entry.row[0])) continue;
    counts.total += 1;
    const object = initializeElementSet(entry.row, fields);
    const timeProfile = orbitRadiusProfile(object, { startTime: base, samples: TIME_SAMPLES });
    if (!timeProfile) throw new Error(`${entry.row[0]} time-uniform propagation failed`);
    if (timeProfile.rMinKm <= rOut && timeProfile.rMaxKm >= rIn) counts.timeUniform += 1;
    if (!(Number(entry.row[5]) > ECCENTRICITY_FLOOR)) continue;
    counts.eGtFloor += 1;
    const eProfile = eUniformRange(object, entry.row, base, E_SAMPLES);
    if (!eProfile) throw new Error(`${entry.row[0]} E-uniform propagation failed`);
    const inE = eProfile.rMinKm <= rOut && eProfile.rMaxKm >= rIn;
    if (inE) counts.eUniform += 1;
    if (inE && !(timeProfile.rMinKm <= rOut && timeProfile.rMaxKm >= rIn)) {
      counts.missed += 1;
      missed.push({
        norad: entry.row[0],
        name: entry.row[1],
        kind: entry.kind,
        e: Number(entry.row[5]),
        satcatPeri: entry.row[13],
        satcatApo: entry.row[14],
        timeUniformRMinKm: timeProfile.rMinKm,
        timeUniformRMaxKm: timeProfile.rMaxKm,
        eUniformRMinKm: eProfile.rMinKm,
        eUniformRMaxKm: eProfile.rMaxKm,
        rMinDeltaKm: timeProfile.rMinKm - eProfile.rMinKm,
      });
    }
  }
  console.log(`screening audit: ${counts.total} objects, e > ${ECCENTRICITY_FLOOR}: ${counts.eGtFloor}`);
  console.log(`time-uniform (128) candidates: ${counts.timeUniform}`);
  console.log(`E-uniform (2048) candidates among e > ${ECCENTRICITY_FLOOR}: ${counts.eUniform}`);
  console.log(`missed by time-uniform: ${counts.missed}`);
  for (const item of missed) {
    console.log(`  ${item.norad} ${item.name} (${item.kind}) e=${item.e.toFixed(5)} `
      + `rMin ${item.timeUniformRMinKm.toFixed(2)} -> ${item.eUniformRMinKm.toFixed(2)} km `
      + `(surface ${(item.eUniformRMinKm - EARTH_RADIUS_KM).toFixed(2)} km)`);
  }

  if (missed.length === 0) {
    console.log("no missed objects: the 72 h coarse scan is not needed");
    console.log(`audit runtime ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return;
  }

  // 72 h coarse scan for the newly admitted objects only.
  const end = base + 72 * 3600000;
  const times = [];
  const cssStates = [];
  for (let time = base; time <= end; time += COARSE_STEP_MS) {
    times.push(time);
    cssStates.push(stateAt(cssObject, time));
  }
  for (const item of missed) {
    const object = initializeElementSet(byNorad.get(item.norad).row, fields);
    let best = Infinity;
    let bestTime = null;
    for (let index = 0; index < times.length; index += 1) {
      const debrisState = stateAt(object, times[index]);
      const cssState = cssStates[index];
      if (!debrisState || !cssState) continue;
      const value = Math.hypot(
        debrisState.position.x - cssState.position.x,
        debrisState.position.y - cssState.position.y,
        debrisState.position.z - cssState.position.z,
      );
      if (value < best) {
        best = value;
        bestTime = times[index];
      }
    }
    item.coarse72hKm = best;
    item.coarse72hTca = bestTime ? new Date(bestTime).toISOString() : null;
    console.log(`  72 h coarse: ${item.norad} ${best.toFixed(3)} km @ ${item.coarse72hTca} `
      + `-> ${best < THRESHOLD_KM ? "UNDER 50 km" : "above 50 km"}`);
  }
  const under50 = missed.filter((item) => item.coarse72hKm < THRESHOLD_KM);
  console.log(`newly admitted objects under ${THRESHOLD_KM} km in 72 h: ${under50.length}`);
  console.log(`audit runtime ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return {
    eccentricityFloor: ECCENTRICITY_FLOOR,
    eUniformSamples: E_SAMPLES,
    timeUniformSamples: TIME_SAMPLES,
    counts,
    missed,
    under50In72h: under50.map((item) => item.norad),
  };
}

function writeAudit(result) {
  const payload = {
    generatedAt: new Date().toISOString(),
    source: "src/audit_screening.mjs",
    snapshot: "2026-12-05",
    baseTime: "2026-12-07T06:00:00Z",
    ...result,
    delta30d: null,
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.writeFileSync(OUT_FILE, `/*
 * Screening audit for the sampled-SGP4 candidate filter.
 * Generated by src/audit_screening.mjs; do not edit by hand.
 */
window.SCREEN_AUDIT = ${JSON.stringify(payload)};
`, "utf8");
  console.log(`wrote ${OUT_FILE}`);
  console.log(`wrote ${OUT_JSON}`);
}

function verifyOnly() {
  if (!fs.existsSync(OUT_JSON)) {
    console.error(`missing ${OUT_JSON}; run without --verify-only first`);
    process.exitCode = 1;
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(OUT_JSON, "utf8"));
  const checks = [
    ["missedBy128pt == expected", recorded.counts?.missed === EXPECTED_MISSED,
      recorded.counts?.missed, EXPECTED_MISSED],
    ["e > floor population recorded", recorded.counts?.eGtFloor > 0,
      recorded.counts?.eGtFloor, ">0"],
    ["no missed object under 50 km in 72 h", (recorded.under50In72h ?? []).length === 0,
      recorded.under50In72h, []],
    ["missed list length == count", (recorded.missed ?? []).length === recorded.counts?.missed,
      (recorded.missed ?? []).length, recorded.counts?.missed],
  ];
  let pass = true;
  for (const [name, ok, measured, expected] of checks) {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}  measured=${JSON.stringify(measured)} `
      + `expected=${JSON.stringify(expected)}`);
    if (!ok) pass = false;
  }
  console.log(`screen audit verification: ${pass ? "PASS" : "FAIL"}`);
  if (!pass) process.exitCode = 1;
}

const VERIFY = process.argv.includes("--verify-only");
if (VERIFY) {
  verifyOnly();
} else {
  const result = main();
  if (result) writeAudit(result);
}
