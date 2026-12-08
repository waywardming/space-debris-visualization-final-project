/**
 * 04 竖向剖面 · B 半剖球壳的规格测试（纯 Node，不需要浏览器）。
 *
 * 运行：node tests/profile-3d.test.cjs
 * 判据：设计 §4 + 本轮变更（径向改用左图的三段断轴、嵌图改真实比例全图）。
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const M = require("../src/profile-model.js");
const S = require("../src/profile-3d-model.js");

const ROOT = path.resolve(__dirname, "..");
const EARTH_KM = 6378.137;

function loadData(name) {
  const raw = fs.readFileSync(path.join(ROOT, "data", `${name}.js`), "utf8");
  const prefix = `window.${name} = `;
  assert.ok(raw.startsWith(prefix), `${name}.js 前缀不符`);
  return JSON.parse(raw.slice(prefix.length).trim().replace(/;$/, ""));
}

const entries = M.collect(loadData("ORBIT3D"), loadData("ORBIT_LAYERS"));
const profile = M.buildProfile(entries, "perigee");
const shells = S.shellsFor(profile);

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

const K = S.RADIUS_K;
const f = (alt) => S.axisFraction(alt);
const R = (alt) => 1 + f(alt) * K;

console.log("\n[1] 壳：数量、key 与三段断轴半径");

check("shells.length === 6 且 key 依次为 L1..L6", () => {
  assert.equal(shells.length, 6);
  assert.deepEqual(shells.map((shell) => shell.key), ["L1", "L2", "L3", "L4", "L5", "L6"]);
});

check("断轴锚点 f(0)=0 / f(2000)=0.55 / f(21000)=0.70 / f(40000)=1", () => {
  assert.equal(f(0), 0);
  assert.ok(Math.abs(f(2000) - 0.55) < 1e-12);
  assert.ok(Math.abs(f(21000) - 0.7) < 1e-12);
  assert.ok(Math.abs(f(40000) - 1) < 1e-12);
});

check("rIn/rOut === 1 + f(alt) × 4（容差 1e-6），外缘 = 5 个地球半径", () => {
  for (const shell of shells) {
    assert.ok(Math.abs(shell.rIn - R(shell.from)) <= 1e-6, `${shell.key} rIn`);
    assert.ok(Math.abs(shell.rOut - R(shell.to)) <= 1e-6, `${shell.key} rOut`);
  }
  assert.ok(Math.abs(shells[0].rIn - 1.11) <= 1e-9, "L1 内缘 = 1.11");
  assert.ok(Math.abs(shells[5].rOut - 5) <= 1e-9, "外缘 = 5");
});

check("径向厚度 = 空带 0.11 / L1 0.33 / L2 0.22 / L3 0.33 / L4 1.21 / L5 0.60 / L6 1.20", () => {
  const widths = [S.radiusOfAlt(100) - S.radiusOfAlt(0), ...shells.map((shell) => shell.rOut - shell.rIn)];
  const expected = [0.11, 0.33, 0.22, 0.33, 1.21, 0.6, 1.2];
  widths.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) <= 1e-9, `第 ${index} 段 ${value} vs ${expected[index]}`);
  });
});

check("真实壳厚（km）不变：300 / 200 / 300 / 1,100 / 19,000 / 19,000", () => {
  assert.deepEqual(
    shells.map((shell) => shell.thicknessKm),
    [300, 200, 300, 1100, 19000, 19000]
  );
});

check("压缩后 L5/L6 仍比 L2 厚得多（19,000 km vs 200 km 的叙事不变）", () => {
  const l6 = shells[5].rOut - shells[5].rIn;
  const l2 = shells[1].rOut - shells[1].rIn;
  assert.ok(l6 / l2 > 5, `L6/L2 = ${(l6 / l2).toFixed(2)}`);
  assert.equal(shells[4].thicknessKm, shells[5].thicknessKm);
});

console.log("\n[2] 计数与透明度（本轮不动）");

check("计数 = 1,720 / 13,426 / 7,308 / 3,833 / 464 / 1,304（近地点）", () => {
  assert.deepEqual(
    shells.map((shell) => shell.count),
    [1720, 13426, 7308, 3833, 464, 1304]
  );
});

check("alpha = 0.08 + 0.42 × sqrt(count / max)，六值与规格误差 ≤ 0.01", () => {
  const expected = { L1: 0.23, L2: 0.5, L3: 0.39, L4: 0.3, L5: 0.16, L6: 0.21 };
  for (const shell of shells) {
    assert.ok(
      Math.abs(shell.alpha - expected[shell.key]) <= 0.01,
      `${shell.key}: ${shell.alpha.toFixed(4)} vs ${expected[shell.key]}`
    );
  }
  assert.equal(Math.max(...shells.map((shell) => shell.count)), S.EXPECTED.maxLayerCount);
});

check("alpha 单调跟随计数：L2 最亮，L5 最暗", () => {
  const sorted = [...shells].sort((a, b) => b.alpha - a.alpha);
  assert.equal(sorted[0].key, "L2");
  assert.equal(sorted[sorted.length - 1].key, "L5");
});

console.log("\n[3] 空带与 LEO 组");

check("空带可定位：from 0 / to 100 / population 0，断轴后宽 0.11 R⊕", () => {
  assert.equal(S.GAP.from, 0);
  assert.equal(S.GAP.to, 100);
  assert.equal(S.GAP.population, 0);
  assert.equal(profile.layers.find((layer) => layer.key === "gap").total, 0);
  assert.ok(Math.abs(S.radiusOfAlt(100) - S.radiusOfAlt(0) - 0.11) < 1e-9);
});

check("LEO 合计 = 26,287，占 93.7%", () => {
  const group = S.leoGroup(profile);
  assert.equal(group.count, 26287);
  assert.ok(Math.abs(group.share - 0.937) < 0.001, `share = ${group.share}`);
});

check("GEO 环计数 = 1,013（35,500–36,000 km 细分箱），占 L6 的 77.7%；环半径按断轴映射", () => {
  const bin = M.binRange(entries, "perigee", S.GEO_BIN.from, S.GEO_BIN.to, S.GEO_BIN.step)[0];
  assert.equal(bin.total, 1013);
  const l6 = profile.layers.find((layer) => layer.key === "L6").total;
  assert.ok(Math.abs(bin.total / l6 - 0.777) < 0.001, `share = ${bin.total / l6}`);
  const radius = S.radiusOfAlt((S.GEO_BIN.from + S.GEO_BIN.to) / 2);
  assert.ok(radius > shells[5].rIn && radius < shells[5].rOut, "GEO 环应落在 L6 壳里");
});

console.log("\n[4] 嵌图：真实比例全图（不压缩）");

check("嵌图七段 = 真实地心距，rOut − rIn === (to − from) / 6378.137（容差 1e-9）", () => {
  const bands = S.insetBands();
  assert.deepEqual(bands.map((band) => band.key), ["gap", "L1", "L2", "L3", "L4", "L5", "L6"]);
  for (const band of bands) {
    assert.ok(
      Math.abs(band.rOut - band.rIn - (band.to - band.from) / EARTH_KM) <= 1e-9,
      `${band.key}: ${band.rOut - band.rIn}`
    );
  }
  assert.ok(Math.abs(bands[6].rOut - (1 + 40000 / EARTH_KM)) <= 1e-9, "外缘 = 1 + 6.27");
});

check("嵌图里 0–2,000 km 只占 0.314 R⊕；主图同一段占 2.2 R⊕（放大约 7 倍）", () => {
  const bands = S.insetBands();
  const leoTrue = bands.find((band) => band.key === "L4").rOut - 1;
  assert.ok(Math.abs(leoTrue - 2000 / EARTH_KM) <= 1e-9);
  assert.ok(leoTrue < 0.32, `LEO 只占 ${leoTrue.toFixed(3)} R⊕`);
  assert.equal(S.radiusOfAlt(2000) - 1, 2.2);
  assert.ok((S.radiusOfAlt(2000) - 1) / leoTrue > 6.9);
});

check("嵌图里 L2 只有 0.031 R⊕：真实比例下必须靠外部引线写数", () => {
  const band = S.insetBands().find((item) => item.key === "L2");
  assert.ok(band.rOut - band.rIn < 0.04);
});

console.log("\n[5] 与左剖面同源");

check("壳计数之和 = 层内总数 = 28,055", () => {
  assert.equal(
    shells.reduce((sum, shell) => sum + shell.count, 0),
    profile.inFrame
  );
  assert.equal(profile.inFrame, 28055);
});

check("半长轴口径下壳半径不变、计数改变（?view=b&datum=mean 不会动断轴）", () => {
  const mean = S.shellsFor(M.buildProfile(entries, "mean"));
  assert.deepEqual(
    mean.map((shell) => [shell.rIn, shell.rOut]),
    shells.map((shell) => [shell.rIn, shell.rOut])
  );
  assert.notDeepEqual(
    mean.map((shell) => shell.count),
    shells.map((shell) => shell.count)
  );
  assert.equal(mean.reduce((sum, shell) => sum + shell.count, 0), 28034);
});

console.log("\n[6] A 环形径向：六环 / 95 bin / 柱高与角宽");

function ringsFor(datum, source) {
  const binsByKey = {};
  for (const key of S.SHELL_KEYS) {
    const spec = S.RING_BINS[key];
    binsByKey[key] = M.binRange(source || entries, datum, spec.from, spec.to, spec.step);
  }
  return S.buildRings(binsByKey);
}

const rings = ringsFor("perigee");
const ringSums = rings.rings.map((ring) => ring.bins.reduce((sum, bin) => sum + bin.total, 0));
const ringAngles = rings.rings.map((ring) =>
  ring.bins.reduce((sum, bin) => sum + (bin.angleTo - bin.angleFrom), 0)
);

check("rings.length === 6，key 依次 L1..L6", () => {
  assert.equal(rings.rings.length, 6);
  assert.deepEqual(rings.rings.map((ring) => ring.key), ["L1", "L2", "L3", "L4", "L5", "L6"]);
});

check("每环 bin 数 = 6/4/6/22/19/38，合计 95", () => {
  assert.deepEqual(
    rings.rings.map((ring) => ring.bins.length),
    [6, 4, 6, 22, 19, 38]
  );
  assert.equal(rings.binCount, 95);
  assert.equal(rings.binCount, S.EXPECTED.ringBinTotal);
});

check("每环柱高之和 === 该层计数（1,720 / 13,426 / 7,308 / 3,833 / 464 / 1,304，容差 0）", () => {
  assert.deepEqual(ringSums, [1720, 13426, 7308, 3833, 464, 1304]);
  assert.deepEqual(ringSums, shells.map((shell) => shell.count));
  assert.equal(ringSums.reduce((a, b) => a + b, 0), 28055);
});

check("每环扇区角之和 ≈ 2π（容差 1e-6）", () => {
  for (const [index, sum] of ringAngles.entries()) {
    assert.ok(Math.abs(sum - Math.PI * 2) <= 1e-6, `${S.SHELL_KEYS[index]} = ${sum}`);
  }
});

check("全局 max = 10,174（450–500 km），top3 = 10,174 / 1,747 / 1,437", () => {
  assert.equal(rings.maxBin, 10174);
  assert.equal(rings.maxBin, S.EXPECTED.ringMaxBin);
  assert.deepEqual(
    rings.topBins.map((bin) => [bin.key, bin.from, bin.to, bin.total]),
    S.EXPECTED.ringTopBins.map((bin) => [bin.key, bin.from, bin.to, bin.total])
  );
});

check("关掉碎片后 max 变为 9,965（450–500 km 载荷），且每个 bin 变大或不变", () => {
  const noDebris = entries.filter((entry) => entry.kind !== "DEB");
  const filtered = ringsFor("perigee", noDebris);
  assert.equal(filtered.maxBin, 9965);
  assert.equal(filtered.maxBin, S.EXPECTED.ringMaxBinNoDebris);
  const before = new Map(rings.rings.flatMap((ring) => ring.bins).map((bin) => [`${bin.key}|${bin.from}`, bin.total]));
  for (const bin of filtered.rings.flatMap((ring) => ring.bins)) {
    assert.ok(bin.total <= (before.get(`${bin.key}|${bin.from}`) || 0));
  }
});

check("L6 的零 bin 共 13 个，高度区间与规格逐项一致", () => {
  const l6 = rings.rings.find((ring) => ring.key === "L6");
  const zeros = l6.bins.filter((bin) => bin.zero).map((bin) => [bin.from, bin.to]);
  assert.equal(zeros.length, 13);
  assert.deepEqual(zeros, S.EXPECTED.l6ZeroBins);
  assert.equal(rings.rings.filter((ring) => ring.key !== "L6").reduce((sum, ring) => sum + ring.bins.filter((bin) => bin.zero).length, 0), 0);
});

check("半长轴口径：95 bin 不变，各环和 = 1,458 / 12,504 / 6,344 / 5,085 / 1,088 / 1,555，max = 9,940", () => {
  const mean = ringsFor("mean");
  assert.deepEqual(
    mean.rings.map((ring) => ring.bins.reduce((sum, bin) => sum + bin.total, 0)),
    [1458, 12504, 6344, 5085, 1088, 1555]
  );
  assert.equal(mean.maxBin, 9940);
  assert.equal(mean.maxBin, S.EXPECTED.ringMaxBinMean);
});

check("环半径严格等于 radiusOfAlt(from/to)，与 B 同一套三段断轴（不另起半径）", () => {
  for (const ring of rings.rings) {
    assert.ok(Math.abs(ring.rIn - S.radiusOfAlt(ring.from)) <= 1e-9, `${ring.key} rIn`);
    assert.ok(Math.abs(ring.rOut - S.radiusOfAlt(ring.to)) <= 1e-9, `${ring.key} rOut`);
  }
  assert.ok(Math.abs(rings.rings[0].rIn - 1.11) <= 1e-9);
  assert.ok(Math.abs(rings.rings[5].rOut - 5) <= 1e-9);
});

check("扇区角宽 ∝ bin 高度范围：L2 每个 90°、L6 每个 360/38°，且层内均匀", () => {
  const l2 = rings.rings.find((ring) => ring.key === "L2");
  for (const bin of l2.bins) assert.ok(Math.abs(bin.angleTo - bin.angleFrom - Math.PI / 2) <= 1e-9);
  const l6 = rings.rings.find((ring) => ring.key === "L6");
  for (const bin of l6.bins) {
    assert.ok(Math.abs(bin.angleTo - bin.angleFrom - (Math.PI * 2) / 38) <= 1e-9);
  }
});

check("非零柱最小可见高度 ≥ 1.5 px（按 825×688 的默认取景反算）", () => {
  const framing = S.ringFraming();
  // 与 profile-3d.js resizeA 同一公式：统一比例尺 = max(半宽/半屏宽, 半高/半屏高)
  const width = 825;
  const height = 688;
  const scale = Math.max(framing.halfWidth / (width / 2), framing.halfHeight / (height / 2));
  const pxPerUnit = 1 / scale;
  const minWorld = S.RING_VIEW.minBarPx / pxPerUnit;
  let measured = Infinity;
  for (const bin of rings.rings.flatMap((ring) => ring.bins)) {
    if (!bin.total) continue;
    const world = S.barHeightOf(bin.total, rings.maxBin, S.RING_VIEW.barMaxWorld, minWorld);
    measured = Math.min(measured, world * pxPerUnit);
  }
  // 幂律下最小的非零 bin（count=1）也有 ≈6.9 px，1.5 px 只是兜底
  assert.ok(measured >= S.RING_VIEW.minBarPx - 1e-9, `min = ${measured}`);
  // 兜底本身仍然有效：人为把 minWorld 抬高到一个极大的值
  const clamped = S.barHeightOf(1, rings.maxBin, S.RING_VIEW.barMaxWorld, 0.5);
  assert.equal(clamped, 0.5);
});

check("取景半高装得下「圆环纵向投影 + 最高柱」：5.95 > 3.94 + 1.60", () => {
  const framing = S.ringFraming();
  assert.ok(
    framing.halfHeight > framing.ringVerticalHalf + framing.barVertical,
    `${framing.halfHeight} vs ${framing.ringVerticalHalf + framing.barVertical}`
  );
  assert.ok(framing.halfWidth >= framing.outer, "半宽至少覆盖外环");
});

check("零柱高度为 0，不会因最小高度兜底被画出一根 1.5 px 假柱", () => {
  for (const bin of rings.rings.flatMap((ring) => ring.bins)) {
    if (bin.total === 0) assert.equal(S.barHeightOf(0, rings.maxBin, S.RING_VIEW.barMaxWorld, 0.1), 0);
  }
});

check("幂律柱高与左图同一口径：10174→100%、1013→46.3%、123→23.0%（±1 pp）", () => {
  const max = rings.maxBin;
  const maxWorld = S.RING_VIEW.barMaxWorld;
  const ratio = (count) => S.barHeightOf(count, max, maxWorld, 0) / maxWorld;
  assert.ok(Math.abs(ratio(10174) - 1) < 1e-9, `10174 = ${ratio(10174)}`);
  assert.ok(Math.abs(ratio(1013) - 0.463) < 0.01, `1013 = ${ratio(1013)}`);
  assert.ok(Math.abs(ratio(123) - 0.23) < 0.01, `123 = ${ratio(123)}`);
  // 每根都恰好等于 (count/max)^(1/3) × maxWorld（min 兜底不应触发）
  for (const bin of rings.rings.flatMap((ring) => ring.bins)) {
    if (!bin.total) continue;
    const expected = Math.pow(bin.total / max, 1 / 3) * maxWorld;
    const actual = S.barHeightOf(bin.total, max, maxWorld, 0);
    assert.ok(Math.abs(actual - expected) < 1e-12, `${bin.key} ${bin.from}: ${actual} vs ${expected}`);
  }
});

check("幂律不改变计数：六环柱高之和仍是 1,720 / 13,426 / 7,308 / 3,833 / 464 / 1,304", () => {
  // 柱高只由 count 派生；这里用幂律高度反查不了计数，所以直接再断言一遍 bin 求和
  assert.deepEqual(ringSums, [1720, 13426, 7308, 3833, 464, 1304]);
  assert.deepEqual(ringSums, shells.map((shell) => shell.count));
});

check("幂律让 MEO/GEO 明显抬起：1013 的高度 ≥ 线性的 3 倍、≤ 线性的 6 倍", () => {
  const maxWorld = S.RING_VIEW.barMaxWorld;
  const power = S.barHeightOf(1013, rings.maxBin, maxWorld, 0);
  const linear = (1013 / rings.maxBin) * maxWorld;
  assert.ok(power / linear > 3 && power / linear < 6, `${power} / ${linear} = ${power / linear}`);
});

console.log("\n[7] C 点云：分层等比抽样 / 固定种子");

function entriesByLayerFor(datum, source) {
  const byKey = {};
  for (const key of S.SHELL_KEYS) byKey[key] = [];
  for (const entry of source || entries) {
    const height = M.heightOf(entry.row, datum);
    const key = M.layerOf(height);
    if (key && byKey[key]) byKey[key].push(entry);
  }
  return byKey;
}
const cByLayer = entriesByLayerFor("perigee");
const cPlan7 = S.planSamples(cByLayer, 7000, null);
const cPlan14 = S.planSamples(cByLayer, 14000, null);
const cPlanAll = S.planSamples(cByLayer, null, null);

check("最大余额法：7,000 → 429 / 3,350 / 1,824 / 956 / 116 / 325（不用 Math.round）", () => {
  assert.deepEqual(cPlan7.counts, [429, 3350, 1824, 956, 116, 325]);
  assert.equal(cPlan7.rendered, 7000);
  assert.deepEqual(
    cPlan7.layers.map((layer) => layer.total),
    [1720, 13426, 7308, 3833, 464, 1304]
  );
});

check("14,000 → 858 / 6,700 / 3,647 / 1,913 / 231 / 651，合计 14,000", () => {
  assert.deepEqual(cPlan14.counts, [858, 6700, 3647, 1913, 231, 651]);
  assert.equal(cPlan14.rendered, 14000);
});

check("全部 → 各层全量 1,720 / 13,426 / 7,308 / 3,833 / 464 / 1,304 = 28,055", () => {
  assert.deepEqual(cPlanAll.counts, [1720, 13426, 7308, 3833, 464, 1304]);
  assert.equal(cPlanAll.rendered, 28055);
  assert.equal(cPlanAll.requested, null);
});

check("固定种子：同一状态取四次，逐层 NORAD 集合完全相同", () => {
  const signature = (plan) =>
    plan.layers.map((layer) => layer.entries.map((entry) => entry.row[0]).join(",")).join("|");
  const first = signature(cPlan7);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(signature(S.planSamples(cByLayer, 7000, null)), first);
  }
  assert.equal(new Set(cPlan7.layers.flatMap((layer) => layer.entries.map((entry) => entry.row[0]))).size, 7000);
});

check("7,000 是 14,000 的前缀：每层前 k7 个 NORAD 与 7,000 的集合逐项相同", () => {
  for (let i = 0; i < 6; i += 1) {
    const seven = cPlan7.layers[i].entries.map((entry) => entry.row[0]);
    const fourteen = cPlan14.layers[i].entries.slice(0, cPlan7.counts[i]).map((entry) => entry.row[0]);
    assert.deepEqual(fourteen, seven, S.SHELL_KEYS[i]);
  }
});

check("?norad=61988 强制入样，名额不变，仍在 L6", () => {
  const forced = S.planSamples(cByLayer, 7000, 61988);
  assert.equal(forced.rendered, 7000);
  assert.equal(forced.forcedIncluded, true);
  const l6 = forced.layers.find((layer) => layer.key === "L6");
  assert.equal(l6.count, 325);
  assert.equal(l6.entries[0].row[0], 61988);
  assert.ok(l6.entries.some((entry) => entry.row[0] === 61988));
});

check("hash32 / seedOf 是纯函数：同输入同输出，且不同 NORAD 基本不撞", () => {
  assert.equal(S.hash32(12345), S.hash32(12345));
  assert.equal(S.seedOf(61988), S.seedOf(61988));
  assert.notEqual(S.seedOf(61988), S.seedOf(61989));
  const seen = new Set();
  for (const entry of entries) seen.add(S.seedOf(entry.row[0]));
  assert.ok(seen.size > entries.length * 0.999, `${seen.size} / ${entries.length}`);
});

check("抽样不改变层计数：三层计划每层 total 等于 buildProfile 的层计数", () => {
  for (const plan of [cPlan7, cPlan14, cPlanAll]) {
    assert.deepEqual(
      plan.layers.map((layer) => layer.total),
      shells.map((shell) => shell.count)
    );
  }
});

console.log("\n[8] 剖面视图：剖切角 / 点透明度 / 入场");

const deg = (value) => (value * Math.PI) / 180;

check("SECTION 默认 90°，范围 0–350°，7 条边界 100/400/600/900/2,000/21,000/40,000", () => {
  assert.equal(S.SECTION.cutDeg, 90);
  assert.equal(S.SECTION.cutMinDeg, 0);
  assert.equal(S.SECTION.cutMaxDeg, 350);
  assert.deepEqual(S.SECTION.boundaryAlts, [100, 400, 600, 900, 2000, 21000, 40000]);
  assert.ok(Math.abs(S.SECTION.halfWidth - 7.5) < 1e-12);
});

check("cutRadians / inCut：0° 不切、90° 切掉 [0,90)、350° 只留 350–360°", () => {
  assert.equal(S.cutRadians(0), 0);
  assert.ok(Math.abs(S.cutRadians(90) - Math.PI / 2) < 1e-12);
  assert.equal(S.inCut(deg(0.5), 0), false);
  assert.equal(S.inCut(deg(1), 90), true);
  assert.equal(S.inCut(deg(89.9), 90), true);
  assert.equal(S.inCut(deg(90), 90), false);
  assert.equal(S.inCut(deg(349), 350), true);
  assert.equal(S.inCut(deg(350), 350), false);
  assert.equal(S.inCut(deg(359), 350), false);
  // 负角 / >2π 先归一化到 [0, 2π)
  assert.equal(S.inCut(deg(-1), 90), false);
  assert.equal(S.inCut(deg(360 + 45), 90), true);
  assert.equal(S.inCut(deg(360 + 100), 90), false);
});

check("pointAlphaOf：层内内缘 0.7 → 外缘 0.98，越界夹紧", () => {
  assert.ok(Math.abs(S.pointAlphaOf(100, 100, 400) - 0.7) < 1e-12);
  assert.ok(Math.abs(S.pointAlphaOf(400, 100, 400) - 0.98) < 1e-12);
  assert.ok(Math.abs(S.pointAlphaOf(250, 100, 400) - 0.84) < 1e-12);
  assert.equal(S.pointAlphaOf(-100, 100, 400), 0.7);
  assert.equal(S.pointAlphaOf(999, 100, 400), 0.98);
});

check("sectionEntranceDuration = 5 × 190 + 520 = 1,470 ms", () => {
  assert.equal(S.sectionEntranceDuration(), 1470);
});

check("7,000 抽样下三档剖切点数的基线：0°=7,000 / 90°=5,343 / 350°=242", () => {
  assert.deepEqual(S.EXPECTED.sectionCutCounts, { 0: 7000, 90: 5343, 350: 242 });
});

console.log("");
if (failures.length) {
  console.error(`${failures.length} 项失败`);
  process.exit(1);
}
console.log("全部通过");
