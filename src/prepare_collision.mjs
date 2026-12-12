/*
 * Collision-term N·(N+P) scenario band for 05-未来模拟.html.  Single writer
 * for data/SIM_COLLISION.js; the browser loads that file and never runs this
 * script.  Inputs are data/SIM_FUTURE.js and data/CONJ_RATE.js only — no
 * network, no randomness and no external numbers:
 *
 *   N(t+1) = N(t) + I − r·N(t) + β·N(t)·(N(t) + P(t))
 *   β = (K/2)·σ·v_rel / V_shell,   β_c = r² / (4I)
 *   I = trend[2027] − trend[2026] + r·trend[2026]
 *   P(t) = leo-payloads.trend[t]   (same-year value, no interpolation)
 *
 * β comes from measured quantities, not from a fit:
 *   v_rel  = data/CONJ_RATE.js flux.vRelKms.median (chapter 4, measured)
 *   V_shell = 4π/3·((6378.137+2000)³ − (6378.137+100)³) km³ (100–2,000 km)
 *   K      = catalogued fragments per catastrophic collision; the six
 *            breakup clouds span 684–3,587 (README §7.4).  The three cases
 *            use K = 1,000 / 2,000, inside that measured range.
 *
 * The only assumed input is the cross-section interval σ = 2–10 m²:
 * (σ,K) = (2,1000) / (5,2000) / (10,2000) for the low / mid / high cases.
 * β_c is still the P = 0 debris-only discriminant and serves only as the
 * normalization reference; β/β_c is what the plane plots.  This is a
 * first-order extraction of the collision kernel, not a DELTA-4
 * reproduction and not a fit.
 *
 * Reproduce:
 *
 *   node src/prepare_collision.mjs
 *
 * The output is deterministic (generatedAt aside); do not edit it by hand.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FUTURE_SOURCE = path.join(ROOT, "data", "SIM_FUTURE.js");
const CONJ_SOURCE = path.join(ROOT, "data", "CONJ_RATE.js");
const OUT = path.join(ROOT, "data", "SIM_COLLISION.js");

const VERSION = "2.0.0";
const CAP = 1e8;
const EARTH_RADIUS_KM = 6378.137;
const SHELL_INNER_KM = 100;
const SHELL_OUTER_KM = 2000;
const SECONDS_PER_YEAR = 3.15576e7;
const CASES = [
  { key: "low", sigma: 2, K: 1000 },
  { key: "mid", sigma: 5, K: 2000 },
  { key: "high", sigma: 10, K: 2000 },
];

/** Read a `window.NAME = {...};` data file without evaluating browser globals. */
function readWindowData(file, name) {
  const text = fs.readFileSync(file, "utf8");
  const marker = `window.${name}`;
  const start = text.indexOf(marker);
  if (start < 0) throw new Error(`${file}: 找不到 window.${name} = {...};`);
  const eq = text.indexOf("=", start + marker.length);
  const end = text.lastIndexOf(";");
  if (eq < 0 || end <= eq) throw new Error(`${file}: 找不到 window.${name} = {...};`);
  return JSON.parse(text.slice(eq + 1, end));
}

function simulate({ injection, decay, beta, n0, payloads, steps }) {
  const values = [n0];
  let n = n0;
  for (let i = 1; i < steps; i++) {
    /* P(t) 直接取该年原值；payloads[0] 是 2026 的初值，不参与推进。 */
    n = n + injection - decay * n + beta * n * (n + payloads[i]);
    if (!Number.isFinite(n)) n = CAP;
    if (n > CAP) n = CAP;
    values.push(Math.round(n));
  }
  return values;
}

const future = readWindowData(FUTURE_SOURCE, "SIM_FUTURE");
const conjRate = readWindowData(CONJ_SOURCE, "CONJ_RATE");
const trend = future.series?.["leo-debris"]?.trend;
const payloadTrend = future.series?.["leo-payloads"]?.trend;
const anchorYear = 2026;
const anchorIndex = future.years?.indexOf(anchorYear) ?? -1;
if (!Array.isArray(trend) || anchorIndex < 0 || anchorIndex + 1 >= trend.length) {
  throw new Error(`${FUTURE_SOURCE}: 缺少 leo-debris.trend 或 ${anchorYear} 锚点`);
}
if (!Array.isArray(payloadTrend) || payloadTrend.length !== trend.length) {
  throw new Error(`${FUTURE_SOURCE}: leo-payloads.trend 与 leo-debris.trend 长度不一致`);
}
if (future.years[future.years.length - 1] !== 2056) {
  throw new Error(`${FUTURE_SOURCE}: 推演终点不是 2056`);
}

const vRelKms = Number(conjRate.flux?.vRelKms?.median);
if (!(vRelKms > 0)) throw new Error(`${CONJ_SOURCE}: flux.vRelKms.median 不可用`);

const decay = future.parameters?.decayRate?.trend;
if (!(decay > 0 && decay < 1)) throw new Error(`${FUTURE_SOURCE}: decayRate.trend 不可用`);

const anchorN = trend[anchorIndex];
const injection = trend[anchorIndex + 1] - trend[anchorIndex] + decay * trend[anchorIndex];
if (!(injection > 0)) throw new Error(`${FUTURE_SOURCE}: 反解出的年注入不为正`);
if (!(anchorN > 0)) throw new Error(`${FUTURE_SOURCE}: 2026 锚点不为正`);

const betaC = (decay * decay) / (4 * injection);
const stopRunawayRatioDebrisOnly = decay / (betaC * anchorN);
const payloads = payloadTrend.slice(anchorIndex);
const payloadAnchor = payloads[0];
const payloadEnd = payloads[payloads.length - 1];
/* 含载荷后的等效系数是 (1 + P/N)，失控条件 β·(N+P) > r，故阈值降为 r/((N+P)·β_c)。 */
const stopRunawayRatioWithPayloads = decay / (betaC * (anchorN + payloadAnchor));
if (!(betaC > 0) || !(payloadAnchor > 0)
  || !(stopRunawayRatioDebrisOnly > 0) || !(stopRunawayRatioWithPayloads > 0)) {
  throw new Error("β_c / 失控倍数计算失败");
}

/* 100–2,000 km 球壳体积，和 §7.5 的壳层口径一致。 */
const shellVolumeKm3 = (4 * Math.PI / 3) * (
  Math.pow(EARTH_RADIUS_KM + SHELL_OUTER_KM, 3)
  - Math.pow(EARTH_RADIUS_KM + SHELL_INNER_KM, 3)
);
if (!(shellVolumeKm3 > 1.3e12 && shellVolumeKm3 < 1.35e12)) {
  throw new Error(`壳层体积异常：${shellVolumeKm3} km³`);
}

/* β = (K/2)·σ·v_rel/V_shell。σ [m²] × v [km/s] / V [km³] = 1e-6 s⁻¹。 */
function betaOf(sigmaM2, K) {
  return (K / 2) * sigmaM2 * vRelKms * 1e-6 / shellVolumeKm3 * SECONDS_PER_YEAR;
}

const years = future.years.slice(anchorIndex);
const steps = years.length;

const caseParams = {};
const cases = {};
for (const item of CASES) {
  const beta = betaOf(item.sigma, item.K);
  const ratio = Number((beta / betaC).toFixed(3));
  if (!(ratio > 0)) throw new Error(`${item.key}: β/β_c 不为正`);
  caseParams[item.key] = { sigma: item.sigma, K: item.K, ratio };
  cases[item.key] = {
    stop: simulate({ injection: 0, decay, beta, n0: anchorN, payloads, steps }),
    keep: simulate({ injection, decay, beta, n0: anchorN, payloads, steps }),
  };
}
if (!(caseParams.low.ratio < caseParams.mid.ratio
  && caseParams.mid.ratio < caseParams.high.ratio)) {
  throw new Error("三档 β/β_c 不是递增的");
}
/* 本页的叙事前提：σ 区间跨过临界线，所以给的是区间结论。 */
if (!(caseParams.low.ratio < 1 && caseParams.high.ratio > 1)) {
  throw new Error("三档 β/β_c 没有跨过临界线 1");
}

const payload = {
  version: VERSION,
  generatedAt: new Date().toISOString(),
  snapshot: future.baseSnapshot ?? null,
  source: "data/SIM_FUTURE.js · leo-debris.trend + leo-payloads.trend + parameters.decayRate.trend; "
    + "data/CONJ_RATE.js · flux.vRelKms.median",
  params: {
    injection,
    decay,
    betaC,
    anchorYear,
    anchorN,
    payloadAnchor,
    payloadEnd,
    vRelKms,
    shellVolumeKm3,
    secondsPerYear: SECONDS_PER_YEAR,
    stopRunawayRatioDebrisOnly,
    stopRunawayRatioWithPayloads,
    cases: caseParams,
  },
  cases,
  method: "物理标定的碰撞项情景：β = (K/2)·σ·v_rel/V_shell，v_rel 与 K 为第 4 章实测，"
    + "σ 取 2–10 m² 的假设区间；三档对应 (σ,K) = (2,1000)/(5,2000)/(10,2000)。"
    + "β 归一化到碎片口径解析阈值 β_c = r²/(4I)；非拟合、非 DELTA-4 复现。",
};

fs.writeFileSync(OUT, `/*
 * Collision-term N·(N+P) scenario band for 05-未来模拟.html. Generated by
 * src/prepare_collision.mjs from data/SIM_FUTURE.js + data/CONJ_RATE.js
 * (snapshot ${future.baseSnapshot ?? null}); do not edit by hand.  version ${VERSION}
 *
 * Reproduce: node src/prepare_collision.mjs
 */
window.SIM_COLLISION = ${JSON.stringify(payload)};
`, "utf8");

const last = steps - 1;
const fmt = (value) => value.toLocaleString("en-US");
console.log(`wrote ${path.relative(ROOT, OUT)}`);
console.log(`  v_rel ${vRelKms} km/s · V_shell ${shellVolumeKm3.toExponential(4)} km³ · I ${injection.toFixed(3)} /yr · r ${decay}`);
console.log(`  β_c ${betaC.toExponential(6)} · stop runaway ${stopRunawayRatioDebrisOnly.toFixed(3)} β_c (debris) / ${stopRunawayRatioWithPayloads.toFixed(3)} β_c (with payloads)`);
for (const item of CASES) {
  const paramsCase = caseParams[item.key];
  const series = cases[item.key];
  console.log(`  ${item.key.padEnd(4)} σ=${item.sigma} m² · K=${fmt(item.K)} · β/β_c=${paramsCase.ratio.toFixed(3)}`
    + ` → ${years[last]} stop ${fmt(series.stop[last])} / keep ${fmt(series.keep[last])}`);
}
