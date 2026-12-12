/**
 * 04 竖向剖面 · B 半剖球壳的规格与数据层。
 *
 * 这里只有"数字怎么算"，没有 three、没有 DOM，可以在 Node 里直接 require 做断言。
 * 层边界仍以 ProfileModel.LAYERS 为准（本文件按 key 复用，不另立一套边界），
 * 计数由 buildProfile 的结果传进来——B 的数字必须与左侧剖面柱同源。
 *
 * 单位约定：
 *   km    —— 距地表高度；
 *   Earth —— 地心距，1 = 赤道半径 6378.137 km（与 src/orbit3d-model.js 的 EQUATOR_KM 一致）。
 *
 * 用 UMD 包装：浏览器挂 window.Profile3DModel，Node 里可 require。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.Profile3DModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const EARTH_KM = 6378.137;

  /** 六层壳的 key，外→内或内→外都由调用方排序，这里只管集合。 */
  const SHELL_KEYS = ["L1", "L2", "L3", "L4", "L5", "L6"];

  /**
   * 壳厚必须 1:1 真实高度。边界与 ProfileModel.LAYERS 完全一致，
   * 这里显式写一份是为了让"壳厚"可以脱离 profile 单独断言。
   */
  const SHELL_BOUNDS = {
    L1: [100, 400],
    L2: [400, 600],
    L3: [600, 900],
    L4: [900, 2000],
    L5: [2000, 21000],
    L6: [21000, 40000],
  };

  /**
   * 径向映射：把左图的三段断轴直接搬到半径上。
   * f(0)=0, f(2000)=0.55, f(21000)=0.70, f(40000)=1.00，段内线性；
   * r(alt) = 1 + f(alt) × K（地球半径 = 1）。K=4 → 外缘 5 个地球半径。
   * 这样空带 0–100 km 不再被压成 0.42 px，L2 也不再是 0.84 px。
   */
  const AXIS = [
    { from: 0, to: 2000, span: 0.55 },
    { from: 2000, to: 21000, span: 0.15 },
    { from: 21000, to: 40000, span: 0.3 },
  ];
  const RADIUS_K = 4;

  /** 数量 → 透明度：alpha = 0.08 + 0.42 × sqrt(count / maxCount)。 */
  const ALPHA = { base: 0.08, span: 0.42, min: 0.08, max: 0.5 };

  /** 0–100 km 空带。真实只有 0.42 px，用放大的线宽画，必须写清"线宽已放大"。 */
  const GAP = {
    key: "gap",
    from: 0,
    to: 100,
    population: 0,
    seamPx: 2,
    label: "0 个编目物体 · 100 km 以下（线宽已放大）",
  };

  /** 嵌图外缘：真实比例的 40,000 km。 */
  const INSET = { from: 0, to: 40000, outerRadius: 1 + 40000 / EARTH_KM };

  /**
   * 主图切口与默认相机。B 默认不开口（完整球）：边界环画在赤道面上，
   * 必须从高处俯视才看得出是七圈同心椭圆。
   */
  const CUT = {
    startDeg: 0,
    endDeg: 180,
    // 相机方位取被切掉扇形的平分线（90°），仰角 50°：水平环压成 0.77 倍
    // 的椭圆，一眼能分开七圈；再低就靠近乎一条横线。
    azimuthDeg: 90,
    elevationDeg: 50,
    // 断轴后外缘在 5 个地球半径上。不给 5.02：相机从切口平分线偏 35° 后，
    // 最外那条半弧在屏幕上斜过来，横向跨度超出 5.02 会跑出画布。
    halfShort: 6.2,
  };

  /** GEO 环：L6 里最亮的一条 500 km 细分箱（近地点口径 1,013，占 L6 的 77.7%）。 */
  const GEO_BIN = { from: 35500, to: 36000, step: 500 };

  /**
   * A 环形径向：每层按高度分箱切扇区。层内 bin 数 6/4/6/22/19/38，合计 95。
   * 分箱宽 = 该 bin 的高度范围，因此扇区角宽 ∝ 高度范围（每层各自铺满 2π）。
   * 这与"柱高 = 数量"是两条正交的视觉通道，不互相补偿。
   */
  const RING_BINS = {
    L1: { from: 100, to: 400, step: 50 },
    L2: { from: 400, to: 600, step: 50 },
    L3: { from: 600, to: 900, step: 50 },
    L4: { from: 900, to: 2000, step: 50 },
    L5: { from: 2000, to: 21000, step: 1000 },
    L6: { from: 21000, to: 40000, step: 500 },
  };

  /**
   * A 视图的视觉常量（纯数字，Node 可断言）：
   *   环半径一律用 radiusOfAlt（K=4，与 B 同一套三段断轴），
   *   不采用方案文档里另一套 7.2715 的比例——那样 A/B 的"半径=高度"会不一致。
   *   - barMaxWorld：当前筛选下的最大 bin 映射到 2.6 个地球半径的柱高。
   *   - barPower：柱高 = (count / globalMax)^barPower × barMaxWorld。
   *     1/3（立方根）与左剖面横轴同一口径：1013→46.3%、123→23.0%，
   *     MEO/GEO 才不会贴着地面。六环共用这一把尺，跨环可比较柱高。
   *   - minBarPx：非零柱的最小可见高度。世界高度换算依赖相机，运行时按
   *     pixelsPerUnit 反算；1.5 px 是"屏幕上一定看得见"的底线。
   *   - camera：正交，仰角 52°（不是 90° 正顶视，否则柱子被压成点；
   *     低于 35° 六环又会彼此遮挡、内环几乎看不见）。方位 -45° 把
   *     最高的那根（L2 450–500，角向 90°–180°，中点 135°）放到远端，
   *     近端留出低柱和环标签的位置。
   *   - halfWidth/halfHeight：正交相机的取景半宽/半高（世界单位）。
   *     圆环半径 5、倾角 52° 时屏幕纵向占 2×5×sin52° ≈ 7.88，
   *     再加最高柱 2.6×cos52° ≈ 1.60，取 5.95 的半高把两者都装下。
   */
  const RING_VIEW = {
    barMaxWorld: 2.6,
    barPower: 1 / 3,
    minBarPx: 1.5,
    elevationDeg: 52,
    azimuthDeg: -45,
    halfWidth: 5.35,
    halfHeight: 5.95,
    // 柱在环带径向内缩一点，避免与 1 px 边界线穿插；不编码数量。
    radialInset: 0.012,
    // 相邻柱之间的角向缝（每侧 px）。幂律把几乎每个 bin 都抬起来之后，
    // 若柱顶相接会连成一圈"盘子"；留 2 px 左右的缝才读得出是一根根柱子。
    // 这是固定像素的视觉分隔，不改变"扇区宽 ∝ 高度范围"的数据编码。
    barAngleGapPx: 1,
    // 六个环之间留出的暗环（径向总宽，px）。按当前 pixelsPerUnit 反算成世界单位，
    // 并夹在较薄环带厚度的 36% 以内，保证 L2 这种 0.22 R⊕ 的薄环不会被缝吃掉。
    ringGapPx: 6,
    // 柱顶数字只给最高的 3 根，避免 95 个数字糊满屏。
    topLabelCount: 3,
    // 入场动画：L1→L6 每层起点间隔 360 ms，层内按角度错开最多 350 ms，
    // 每根生长 650 ms。总时长 = 5×360 + 350 + 650 = 2,800 ms。
    entranceLayerStepMs: 360,
    entranceIntraMs: 350,
    entranceGrowMs: 650,
  };

  /**
   * 正交取景：圆环被 52° 仰角压扁后的纵向半径 + 最高柱的投影高度。
   * 这里只做几何推导，不含 three，测试可以直接断言"半高够装下最高柱"。
   */
  function ringFraming(view) {
    const v = view || RING_VIEW;
    const outer = radiusOfAlt(SHELL_BOUNDS.L6[1]);
    const el = (v.elevationDeg * Math.PI) / 180;
    return {
      outer,
      halfWidth: v.halfWidth,
      halfHeight: v.halfHeight,
      ringVerticalHalf: outer * Math.sin(el),
      barVertical: v.barMaxWorld * Math.cos(el),
    };
  }

  /**
   * 柱高（世界单位）：与左剖面横轴同一口径的幂律尺 + 非零柱最小可见高度。
   * power 默认 1/3；传 1 可退回线性（测试用）。
   */
  function barHeightOf(count, maxBin, barMaxWorld, minWorld, power) {
    if (!(count > 0)) return 0;
    const p = Number.isFinite(power) ? power : RING_VIEW.barPower;
    const ratio = maxBin > 0 ? count / maxBin : 0;
    const raw = ratio > 0 ? Math.pow(ratio, p) * barMaxWorld : 0;
    return Math.max(raw, minWorld || 0);
  }

  /** 入场动画总时长（ms）：最后一层最后一根起跑 + 生长时长。 */
  function ringEntranceDuration(view) {
    const v = view || RING_VIEW;
    const rings = SHELL_KEYS.length;
    return (rings - 1) * v.entranceLayerStepMs + v.entranceIntraMs + v.entranceGrowMs;
  }

  /**
   * 由"每层 bin 数组"生成 A 的六环。binsByKey 由调用方用 ProfileModel.binRange
   * 按 RING_BINS 切好——这样 A 与左剖面、B 壳层共用同一份计数口径。
   *
   * 角向只由高度范围决定：bin 的 [from,to] 在本层 [from,to] 中的比例 × 2π。
   * 每层最后一个 binTo 恰好落到 2π，所以每环扇区角之和严格 = 2π。
   */
  function buildRings(binsByKey) {
    const rings = SHELL_KEYS.map((key, index) => {
      const spec = RING_BINS[key];
      const span = spec.to - spec.from;
      const raw = binsByKey && Array.isArray(binsByKey[key]) ? binsByKey[key] : [];
      let total = 0;
      const bins = raw.map((bin) => {
        total += bin.total;
        const angleFrom = ((bin.from - spec.from) / span) * Math.PI * 2;
        const angleTo = ((bin.to - spec.from) / span) * Math.PI * 2;
        return {
          key,
          index,
          from: bin.from,
          to: bin.to,
          total: bin.total,
          PAY: bin.PAY,
          DEB: bin.DEB,
          RB: bin.RB,
          angleFrom,
          angleTo,
          midAngle: (angleFrom + angleTo) / 2,
          zero: bin.total === 0,
        };
      });
      return {
        key,
        index,
        from: spec.from,
        to: spec.to,
        step: spec.step,
        rIn: radiusOfAlt(spec.from),
        rOut: radiusOfAlt(spec.to),
        rMid: (radiusOfAlt(spec.from) + radiusOfAlt(spec.to)) / 2,
        total,
        bins,
      };
    });

    let binCount = 0;
    const allBins = [];
    for (const ring of rings) {
      binCount += ring.bins.length;
      for (const bin of ring.bins) allBins.push(bin);
    }
    const maxBin = allBins.reduce((max, bin) => Math.max(max, bin.total), 0);
    const topBins = allBins
      .filter((bin) => bin.total > 0)
      .sort((a, b) => b.total - a.total || a.index - b.index || a.from - b.from)
      .slice(0, RING_VIEW.topLabelCount);

    return { rings, maxBin, topBins, binCount };
  }

  /* ================================================================== *
   * C 点云：分层等比抽样
   * ================================================================== */

  const POINT_DEFAULT = 7000;
  const POINT_TIERS = [
    { key: "7000", value: 7000, label: "7,000" },
    { key: "14000", value: 14000, label: "14,000" },
    { key: "all", value: null, label: "全部" },
  ];

  /** 六层的点云颜色（L1 内 → L6 外）。 */
  const LAYER_COLORS = {
    L1: "#9ff5ed",
    L2: "#8fe8e0",
    L3: "#79c7ff",
    L4: "#b5a5ff",
    L5: "#ffc188",
    L6: "#ff8fa8",
  };

  /**
   * C 的相机与点样式。透视相机：近地点带贴着地球，GEO 在 6.6 个地球半径外，
   * 正交会把两者的前后关系压平；透视 + 24° 仰角既能看见 LEO 密集带裹着地球，
   * 也能看见 GEO 环的整圈（倾斜成椭圆，而不是一条线）。
   * 点位衰减 + 1.6 px 下限：远处 GEO 也至少看得见一个点。
   */
  const C_VIEW = {
    fov: 42,
    elevationDeg: 24,
    azimuthDeg: -62,
    distance: 19.5,
    pointSize: 0.055,
    minPointPx: 1.6,
    maxPointPx: 5,
    color: "#8fe8e0",
  };

  /**
   * 剖面视图（原 A 环形）的视觉常量：六层环带 + 真实方位点云。
   *
   * 半径沿用 radiusOfAlt（与 B 同一套三段断轴），方位取物体在参考时刻
   * 赤道平面内的真实方位。剖切角 = 从方位 0° 起被挖掉的扇形角度：
   *   0° 不切、90° 默认、350° 只剩 350°–360° 的一小片。
   * 相机方位 45°（楔形平分线方向）让缺口正对观察者；仰角 55° 既压不扁
   * 七道同心虚线，又能看出"切开"。
   */
  const SECTION = {
    cutDeg: 90,
    cutMinDeg: 0,
    cutMaxDeg: 350,
    cutStepDeg: 5,
    elevationDeg: 55,
    azimuthDeg: 45,
    // 环半径 5；左右各留 124 px 标签列（7.5 → 外缘距边 137 px），
    // 上下留给 55° 仰角压扁后的椭圆
    halfWidth: 7.5,
    halfHeight: 4.7,
    // sizeAttenuation 关闭：屏幕上固定 1.8 px（按设备像素比放大），
    // 不因远近糊成一片，也不让外层稀疏点消失。
    pointSizePx: 1.8,
    // 层内高度 → 透明度的微调区间（内缘 → 外缘）
    alphaIn: 0.7,
    alphaOut: 0.98,
    // L1→L6 依次淡入
    entranceLayerStepMs: 190,
    entranceFadeMs: 520,
    boundaryAlts: [100, 400, 600, 900, 2000, 21000, 40000],
  };

  /** 剖面视图入场动画总时长（ms）。 */
  function sectionEntranceDuration(view) {
    const v = view || SECTION;
    return (SHELL_KEYS.length - 1) * v.entranceLayerStepMs + v.entranceFadeMs;
  }

  /**
   * C 的水平堆叠剖面：地球在上半球（穹顶）坐在底部，六层板从下往上叠。
   *
   * 竖直轴沿用左图的三段断轴（0–2,000 占 55%、2,000–21,000 占 15%、
   * 21,000–40,000 占 30%），所以板的厚度 = 该层映射后的高度差；层间再插
   * gapPx 像素的缝（渲染时按画布高度换算成世界单位）。
   * 六块板同半径，取画布宽度的 42%；地球半径不按比例，只用于识别。
   *
   * 水平投影：方位取传播位置在赤道平面内的真实方位；径向按该层内的
   * 水平距离排序归一，让近圆轨道也铺满板面，而不是缩成中心的一小团。
   */
  const STACK = {
    cutDeg: 180,
    cutMinDeg: 0,
    cutMaxDeg: 350,
    cutStepDeg: 5,
    // 仰角 0°：视线严格水平，顶面投影为零，远侧壁退化成一条零高度的线，
    // 顶部不会再有"圆顶盖"；板厚是唯一的纵向编码。
    // 方位 125°：切面法线与视线成 35°，正对相机的切面被水平压成
    // 平行四边形，远端边缘向画面深处后退，不再读成平面正视图。
    elevationDeg: 0,
    azimuthDeg: 125,
    radiusRatio: 0.42,
    // 3 px 缝：6 px 相对最薄的 L2（约 20 px）太粗，会被读成单独一层。
    gapPx: 3,
    pointSizePx: 1.7,
    // 地球穹顶半径：板半径的 45%（直径 = 板宽的 45%，仍不抢主体）
    earthRadiusRatio: 0.45,
    // 侧壁负责把"往里弯的壳面"读成面，而不是一片暗雾。
    // 必须等于 cutFaceOpacity：接缝处侧壁退晕系数为 1.0，若两者不等，
    // 切面与外壁之间会出现一道硬竖接缝，整摞被读成两块拼接。
    slabOpacity: 0.42,
    cutFaceOpacity: 0.42,
    boundaryOpacity: 0.55,
    boundaryDash: 5,
    boundaryGap: 3.5,
    boundaryAlts: [100, 400, 600, 900, 2000, 21000, 40000],
  };

  /** B 线分割点云的视觉常量。 */
  const B_VIEW = {
    cutDeg: 0,
    cutMinDeg: 0,
    cutMaxDeg: 350,
    cutStepDeg: 5,
    pointSizePx: 1.7,
    pointOpacity: 1,
    pointDimOpacity: 0.2,
    boundaryOpacity: 0.55,
    boundaryDimOpacity: 0.17,
    boundaryBrightOpacity: 0.82,
  };

  /**
   * 六块板的竖直布局。heightWorld 是 0–40,000 km 映射到的总高度；
   * gapWorld 是层间空隙。返回每块板的映射端点与插入空隙后的实际端点：
   *   mappedFrom/To = axisFraction × heightWorld（与纵轴一致）
   *   yBottom/yTop  = mapped + index × gapWorld（实际绘制位置）
   * thickness 只由映射端点决定，与 gap 无关。
   */
  function stackPlateLayout(heightWorld, gapWorld) {
    const h = Number.isFinite(heightWorld) ? heightWorld : 1;
    const g = Number.isFinite(gapWorld) ? gapWorld : 0;
    const plates = SHELL_KEYS.map((key, index) => {
      const bounds = SHELL_BOUNDS[key];
      const fFrom = axisFraction(bounds[0]);
      const fTo = axisFraction(bounds[1]);
      const mappedFrom = fFrom * h;
      const mappedTo = fTo * h;
      return {
        key,
        index,
        from: bounds[0],
        to: bounds[1],
        fFrom,
        fTo,
        mappedFrom,
        mappedTo,
        gapOffset: index * g,
        yBottom: mappedFrom + index * g,
        yTop: mappedTo + index * g,
        thickness: mappedTo - mappedFrom,
      };
    });
    return {
      plates,
      heightWorld: h,
      gapWorld: g,
      top: plates[plates.length - 1].yTop,
      bottom: plates[0].yBottom,
    };
  }

  /** 剖切角（度）→ 被挖掉的弧度 [0, cut)。 */
  function cutRadians(deg) {
    const value = Number.isFinite(deg) ? Math.max(0, Math.min(360, deg)) : 0;
    return (value * Math.PI) / 180;
  }

  /** 方位角（弧度）是否落在被挖掉的扇形里；cut = 0 时谁都不切。 */
  function inCut(azimuthRad, cutDeg) {
    const cut = cutRadians(cutDeg);
    if (!(cut > 1e-9)) return false;
    let angle = azimuthRad % (Math.PI * 2);
    if (angle < 0) angle += Math.PI * 2;
    return angle < cut;
  }

  /** 层内高度 → 点透明度（内缘 alphaIn → 外缘 alphaOut）。 */
  function pointAlphaOf(alt, from, to, view) {
    const v = view || SECTION;
    const span = to - from;
    const t = span > 0 ? Math.max(0, Math.min(1, (alt - from) / span)) : 0;
    return v.alphaIn + (v.alphaOut - v.alphaIn) * t;
  }

  /**
   * 固定种子的 32 位散列。输入 NORAD 先与 0x9E3779B9 异或，
   * 排序只用它，不用 Math.random——所以同一状态每次都取到同一批点。
   */
  function hash32(value) {
    let x = value >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  }

  /** 抽样用的种子：hash32(norad ^ 0x9E3779B9)。 */
  function seedOf(norad) {
    return hash32((Number(norad) >>> 0) ^ 0x9e3779b9);
  }

  /**
   * 最大余额法：先取整数下界，余下的名额按小数部分从大到小补；
   * 不用 Math.round（7000 会算成 6,999）。同余数按层序稳定打破平局。
   */
  function largestRemainder(total, counts) {
    const sum = counts.reduce((acc, value) => acc + value, 0);
    const result = counts.map(() => 0);
    if (!(sum > 0)) return result;
    if (total == null || !Number.isFinite(total) || total >= sum) return counts.slice();
    if (total <= 0) return result;

    const quotas = counts.map((count) => (total * count) / sum);
    const floors = quotas.map((quota) => Math.floor(quota));
    const used = floors.reduce((acc, value) => acc + value, 0);
    const order = quotas
      .map((quota, index) => ({ index, remainder: quota - floors[index] }))
      .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
    const left = total - used;
    for (let i = 0; i < left; i += 1) result[order[i].index] = floors[order[i].index] + 1;
    for (let i = 0; i < result.length; i += 1) {
      if (!result[i]) result[i] = floors[i];
    }
    return result;
  }

  /**
   * 分层等比 + 固定种子抽样。entriesByKey 是 { L1:[entry…], … }，
   * entry 至少含 row（row[0] = NORAD）。
   *
   * 每层内部按 seedOf(norad) 升序排；名额外对象按最大余额法分配。
   * 7000 的集合因此是 14000 的前缀（同层取前 k 个）。
   * forcedNorad（?norad= 深链）提到本层队首，保证一定入样；名额不变，
   * 等于替换掉同层队尾的一个点。
   */
  function planSamples(entriesByKey, total, forcedNorad) {
    const keys = SHELL_KEYS;
    const lists = {};
    for (const key of keys) {
      const list = (entriesByKey && Array.isArray(entriesByKey[key]) ? entriesByKey[key] : []).slice();
      list.sort((a, b) => {
        const da = seedOf(a.row[0]);
        const db = seedOf(b.row[0]);
        return da - db || (a.row[0] >>> 0) - (b.row[0] >>> 0);
      });
      if (forcedNorad) {
        const index = list.findIndex((entry) => entry.row[0] === forcedNorad);
        if (index > 0) list.unshift(list.splice(index, 1)[0]);
      }
      lists[key] = list;
    }
    const counts = largestRemainder(total, keys.map((key) => lists[key].length));
    const layers = keys.map((key, index) => ({
      key,
      count: counts[index],
      total: lists[key].length,
      entries: lists[key].slice(0, counts[index]),
    }));
    const rendered = layers.reduce((sum, layer) => sum + layer.count, 0);
    return {
      keys,
      counts,
      layers,
      rendered,
      requested: total == null || !Number.isFinite(total) ? null : total,
      forcedIncluded: Boolean(
        forcedNorad &&
          layers.some((layer) => layer.entries.some((entry) => entry.row[0] === forcedNorad))
      ),
    };
  }

  /**
   * 测试用的期望值（近地点口径、三类全开、全量 28,055）。
   * 只作为断言基准，运行时不读它——运行时一律从 profile 现算。
   */
  const EXPECTED = {
    total: 28055,
    counts: { L1: 1720, L2: 13426, L3: 7308, L4: 3833, L5: 464, L6: 1304 },
    thicknessKm: { L1: 300, L2: 200, L3: 300, L4: 1100, L5: 19000, L6: 19000 },
    alpha: { L1: 0.23, L2: 0.5, L3: 0.39, L4: 0.3, L5: 0.16, L6: 0.21 },
    alphaTolerance: 0.01,
    leoTotal: 26287,
    leoShare: 0.937,
    geoCount: 1013,
    geoShareOfL6: 0.777,
    radiusK: 4,
    axisFractions: { 0: 0, 2000: 0.55, 21000: 0.7, 40000: 1 },
    maxLayerCount: 13426,
    // A 环形径向：层内 bin 数、总数、全局 max、L6 零 bin、半长轴与去碎片后的 max
    ringBinCounts: { L1: 6, L2: 4, L3: 6, L4: 22, L5: 19, L6: 38 },
    ringBinTotal: 95,
    ringMaxBin: 10174,
    ringBarPower: 1 / 3,
    // 幂律柱高占最高柱的比例（±1 pp）：1013 → 46.3%，123 → 23.0%
    ringBarRatios: [
      { count: 10174, ratio: 1 },
      { count: 1013, ratio: 0.463 },
      { count: 123, ratio: 0.23 },
    ],
    ringMaxBinMean: 9940,
    ringMaxBinNoDebris: 9965,
    // 剖面视图：7,000 抽样下三档剖切角的实际可见点数（近地点口径、三类全开）
    sectionCutCounts: { 0: 7000, 90: 5343, 350: 242 },
    ringTopBins: [
      { key: "L2", from: 450, to: 500, total: 10174 },
      { key: "L3", from: 750, to: 800, total: 1747 },
      { key: "L3", from: 800, to: 850, total: 1437 },
    ],
    // 近地点口径、三类全开时 L6 里 500 km 宽、计数为 0 的 13 个 bin
    l6ZeroBins: [
      [22000, 22500],
      [23500, 24000],
      [24000, 24500],
      [25000, 25500],
      [26500, 27000],
      [27000, 27500],
      [28000, 28500],
      [28500, 29000],
      [37500, 38000],
      [38000, 38500],
      [38500, 39000],
      [39000, 39500],
      [39500, 40000],
    ],
  };

  /** 真实比例地心距（Earth 单位）：嵌图用，1:1 不压缩。 */
  function radiusOf(km) {
    return 1 + km / EARTH_KM;
  }
  /** 断轴位置：高度 → 0..1 的径向比例。 */
  function axisFraction(alt) {
    let base = 0;
    for (const segment of AXIS) {
      if (alt <= segment.from) return base;
      if (alt <= segment.to) {
        return base + ((alt - segment.from) / (segment.to - segment.from)) * segment.span;
      }
      base += segment.span;
    }
    return base;
  }

  /** 主图地心距（Earth 单位，径向已按三段断轴压缩）。 */
  function radiusOfAlt(alt) {
    return 1 + axisFraction(alt) * RADIUS_K;
  }

  /** 地心距 → 高度（km）。 */
  function kmOf(radius) {
    return (radius - 1) * EARTH_KM;
  }

  /** 数量 → 壳表面透明度。maxCount 为当前筛选下的最大层计数。 */
  function alphaOf(count, maxCount) {
    if (!(count > 0) || !(maxCount > 0)) return ALPHA.min;
    const value = ALPHA.base + ALPHA.span * Math.sqrt(count / maxCount);
    return Math.max(ALPHA.min, Math.min(ALPHA.max, value));
  }

  /**
   * 由 profile（ProfileModel.buildProfile 的返回值）生成六层壳。
   * 壳厚只由 from/to 决定，与计数无关——这是 B 的核心论点，不能被计数污染。
   */
  function shellsFor(profile) {
    const byKey = new Map((profile && profile.layers ? profile.layers : []).map((layer) => [layer.key, layer]));
    const maxCount = Math.max(0, ...SHELL_KEYS.map((key) => (byKey.get(key) ? byKey.get(key).total : 0)));
    return SHELL_KEYS.map((key) => {
      const layer = byKey.get(key);
      const bounds = SHELL_BOUNDS[key];
      const from = layer && Number.isFinite(layer.from) ? layer.from : bounds[0];
      const to = layer && Number.isFinite(layer.to) ? layer.to : bounds[1];
      const count = layer ? layer.total : 0;
      return {
        key,
        from,
        to,
        count,
        thicknessKm: to - from,
        rIn: radiusOfAlt(from),
        rOut: radiusOfAlt(to),
        // 真实比例半径，嵌图与"壳厚 1:1"的说明用
        rInTrue: radiusOf(from),
        rOutTrue: radiusOf(to),
        alpha: alphaOf(count, maxCount),
      };
    });
  }

  /** L1–L4 合计（LEO 组）。占当前层内总数的比例。 */
  function leoGroup(profile) {
    const byKey = new Map((profile && profile.layers ? profile.layers : []).map((layer) => [layer.key, layer]));
    const count = ["L1", "L2", "L3", "L4"].reduce(
      (sum, key) => sum + (byKey.get(key) ? byKey.get(key).total : 0),
      0
    );
    const basis = profile && profile.inFrame ? profile.inFrame : 0;
    return { count, basis, share: basis ? count / basis : 0 };
  }

  /**
   * 嵌图 = 真实比例全图（地球 1、外缘 1+6.27），不再做局部放大。
   * 返回每一带的真实地心距（Earth 单位）。
   */
  function insetBands() {
    return [
      { key: GAP.key, from: GAP.from, to: GAP.to },
      ...SHELL_KEYS.map((key) => ({ key, from: SHELL_BOUNDS[key][0], to: SHELL_BOUNDS[key][1] })),
    ].map((band) => ({ ...band, rIn: radiusOf(band.from), rOut: radiusOf(band.to) }));
  }

  /**
   * 空带接缝的世界厚度：主图 1:1 下 100 km 只有 0.42 px，
   * 必须按"屏幕像素"反算世界厚度，才能在任意画布高度/缩放下都 ≥2 px。
   */
  function seamWorldThickness(kmPerPixel, px) {
    if (!(kmPerPixel > 0)) return GAP.to / EARTH_KM;
    return (Math.max(GAP.seamPx, px || 0) * kmPerPixel) / EARTH_KM;
  }

  /** LEO 组的一句话文案，标签列与图注共用。 */
  function leoLabel(profile) {
    const group = leoGroup(profile);
    const percent = (group.share * 100).toFixed(1);
    return `${group.count.toLocaleString("zh-CN")} · ${percent}%`;
  }

  return {
    EARTH_KM,
    SHELL_KEYS,
    SHELL_BOUNDS,
    ALPHA,
    GAP,
    CUT,
    AXIS,
    RADIUS_K,
    INSET,
    GEO_BIN,
    RING_BINS,
    RING_VIEW,
    POINT_DEFAULT,
    POINT_TIERS,
    LAYER_COLORS,
    C_VIEW,
    SECTION,
    STACK,
    B_VIEW,
    EXPECTED,
    radiusOf,
    axisFraction,
    radiusOfAlt,
    ringFraming,
    ringEntranceDuration,
    barHeightOf,
    buildRings,
    stackPlateLayout,
    hash32,
    seedOf,
    largestRemainder,
    planSamples,
    sectionEntranceDuration,
    cutRadians,
    inCut,
    pointAlphaOf,
    insetBands,
    kmOf,
    alphaOf,
    shellsFor,
    leoGroup,
    seamWorldThickness,
    leoLabel,
  };
});
