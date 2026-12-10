/*
 * verify_refresh.mjs — recompute seven known CSS (Tiangong) conjunction events
 * with the element sets captured on 2026-12-09 and measure how far the
 * 2026-12-07 prediction moves.
 *
 * Baseline (old) elements:
 *   data/ORBIT3D.js + data/ORBIT_LAYERS.js (same NORAD-dedup as
 *   src/prepare_payload_doubling.mjs) and data/raw/station.csv (54216).
 * Refreshed (new) elements:
 *   https://celestrak.org/NORAD/elements/gp.php?CATNR=<NORAD>&FORMAT=json
 *   one request per object, >= 1.3 s apart, saved outside the repository in
 *   %TEMP%/snapshot-2026-12-09/gp-<norad>.json.
 *
 * Propagation and geometry are copied verbatim from
 * src/prepare_conjunctions.mjs (initialize / stateAt / distance / coarseScan /
 * localMinima / refine).  The station is 54216 (CSS MENGTIAN), the reference
 * used by data/CONJUNCTIONS.js and data/CONJ_RATE.js.
 *
 * Distances at each event's original TCA:
 *   A = old object  x old 54216   (must reproduce the recorded value, 0.01 km)
 *   B = new object  x old 54216
 *   C = new object  x new 54216
 * Each object is also re-scanned with the new elements inside its original
 * window (72 h or 30 d from 2026-12-07T06:00Z), same coarse 60 s scan plus a
 * 10 ms refine of every local minimum over +/-60 s, keeping the global
 * minimum.  The same scan is run with the old elements first, so the old
 * global minimum is reproduced from the repository rather than trusted from
 * the report table.
 *
 * Usage:
 *   node src/verify_refresh.mjs             fetch today's GP, then scan
 *   node src/verify_refresh.mjs --offline   reuse the gp-<norad>.json files
 *                                           already in the snapshot directory
 *
 * Output:
 *   %TEMP%/snapshot-2026-12-09/REFRESH_VERIFY.js  (window.REFRESH_VERIFY)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { json2satrec, sgp4 } from "satellite.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DATA = path.join(ROOT, "data");
const RAW = path.join(DATA, "raw");
const OUT_DIR = path.join(os.tmpdir(), "snapshot-2026-12-09");
const OFFLINE = process.argv.includes("--offline");

const MU = 398600.4418;
const EARTH_RADIUS = 6378.137;
const POLAR_KM = 6356.7523142;
const HOUR_MS = 3600 * 1000;
const COARSE_STEP_MS = 60 * 1000;
const FINE_STEP_MS = 10;

const CSS_REFERENCE_ID = 54216;
const REQUEST_GAP_MS = 1300;
const MAX_RETRIES = 2;
const REQUEST_TIMEOUT_MS = 45000;
const A_TOLERANCE_KM = 0.01;
const UA = "space-debris-visualization/verify_refresh (+local coursework)";

const FETCHED_FROM = "https://celestrak.org/NORAD/elements/gp.php?CATNR=<NORAD>&FORMAT=json";
const gpUrl = (norad) => FETCHED_FROM.replace("<NORAD>", String(norad));

// windowHours follows the original scan: 72 h for the events that came out of
// the chapter-4 72 h run, 30 d for the CONJ_RATE 30 d run.  tableKm is the
// distance quoted in the task table; it seeds the A gate.
// 5599: the task table prints 2026-12-09, but the repository records
// 2026-12-10T03:49:41.800Z and only that time reproduces 33.308 km (12-09 is
// 11,039 km away), so the repository value is used.
// 40507: the task table only says "around 07:18Z"; data/CONJUNCTIONS.js has
// 2026-12-07T07:18:50.000Z / 73.074487 km.
const TARGETS = [
  {
    norad: 39270, name: "POPACS 3", expectedOldEpoch: "2026-12-07T11:14:16",
    windowHours: 72, tableKm: 4.151892, tcaUtc: "2026-12-08T16:16:19.900Z", tcaNote: null,
  },
  {
    norad: 63298, name: "2025-055H", expectedOldEpoch: "2026-12-07T21:22:57",
    windowHours: 720, tableKm: 1.896141, tcaUtc: "2026-12-12T15:15:03.170Z", tcaNote: null,
  },
  {
    norad: 48907, name: "MANDRAKE 2 ABLE", expectedOldEpoch: "2026-12-07T11:12:04",
    windowHours: 720, tableKm: 2.014992, tcaUtc: "2026-12-13T09:10:43.360Z", tcaNote: null,
  },
  {
    norad: 41108, name: "FREGAT DEB [TANK]", expectedOldEpoch: "2026-12-07T18:02:05",
    windowHours: 720, tableKm: 9.562806, tcaUtc: "2027-01-03T16:17:34.300Z", tcaNote: null,
  },
  {
    norad: 5599, name: "OV1-5 DEB", expectedOldEpoch: "2026-12-07T04:17:02",
    windowHours: 72, tableKm: 33.308161, tcaUtc: "2026-12-10T03:49:41.800Z",
    tcaNote: "task table says 2026-12-09; repository CONJUNCTIONS.js has 2026-12-10 and reproduces 33.308161 km",
  },
  {
    norad: 40507, name: "BREEZE-M DEB [TANK]", expectedOldEpoch: "2026-12-07T11:52:12",
    windowHours: 72, tableKm: 73.0745, tcaUtc: "2026-12-07T07:18:50.000Z",
    tcaNote: "task table only says 'around 07:18Z'; CONJUNCTIONS.js has 07:18:50.000Z",
  },
  {
    norad: 33687, name: "FENGYUN 1C DEB", expectedOldEpoch: "2026-12-02T00:48:54",
    windowHours: 72, tableKm: 17.014615, tcaUtc: "2026-12-08T10:10:08.900Z", tcaNote: null,
  },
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

function heightsOf(meanMotion, eccentricity) {
  const n = Number(meanMotion) * 2 * Math.PI / 86400;
  const a = (MU / (n * n)) ** (1 / 3);
  return {
    peri: Math.round((a * (1 - Number(eccentricity)) - EARTH_RADIUS) * 10) / 10,
    apo: Math.round((a * (1 + Number(eccentricity)) - EARTH_RADIUS) * 10) / 10,
  };
}

// Unrounded peri/apo, only used to flag objects sitting exactly on an edge of
// the candidate band (see exactHeights() in src/prepare_payload_doubling.mjs).
function exactHeightsOf(meanMotion, eccentricity) {
  const n = Number(meanMotion) * 2 * Math.PI / 86400;
  const a = (MU / (n * n)) ** (1 / 3);
  return {
    peri: a * (1 - Number(eccentricity)) - EARTH_RADIUS,
    apo: a * (1 + Number(eccentricity)) - EARTH_RADIUS,
  };
}

function heights(gp) {
  return heightsOf(gp.MEAN_MOTION, gp.ECCENTRICITY);
}

function gpRow(gp, fields) {
  return [
    Number(gp.NORAD_CAT_ID), gp.OBJECT_NAME, gp.OBJECT_ID, gp.EPOCH,
    ...fields.slice(4).map((key) => Number(gp[key])),
  ];
}

function ommToRow(omm) {
  return [
    Number(omm.NORAD_CAT_ID), omm.OBJECT_NAME, omm.OBJECT_ID, omm.EPOCH,
    Number(omm.MEAN_MOTION), Number(omm.ECCENTRICITY), Number(omm.INCLINATION),
    Number(omm.RA_OF_ASC_NODE), Number(omm.ARG_OF_PERICENTER), Number(omm.MEAN_ANOMALY),
    Number(omm.BSTAR), Number(omm.MEAN_MOTION_DOT), Number(omm.MEAN_MOTION_DDOT),
  ];
}

function initialize(row, fields) {
  const omm = Object.fromEntries(fields.map((key, index) => [key, row[index]]));
  const fraction = omm.EPOCH.split(".")[1] || "";
  const subMillisecond = Number(fraction.padEnd(6, "0").slice(3, 6)) / 1000;
  return {
    row,
    satrec: json2satrec(omm),
    epoch: Date.parse(omm.EPOCH + "Z") + subMillisecond,
  };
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

function round2(value) {
  return Math.round(value * 100) / 100;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function num6(value) {
  return Number.isFinite(value) ? round6(value) : null;
}

function num3(value) {
  return Number.isFinite(value) ? round3(value) : null;
}

function num2(value) {
  return Number.isFinite(value) ? round2(value) : null;
}

function fmtKm(value) {
  return Number.isFinite(value) ? value.toFixed(3) : "n/a";
}

function distanceAt(a, b, time) {
  const stateA = stateAt(a, time);
  const stateB = stateAt(b, time);
  if (!stateA || !stateB) return null;
  return distance(stateA, stateB);
}

function relativeSpeedAt(a, b, time) {
  const stateA = stateAt(a, time);
  const stateB = stateAt(b, time);
  if (!stateA || !stateB) return null;
  return Math.hypot(
    stateA.velocity.x - stateB.velocity.x,
    stateA.velocity.y - stateB.velocity.y,
    stateA.velocity.z - stateB.velocity.z,
  );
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
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

function loadOldInputs() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const fields = orbit3d.fields;
  const base = Date.parse(orbit3d.baseTime);

  const byNorad = new Map();
  for (const group of orbit3d.groups) {
    for (const row of group.rows) {
      if (!byNorad.has(row[0])) byNorad.set(row[0], { row, source: `ORBIT3D/${group.key}` });
    }
  }
  for (const group of orbitLayers.groups) {
    for (const row of group.rows) {
      if (!byNorad.has(row[0])) byNorad.set(row[0], { row, source: `ORBIT_LAYERS/${group.key}` });
    }
  }

  const stationRows = readCsv(path.join(RAW, "station.csv"));
  const stationGp = stationRows.find((row) => Number(row.NORAD_CAT_ID) === CSS_REFERENCE_ID);
  if (!stationGp) throw new Error(`CSS ${CSS_REFERENCE_ID} missing from station.csv`);
  const oldStation = initialize(gpRow(stationGp, fields), fields);

  return { orbit3d, orbitLayers, fields, base, byNorad, stationGp, oldStation };
}

/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastRequestAt = 0;

function parseGpText(text, norad) {
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("empty GP response");
  }
  const omm = parsed.find((item) => Number(item.NORAD_CAT_ID) === Number(norad)) || parsed[0];
  if (!omm || Number(omm.NORAD_CAT_ID) !== Number(norad)) {
    throw new Error(`GP response is not for NORAD ${norad}`);
  }
  for (const key of ["OBJECT_NAME", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION",
    "RA_OF_ASC_NODE", "ARG_OF_PERICENTER", "MEAN_ANOMALY", "BSTAR",
    "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT", "NORAD_CAT_ID"]) {
    if (omm[key] === undefined || omm[key] === null || omm[key] === "") {
      throw new Error(`GP response missing ${key}`);
    }
  }
  return omm;
}

async function fetchOne(norad) {
  const file = path.join(OUT_DIR, `gp-${norad}.json`);
  if (OFFLINE) {
    if (!fs.existsSync(file)) return { ok: false, error: "offline cache missing", file, attempts: 0 };
    try {
      const text = fs.readFileSync(file, "utf8");
      return { ok: true, omm: parseGpText(text, norad), file, attempts: 0, cached: true };
    } catch (error) {
      return { ok: false, error: error.message, file, attempts: 0 };
    }
  }

  let lastError = "unknown fetch error";
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const wait = lastRequestAt + REQUEST_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    try {
      const response = await fetch(gpUrl(norad), {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 120)}`);
      }
      const omm = parseGpText(text, norad);
      fs.writeFileSync(file, text.endsWith("\n") ? text : `${text}\n`, "utf8");
      return { ok: true, omm, file, attempts: attempt + 1 };
    } catch (error) {
      lastError = error?.message || String(error);
      if (attempt < MAX_RETRIES) {
        console.log(`  ${norad}: attempt ${attempt + 1} failed (${lastError}), retrying`);
      }
    }
  }
  return { ok: false, error: lastError, file, attempts: MAX_RETRIES + 1 };
}

/* ------------------------------------------------------------------ */
/* Scan                                                                */
/* ------------------------------------------------------------------ */

function makeScanner(css) {
  const cache = new Map();
  return (object, windowHours) => {
    let cached = cache.get(windowHours);
    if (!cached) {
      const end = base + windowHours * HOUR_MS;
      const times = [];
      const states = [];
      for (let time = base; time <= end; time += COARSE_STEP_MS) {
        times.push(time);
        states.push(stateAt(css, time));
      }
      cached = { times, states, end };
      cache.set(windowHours, cached);
    }
    const samples = coarseScan(object, cached.states, cached.times);
    const centers = localMinima(samples);
    let best = { distance: Infinity, time: base };
    for (const center of centers) {
      const candidate = refine(object, css, center, base, cached.end);
      if (candidate.distance < best.distance) best = candidate;
    }
    return { ...best, minimaRefined: centers.length };
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

let base = 0;

function buildBasicRecord(target, context, fetched) {
  const entry = context.byNorad.get(target.norad);
  if (!entry) throw new Error(`NORAD ${target.norad} missing from data/ORBIT3D.js + data/ORBIT_LAYERS.js`);
  const oldRow = entry.row;
  if (oldRow[3].slice(0, 19) !== target.expectedOldEpoch) {
    throw new Error(`NORAD ${target.norad} old epoch ${oldRow[3]} != expected ${target.expectedOldEpoch}`);
  }
  const oldObject = initialize(oldRow, context.fields);
  const tca = Date.parse(target.tcaUtc);
  const fetchedEntry = fetched.get(target.norad);
  const newOmm = fetchedEntry?.ok ? fetchedEntry.omm : null;
  const newObject = newOmm ? initialize(ommToRow(newOmm), context.fields) : null;

  const distA = distanceAt(oldObject, context.oldStation, tca);
  const distB = newObject ? distanceAt(newObject, context.oldStation, tca) : null;
  const distC = newObject && context.newStation
    ? distanceAt(newObject, context.newStation, tca)
    : null;

  const oldHeights = heightsOf(oldRow[4], oldRow[5]);
  const newHeights = newObject ? heightsOf(newOmm.MEAN_MOTION, newOmm.ECCENTRICITY) : null;
  const oldExact = exactHeightsOf(oldRow[4], oldRow[5]);
  const newExact = newObject ? exactHeightsOf(newOmm.MEAN_MOTION, newOmm.ECCENTRICITY) : null;
  const band = heights(context.stationGp);

  let gpStatus = "fetch-failed";
  if (newOmm) gpStatus = newOmm.EPOCH === oldRow[3] ? "no-update" : "updated";

  return {
    norad: target.norad,
    name: oldRow[1],
    newName: newOmm && newOmm.OBJECT_NAME !== oldRow[1] ? newOmm.OBJECT_NAME : null,
    source: entry.source,
    windowHours: target.windowHours,
    tcaUtc: target.tcaUtc,
    tcaNote: target.tcaNote,
    oldEpoch: new Date(oldObject.epoch).toISOString(),
    oldEpochRaw: oldRow[3],
    newEpoch: newObject ? new Date(newObject.epoch).toISOString() : null,
    newEpochRaw: newOmm ? newOmm.EPOCH : null,
    newEpochMinusOldEpochHours: newObject
      ? num2((newObject.epoch - oldObject.epoch) / HOUR_MS)
      : null,
    epochAgeHoursAtTCA: {
      old: num2(Math.abs(tca - oldObject.epoch) / HOUR_MS),
      new: newObject ? num2(Math.abs(tca - newObject.epoch) / HOUR_MS) : null,
    },
    tcaMinusEpochHours: {
      old: num2((tca - oldObject.epoch) / HOUR_MS),
      new: newObject ? num2((tca - newObject.epoch) / HOUR_MS) : null,
    },
    tableKm: target.tableKm,
    distA: num6(distA),
    distB: num6(distB),
    distC: num6(distC),
    aAbsErrorKm: num6(distA === null ? null : Math.abs(distA - target.tableKm)),
    deltaBA: num6(distA !== null && distB !== null ? distB - distA : null),
    deltaCB: num6(distB !== null && distC !== null ? distC - distB : null),
    deltaCA: num6(distA !== null && distC !== null ? distC - distA : null),
    bstar: {
      old: Number(oldRow[10]),
      new: newOmm ? Number(newOmm.BSTAR) : null,
    },
    heightsOld: oldHeights,
    heightsNew: newHeights,
    heightsOldExact: { peri: num3(oldExact.peri), apo: num3(oldExact.apo) },
    heightsNewExact: newExact
      ? { peri: num3(newExact.peri), apo: num3(newExact.apo) }
      : null,
    oldCandidate: oldRow[13] <= band.apo && oldRow[14] >= band.peri,
    stillCandidate: newHeights ? newHeights.peri <= band.apo && newHeights.apo >= band.peri : null,
    stillCandidateExact: newExact
      ? newExact.peri <= band.apo && newExact.apo >= band.peri
      : null,
    // filled after the scans
    oldGlobalMin: null,
    oldGlobalMinTca: null,
    oldGlobalMinMinimaRefined: null,
    newGlobalMin: null,
    newTca: null,
    newGlobalMinMinimaRefined: null,
    newRelativeSpeedKmS: null,
    globalMinDeltaKm: null,
    newTcaShiftHours: null,
    gpStatus,
    fetchAttempts: fetchedEntry?.attempts ?? null,
    gpFile: fetchedEntry?.ok ? fetchedEntry.file : null,
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`snapshot directory: ${OUT_DIR}`);
  console.log(`mode: ${OFFLINE ? "offline (reuse cached GP files)" : "fetch from CelesTrak"}`);

  const context = loadOldInputs();
  base = context.base;
  const band = heights(context.stationGp);
  if (band.peri !== 382 || band.apo !== 392.9) {
    throw new Error(`unexpected CSS band ${JSON.stringify(band)}, expected 382.0 / 392.9`);
  }
  console.log(`baseTime ${context.orbit3d.baseTime}, band ${band.peri}-${band.apo} km, `
    + `station old epoch ${new Date(context.oldStation.epoch).toISOString()}`);

  const ids = [...TARGETS.map((target) => target.norad), CSS_REFERENCE_ID];
  const fetched = new Map();
  for (const norad of ids) {
    const result = await fetchOne(norad);
    fetched.set(norad, result);
    if (result.ok) {
      console.log(`  ${norad}: epoch ${result.omm.EPOCH}${result.cached ? " (cached)" : ""}`);
    } else {
      console.log(`  ${norad}: FETCH FAILED (${result.error})`);
    }
  }

  const stationFetch = fetched.get(CSS_REFERENCE_ID);
  if (stationFetch.ok) {
    context.newStation = initialize(ommToRow(stationFetch.omm), context.fields);
    console.log(`station new epoch ${new Date(context.newStation.epoch).toISOString()}`);
  } else {
    context.newStation = null;
    console.log("station refresh failed: distC and newGlobalMin will be null");
  }

  const records = TARGETS.map((target) => buildBasicRecord(target, context, fetched));

  const aErrors = records
    .filter((record) => record.distA !== null)
    .map((record) => Math.abs(record.distA - record.tableKm));
  const aMaxError = aErrors.length === records.length ? Math.max(...aErrors) : Infinity;
  const aPass = aMaxError <= A_TOLERANCE_KM;
  console.log(`A gate: max |A - table| = ${Number.isFinite(aMaxError) ? aMaxError.toFixed(6) : "n/a"} km `
    + `(tolerance ${A_TOLERANCE_KM}) -> ${aPass ? "PASS" : "FAIL"}`);

  const payload = {
    generatedAt: new Date().toISOString(),
    fetchedFrom: FETCHED_FROM,
    snapshotDir: OUT_DIR,
    offline: OFFLINE,
    baseTime: context.orbit3d.baseTime,
    bandKm: band,
    station: {
      norad: CSS_REFERENCE_ID,
      name: context.stationGp.OBJECT_NAME,
      oldEpoch: new Date(context.oldStation.epoch).toISOString(),
      oldEpochRaw: context.stationGp.EPOCH,
      newEpoch: context.newStation ? new Date(context.newStation.epoch).toISOString() : null,
      newEpochRaw: stationFetch.ok ? stationFetch.omm.EPOCH : null,
      bstar: {
        old: Number(context.stationGp.BSTAR),
        new: stationFetch.ok ? Number(stationFetch.omm.BSTAR) : null,
      },
    },
    stationOldEpoch: new Date(context.oldStation.epoch).toISOString(),
    stationNewEpoch: context.newStation ? new Date(context.newStation.epoch).toISOString() : null,
    method: "satellite.js 6.0.1 SGP4, same stateAt/distance/coarseScan/localMinima/refine as "
      + "src/prepare_conjunctions.mjs. A = old x old 54216, B = new x old 54216, "
      + "C = new x new 54216, all at the original TCA. Global minimum re-scan: coarse 60 s over "
      + "the original window from 2026-12-07T06:00Z, every local minimum refined +/-60 s at 10 ms, "
      + "new object x new 54216. epochAgeHoursAtTCA is |TCA - epoch|; tcaMinusEpochHours keeps "
      + "the sign (negative = element set newer than the TCA, backward propagation).",
    aborted: !aPass,
    abortReason: aPass ? null : `A reproduction failed: max error ${aMaxError} km > ${A_TOLERANCE_KM} km`,
    records,
    checks: {
      aReproduction: {
        toleranceKm: A_TOLERANCE_KM, maxAbsErrorKm: num6(aMaxError), pass: aPass,
      },
      oldGlobalMinReproduction: { toleranceKm: A_TOLERANCE_KM, maxAbsErrorKm: null, pass: null },
    },
    summary: null,
  };

  const outFile = path.join(OUT_DIR, "REFRESH_VERIFY.js");
  const writeOutput = () => {
    const body = JSON.stringify(payload, null, 2);
    fs.writeFileSync(outFile, `/* Refresh verification, generated by src/verify_refresh.mjs.\n`
      + ` * Snapshot elements fetched from CelesTrak on ${payload.generatedAt}. */\n`
      + `window.REFRESH_VERIFY = ${body};\n`, "utf8");
    console.log(`wrote ${outFile}`);
  };

  if (!aPass) {
    writeOutput();
    console.error("stopped: the A reproduction gate failed, no re-scan was run");
    process.exitCode = 1;
    return;
  }

  const oldScanner = makeScanner(context.oldStation);
  const newScanner = context.newStation ? makeScanner(context.newStation) : null;

  for (const record of records) {
    const oldObject = initialize(context.byNorad.get(record.norad).row, context.fields);
    const started = Date.now();
    const oldBest = oldScanner(oldObject, record.windowHours);
    record.oldGlobalMin = num6(oldBest.distance);
    record.oldGlobalMinTca = new Date(oldBest.time).toISOString();
    record.oldGlobalMinMinimaRefined = oldBest.minimaRefined;
    console.log(`  ${record.norad} old scan: ${fmtKm(record.oldGlobalMin)} km @ `
      + `${record.oldGlobalMinTca} (${oldBest.minimaRefined} minima, ${Date.now() - started} ms)`);
  }

  const oldErrors = records.map((record) => (
    Number.isFinite(record.oldGlobalMin) ? Math.abs(record.oldGlobalMin - record.tableKm) : Infinity
  ));
  const oldMaxError = Math.max(...oldErrors);
  const oldPass = oldMaxError <= A_TOLERANCE_KM;
  payload.checks.oldGlobalMinReproduction = {
    toleranceKm: A_TOLERANCE_KM, maxAbsErrorKm: num6(oldMaxError), pass: oldPass,
  };
  console.log(`old-global-min gate: max |oldGlobalMin - table| = ${oldMaxError.toFixed(6)} km `
    + `-> ${oldPass ? "PASS" : "FAIL"}`);
  if (!oldPass) {
    payload.aborted = true;
    payload.abortReason = `old-root re-scan does not reproduce the table: max error ${oldMaxError} km`;
    writeOutput();
    console.error("stopped: the scan pipeline does not reproduce the old global minima");
    process.exitCode = 1;
    return;
  }

  for (const record of records) {
    if (!newScanner || record.gpStatus === "fetch-failed") continue;
    const newObject = initialize(ommToRow(fetched.get(record.norad).omm), context.fields);
    const started = Date.now();
    const best = newScanner(newObject, record.windowHours);
    record.newGlobalMin = num6(best.distance);
    record.newTca = new Date(best.time).toISOString();
    record.newGlobalMinMinimaRefined = best.minimaRefined;
    record.newRelativeSpeedKmS = num3(relativeSpeedAt(newObject, context.newStation, best.time));
    record.globalMinDeltaKm = Number.isFinite(best.distance) && record.oldGlobalMin !== null
      ? num6(best.distance - record.oldGlobalMin)
      : null;
    record.newTcaShiftHours = num2((best.time - Date.parse(record.tcaUtc)) / HOUR_MS);
    console.log(`  ${record.norad} new scan: ${fmtKm(record.newGlobalMin)} km @ `
      + `${record.newTca} (${best.minimaRefined} minima, ${Date.now() - started} ms)`);
  }

  payload.summary = {
    targetCount: records.length,
    fetchedOk: ids.filter((norad) => fetched.get(norad).ok).length,
    fetchedTotal: ids.length,
    noUpdate: records.filter((record) => record.gpStatus === "no-update").map((record) => record.norad),
    fetchFailed: records.filter((record) => record.gpStatus === "fetch-failed").map((record) => record.norad),
    notCandidateAnymore: records.filter((record) => record.stillCandidate === false).map((record) => record.norad),
    closestNew: records
      .filter((record) => record.distC !== null)
      .sort((a, b) => a.distC - b.distC)
      .map((record) => ({ norad: record.norad, distC: record.distC, newGlobalMin: record.newGlobalMin })),
  };

  writeOutput();

  console.log("\nNORAD     name                 new-old(h)   A(km)      B(km)      C(km)      |C-A|    newMin(km)  newTCA");
  for (const record of records) {
    console.log(
      `${String(record.norad).padEnd(9)} ${String(record.name).padEnd(20)} `
      + `${String(record.newEpochMinusOldEpochHours).padStart(8)}  `
      + `${String(record.distA).padStart(9)}  ${String(record.distB).padStart(9)}  `
      + `${String(record.distC).padStart(9)}  ${String(record.deltaCA === null ? null : Math.abs(record.deltaCA)).padStart(8)}  `
      + `${String(record.newGlobalMin).padStart(9)}  ${record.newTca}  cand=${record.stillCandidate}`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
