/**
 * 04 竖向剖面的数据模型。
 *
 * 只依赖 ORBIT3D.js / ORBIT_LAYERS.js 里已有的行，不新增数据。
 * 行结构（长度 15）：前 13 个是 OMM 字段，row[13] = 近地点 km，row[14] = 远地点 km。
 * 与 src/orbit3d-model.js 的 initialize() 同口径。
 *
 * 用 UMD 包装：浏览器里挂到 window.ProfileModel，Node 里可 require，两边同一份代码。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ProfileModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** 层边界，单位 km（距地表）。 */
  const BOUNDS = [0, 100, 400, 600, 900, 2000, 21000, 40000];

  /** 两个高度口径。 */
  const DATUMS = {
    perigee: {
      key: "perigee",
      label: "近地点",
      short: "近地点",
      note: "轨道最低点。偏高估低轨占用，但每个物体恰好落进一层，合计精确等于总数。",
    },
    mean: {
      key: "mean",
      label: "半长轴高度",
      short: "半长轴",
      note: "近地点与远地点的中点。高偏心轨道大部分时间在高处，更接近实际驻留，但有 21 个落到 40,000 km 以外。",
    },
  };

  const KIND_LABELS = { PAY: "载荷", DEB: "碎片", RB: "火箭体" };

  /**
   * 层表。key 与 BOUNDS 对齐：
   * gap = [0,100)，L1 = [100,400)，…，L6 = [21000,40000)。out = [40000, ∞)。
   */
  const LAYERS = [
    { key: "gap", from: 0, to: 100, label: "100 km 以下", claim: "没有住户，只有穿越者" },
    { key: "L1", from: 100, to: 400, label: "100–400 km", claim: "星链的出发层" },
    { key: "L2", from: 400, to: 600, label: "400–600 km", claim: "一家公司的内网" },
    { key: "L3", from: 600, to: 900, label: "600–900 km", claim: "事故刻出来的疤" },
    { key: "L4", from: 900, to: 2000, label: "900–2,000 km", claim: "最老的一层" },
    { key: "L5", from: 2000, to: 21000, label: "2,000–21,000 km", claim: "几乎空的走廊" },
    { key: "L6", from: 21000, to: 40000, label: "21,000–40,000 km", claim: "最贵的一圈" },
  ];

  const OUT_OF_FRAME = { key: "out", from: 40000, to: Infinity, label: "40,000 km 以上" };

  const PERI = 13;
  const APO = 14;
  const INCLINATION = 6;
  const ECCENTRICITY = 5;

  /** 取该行在指定口径下的高度。缺值时返回 null。 */
  function heightOf(row, datum) {
    const peri = row[PERI];
    const apo = row[APO];
    if (!Number.isFinite(peri) || !Number.isFinite(apo)) return null;
    if (datum === "mean") return (peri + apo) / 2;
    if (datum === "perigee") return peri;
    throw new Error("unknown datum: " + datum);
  }

  /** 把高度归入某一层，返回层 key、'out' 或 null。 */
  function layerOf(height) {
    if (height == null) return null;
    if (height >= 40000) return "out";
    for (let i = LAYERS.length - 1; i >= 0; i -= 1) {
      if (height >= LAYERS[i].from) return LAYERS[i].key;
    }
    return null;
  }

  /** 把两份数据摊平成统一条目。事件组出货 DEB，空间站出货 PAY。 */
  function collect(orbit3d, orbitLayers) {
    const entries = [];
    for (const group of orbit3d.groups) {
      for (const row of group.rows) {
        entries.push({ row, kind: "DEB", group: group.key, groupLabel: group.label, isStation: false });
      }
    }
    entries.push({
      row: orbit3d.station,
      kind: "PAY",
      group: "station",
      groupLabel: "国际空间站",
      isStation: true,
    });
    for (const group of orbitLayers.groups) {
      const kind = group.kind === "R/B" ? "RB" : group.kind;
      for (const row of group.rows) {
        entries.push({ row, kind, group: group.key, groupLabel: group.label, isStation: false });
      }
    }
    return entries;
  }

  /** 按层聚合：总数、分类构成、高度缺失数、图外数。 */
  function buildProfile(entries, datum) {
    const key = datum || "perigee";
    const byLayer = new Map(
      LAYERS.map((layer) => [layer.key, { key: layer.key, total: 0, PAY: 0, DEB: 0, RB: 0 }])
    );
    let outOfFrame = 0;
    let missing = 0;

    for (const entry of entries) {
      const height = heightOf(entry.row, key);
      if (height == null) {
        missing += 1;
        continue;
      }
      const layerKey = layerOf(height);
      if (layerKey === "out") {
        outOfFrame += 1;
        continue;
      }
      const bucket = byLayer.get(layerKey);
      bucket.total += 1;
      bucket[entry.kind] += 1;
    }

    const layers = LAYERS.map((layer) => ({ ...layer, ...byLayer.get(layer.key) }));
    return {
      datum: key,
      total: entries.length,
      inFrame: layers.reduce((sum, layer) => sum + layer.total, 0),
      outOfFrame,
      missing,
      layers,
    };
  }

  /**
   * 为一个高度区间分箱，供柱形使用。
   * 返回 [{ from, to, mid, total, PAY, DEB, RB }]，按高度升序。
   */
  function binRange(entries, datum, from, to, step) {
    const count = Math.max(1, Math.round((to - from) / step));
    const bins = Array.from({ length: count }, (_, index) => ({
      from: from + index * step,
      to: from + (index + 1) * step,
      mid: from + (index + 0.5) * step,
      total: 0,
      PAY: 0,
      DEB: 0,
      RB: 0,
    }));

    for (const entry of entries) {
      const height = heightOf(entry.row, datum);
      if (height == null || height < from || height >= to) continue;
      const index = Math.min(count - 1, Math.floor((height - from) / step));
      bins[index].total += 1;
      bins[index][entry.kind] += 1;
    }
    return bins;
  }

  /**
   * 高度 × 倾角的二维网格，供相图使用。
   * rowBands / colBands 都是 [[from, to], …]。
   */
  function buildPhaseGrid(entries, datum, rowBands, colBands) {
    const cells = new Map();
    for (const entry of entries) {
      const height = heightOf(entry.row, datum);
      const inclination = entry.row[INCLINATION];
      if (height == null || !Number.isFinite(inclination)) continue;
      let rowIndex = -1;
      for (let i = 0; i < rowBands.length; i += 1) {
        if (height >= rowBands[i][0] && height < rowBands[i][1]) {
          rowIndex = i;
          break;
        }
      }
      let colIndex = -1;
      for (let i = 0; i < colBands.length; i += 1) {
        if (inclination >= colBands[i][0] && inclination < colBands[i][1]) {
          colIndex = i;
          break;
        }
      }
      if (rowIndex < 0 || colIndex < 0) continue;
      const cellKey = rowIndex + "|" + colIndex;
      cells.set(cellKey, (cells.get(cellKey) || 0) + 1);
    }
    return { rows: rowBands, cols: colBands, cells };
  }

  /** 两种口径下会换层的物体数，以及高偏心物体数。 */
  function datumDisagreement(entries) {
    let moved = 0;
    let wide = 0;
    for (const entry of entries) {
      const peri = heightOf(entry.row, "perigee");
      const mean = heightOf(entry.row, "mean");
      if (peri == null || mean == null) continue;
      if (layerOf(peri) !== layerOf(mean)) moved += 1;
      if (entry.row[APO] - entry.row[PERI] > 1000) wide += 1;
    }
    return { moved, wide };
  }

  /** 某层里的来源构成（事件组 / 其他碎片 / 火箭体 / 载荷），供层详情堆叠。 */
  function layerComposition(entries, datum, layerKey) {
    const layer = LAYERS.find((item) => item.key === layerKey);
    if (!layer) return [];
    const counts = new Map();
    for (const entry of entries) {
      const height = heightOf(entry.row, datum);
      if (height == null || height < layer.from || height >= layer.to) continue;
      const label = entry.kind === "PAY" ? "在轨载荷" : entry.kind === "RB" ? "火箭体" : entry.isStation ? "空间站" : entry.groupLabel;
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return [...counts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
  }

  return {
    BOUNDS,
    DATUMS,
    LAYERS,
    OUT_OF_FRAME,
    KIND_LABELS,
    PERI,
    APO,
    INCLINATION,
    ECCENTRICITY,
    heightOf,
    layerOf,
    collect,
    buildProfile,
    binRange,
    buildPhaseGrid,
    datumDisagreement,
    layerComposition,
  };
});
