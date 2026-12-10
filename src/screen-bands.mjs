/*
 * Shared SGP4 radial screening for the CSS 382.0-392.9 km shell.
 *
 * The old candidate test used the integer SATCAT PERIGEE/APOGEE columns
 * (row[13]/row[14]), which are not at the same epoch as the GP element set
 * that SGP4 actually propagates.  This module replaces that test with a
 * direct SGP4 radius sample.
 *
 *   orbitRadiusRange(gp, { startTime, samples }) -> { rMinKm, rMaxKm }
 *
 * One full revolution (86400000 / MEAN_MOTION ms) is sampled at `samples`
 * equidistant instants; each instant goes through the same sgp4() call as
 * stateAt() in the preparation scripts, and the geocentric radius
 * sqrt(x^2 + y^2 + z^2) is recorded.  No a(1-e), a(1+e) or SATCAT fields are
 * used for the screening decision.
 *
 * startTime defaults to the element-set epoch, but every preparation script
 * passes the analysis baseTime.  The anchor matters: 33687's element set is
 * 125 h older than baseTime, and the J2 perigee drift moves its sampled
 * minimum from 394.23 km at the element epoch to 391.08 km at baseTime.  The
 * 72 h conjunction scan runs over [baseTime, baseTime + 72 h], so baseTime is
 * the physically consistent anchor; the element-epoch anchor would exclude
 * the 17 km event that the scan actually finds.
 *
 * The J2 short-period term moves a near-circular LEO radius by roughly
 * +/-9 km over one revolution.  That is a real radial excursion: the sampled
 * range is wider than a(1-e)/a(1+e), and f_i = 1 (the whole orbit inside a
 * 10.9 km shell) becomes rare.
 */

import { json2satrec, sgp4 } from "satellite.js";

export const EARTH_RADIUS_KM = 6378.137; // WGS84 equatorial, km
export const POLAR_KM = 6356.7523142;
export const MU_KM3_S2 = 398600.4418;
export const RADIUS_SAMPLES = 128;

const MS_PER_DAY = 86400000;
const MS_PER_MINUTE = 60000;
const SECONDS_PER_DAY = 86400;

// Mean-element peri/apo heights from the GP mean motion and eccentricity,
// rounded to 0.1 km.  This is still used for the CSS shell definition (the
// task fixes the shell at 382.0/392.9 km), not for the debris screening.
export function keplerHeights(meanMotion, eccentricity) {
  const n = Number(meanMotion) * 2 * Math.PI / SECONDS_PER_DAY;
  const a = (MU_KM3_S2 / (n * n)) ** (1 / 3);
  const e = Number(eccentricity);
  return {
    peri: Math.round((a * (1 - e) - EARTH_RADIUS_KM) * 10) / 10,
    apo: Math.round((a * (1 + e) - EARTH_RADIUS_KM) * 10) / 10,
  };
}

// Same construction as initialize() in the preparation scripts: the EPOCH
// column has microsecond digits after the seconds, and Date.parse() only
// keeps milliseconds.
export function initializeElementSet(row, fields) {
  const omm = Object.fromEntries(fields.map((field, index) => [field, row[index]]));
  const fraction = String(omm.EPOCH).split(".")[1] || "";
  const subMillisecond = Number(fraction.padEnd(6, "0").slice(3, 6)) / 1000;
  return {
    row,
    satrec: json2satrec(omm),
    epoch: Date.parse(omm.EPOCH + "Z") + subMillisecond,
    meanMotion: Number(omm.MEAN_MOTION),
  };
}

// One instant of the same propagation path as stateAt(): invalid states and
// radii inside the polar radius are rejected.
export function radiusAt(gp, time) {
  const propagated = sgp4(gp.satrec, (time - gp.epoch) / MS_PER_MINUTE);
  if (!propagated?.position || !propagated?.velocity) return null;
  const { position, velocity } = propagated;
  const radius = Math.hypot(position.x, position.y, position.z);
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (!Number.isFinite(radius + speed) || radius < POLAR_KM) return null;
  return radius;
}

// Sample one revolution.  Returns null if any sample cannot be propagated.
export function orbitRadiusProfile(gp, options = {}) {
  const { startTime = gp.epoch, samples = RADIUS_SAMPLES } = options;
  if (!(gp.meanMotion > 0) || !Number.isFinite(gp.meanMotion)) return null;
  if (!(samples > 0) || !Number.isInteger(samples)) return null;
  const periodMs = MS_PER_DAY / gp.meanMotion;
  const radii = new Float64Array(samples);
  let rMinKm = Infinity;
  let rMaxKm = -Infinity;
  for (let index = 0; index < samples; index += 1) {
    const time = startTime + (index * periodMs) / samples;
    const radius = radiusAt(gp, time);
    if (radius === null) return null;
    radii[index] = radius;
    if (radius < rMinKm) rMinKm = radius;
    if (radius > rMaxKm) rMaxKm = radius;
  }
  return { rMinKm, rMaxKm, radii, samples, startTime };
}

// The screening predicate's inputs.  `gp` is an initialized element set, so
// the caller can reuse it for the conjunction scan.
export function orbitRadiusRange(gp, options = {}) {
  const profile = orbitRadiusProfile(gp, options);
  if (!profile) return null;
  return { rMinKm: profile.rMinKm, rMaxKm: profile.rMaxKm };
}

// Fraction of the sampled revolution spent inside [rInKm, rOutKm].  Uniform
// time sampling, so count / samples is the time fraction estimate.
export function shellTimeFraction(profile, rInKm, rOutKm) {
  if (!profile) return 0;
  let count = 0;
  for (const radius of profile.radii) {
    if (radius >= rInKm && radius <= rOutKm) count += 1;
  }
  return count / profile.samples;
}
