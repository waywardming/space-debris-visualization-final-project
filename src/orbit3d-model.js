import { eciToGeodetic, gstime, jday, json2satrec, sgp4, sunPos } from "satellite.js";

export const EQUATOR_KM = 6378.137;
export const POLAR_KM = 6356.7523142;
export const HOUR = 3600000;
export const MINUTE = 60000;

export function initialize(row, fields, group) {
  const omm = Object.fromEntries(fields.map((field, index) => [field, row[index]]));
  const fraction = omm.EPOCH.split(".")[1] || "";
  const subMillisecond = Number(fraction.padEnd(6, "0").slice(3, 6)) / 1000;
  return {
    id: omm.NORAD_CAT_ID,
    name: omm.OBJECT_NAME,
    designation: omm.OBJECT_ID,
    epochLabel: omm.EPOCH,
    epoch: Date.parse(omm.EPOCH + "Z") + subMillisecond,
    satrec: json2satrec(omm),
    inclination: omm.INCLINATION,
    period: 1440 / omm.MEAN_MOTION,
    peri: row[fields.length],
    apo: row[fields.length + 1],
    group,
  };
}

export function stateAt(object, time) {
  const propagated = sgp4(object.satrec, (time - object.epoch) / MINUTE);
  if (!propagated?.position || !propagated.velocity) return null;
  const { position, velocity } = propagated;
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  const radius = Math.hypot(position.x, position.y, position.z);
  if (!Number.isFinite(radius + speed) || radius < POLAR_KM) return null;
  return { position, velocity, speed };
}

export function earthAngle(time) {
  return gstime(new Date(time));
}

export function sunDirection(time) {
  const [x, y, z] = sunPos(jday(new Date(time))).rsun;
  return [x, z, -y];
}

export function earthPoint(position, angle) {
  return eciToGeodetic(position, angle);
}

export function orbitArc(object, startTime, steps) {
  const arc = [];
  for (let sample = 0; sample <= steps; sample++) {
    const time = startTime + object.period * MINUTE * sample / steps;
    const state = stateAt(object, time);
    if (!state) return [];
    arc.push(state.position);
  }
  return arc;
}

export function sceneCoordinates({ x, y, z }) {
  return [x / EQUATOR_KM, z / EQUATOR_KM, -y / EQUATOR_KM];
}
