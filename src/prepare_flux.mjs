/*
 * Gas-kinetic ("flux") conjunction-rate model for the CSS 382.0-392.9 km shell.
 *
 *   Gamma(<d) = sum_i (f_i / V) * v_rel,i * pi d^2 * T
 *
 * Inputs (read-only):
 *   data/ORBIT3D.js      8 breakup cohorts (DEB)
 *   data/ORBIT_LAYERS.js extra-debris / rocket / payload
 *   data/ORBIT_ACTORS.js CSS station rows; 54216 (MENGTIAN) is the target
 *   optional --measured <file.js|json>  SGP4 counts to embed as `measured`
 *
 * Method (see 设计/视频叙事主线与项目修改说明.md 3.0):
 *   - candidate filter is the same sampled-SGP4 screen as
 *     src/prepare_conjunctions.mjs: one revolution from baseTime, 128
 *     equidistant SGP4 points, keep rMin <= rOut && rMax >= rIn.
 *     NORAD-deduplicated, CSS complex and docked SZ-20/21/22/23 excluded.
 *   - f_i is the fraction of those same 128 time samples inside [rIn, rOut];
 *     no Kepler a(1+-e) interval is used.
 *   - v_rel at rMid = (rIn + rOut)/2 via vis-viva; inclination averaged with
 *     <cos dRAAN> = 0, i.e. cos(i_i) * cos(i_t)
 *   - SGP4 is used for screening and f_i only; no simulation, and no random
 *     numbers except the fixed-seed acceptance-1 sample
 *
 * Run from the project root:
 *   node src/prepare_flux.mjs [--measured scratch/payload_doubling/PAYLOAD_DOUBLING_72h.js]
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  EARTH_RADIUS_KM,
  RADIUS_SAMPLES,
  initializeElementSet,
  keplerHeights,
  orbitRadiusProfile,
  shellTimeFraction,
} from "./screen-bands.mjs";
import { writeConjRate } from "./conj-rate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DATA = path.join(ROOT, "data");
const OUT_FILE = path.join(DATA, "FLUX_MODEL.js");

const MU = 398600.4418; // km^3/s^2
const SECONDS_PER_DAY = 86400;
const TARGET_NORAD = 54216;
const EXCLUDED_IDS = new Set([48274, 66515, 101575, 67481, 69328]);
const KIND_ORDER = { DEB: 0, PAY: 1, RB: 2 };

const THRESHOLDS_KM = [5, 20, 50];
const WINDOWS = [
  { key: "h72", hours: 72, seconds: 72 * 3600 },
  { key: "d30", hours: 30 * 24, seconds: 30 * 24 * 3600 },
];

const DENSE_SAMPLES = 4096;
const FINE_CHECK_SAMPLES = 1024;
const DEEP_CHECK_SAMPLES = 200001;
const SAMPLE_COUNT = 20;
const SAMPLE_SEED = 20261209;

const round6 = (value) => Math.round(value * 1e6) / 1e6;

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

function loadWindow(file) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  return context.window;
}

function readMeasuredFile(file) {
  const text = fs.readFileSync(file, "utf8");
  let payload;
  if (/^\s*\{/.test(text)) {
    payload = JSON.parse(text);
  } else {
    // The spec asks for fs + eval into a sandbox object, not require().
    const context = { window: {} };
    vm.createContext(context);
    vm.runInContext(text, context, { filename: file });
    const keys = Object.keys(context.window);
    payload = context.window.PAYLOAD_DOUBLING
      ?? (keys.length === 1 ? context.window[keys[0]] : undefined);
    if (!payload) throw new Error(`${file}: no window.PAYLOAD_DOUBLING payload found`);
  }
  const windows = payload.windows;
  if (!windows || typeof windows !== "object") throw new Error(`${file}: missing windows`);
  return payload;
}

function normalizeWindowKey(key) {
  const match = /^(\d+)([hd])$/.exec(key);
  if (!match) return key;
  const number = Number(match[1]);
  const unit = match[2];
  if (unit === "h") return `h${number}`;
  return `d${number * 24}`;
}

function measuredSummary(file) {
  const payload = readMeasuredFile(file);
  const windows = {};
  for (const [rawKey, window] of Object.entries(payload.windows)) {
    const key = normalizeWindowKey(rawKey);
    const candidates = {};
    const byKind = {};
    const total = { d5: 0, d20: 0, d50: 0 };
    for (const entry of Object.values(window.classes ?? {})) {
      const kind = entry.kind === "R/B" ? "RB" : entry.kind;
      if (!(kind in KIND_ORDER)) continue;
      const counts = {
        d5: entry.counts?.under5km ?? null,
        d20: entry.counts?.under20km ?? null,
        d50: entry.counts?.under50km ?? null,
      };
      candidates[kind] = entry.candidates ?? null;
      byKind[kind] = counts;
      total.d5 += counts.d5 ?? 0;
      total.d20 += counts.d20 ?? 0;
      total.d50 += counts.d50 ?? 0;
    }
    windows[key] = {
      windowHours: window.windowHours ?? null,
      candidates,
      counts: total,
      byKind,
    };
  }
  return {
    source: path.relative(ROOT, file).split(path.sep).join("/"),
    generatedAt: payload.generatedAt ?? null,
    baseTime: payload.baseTime ?? null,
    snapshot: payload.snapshot ?? null,
    windows: {
      h72: windows.h72 ?? null,
      d30: windows.d30 ?? null,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Orbital helpers                                                     */
/* ------------------------------------------------------------------ */

function meanMotionToSemiMajorAxis(meanMotion) {
  const n = meanMotion * 2 * Math.PI / SECONDS_PER_DAY; // rad/s
  return (MU / (n * n)) ** (1 / 3);
}

/* ------------------------------------------------------------------ */
/* Pools and candidates (chapter-4 criterion)                          */
/* ------------------------------------------------------------------ */

function buildInputs() {
  const orbit3d = loadWindow(path.join(DATA, "ORBIT3D.js")).ORBIT3D;
  const orbitLayers = loadWindow(path.join(DATA, "ORBIT_LAYERS.js")).ORBIT_LAYERS;
  const actors = loadWindow(path.join(DATA, "ORBIT_ACTORS.js")).ORBIT_ACTORS;
  const fields = orbit3d.fields;
  const base = Date.parse(orbit3d.baseTime);

  const targetRow = actors.station.rows.find((row) => row[0] === TARGET_NORAD);
  if (!targetRow) throw new Error(`target ${TARGET_NORAD} missing from ORBIT_ACTORS.station`);
  const targetHeights = keplerHeights(targetRow[4], targetRow[5]);
  if (targetHeights.peri !== 382 || targetHeights.apo !== 392.9) {
    throw new Error(`unexpected CSS perigee/apogee ${targetHeights.peri}/${targetHeights.apo}`);
  }
  const rIn = EARTH_RADIUS_KM + targetHeights.peri;
  const rOut = EARTH_RADIUS_KM + targetHeights.apo;
  const target = {
    norad: targetRow[0],
    name: targetRow[1],
    a: meanMotionToSemiMajorAxis(targetRow[4]),
    e: targetRow[5],
    i: targetRow[6],
    peri: targetHeights.peri,
    apo: targetHeights.apo,
    rIn,
    rOut,
  };
  if (orbit3d.snapshot !== actors.snapshot) {
    throw new Error(`snapshot mismatch: ORBIT3D ${orbit3d.snapshot} vs actors ${actors.snapshot}`);
  }

  const entries = [];
  for (const group of orbit3d.groups) {
    for (const row of group.rows) entries.push({ row, kind: "DEB", source: "ORBIT3D", group: group.key });
  }
  for (const group of orbitLayers.groups) {
    const kind = group.kind === "R/B" ? "RB" : group.kind;
    if (!(kind in KIND_ORDER)) throw new Error(`unexpected ORBIT_LAYERS kind ${group.kind}`);
    for (const row of group.rows) {
      entries.push({ row, kind, source: "ORBIT_LAYERS", group: group.key });
    }
  }

  // NORAD de-duplication keeps the first occurrence, same as chapter 4.
  const byNorad = new Map();
  for (const entry of entries) {
    if (!byNorad.has(entry.row[0])) byNorad.set(entry.row[0], entry);
  }
  const unique = [...byNorad.values()];

  // Same sampled-SGP4 screen as src/prepare_conjunctions.mjs.  The profile is
  // kept so f_i uses exactly the same 128 radii as the candidate decision.
  const candidates = [];
  let propagationFailures = 0;
  for (const entry of unique) {
    if (EXCLUDED_IDS.has(entry.row[0])) continue;
    const object = initializeElementSet(entry.row, fields);
    const profile = orbitRadiusProfile(object, { startTime: base, samples: RADIUS_SAMPLES });
    if (!profile) {
      propagationFailures += 1;
      continue;
    }
    if (profile.rMinKm <= rOut && profile.rMaxKm >= rIn) {
      candidates.push({
        ...entry,
        object,
        profile,
        f: shellTimeFraction(profile, rIn, rOut),
      });
    }
  }
  if (propagationFailures > 0) {
    throw new Error(`${propagationFailures} objects failed SGP4 screening`);
  }

  const counts = { DEB: 0, PAY: 0, RB: 0 };
  for (const entry of candidates) counts[entry.kind] += 1;
  assert.deepEqual(counts, { DEB: 206, PAY: 265, RB: 15 },
    `candidate counts ${JSON.stringify(counts)}`);

  return {
    orbit3d,
    orbitLayers,
    actors,
    fields,
    base,
    target,
    rIn,
    rOut,
    entries,
    unique,
    candidates,
    counts,
  };
}

/* ------------------------------------------------------------------ */
/* Model                                                               */
/* ------------------------------------------------------------------ */

function buildModel(inputs) {
  const { target, candidates, rIn, rOut } = inputs;
  const rMid = (rIn + rOut) / 2;
  const volume = (4 * Math.PI / 3) * (rOut ** 3 - rIn ** 3);
  const targetInclination = target.i * Math.PI / 180;
  const targetSpeed = Math.sqrt(MU * (2 / rMid - 1 / target.a));

  const perObject = candidates.map((entry) => {
    const row = entry.row;
    const a = meanMotionToSemiMajorAxis(row[4]);
    const e = row[5];
    const incidence = row[6] * Math.PI / 180;
    const speed = Math.sqrt(MU * (2 / rMid - 1 / a));
    const vRel = Math.sqrt(
      speed * speed + targetSpeed * targetSpeed
      - 2 * speed * targetSpeed * Math.cos(incidence) * Math.cos(targetInclination),
    );
    const f = entry.f;
    if (!Number.isFinite(a + e + vRel + f)) throw new Error(`non-finite row for ${row[0]}`);
    return {
      norad: row[0],
      name: row[1],
      kind: entry.kind,
      a,
      e,
      i: row[6],
      // SATCAT columns, kept for traceability; the screening and f_i use the
      // sampled radii below.
      peri: row[13],
      apo: row[14],
      rMinKm: round6(entry.profile.rMinKm),
      rMaxKm: round6(entry.profile.rMaxKm),
      f,
      vRel,
    };
  }).sort((left, right) => (
    KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || left.norad - right.norad
  ));

  return { rIn, rOut, rMid, volume, targetInclination, targetSpeed, perObject };
}

function sumByKind(objects) {
  const sums = { DEB: 0, PAY: 0, RB: 0 };
  for (const object of objects) sums[object.kind] += object.f;
  return { ...sums, total: sums.DEB + sums.PAY + sums.RB };
}

function gammaFor(perObject, volume, dKm, seconds) {
  const crossSection = Math.PI * dKm * dKm;
  let total = 0;
  for (const object of perObject) {
    total += (object.f / volume) * object.vRel * crossSection * seconds;
  }
  return total;
}

function buildGamma(perObject, volume) {
  const gamma = {};
  for (const d of THRESHOLDS_KM) {
    const key = `d${d}`;
    gamma[key] = {};
    for (const window of WINDOWS) {
      gamma[key][window.key] = gammaFor(perObject, volume, d, window.seconds);
    }
  }
  return gamma;
}

/* ------------------------------------------------------------------ */
/* Doubling variants (analytic, no simulation)                         */
/* ------------------------------------------------------------------ */

function buildDoubling(baseSums, perObject, payloadRows, shell, fields, base) {
  // Variant A: double the payload layer whose GP perigee is in [400, 600).
  // The clone f is recomputed with the same 128-point SGP4 sampling as every
  // other object; a GP perigee >= 400 km is above rOut, so every clone is
  // expected to have f = 0 and the ratio stays exactly 1.00.
  const clones = [];
  let notZero = 0;
  let maxF = 0;
  let fineCloneSum = 0;
  const fineHits = [];
  let fineMinRMinKm = Infinity;
  for (const row of payloadRows) {
    const a = meanMotionToSemiMajorAxis(row[4]);
    const peri = a * (1 - row[5]) - EARTH_RADIUS_KM;
    if (peri < 400 || peri >= 600) continue;
    const object = initializeElementSet(row, fields);
    const profile = orbitRadiusProfile(object, { startTime: base, samples: RADIUS_SAMPLES });
    if (!profile) throw new Error(`variant A clone ${row[0]} propagation failed`);
    const f = shellTimeFraction(profile, shell.rIn, shell.rOut);
    if (f !== 0) notZero += 1;
    maxF = Math.max(maxF, f);
    clones.push(f);
    // Independent finer check: the 128-point grid can in principle step over
    // a short dip into the shell.  This does not change the model's f_i (which
    // is defined at 128 points), but it tells us whether "f = 0" is physics or
    // sampling.
    const fineProfile = orbitRadiusProfile(object, {
      startTime: base,
      samples: FINE_CHECK_SAMPLES,
    });
    if (!fineProfile) throw new Error(`variant A clone ${row[0]} fine propagation failed`);
    const fineF = shellTimeFraction(fineProfile, shell.rIn, shell.rOut);
    fineCloneSum += fineF;
    if (fineProfile.rMinKm <= shell.rOut) {
      fineHits.push({
        row,
        object,
        gpPeriKm: peri,
        fineRMinKm: fineProfile.rMinKm,
        fineRMaxKm: fineProfile.rMaxKm,
        fineF,
      });
    }
    fineMinRMinKm = Math.min(fineMinRMinKm, fineProfile.rMinKm);
  }
  assert.equal(notZero, 0, `variant A clone with f != 0 (max f = ${maxF})`);
  let cloneSum = 0;
  for (const f of clones) cloneSum += f;
  assert.equal(cloneSum, 0, "variant A clone sum must be exactly 0");

  // If 1024 points already see a clone dip below r_out, resolve its true
  // crossing fraction with a dense scan.  This does not replace the model's
  // 128-point f_i; it quantifies the sampling error that the 400-600 km
  // "never enters" claim relies on.
  let denseCloneSum = 0;
  const fineEntries = fineHits.map((hit) => {
    const denseProfile = orbitRadiusProfile(hit.object, {
      startTime: base,
      samples: DEEP_CHECK_SAMPLES,
    });
    if (!denseProfile) throw new Error(`variant A clone ${hit.row[0]} dense propagation failed`);
    const denseF = shellTimeFraction(denseProfile, shell.rIn, shell.rOut);
    denseCloneSum += denseF;
    return {
      norad: hit.row[0],
      name: hit.row[1],
      gpPeriKm: hit.gpPeriKm,
      fineRMinKm: hit.fineRMinKm,
      fineRMaxKm: hit.fineRMaxKm,
      fineF: hit.fineF,
      denseF,
      denseRMinKm: denseProfile.rMinKm,
      denseRMaxKm: denseProfile.rMaxKm,
    };
  });

  const doubledA = {
    DEB: baseSums.DEB,
    PAY: baseSums.PAY + cloneSum,
    RB: baseSums.RB,
  };
  doubledA.total = doubledA.DEB + doubledA.PAY + doubledA.RB;

  const sumFDoubledB = {
    DEB: 2 * baseSums.DEB,
    PAY: 2 * baseSums.PAY,
    RB: 2 * baseSums.RB,
  };
  sumFDoubledB.total = 2 * baseSums.total;

  return {
    A: {
      definition: "只让 GP 近地点 ∈ [400, 600) 的载荷翻倍（克隆保持 a/e/i，f 用同一套 128 点 SGP4 采样，锚点 baseTime）",
      cloneCount: clones.length,
      cloneSumF: cloneSum,
      sumF_base: { ...baseSums },
      sumF_doubled: doubledA,
      ratio: doubledA.total / baseSums.total,
      ratio128pt: doubledA.total / baseSums.total,
      exact: true,
      exact128pt: true,
      ratioByKind: {
        DEB: doubledA.DEB / baseSums.DEB,
        PAY: doubledA.PAY / baseSums.PAY,
        RB: doubledA.RB / baseSums.RB,
      },
      derivation: "f_i 与候选筛选同源：baseTime 起算一个周期、128 点等时 SGP4 地心距中落在壳层内的比例；"
        + "克隆的 GP 近地点 ≥ 400 km > r_out = 392.9 km，128 点采样全部在壳层外 ⇒ f_i = 0（精确 0，不是 1e-9）；"
        + "Σf 加 0 逐位不变 ⇒ Γ ∝ Σf 不变 ⇒ 比值 = 1.00。与新增数量无关。",
      // The 1.00 is a property of the 128-point grid, not of the physics: a
      // single high-eccentricity clone grazes the shell at perigee, and a
      // denser scan sees it.  Both numbers are reported.
      denseRatio: (baseSums.total + denseCloneSum) / baseSums.total,
      denseNote: "25068 EQUATOR S（e=0.83）在近地点擦进带内，f≈0.000515；"
        + "128 点等时采样恰好没踩到近地点，故 ratio128pt = 1.00 是采样分辨率的产物，"
        + "物理真值为 denseRatio（与 1 的差别不影响任何结论）",
      fineCheck: {
        samples: FINE_CHECK_SAMPLES,
        cloneCount: clones.length,
        sumF: fineCloneSum,
        enterShellCount: fineEntries.length,
        entries: fineEntries,
        minRMinKm: fineMinRMinKm,
        minRMinHeightKm: fineMinRMinKm - EARTH_RADIUS_KM,
        ratio: (baseSums.total + fineCloneSum) / baseSums.total,
        denseSamples: DEEP_CHECK_SAMPLES,
        denseSumF: denseCloneSum,
        denseRatio: (baseSums.total + denseCloneSum) / baseSums.total,
        note: fineEntries.length === 0
          ? "1024 点细采样下也没有克隆进入壳层，128 点 f_i = 0 不是采样漏检"
          : "128 点口径下所有克隆 f_i = 0，A 精确 1.00；但 1024 点/20 万点细采样发现克隆曾进入壳层，"
            + "该精确性来自 128 点采样，不能解释为物理上绝不进带。denseRatio 给出收敛后的实际比值",
      },
    },
    B: {
      // 叙事里的反事实是「全 LEO 载荷同比例翻倍」。这里克隆候选是为了演示线性：
      // 新增载荷只要 f 分布与现有候选一致，Σf 就精确 ×2，与克隆哪里无关。
      label: "全 LEO 载荷同比例翻倍",
      definition: `全 LEO 载荷同比例翻倍。这里以「${perObject.length} 个候选各加一份同 a/e/i、同 f 的克隆」演示线性——`
        + "新增载荷只要 f 分布与现有候选一致，Σf 就精确 ×2，与克隆哪一个子集无关",
      cloneCount: perObject.length,
      cloneSumF: baseSums.total,
      sumF_base: { ...baseSums },
      sumF_doubled: sumFDoubledB,
      ratio: sumFDoubledB.total / baseSums.total,
      derivation: "Γ ∝ Σ_i f_i，对物体数 N 线性；新增载荷的 f 分布与现有候选同构 ⇒ Σf 精确 ×2 ⇒ 比值 = 2.00。",
    },
  };
}

/* ------------------------------------------------------------------ */
/* Acceptance 1: independent phase scan of f_i                         */
/* ------------------------------------------------------------------ */

function fixedSeedSample(objects) {
  let seed = SAMPLE_SEED >>> 0;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const indices = new Set();
  while (indices.size < SAMPLE_COUNT) {
    indices.add(Math.floor(next() * objects.length));
  }
  return [...indices].sort((left, right) => left - right).map((index) => objects[index]);
}

function acceptanceF(perObject, inputs) {
  const { candidates, base, rIn, rOut } = inputs;
  const byNorad = new Map(candidates.map((entry) => [entry.row[0], entry]));
  const sample = fixedSeedSample(perObject);
  const rows = sample.map((object) => {
    const entry = byNorad.get(object.norad);
    if (!entry) throw new Error(`acceptance sample ${object.norad} missing`);
    const denseProfile = orbitRadiusProfile(entry.object, {
      startTime: base,
      samples: DENSE_SAMPLES,
    });
    if (!denseProfile) throw new Error(`acceptance dense propagation failed for ${object.norad}`);
    const dense = shellTimeFraction(denseProfile, rIn, rOut);
    return {
      norad: object.norad,
      kind: object.kind,
      f: object.f,
      dense,
      absError: Math.abs(object.f - dense),
      sampleCount: RADIUS_SAMPLES,
      denseSampleCount: DENSE_SAMPLES,
    };
  });
  const maxAbsError = Math.max(...rows.map((row) => row.absError));
  // A shell entry and a shell exit can each move by at most one 128-point
  // sample, so 2/128 is the worst-case discretisation bound for a band
  // crossing.  This is a sampling check, not a physics check: both sides use
  // the same SGP4 path.
  const tolerance = 2 / RADIUS_SAMPLES;
  return {
    method: `与 f_i 同一条 SGP4 路径：${RADIUS_SAMPLES} 点等时采样 vs ${DENSE_SAMPLES} 点细采样，`
      + "比较落在 [r_in, r_out] 的时长比",
    seed: SAMPLE_SEED,
    sampleCount: rows.length,
    tolerance,
    maxAbsError,
    passed: maxAbsError <= tolerance + 1e-12,
    samples: rows,
  };
}

/* ------------------------------------------------------------------ */
/* Acceptance 2: d^2 law                                               */
/* ------------------------------------------------------------------ */

function acceptanceDSquared(gamma) {
  const result = {};
  let maxRelDiff = 0;
  for (const window of WINDOWS) {
    const values = THRESHOLDS_KM.map((d) => gamma[`d${d}`][window.key]);
    const base = gamma.d5[window.key];
    const ratios = {};
    ratios.d5 = values[0] / base;
    ratios.d20 = values[1] / base;
    ratios.d50 = values[2] / base;
    const expected = {};
    for (const d of THRESHOLDS_KM) expected[`d${d}`] = (d / 5) ** 2;
    const diffs = {};
    for (const d of THRESHOLDS_KM) {
      const key = `d${d}`;
      diffs[key] = Math.abs(ratios[key] - expected[key]) / expected[key];
      maxRelDiff = Math.max(maxRelDiff, diffs[key]);
    }
    result[window.key] = { ratios, expected, relDiff: diffs };
  }
  return {
    // The brief says "1 : 4 : 25"; that is (5/10/25)^2.  With the actual
    // thresholds 5/20/50 the d^2 law gives 1 : 16 : 100.
    expectedLaw: { d5: 1, d20: 16, d50: 100 },
    note: "阈值 5/20/50 的 d² 律是 1:16:100；任务书的 1:4:25 对应 5/10/25",
    tolerance: 1e-9,
    maxRelDiff,
    passed: maxRelDiff < 1e-9,
    byWindow: result,
  };
}

/* ------------------------------------------------------------------ */
/* Acceptance 3: variant A bit equality                                */
/* ------------------------------------------------------------------ */

function acceptanceVariantA(doubling) {
  const base = doubling.A.sumF_base;
  const doubled = doubling.A.sumF_doubled;
  const bitEqual = {
    DEB: base.DEB === doubled.DEB,
    PAY: base.PAY === doubled.PAY,
    RB: base.RB === doubled.RB,
    total: base.total === doubled.total,
  };
  return {
    bitEqual,
    cloneCount: doubling.A.cloneCount,
    cloneSumF: doubling.A.cloneSumF,
    ratio: doubling.A.ratio,
    passed: Object.values(bitEqual).every(Boolean),
  };
}

/* ------------------------------------------------------------------ */
/* Acceptance 4: magnitude vs SGP4 measurement                         */
/* ------------------------------------------------------------------ */

function acceptanceMagnitude(gamma, measured) {
  const window = measured?.windows?.h72;
  if (!window) return { skipped: true, passed: null };
  const observed = window.counts.d20;
  const model = gamma.d20.h72;
  const ratio = observed / model;
  return {
    window: "72h",
    observed,
    model,
    ratio,
    range: [0.5, 2],
    // ratio is observed/model per the brief; a value below 0.5 means the
    // model overpredicts.
    modelOverMeasurement: model / observed,
    passed: ratio >= 0.5 && ratio <= 2,
  };
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const args = { measured: null, noRate: false };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === "--measured") {
      if (!value) throw new Error("--measured needs a path");
      args.measured = path.resolve(ROOT, value);
      index += 1;
    } else if (key === "--no-rate") {
      args.noRate = true;
    } else {
      throw new Error(`unknown argument: ${key}`);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputs = buildInputs();
  const model = buildModel(inputs);
  const shell = { rIn: model.rIn, rOut: model.rOut };

  const sums = sumByKind(model.perObject);
  const gamma = buildGamma(model.perObject, model.volume);
  const payloadRows = inputs.orbitLayers.groups
    .find((group) => group.key === "payload").rows;
  const doubling = buildDoubling(
    sums, model.perObject, payloadRows, shell, inputs.fields, inputs.base,
  );

  const measured = args.measured ? measuredSummary(args.measured) : null;
  const fCheck = acceptanceF(model.perObject, inputs);
  const dSquared = acceptanceDSquared(gamma);
  const variantA = acceptanceVariantA(doubling);
  const magnitude = acceptanceMagnitude(gamma, measured);

  // Acceptance 1-3 are hard gates: stop before writing if they break.
  // Acceptance 4 is reported, not enforced: the brief expects the gas model
  // may sit outside 0.5-2 and forbids tuning to hit the range.
  assert.ok(fCheck.passed,
    `acceptance 1 failed: max |f128 - dense| = ${fCheck.maxAbsError}`);
  assert.ok(dSquared.passed,
    `acceptance 2 failed: max relative diff = ${dSquared.maxRelDiff}`);
  assert.ok(variantA.passed,
    "acceptance 3 failed: variant A sumF is not bit-identical");

  const speedSorted = model.perObject.map((object) => object.vRel)
    .sort((left, right) => left - right);
  const speedMedian = speedSorted.length % 2 === 1
    ? speedSorted[(speedSorted.length - 1) / 2]
    : (speedSorted[speedSorted.length / 2 - 1] + speedSorted[speedSorted.length / 2]) / 2;
  const meanF = {};
  for (const kind of Object.keys(KIND_ORDER)) {
    const subset = model.perObject.filter((object) => object.kind === kind);
    const sum = subset.reduce((total, object) => total + object.f, 0);
    meanF[kind] = subset.length > 0 ? sum / subset.length : 0;
  }

  const payloadObjects = model.perObject.filter((object) => object.kind === "PAY");
  const isStarlink = (object) => /^STARLINK/i.test(object.name);
  const inclinationBins = { "<30": 0, "30-45": 0, "45-60": 0, "60-80": 0, "80+": 0 };
  for (const object of payloadObjects) {
    const inc = object.i;
    if (inc < 30) inclinationBins["<30"] += 1;
    else if (inc < 45) inclinationBins["30-45"] += 1;
    else if (inc < 60) inclinationBins["45-60"] += 1;
    else if (inc < 80) inclinationBins["60-80"] += 1;
    else inclinationBins["80+"] += 1;
  }
  const f1PayloadObjects = payloadObjects.filter((object) => object.f === 1);
  // The shell is 10.9 km thick while the J2 short-period term swings an
  // instantaneous LEO radius by roughly +/-9 km, so f = 1 is almost
  // unattainable under the osculating screen.  The mean-element count is
  // therefore reported alongside it: it is the "co-orbital fleet" number the
  // pages quote, and it is not evidence about whether those satellites exist.
  const meanColocated = payloadObjects.filter((object) => {
    const a = object.a;
    const e = object.e;
    return a * (1 - e) - EARTH_RADIUS_KM >= inputs.target.peri
      && a * (1 + e) - EARTH_RADIUS_KM <= inputs.target.apo;
  });
  const payloadComposition = {
    count: payloadObjects.length,
    starlinkNamePrefix: payloadObjects.filter(isStarlink).length,
    inc5316Count: payloadObjects.filter((object) => Math.abs(object.i - 53.16) <= 0.01).length,
    inclinationBins,
    f1: {
      count: f1PayloadObjects.length,
      starlinkCount: f1PayloadObjects.filter(isStarlink).length,
      inc5316Count: f1PayloadObjects.filter(
        (object) => Math.abs(object.i - 53.16) <= 0.01,
      ).length,
      norads: f1PayloadObjects.map((object) => object.norad),
    },
    meanColocated: {
      count: meanColocated.length,
      starlinkCount: meanColocated.filter(isStarlink).length,
      inc5316Count: meanColocated.filter(
        (object) => Math.abs(object.i - 53.16) <= 0.01,
      ).length,
      norads: meanColocated.map((object) => object.norad),
    },
  };

  const shellThicknessKm = inputs.target.apo - inputs.target.peri;
  const colocatedCaveat = `壳层厚 ${shellThicknessKm.toFixed(1)} km，而 J2 短周期项让近圆轨道瞬时地心距在一个周期内摆动约 ±9 km`
    + "（峰-峰 ~18 km），壳层比摆动本身还薄。因此 osculating 口径下 f = 1 几乎不可能为真："
    + `新口径只有 ${payloadComposition.f1.count} 枚（${payloadComposition.f1.norads.join("/") || "无"}）。`
    + "这是「壳层太薄」的产物，不是「共轨舰队不存在」的证据；"
    + `按 mean 根数 peri ≥ 382.0 且 apo ≤ 392.9 计，全 payload 池有 ${payloadComposition.meanColocated.count} 枚整轨落在带内`
    + `（Starlink ${payloadComposition.meanColocated.starlinkCount} 枚、53.16° ${payloadComposition.meanColocated.inc5316Count} 枚）。`
    + "旧 SATCAT 口径只在 120 枚载荷候选里数到 36 枚，是 epoch mismatch 造成的欠计数，不是 72 的替代值。";
  const colocatedOsculating = {
    count: payloadComposition.f1.count,
    criterion: "128 点 SGP4 采样全部落在 [rIn, rOut]",
    norads: payloadComposition.f1.norads,
  };
  const colocatedMean = {
    count: payloadComposition.meanColocated.count,
    criterion: "GP mean 根数 a(1-e) >= 382.0 km 且 a(1+e) <= 392.9 km",
    starlinkCount: payloadComposition.meanColocated.starlinkCount,
    inc5316Count: payloadComposition.meanColocated.inc5316Count,
    norads: payloadComposition.meanColocated.norads,
  };

  const payload = {
    version: "1.0.0",
    generatedAt: new Date().toISOString(),
    snapshot: inputs.orbit3d.snapshot,
    candidates: { ...inputs.counts, total: inputs.candidates.length },
    payloadComposition,
    colocatedOsculating,
    colocatedMean,
    colocatedCaveat,
    screening: {
      anchorTime: inputs.orbit3d.baseTime,
      samplesPerRevolution: RADIUS_SAMPLES,
      rInKm: model.rIn,
      rOutKm: model.rOut,
      criterion: "rMin <= rOut && rMax >= rIn",
    },
    method: "采样 SGP4 通量法（气体动理论类比）：Γ(<d) = Σ (f_i/V)·v_rel,i·πd²·T；"
      + `候选 = 从 baseTime 起算一个轨道周期、${RADIUS_SAMPLES} 点等时采样 SGP4 地心距，`
      + `rMin ≤ ${model.rOut.toFixed(3)} km 且 rMax ≥ ${model.rIn.toFixed(3)} km，NORAD 去重，`
      + "排除天宫舱段与停靠的 SZ-20/21/22/23 模块；"
      + `共 ${inputs.candidates.length} 枚（DEB ${inputs.counts.DEB} / PAY ${inputs.counts.PAY} / RB ${inputs.counts.RB}）；`
      + `f_i = 同一套 ${RADIUS_SAMPLES} 点中落在壳层内的时间比；不跑模拟、不联网；v_rel 仍用 vis-viva。`,
    shell: {
      rIn: model.rIn,
      rOut: model.rOut,
      hMid: (inputs.target.peri + inputs.target.apo) / 2,
      volume: model.volume,
    },
    target: {
      norad: inputs.target.norad,
      name: inputs.target.name,
      a: inputs.target.a,
      e: inputs.target.e,
      i: inputs.target.i,
    },
    perObject: model.perObject,
    sumF: sums,
    gamma,
    measured,
    doubling,
    assumptions: [
      "各向同性：RAAN 在 0–360° 均匀、相位随机，⟨cos ΔΩ⟩ = 0，故 v_rel 用 cos(i_i)·cos(i_t)；真实分布 RAAN 成簇（大量极轨载荷），这一项是最大误差来源。",
      "点目标：只用 πd²，不加物体半径与天宫尺寸（20 km 距离下可忽略）。",
      "空间密度均匀：壳层内每枚物体按 f_i/V 均匀铺开；f_i = 0 的物体完全不进带。",
      "d² 律：Γ ∝ d²，与阈值平方成正比；d ≪ 壳层尺度、壳层曲率忽略。",
      "无协方差：不做位置误差椭球 / 碰撞概率，只算几何距离小于 d 的期望次数。",
      "无规避机动；SGP4 只用 GP 根数做筛选和 f_i 采样，未做长期演化，也不含大气阻力导致的跨窗衰降。",
      "筛选与 f_i 使用 SGP4 采样，不使用 satcat row[13]/[14]，也不使用 a(1±e)；v_rel 的 a 仍由 GP 平均运动解析反算（n = MEAN_MOTION·2π/86400，a = (μ/n²)^(1/3)）。",
      "壳层边界固定为天宫近/远地点 382.0 / 392.9 km（地心距 6760.137 / 6771.037 km），由 54216 的 GP 根数现算，不随物体变化。",
      "v_rel 取 r̄ = 6765.587 km 处的 vis-viva 速度；天宫倾角用数据值 41.4713°（文档写作 41.47°，差 <0.01%）。",
      "J2 短周期项使近圆轨道瞬时地心距在一个周期内摆动约 ±9 km，因此 f_i = 1（整轨都在 10.9 km 壳层内）极少；这是采样 SGP4 口径的直接结果。",
      "变体 A 的 400–600 km 层仍按 GP 近地点 a(1-e) 定义；克隆的 f 用同一套 128 点 SGP4 采样（锚点 baseTime），不用 satcat 字段。",
    ],
    statistics: {
      meanF,
      vRel: {
        min: speedSorted[0],
        median: speedMedian,
        max: speedSorted[speedSorted.length - 1],
      },
      inBandCount: model.perObject.filter((object) => object.f === 1).length,
      zeroCount: model.perObject.filter((object) => object.f === 0).length,
      zeroByKind: Object.fromEntries(Object.keys(KIND_ORDER).map((kind) => [
        kind,
        model.perObject.filter((object) => object.kind === kind && object.f === 0).length,
      ])),
    },
    verification: {
      fCheck,
      dSquared,
      variantA,
      magnitude,
    },
  };

  const header = `/*
 * Gas-kinetic flux model for the CSS shell. Generated by src/prepare_flux.mjs;
 * do not edit by hand.
 *
 *   Gamma(<d) = sum_i (f_i / V) * v_rel,i * pi d^2 * T
 *   shell: 382.0-392.9 km, V = 4pi/3 (rOut^3 - rIn^3)
 *   candidates: ${inputs.candidates.length} (DEB ${inputs.counts.DEB} / PAY ${inputs.counts.PAY} / RB ${inputs.counts.RB}),
 *               sampled-SGP4 screen: one revolution from baseTime, ${RADIUS_SAMPLES} points,
 *               rMin <= ${model.rOut.toFixed(3)} && rMax >= ${model.rIn.toFixed(3)} km
 *   SGP4 used for screening and f_i; no simulation; measured via --measured
 */
`;
  fs.writeFileSync(OUT_FILE, header + "window.FLUX_MODEL = "
    + JSON.stringify(payload) + ";\n", "utf8");

  console.log(`wrote ${OUT_FILE}`);
  console.log(`shell rIn=${model.rIn} rOut=${model.rOut} V=${model.volume.toExponential(6)} km^3`);
  console.log(`candidates ${inputs.candidates.length}: `
    + Object.entries(inputs.counts).map(([kind, count]) => `${kind}=${count}`).join(" "));
  console.log(`sumF DEB=${sums.DEB.toFixed(6)} PAY=${sums.PAY.toFixed(6)} `
    + `RB=${sums.RB.toFixed(6)} total=${sums.total.toFixed(6)} `
    + `(PAY share ${(sums.PAY / sums.total * 100).toFixed(2)}%)`);
  console.log(`sumF in-band f=1: ${payload.statistics.inBandCount}, f=0: ${payload.statistics.zeroCount}`);
  console.log(`mean f: DEB=${meanF.DEB.toFixed(6)} PAY=${meanF.PAY.toFixed(6)} RB=${meanF.RB.toFixed(6)}`);
  console.log(`vRel min/median/max: ${speedSorted[0].toFixed(4)} / `
    + `${payload.statistics.vRel.median.toFixed(4)} / ${speedSorted.at(-1).toFixed(4)} km/s`);
  for (const d of THRESHOLDS_KM) {
    console.log(`Gamma d${d}: h72=${gamma[`d${d}`].h72.toFixed(6)} `
      + `d30=${gamma[`d${d}`].d30.toFixed(6)}`);
  }
  console.log(`doubling A: clones=${doubling.A.cloneCount} cloneSum=${doubling.A.cloneSumF} `
    + `ratio=${doubling.A.ratio}; fine(1024) enterShell=${doubling.A.fineCheck.enterShellCount} `
    + `minRMin=${doubling.A.fineCheck.minRMinHeightKm.toFixed(3)} km `
    + `ratioFine=${doubling.A.fineCheck.ratio.toFixed(12)} `
    + `ratioDense=${doubling.A.fineCheck.denseRatio.toFixed(12)}`);
  if (doubling.A.fineCheck.entries.length > 0) {
    console.log(`  fine entries: ${JSON.stringify(doubling.A.fineCheck.entries)}`);
  }
  console.log(`doubling B: ratio=${doubling.B.ratio}`);
  console.log(`payload composition: ${JSON.stringify(payloadComposition)}`);
  console.log("");
  console.log(`[1] f_i 128 vs ${DENSE_SAMPLES} dense SGP4: max|diff|=${fCheck.maxAbsError.toExponential(3)} `
    + `(tolerance ${fCheck.tolerance.toFixed(6)}) -> ${fCheck.passed ? "PASS" : "FAIL"}`);
  console.log(`[2] d^2 law: max relative diff=${dSquared.maxRelDiff.toExponential(3)} `
    + `(tolerance 1e-9) -> ${dSquared.passed ? "PASS" : "FAIL"}`);
  console.log(`    ratios h72 ${JSON.stringify(dSquared.byWindow.h72.ratios)} `
    + `(1:16:100 for 5/20/50)`);
  console.log(`[3] variant A bit equality: ${JSON.stringify(variantA.bitEqual)} `
    + `-> ${variantA.passed ? "PASS" : "FAIL"}`);
  if (magnitude.skipped) {
    console.log("[4] magnitude: skipped (no --measured)");
  } else {
    console.log(`[4] magnitude: measured ${magnitude.observed} vs model `
      + `${magnitude.model.toFixed(4)} -> ratio=${magnitude.ratio.toFixed(4)} `
      + `(range 0.5-2) -> ${magnitude.passed ? "PASS" : "FAIL"}; `
      + `model/measured=${magnitude.modelOverMeasurement.toFixed(2)}x`);
  }

  // data/CONJ_RATE.js is written here last, once flux, baseline and events all
  // exist, so a single run leaves the page data consistent.
  if (!args.noRate) {
    const { outPath, payload: rate } = writeConjRate();
    console.log(`wrote ${outPath} (CONJ_RATE ${rate.version}): `
      + `candidates ${JSON.stringify(rate.candidates)}, `
      + `h72 ${JSON.stringify(rate.windows[0].counts.total)}, `
      + `d30 ${JSON.stringify(rate.windows[1].counts.total)}, `
      + `fit h72=${rate.fit.h72.exponent} d30=${rate.fit.d30.exponent} `
      + `combined=${rate.fit.combined.exponent} events=${rate.fit.h72Events?.exponent}`);
  }
}

main();
