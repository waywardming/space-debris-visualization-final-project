/*
 * Single writer for data/CONJ_RATE.js (rendered by src/sim-rate.js).  The 05 page no
 * longer mounts that panel — the data file and the renderer are kept as the record of
 * the 486-candidate / 幂律 run, but nothing on the site loads them.
 *
 * Every preparation script that produces one of the inputs calls writeConjRate()
 * at the end.  The builder always reads the same artifacts, so the file is
 * reproducible and no hand edits are needed:
 *
 *   baseline  .../payload-doubling/PAYLOAD_DOUBLING.js   (72 h + 30 d counts)
 *   events    .../payload-doubling/EVENTS_72h.js         (all local minima)
 *   flux      data/FLUX_MODEL.js                         (sumF, gamma, doubling)
 *   audit     .../payload-doubling/SCREEN_AUDIT.js       (high-e screening + delta)
 *
 * Missing inputs leave their section null; the last script in the run order
 * (prepare_flux.mjs) therefore produces the final, fully populated file.
 *
 * refreshCheck is frozen history from 2026-12-09 (element refresh test).  It is
 * copied verbatim and never recomputed.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DATA = path.join(ROOT, "data");

export const CONJ_RATE_VERSION = "2.0.0";
const REFRESH_CHECK = {
  date: "2026-12-09",
  source: "https://celestrak.org/NORAD/elements/gp.php?CATNR=<norad>&FORMAT=json",
  reproducedBaseline: {
    maxAbsDiffKm: 0.002655,
    note: "用旧根数重算与当初的表一致，管道无误",
  },
  items: [
    {
      norad: 39270, newerEpochHours: 23.05, baseKm: 4.151892,
      sameInstantNewKm: 3.058368, newGlobalMinKm: 1.652314,
      newTcaUtc: "2026-12-08T16:16:20.220Z", verdict: "区间 2–4 km；点值不成立",
    },
    {
      norad: 63298, newerEpochHours: 33.87, baseKm: 1.896141,
      sameInstantNewKm: 207.102222, newGlobalMinKm: 4.468331,
      newTcaUtc: "2026-12-12T18:19:49.630Z", verdict: "原事件是相位巧合，30 d 距离作废",
    },
    {
      norad: 48907, newerEpochHours: 32.27, baseKm: 2.014992,
      sameInstantNewKm: 71.439638, verdict: "同上，作废",
    },
    {
      norad: 41108, newerEpochHours: 32.94, baseKm: 9.562806,
      sameInstantNewKm: 3172.886338, verdict: "新根数距 TCA 仍有 25.6 天，两侧都不可信",
    },
    {
      norad: 5599, newerEpochHours: 48.98, baseKm: 33.30816,
      sameInstantNewKm: 671.335624, verdict: "已掉出候选带：apo 388.2 → 375.4 km",
    },
    {
      norad: 40507, newerEpochHours: 38.18, baseKm: 73.074487,
      sameInstantNewKm: 71.545153, verdict: "只动 1.5 km，跨度最短，可信",
    },
    {
      norad: 33687, newerEpochHours: 0,
      verdict: "无新根数（CelesTrak 仍返回 2026-12-02 那套），无法复核",
    },
  ],
  alongTrackErrorKmAt5Days: 170,
  phaseErrorSecondsAt5Days: 22,
  consequence: "30 d 的距离一律不引用；30 d 的计数标为对根数历元敏感。",
};

function loadWindow(file) {
  if (!fs.existsSync(file)) return undefined;
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  return context.window;
}

function round6(value) {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : null;
}

function powerLawFit(points) {
  // points: [[dKm, count], ...]; least squares on ln N = ln amp + exp * ln d.
  const usable = points.filter(([, count]) => count > 0);
  if (usable.length < 2) return { exponent: null, amp: null, points: usable.length };
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const [d, count] of usable) {
    const x = Math.log(d);
    const y = Math.log(count);
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const n = usable.length;
  const denominator = n * sxx - sx * sx;
  const exponent = (n * sxy - sx * sy) / denominator;
  const intercept = (sy - exponent * sx) / n;
  return {
    exponent: Math.round(exponent * 1000) / 1000,
    amp: Math.round(Math.exp(intercept) * 10000) / 10000,
    points: n,
  };
}

function byKindCounts(classResult, thresholds) {
  return thresholds.map((threshold) => classResult?.counts?.[`under${threshold}km`] ?? 0);
}

function byKindEvents(eventsUnder50, thresholds) {
  return thresholds.map((threshold) => (
    (eventsUnder50 ?? []).filter((minimum) => minimum.distanceKm < threshold).length
  ));
}

function buildWindow({ windowKey, baselineWindow, eventsWindow, thresholds }) {
  const classes = [
    ["deb", "debris"],
    ["pay", "payload"],
    ["rb", "rocket"],
  ];
  const counts = {};
  const events = {};
  for (const [key, className] of classes) {
    counts[key] = byKindCounts(baselineWindow?.classes?.[className], thresholds);
  }
  counts.total = thresholds.map((_, index) => (
    counts.deb[index] + counts.pay[index] + counts.rb[index]
  ));

  if (eventsWindow) {
    const localMinima = {};
    for (const [key, className] of classes) {
      const classResult = eventsWindow.classes?.[className];
      localMinima[key] = classResult?.minimaTotal ?? 0;
      events[key] = byKindEvents(classResult?.eventsUnder50km, thresholds);
    }
    events.total = thresholds.map((_, index) => (
      events.deb[index] + events.pay[index] + events.rb[index]
    ));
    events.localMinima = localMinima;
  }

  const closest = [];
  for (const [key, className] of classes) {
    const classResult = baselineWindow?.classes?.[className];
    const event = classResult?.events?.[0];
    if (!event) continue;
    closest.push({
      kind: key,
      norad: event.norad,
      name: event.name,
      // missKm is the RTN-table minimum at the snapped TCA (the same number
      // CONJUNCTIONS.js stores); globalMinKm is the raw 10 ms refine grid
      // minimum.  They differ by millimetres to metres.
      missKm: round6(event.missDistanceKm),
      globalMinKm: classResult?.nearestKm ?? null,
      tcaUtc: event.tcaUtc,
    });
  }

  return {
    key: windowKey,
    hours: baselineWindow?.windowHours ?? null,
    counts,
    ...(eventsWindow ? { events } : {}),
    // The 30 d distances inherit the element-refresh caveat (see refreshCheck).
    ...(windowKey === "d30"
      ? {
        note: "30 d 的最近距离只作量级：SGP4 沿迹误差在窗口末端可达几十公里，"
          + "且 63298 / 48907 的 <20 km 事件在 2026-12-09 的新根数下已作废（见 refreshCheck）。",
      }
      : {}),
    closest,
  };
}

export function writeConjRate(options = {}) {
  // 产物统一放在仓库的 scratch/payload_doubling：生成脚本、审计脚本与这里必须用同一个目录，
  // 否则 --delta 读不到审计、写 CONJ_RATE 时读不到基线（两侧都踩过）。
  const outDir = options.outDir ?? path.join(ROOT, "scratch", "payload_doubling");
  const baselinePath = options.baselinePath
    ?? path.join(outDir, "PAYLOAD_DOUBLING.js");
  const eventsPath = options.eventsPath
    ?? path.join(outDir, "EVENTS_72H.js");
  const fluxPath = options.fluxPath ?? path.join(DATA, "FLUX_MODEL.js");
  const auditPath = options.auditPath
    ?? path.join(outDir, "SCREEN_AUDIT.js");
  const outPath = options.outPath ?? path.join(DATA, "CONJ_RATE.js");

  const baseline = loadWindow(baselinePath)?.PAYLOAD_DOUBLING ?? null;
  const eventsFile = loadWindow(eventsPath)?.EVENTS_72H ?? null;
  const fluxModel = loadWindow(fluxPath)?.FLUX_MODEL ?? null;
  const audit = loadWindow(auditPath)?.SCREEN_AUDIT ?? null;

  if (!baseline) throw new Error(`CONJ_RATE: baseline output missing at ${baselinePath}`);
  const thresholds = baseline.thresholdsKm ?? [5, 20, 50];

  const windows = [
    buildWindow({
      windowKey: "h72",
      baselineWindow: baseline.windows["72h"],
      eventsWindow: eventsFile?.windows?.["72h"],
      thresholds,
    }),
    buildWindow({
      windowKey: "d30",
      baselineWindow: baseline.windows["30d"],
      eventsWindow: null,
      thresholds,
    }),
  ];

  const h72 = windows[0];
  const d30 = windows[1];
  const fit = {
    h72: powerLawFit(thresholds.map((d, index) => [d, h72.counts?.total?.[index] ?? 0])),
    d30: powerLawFit(thresholds.map((d, index) => [d, d30.counts?.total?.[index] ?? 0])),
    combined: powerLawFit([
      ...thresholds.map((d, index) => [d, h72.counts?.total?.[index] ?? 0]),
      ...thresholds.map((d, index) => [d, d30.counts?.total?.[index] ?? 0]),
    ]),
    h72Events: h72.events
      ? powerLawFit(thresholds.map((d, index) => [d, h72.events.total[index]]))
      : { exponent: null, amp: null },
    note: "按物体计的实测指数接近 1、按事件计更高；原因仍是同高度近圆载荷的沿迹相位主导。"
      + "拟合为 ln N 对 ln d 的最小二乘，只作趋势说明。",
  };

  const payload = {
    version: CONJ_RATE_VERSION,
    generatedAt: new Date().toISOString(),
    snapshot: baseline.snapshot,
    baseTime: baseline.baseTime,
    target: {
      norad: 54216,
      name: "天宫（组合体按 1 点建模）",
      reference: "data/raw/station.csv 的 54216 梦天",
      periKm: 382,
      apoKm: 392.9,
      incDeg: 41.47,
    },
    candidates: fluxModel?.candidates ?? null,
    thresholdsKm: thresholds,
    convention: {
      byObject: "每枚物体只计全局最小，同枚只计一次",
      events: "所有局部极小各计一次，同枚可多次",
    },
    windows,
    fit,
    flux: fluxModel
      ? {
        shell: fluxModel.shell,
        sumF: fluxModel.sumF,
        sumFShare: fluxModel.sumF.total > 0
          ? {
            deb: fluxModel.sumF.DEB / fluxModel.sumF.total,
            pay: fluxModel.sumF.PAY / fluxModel.sumF.total,
            rb: fluxModel.sumF.RB / fluxModel.sumF.total,
          }
          : null,
        colocated: fluxModel.colocatedOsculating,
        colocatedOsculating: fluxModel.colocatedOsculating,
        colocatedMean: fluxModel.colocatedMean,
        colocatedCaveat: fluxModel.colocatedCaveat,
        vRelKms: fluxModel.statistics.vRel,
        gamma: fluxModel.gamma,
        notes: [
          "通量法假设各向同性、点目标、πd² 截面积；对同高度近圆轨道不成立，故绝对值只能作上界对照。",
          "sumF 是纯几何量，可单独引用；但「f=1 共轨」的份额不得引用——见 colocatedCaveat。",
        ],
      }
      : null,
    doubling: fluxModel
      ? {
        a: {
          label: "只 400–600 km 层翻倍",
          ratio: fluxModel.doubling.A.ratio,
          exact: fluxModel.doubling.A.exact,
          ratio128pt: fluxModel.doubling.A.ratio128pt,
          exact128pt: fluxModel.doubling.A.exact128pt,
          denseRatio: fluxModel.doubling.A.denseRatio,
          denseNote: fluxModel.doubling.A.denseNote,
          derivation: fluxModel.doubling.A.derivation,
        },
        b: {
          // 标签必须跟叙事一致：反事实是「全 LEO 载荷同比例翻倍」，不是「全候选翻倍」。
          label: fluxModel.doubling.B.label ?? "全 LEO 载荷同比例翻倍",
          ratio: fluxModel.doubling.B.ratio,
          exact: true,
          definition: fluxModel.doubling.B.definition,
          derivation: fluxModel.doubling.B.derivation,
        },
        note: "比值 1.0 / 2.0 是解析结果，与通量法的绝对标定误差无关。",
      }
      : null,
    screenAudit: {
      method128pt: "等时间 128 点（e <= 0.05）",
      methodEccentric: audit
        ? `按偏近点角 E 均匀 ${audit.eUniformSamples} 点（e > ${audit.eccentricityFloor}，共 ${audit.counts.eGtFloor} 枚）`
        : "按偏近点角 E 均匀 2048 点（e > 0.05，共 1745 枚）",
      missedBy128pt: audit?.counts?.missed ?? null,
      minEccentricity: audit?.missed?.length
        ? Math.min(...audit.missed.map((item) => item.e))
        : null,
      closest72h: audit?.missed?.length
        ? (() => {
          const nearest = [...audit.missed].sort((a, b) => a.coarse72hKm - b.coarse72hKm)[0];
          return { norad: nearest.norad, name: nearest.name, km: round6(nearest.coarse72hKm) };
        })()
        : null,
      offByDefault: audit?.counts?.missed
        ? `这 ${audit.counts.missed} 枚未进主跑；30 d 结果见 screenAudit.delta30d`
        : "这 17 枚未进主跑；30 d 结果见 screenAudit.delta30d",
      delta30d: audit?.delta30d ?? null,
    },
    refreshCheck: REFRESH_CHECK,
    notes: [
      "实测计数是「每枚物体只计一次」；「要躲几次」更接近事件数。两者不等：同高度近圆载荷可能每圈都进入阈值。",
      "30 d 窗口下 SGP4 沿迹误差会累积到几十公里量级，所以 30 d 的距离只作量级，计数才有统计意义。",
      "候选筛选与 f_i 均为 baseTime 起算一个周期、128 点等时 SGP4 地心距，不用 SATCAT PERIGEE/APOGEE。",
      "载荷候选里的星链多数不在工作高度（540–570 km），数据判不出是否失效。",
    ],
  };

  fs.writeFileSync(outPath, `/*
 * Conjunction-rate summary for 05-未来模拟.html. Generated by
 * src/conj-rate.mjs via src/prepare_payload_doubling.mjs / src/prepare_flux.mjs;
 * do not edit by hand.  version ${CONJ_RATE_VERSION}
 */
window.CONJ_RATE = ${JSON.stringify(payload)};
`, "utf8");
  return { outPath, payload };
}
