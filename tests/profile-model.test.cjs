/**
 * 04 竖向剖面 · 数据模型测试。
 *
 * 运行：node tests/profile-model.test.cjs
 * 判据全部是"容差 0"的整数断言，期望值来自独立于本模型的 Python 复算
 * （见 设计/_主持人底稿_层的划分.md 与调研记录）。
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const M = require("../src/profile-model.js");

const ROOT = path.resolve(__dirname, "..");

function loadData(name) {
  const raw = fs.readFileSync(path.join(ROOT, "data", `${name}.js`), "utf8");
  const prefix = `window.${name} = `;
  assert.ok(raw.startsWith(prefix), `${name}.js 前缀不符`);
  return JSON.parse(raw.slice(prefix.length).trim().replace(/;$/, ""));
}

const orbit3d = loadData("ORBIT3D");
const orbitLayers = loadData("ORBIT_LAYERS");
const entries = M.collect(orbit3d, orbitLayers);

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  ✗ ${name}\n      ${error.message}`);
  }
}

console.log("\n[1] 条目汇总");

check("条目总数 = 28,055（4,288 事件 + 1 空间站 + 23,766 扩展）", () => {
  assert.equal(entries.length, 28055);
  assert.equal(entries.filter((e) => e.isStation).length, 1);
  assert.equal(entries.filter((e) => e.group === "station").length, 1);
  const event = entries.filter((e) => ["fy", "collision", "noaa16", "noaa17", "cosmos", "cz22", "cz24", "is33"].includes(e.group));
  assert.equal(event.length, 4288);
});

check("所有条目都有可用的高度（两种口径均无缺值）", () => {
  const missingPeri = entries.filter((e) => M.heightOf(e.row, "perigee") == null).length;
  const missingMean = entries.filter((e) => M.heightOf(e.row, "mean") == null).length;
  assert.equal(missingPeri, 0);
  assert.equal(missingMean, 0);
});

console.log("\n[2] 层聚合 · 近地点口径");

const peri = M.buildProfile(entries, "perigee");
const expectPeri = {
  gap: [0, 0, 0, 0],
  L1: [1720, 1460, 240, 20],
  L2: [13426, 12129, 1255, 42],
  L3: [7308, 1078, 6198, 32],
  L4: [3833, 1500, 2290, 43],
  L5: [464, 176, 197, 91],
  L6: [1304, 974, 126, 204],
};
for (const layer of peri.layers) {
  const [total, pay, deb, rb] = expectPeri[layer.key];
  check(`${layer.key} ${layer.label}: ${total} = 载荷 ${pay} + 碎片 ${deb} + 火箭体 ${rb}`, () => {
    assert.equal(layer.total, total);
    assert.equal(layer.PAY, pay);
    assert.equal(layer.DEB, deb);
    assert.equal(layer.RB, rb);
    assert.equal(layer.PAY + layer.DEB + layer.RB, layer.total);
  });
}

check("近地点口径：各层之和 = 总数 = 28,055，图外 0", () => {
  assert.equal(peri.inFrame, 28055);
  assert.equal(peri.outOfFrame, 0);
  assert.equal(peri.inFrame + peri.outOfFrame + peri.missing, peri.total);
});

console.log("\n[3] 层聚合 · 半长轴口径");

const mean = M.buildProfile(entries, "mean");
const expectMean = { gap: 0, L1: 1458, L2: 12504, L3: 6344, L4: 5085, L5: 1088, L6: 1555 };
for (const layer of mean.layers) {
  check(`${layer.key} ${layer.label}: ${expectMean[layer.key]}`, () => {
    assert.equal(layer.total, expectMean[layer.key]);
  });
}

check("半长轴口径：层内 28,034 + 图外 21 = 28,055", () => {
  assert.equal(mean.inFrame, 28034);
  assert.equal(mean.outOfFrame, 21);
  assert.equal(mean.inFrame + mean.outOfFrame, 28055);
});

check("两种口径的差异是真实的：3,113 个物体会换层", () => {
  const { moved, wide } = M.datumDisagreement(entries);
  assert.equal(moved, 3113);
  assert.equal(wide, 1670);
});

console.log("\n[4] 分箱 · 450–500 km 主峰");

for (const [datum, expected, starlink] of [["perigee", 10174, 9203], ["mean", 9940, 9229]]) {
  check(`${datum}: 450–500 km = ${expected}（其中星链 ${starlink}）`, () => {
    const bins = M.binRange(entries, datum, 400, 600, 50);
    const target = bins.find((bin) => bin.from === 450);
    assert.equal(target.total, expected);
    const prefix = entries.filter(
      (entry) =>
        M.heightOf(entry.row, datum) >= 450 &&
        M.heightOf(entry.row, datum) < 500 &&
        entry.row[1].toUpperCase().startsWith("STARLINK")
    ).length;
    assert.equal(prefix, starlink);
  });
}

check("450–500 是 400–600 层里唯一的主峰：第二名不超过它的 1/4", () => {
  const bins = M.binRange(entries, "perigee", 400, 600, 50).sort((a, b) => b.total - a.total);
  assert.equal(bins[0].from, 450);
  assert.ok(bins[1].total * 4 < bins[0].total, `第二名 ${bins[1].total} 超过主峰的 1/4`);
});

console.log("\n[5] 层边界");

const boundaryCases = [
  [0, "gap"], [99.9, "gap"], [100, "L1"], [399.9, "L1"], [400, "L2"],
  [599.9, "L2"], [600, "L3"], [899.9, "L3"], [900, "L4"], [1999.9, "L4"],
  [2000, "L5"], [20999, "L5"], [21000, "L6"], [39999, "L6"], [40000, "out"],
];
check("边界归属：100/400/600/900/2000/21000/40000 落在预期层", () => {
  for (const [height, key] of boundaryCases) {
    assert.equal(M.layerOf(height), key, `${height} km 归错层`);
  }
});

check("100 km 以下确实是 0（两种口径一致）", () => {
  assert.equal(peri.layers.find((l) => l.key === "gap").total, 0);
  assert.equal(mean.layers.find((l) => l.key === "gap").total, 0);
  const below = entries.filter((e) => M.heightOf(e.row, "perigee") < 100).length;
  assert.equal(below, 0);
});

console.log("\n[6] 相图网格");

const rowBands = [[100, 400], [400, 600], [600, 900], [900, 1200], [1200, 2000], [2000, 21000], [21000, 40000]];
const colBands = [[0, 10], [10, 30], [30, 50], [50, 60], [60, 90], [90, 100], [100, 180]];

check("相图：400–600 km × 50–60° = 4,427（星链岛）", () => {
  const grid = M.buildPhaseGrid(entries, "mean", rowBands, colBands);
  assert.equal(grid.cells.get("1|3"), 4427);
});

check("相图：600–900 km × 90–100° = 3,520（太阳同步带）", () => {
  const grid = M.buildPhaseGrid(entries, "mean", rowBands, colBands);
  assert.equal(grid.cells.get("2|5"), 3520);
});

check("相图：21,000–40,000 km × 0–10° = 911（GEO 环）", () => {
  const grid = M.buildPhaseGrid(entries, "mean", rowBands, colBands);
  assert.equal(grid.cells.get("6|0"), 911);
});

check("相图网格总数不超过总条目（框外物体被正确排除）", () => {
  const grid = M.buildPhaseGrid(entries, "mean", rowBands, colBands);
  const sum = [...grid.cells.values()].reduce((a, b) => a + b, 0);
  assert.ok(sum <= entries.length);
  assert.equal(sum, 28055 - entries.filter((e) => {
    const h = M.heightOf(e.row, "mean");
    return !(h >= 100 && h < 40000);
  }).length);
});

console.log("\n[7] 层内构成");

check("L3 的来源里，事件碎片是最大一项（事故刻出来的疤）", () => {
  const composition = M.layerComposition(entries, "perigee", "L3");
  assert.ok(composition.length > 0);
  const total = composition.reduce((sum, item) => sum + item.count, 0);
  assert.equal(total, peri.layers.find((l) => l.key === "L3").total);
  const events = composition.filter((item) => !["在轨载荷", "火箭体", "其他编目碎片"].includes(item.label));
  const eventSum = events.reduce((sum, item) => sum + item.count, 0);
  assert.equal(eventSum, 3708);
});

check("L2 的载荷占比超过 90%（星座带）", () => {
  const layer = peri.layers.find((l) => l.key === "L2");
  assert.ok(layer.PAY / layer.total > 0.9, `载荷占比 ${((layer.PAY / layer.total) * 100).toFixed(1)}%`);
});

console.log("\n[8] 全图统一幂律横轴（P = 1/3）");

const SEGMENTS = [
  [0, 2000, 50],
  [2000, 21000, 1000],
  [21000, 40000, 500],
];

/** 当前筛选下三段的 bins；横轴全图统一，globalMax 必须从三段所有 bin 里取。 */
function segmentBins(kinds, datum) {
  const active = entries.filter((entry) => kinds.includes(entry.kind));
  return SEGMENTS.map(([from, to, step]) => M.binRange(active, datum, from, to, step));
}

function globalMaxOf(kinds, datum) {
  let max = 0;
  for (const bins of segmentBins(kinds, datum)) {
    for (const bin of bins) max = Math.max(max, bin.total);
  }
  return max;
}

/** 幂律横轴的宽度占比：((count / globalMax)^(1/3))。 */
function powerFraction(count, globalMax) {
  return Math.pow(count / globalMax, 1 / 3);
}

check("三类全开 · 近地点：globalMax = 10,174（450–500 km）", () => {
  const all = ["PAY", "DEB", "RB"];
  assert.equal(globalMaxOf(all, "perigee"), 10174);
  const peak = segmentBins(all, "perigee")[0].reduce((a, b) => (b.total > a.total ? b : a));
  assert.equal(peak.from, 450);
  assert.equal(peak.total, 10174);
});

check("关闭碎片（载荷 + 火箭体）：globalMax = 9,965", () => {
  assert.equal(globalMaxOf(["PAY", "RB"], "perigee"), 9965);
});

check("各段最大 10,174 / 123 / 1,013，幂律宽度占比 100% / 23.0% / 46.3%", () => {
  const maxima = segmentBins(["PAY", "DEB", "RB"], "perigee").map((bins) =>
    Math.max(...bins.map((bin) => bin.total))
  );
  assert.deepEqual(maxima, [10174, 123, 1013]);
  // 宽度 = (total / globalMax)^(1/3) × plotWidth；
  // 幂律不可堆叠，柱宽只由总量决定（构成留在 tooltip）。
  const fractions = maxima.map((value) => powerFraction(value, maxima[0]));
  assert.ok(Math.abs(fractions[0] - 1) < 1e-12, "主峰应占满剖面宽度");
  assert.ok(Math.abs(fractions[1] - 0.229512) < 1e-5, `MEO 最大柱占比 ${fractions[1]}`);
  assert.ok(Math.abs(fractions[2] - 0.463489) < 1e-5, `GEO 最大柱占比 ${fractions[2]}`);
  assert.ok(Math.abs(powerFraction(1, maxima[0]) - 0.046150) < 1e-5, "1 个物体应占 4.6%");
});

check("零 bin 与极小非零 bin 同时存在（零不能并被当成 0.6 px 的柱子）", () => {
  const all = ["PAY", "DEB", "RB"];
  const [, meoBins, geoBins] = segmentBins(all, "perigee");
  assert.ok(geoBins.some((bin) => bin.total === 0), "GEO 段应存在零 bin");
  assert.ok(geoBins.some((bin) => bin.total === 1), "GEO 段应存在 1 个物体的非零 bin");
  assert.ok(meoBins.some((bin) => bin.total === 1), "MEO 段应存在 1 个物体的非零 bin");
});

console.log("");
if (failures.length) {
  console.error(`${failures.length} 项失败`);
  process.exit(1);
}
console.log("全部通过");
