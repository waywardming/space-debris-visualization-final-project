/**
 * 04 竖向剖面：一张 canvas 里画两张共享纵向高度轴的图。
 * 左：每个高度上的物体数；右：高度 × 倾角相图。
 * 依赖 window.ProfileModel（src/profile-model.js）。
 */
(() => {
  "use strict";

  const M = window.ProfileModel;
  if (!M) throw new Error("ProfileModel 未加载");

  const byId = (id) => document.getElementById(id);
  const count = new Intl.NumberFormat("zh-CN");
  const COLORS = {
    PAY: "#8fe8e0",
    DEB: "#ffc188",
    RB: "#b5a5ff",
    grid: "#1b2a3f",
    axisText: "#97a8bd",
    text: "#eaf1f8",
    cyan: "#8fe8e0",
    band: "#183339",
    break: "#3a4d66",
    emptyBand: "#3a1e26",
    line: "#202d40",
  };

  // canvas 不解析 CSS 变量，字体必须写成字面字体栈。
  const MONO_STACK = '"Cascadia Mono", Consolas, monospace';
  const font = (size) => `${size}px ${MONO_STACK}`;

  const canvas = byId("profile-canvas");
  const ctx = canvas.getContext("2d");
  const tip = byId("chart-tip");

  const entries = M.collect(window.ORBIT3D, window.ORBIT_LAYERS);
  const fullProfile = M.buildProfile(entries, "perigee");
  const disagreement = M.datumDisagreement(entries);
  const ACTORS = M.ACTORS;

  const params = new URLSearchParams(location.search);
  const state = {
    datum: M.DATUMS[params.get("datum")] ? params.get("datum") : "perigee",
    kinds: { PAY: true, DEB: true, RB: true },
    layer: M.LAYERS.some((layer) => layer.key === params.get("layer")) ? params.get("layer") : "L2",
    norad: params.get("norad") ? Number(params.get("norad")) : null,
    // 深链 ?norad= 进来时先用"物体卡"；用户一旦选层，就切回层构成。
    focusNorad: params.get("norad") ? Number(params.get("norad")) : null,
  };

  /* ---------- 纵轴：三段断轴 ---------- */
  const SEGMENTS = [
    { from: 0, to: 2000, frac: 0.55, step: 50 },
    { from: 2000, to: 21000, frac: 0.15, step: 1000 },
    { from: 21000, to: 40000, frac: 0.3, step: 500 },
  ];
  const BREAK_PX = 9;
  // 横轴全图统一为幂律尺：width = (count / globalMax)^POWER_P × 宽。
  // 指数可调，默认 1/3（立方根）：既不像线性那样把 MEO/GEO 压成一条缝，
  // 也不像对数那样把 123 抬到主峰的 52%。变换同时作用于柱长和刻度位置。
  const POWER_P = 1 / 3;
  // 非零柱至少留 0.6 px 可见；零 bin 不画柱，只留 1 px 短刻度。
  // 命中区不能跟着缩到 0.6 px，否则细柱点不中，给一个 7 px 的下限。
  const MIN_BAR_PX = 0.6;
  const MIN_HIT_PX = 7;
  const INC_BANDS = [];
  for (let value = 0; value < 180; value += 2) INC_BANDS.push([value, value + 2]);

  let layout = null;
  let barHits = [];
  let phaseGrid = null;

  function viewEntries() {
    return entries.filter((entry) => state.kinds[entry.kind]);
  }

  function computeLayout() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padLeft = 62;
    const padRight = 8;
    const padTop = 10;
    const padBottom = 32;
    const gapPx = 26;
    const plotH = rect.height - padTop - padBottom;
    const usable = plotH - BREAK_PX * 2;
    const heights = SEGMENTS.map((segment) => usable * segment.frac);
    const plotW = rect.width - padLeft - padRight;
    const p1w = (plotW - gapPx) * 0.54;
    const p2w = plotW - gapPx - p1w;

    layout = {
      width: rect.width,
      height: rect.height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotH,
      heights,
      p1x0: padLeft,
      p1x1: padLeft + p1w,
      p2x0: padLeft + p1w + gapPx,
      p2x1: padLeft + p1w + gapPx + p2w,
      bottom: rect.height - padBottom,
    };
  }

  /** 第 index 段的底端（即 from 所在的那条 y）。段 0 的底端就是绘图区底边。 */
  function segmentBottomY(index) {
    let cursor = layout.bottom;
    for (let i = 0; i < index; i += 1) cursor -= layout.heights[i] + BREAK_PX;
    return cursor;
  }

  /** 第 index 段的顶端（即 to 所在的那条 y）。 */
  function segmentTopY(index) {
    return segmentBottomY(index) - layout.heights[index];
  }

  /**
   * 段内局部映射：先把 height 夹进 [from, to]，再按本段自己的占屏高度线性映射。
   * 跨段端点必须显式指定段号，避免拿上一段的坐标去画下一段的柱子。
   */
  function yOfIn(index, height) {
    const segment = SEGMENTS[index];
    const clamped = Math.max(segment.from, Math.min(segment.to, height));
    const ratio = (clamped - segment.from) / (segment.to - segment.from);
    return segmentBottomY(index) - ratio * layout.heights[index];
  }

  /** 全局映射：半开区间 [from, to)，height = to 归下一段；最后一段夹住上限。 */
  function yOf(height) {
    for (let index = 0; index < SEGMENTS.length; index += 1) {
      if (height < SEGMENTS[index].to || index === SEGMENTS.length - 1) {
        return yOfIn(index, height);
      }
    }
    return layout.bottom;
  }

  /**
   * 把一个高度区间切成"每段一片"，每片都用自己的段局部映射。
   * 相图行带与选中高亮带都靠它跨段裁剪，不会染到断轴缝上。
   */
  function bandPieces(from, to) {
    const pieces = [];
    for (let index = 0; index < SEGMENTS.length; index += 1) {
      const segment = SEGMENTS[index];
      const lo = Math.max(from, segment.from);
      const hi = Math.min(to, segment.to);
      if (hi <= lo) continue;
      pieces.push({ index, yTop: yOfIn(index, hi), yBottom: yOfIn(index, lo) });
    }
    return pieces;
  }

  function xOfInclination(degrees) {
    return layout.p2x0 + (degrees / 180) * (layout.p2x1 - layout.p2x0);
  }

  /* ---------- 绘制 ---------- */
  function draw() {
    computeLayout();
    const { width, height, p1x0, p1x1, p2x0, p2x1, bottom } = layout;
    ctx.clearRect(0, 0, width, height);

    const active = viewEntries();
    const profile = M.buildProfile(active, state.datum);
    const selected = profile.layers.find((layer) => layer.key === state.layer) || profile.layers[2];

    drawSelectedBand(selected);

    // 每段的柱子共用一把横轴尺：先取三段所有 bin 的全局最大（当前筛选与口径下）。
    barHits = [];
    const segmentBins = SEGMENTS.map((segment) =>
      M.binRange(active, state.datum, segment.from, segment.to, segment.step)
    );
    let globalMax = 1;
    for (const bins of segmentBins) {
      for (const bin of bins) if (bin.total > globalMax) globalMax = bin.total;
    }

    drawValueGrid(globalMax);
    for (let index = 0; index < segmentBins.length; index += 1) {
      drawBars(segmentBins[index], globalMax, index);
    }

    drawPhase(active);
    drawAxes(globalMax);
    drawAnnotations();
    drawActorMarkers();
    drawNoradMarker();

    updateSidebar(profile);
    updateInspector(profile, selected);
    updateScaleNote(globalMax);
  }

  /** 十进位刻度：1 / 10 / 100 / …（不超过 globalMax）；幂律下彼此不等距。 */
  function decadeTicks(globalMax) {
    const ticks = [];
    for (let value = 1; value <= globalMax; value *= 10) ticks.push(value);
    return ticks;
  }

  /** 幂律标尺：count = 0 时宽度为 0；刻度与柱长共用同一个变换。 */
  function powerWidth(count, globalMax, maxWidth) {
    return Math.pow(count / globalMax, POWER_P) * maxWidth;
  }

  function drawValueGrid(globalMax) {
    const { p1x0, p1x1, bottom } = layout;
    const maxWidth = p1x1 - p1x0;
    const top = segmentTopY(SEGMENTS.length - 1);
    ctx.strokeStyle = COLORS.grid;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    for (const value of decadeTicks(globalMax)) {
      const x = p1x0 + powerWidth(value, globalMax, maxWidth);
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawSelectedBand(layer) {
    const paint = (color) => {
      ctx.fillStyle = color;
      for (const piece of bandPieces(layer.from, layer.to)) {
        ctx.fillRect(
          layout.p1x0,
          piece.yTop,
          layout.p2x1 - layout.p1x0,
          piece.yBottom - piece.yTop
        );
      }
    };
    paint("rgba(143,232,224,0.055)");
    if (layer.key === "gap") paint("rgba(255,92,92,0.10)");
  }

  function drawBars(bins, scaleMax, segmentIndex) {
    const { p1x0, p1x1 } = layout;
    const maxWidth = p1x1 - p1x0;
    for (const bin of bins) {
      const y0 = yOfIn(segmentIndex, bin.to);
      const y1 = yOfIn(segmentIndex, bin.from);
      const rowH = y1 - y0;
      const h = Math.max(1, rowH - 1);
      let hitW = MIN_HIT_PX;

      if (bin.total === 0) {
        // 零 bin 不画柱，只在行左侧留 1 px 短刻度，避免被误读成“很小但非零”
        const tickH = Math.max(1, Math.round(Math.min(2, rowH / 2)));
        const tickY = Math.round(y0 + (rowH - tickH) / 2);
        ctx.fillStyle = COLORS.line;
        ctx.globalAlpha = 1;
        ctx.fillRect(p1x0, tickY, 1, tickH);
      } else {
        // 幂律下分段不可加（(a+b)^P ≠ a^P+b^P），只画总量柱。
        // 用中性 cyan 60%：总量柱不携带类别分解，避免用主导色暗示构成。
        const w = Math.max(MIN_BAR_PX, powerWidth(bin.total, scaleMax, maxWidth));
        ctx.fillStyle = COLORS.cyan;
        ctx.globalAlpha = 0.6;
        ctx.fillRect(p1x0, y0 + 0.5, w, h);
        hitW = Math.min(maxWidth, Math.max(w, MIN_HIT_PX));
      }
      ctx.globalAlpha = 1;
      barHits.push({ x0: p1x0, x1: p1x0 + hitW, y0: y0, y1: y1, bin, total: bin.total });
    }
  }

  function drawPhase(active) {
    const rowBands = M.LAYERS.map((layer) => [layer.from, layer.to]);
    phaseGrid = M.buildPhaseGrid(active, state.datum, rowBands, INC_BANDS);
    const grid = phaseGrid;
    let max = 1;
    for (const value of grid.cells.values()) max = Math.max(max, value);

    for (let rowIndex = 0; rowIndex < rowBands.length; rowIndex += 1) {
      const [from, to] = rowBands[rowIndex];
      // 行带跨段时按段切开画，断轴缝留给底色
      for (const piece of bandPieces(from, to)) {
        const y0 = piece.yTop;
        const y1 = piece.yBottom;
        for (let colIndex = 0; colIndex < INC_BANDS.length; colIndex += 1) {
          const value = grid.cells.get(`${rowIndex}|${colIndex}`) || 0;
          const x0 = xOfInclination(INC_BANDS[colIndex][0]);
          const x1 = xOfInclination(INC_BANDS[colIndex][1]);
          if (!value) {
            ctx.fillStyle = "#0a121e";
            ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
            continue;
          }
          const ratio = Math.log(value + 1) / Math.log(max + 1);
          ctx.fillStyle = mixColor("#12203a", "#8fe8e0", Math.min(1, ratio * 1.06));
          ctx.fillRect(x0, y0, Math.ceil(x1 - x0), y1 - y0);
        }
      }
    }
  }

  function mixColor(from, to, t) {
    const a = hexToRgb(from);
    const b = hexToRgb(to);
    const channel = (index) => Math.round(a[index] + (b[index] - a[index]) * t);
    return `rgb(${channel(0)},${channel(1)},${channel(2)})`;
  }

  function hexToRgb(hex) {
    const value = hex.replace("#", "");
    return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
  }

  function drawAxes(globalMax) {
    const { padLeft, p1x0, p1x1, p2x1, bottom } = layout;
    ctx.font = font(9);
    ctx.textBaseline = "middle";

    // 层边界刻度：段边界刻度画在上一段的顶端（yOfIn(i, seg.to)），其余按归属段取
    const ticks = [0, 100, 400, 600, 900, 2000, 21000, 40000];
    for (const tick of ticks) {
      let owner = SEGMENTS.findIndex((segment) => tick <= segment.to);
      if (owner < 0) owner = SEGMENTS.length - 1;
      const y = yOfIn(owner, tick);
      ctx.strokeStyle = COLORS.grid;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(padLeft - 5, y);
      ctx.lineTo(p2x1, y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = COLORS.axisText;
      ctx.textAlign = "right";
      ctx.fillText(tick >= 1000 ? `${count.format(tick)}` : `${tick}`, padLeft - 8, y);
    }

    // 断轴标记：缝在上一段顶端与下一段底端之间，y 向上减小，所以从顶端再减半个缝高
    for (let index = 0; index < SEGMENTS.length - 1; index += 1) {
      const y = segmentTopY(index) - BREAK_PX / 2;
      ctx.strokeStyle = COLORS.break;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft - 2, y);
      ctx.lineTo(p2x1, y);
      ctx.stroke();
      // 标签放在刻度数字上方（左侧留白里），不压住柱子和刻度数字
      ctx.fillStyle = COLORS.break;
      ctx.textAlign = "right";
      ctx.fillText("断轴", padLeft - 8, y - 12);
    }

    // 倾角刻度：窄屏减少刻度数，避免文字互相压住；180° 右对齐，免得被画布右边缘切掉
    const phaseWidth = layout.p2x1 - layout.p2x0;
    const degreeTicks = phaseWidth < 260 ? [0, 60, 120, 180] : [0, 30, 60, 90, 120, 150, 180];
    ctx.fillStyle = COLORS.axisText;
    for (const degrees of degreeTicks) {
      const x = xOfInclination(degrees);
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(x, bottom + 2);
      ctx.lineTo(x, bottom + 5);
      ctx.stroke();
      ctx.textAlign = degrees === 180 ? "right" : "center";
      ctx.fillText(`${degrees}°`, degrees === 180 ? layout.p2x1 + 7 : x, bottom + 13);
    }

    // 横轴说明：独占第二行，避免和 10,000 这条十进位刻度挤在一起
    if (phaseWidth >= 260) {
      ctx.fillStyle = "#5d7489";
      ctx.textAlign = "right";
      ctx.fillText("倾角 →", layout.p2x0 - 9, bottom + 24);
    }

    // 剖面顶部只标一次全图统一的横轴范围；靠右放，避免压住顶部 36,000–40,000 的短柱
    const topLabel = `横轴：(数量/${count.format(globalMax)})^(1/3) · 全图统一`;
    ctx.textAlign = "right";
    fillLabel(topLabel, p1x1 - 4, segmentTopY(SEGMENTS.length - 1) + 10, COLORS.axisText);

    // 幂律刻度：1 / 10 / 100 / 1,000 / 10,000，每个十进位一条；间距天然不等。
    // 最右一条右对齐，免得和相图 0° 刻度挤在一起。
    const maxWidth = p1x1 - p1x0;
    const valueTicks = decadeTicks(globalMax);
    for (const value of valueTicks) {
      const isLast = value === valueTicks[valueTicks.length - 1];
      const x = p1x0 + powerWidth(value, globalMax, maxWidth);
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(x, bottom + 2);
      ctx.lineTo(x, bottom + 5);
      ctx.stroke();
      ctx.fillStyle = COLORS.axisText;
      ctx.textAlign = isLast ? "right" : "center";
      ctx.fillText(count.format(value), isLast ? x - 1 : x, bottom + 13);
    }
  }

  function drawAnnotations() {
    const { p1x0, p1x1, p2x0, p2x1 } = layout;

    // 450–500 主峰
    const peakY0 = yOf(500);
    const peakY1 = yOf(450);
    ctx.strokeStyle = "#ffc188";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(p1x0, (peakY0 + peakY1) / 2);
    ctx.lineTo(p1x1, (peakY0 + peakY1) / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 100 km 以下的空带
    const gapTop = yOf(100);
    const gapBottom = yOf(0);
    ctx.fillStyle = "rgba(255,92,92,0.14)";
    ctx.fillRect(p1x0, gapTop, p1x1 - p1x0, Math.max(2, gapBottom - gapTop));
    ctx.font = font(gapBottom - gapTop < 12 ? 8 : 10);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    fillLabel("0 个编目物体", p1x0 + 6, (gapTop + gapBottom) / 2, "#ff8a8a");

    // 相图里的三个岛
    const islands = [
      { label: "53° 星链", height: 480, degrees: 53, anchor: 60 },
      { label: "98° 太阳同步", height: 760, degrees: 98, anchor: 106 },
      { label: "0° GEO", height: 35786, degrees: 2, anchor: 20 },
    ];
    ctx.textAlign = "left";
    for (const island of islands) {
      const x = xOfInclination(island.degrees);
      const y = yOf(island.height);
      const tx = xOfInclination(island.anchor);
      ctx.strokeStyle = "#ffc18899";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(tx, y);
      ctx.stroke();
      fillLabel(island.label, tx + 3, y - 7, "#ffc188");
    }
  }

  /** 带深色描边的文字，保证压在色块上也读得清。 */
  function fillLabel(text, x, y, color) {
    ctx.strokeStyle = "rgba(7,12,21,0.82)";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.lineWidth = 1;
    ctx.lineJoin = "miter";
  }

  /**
   * 高度轴上的两个常驻主角标记：天宫（382–393 km）与北斗 MEO（约 21,528 km）。
   * 画在柱形区右端（不碰左侧"断轴"文字、也不碰 0–100 km 的空带标注）：
   * 实心圆点 + 同色光环 + 常驻文字，和 3.4 的 .actor-chip 是同一套视觉语言。
   * 只有柱形区的右端是空的（幂律柱从左往右长，35 km 附近柱长不到一半）。
   */
  function drawActorMarkers() {
    const marks = [
      {
        key: "station",
        label: `天宫 ${ACTORS.station.peri}–${ACTORS.station.apo} km`,
        height: (ACTORS.station.peri + ACTORS.station.apo) / 2,
        color: "#f4f8ff",
        halo: "#8fe8e0",
        offset: 11,
      },
      {
        key: "beidou",
        label: `北斗 MEO 约 ${count.format(ACTORS.beidouMeoKm)} km`,
        height: ACTORS.beidouMeoKm,
        color: "#ffd24a",
        halo: "#ffd24a",
        offset: -11,
      },
    ];
    const x = layout.p1x1 - 6;
    for (const mark of marks) {
      const y = yOf(mark.height);
      // 光环：外圈半透明，和"实心 + 光环 + 常驻标签"的主角规范一致
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = mark.halo;
      ctx.globalAlpha = 0.2;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = mark.color;
      ctx.fill();
      ctx.strokeStyle = mark.halo;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.lineWidth = 1;
      // 文字放在点左侧，右对齐；再上下错开 11 px 并引一条 6 px 细线，
      // 避免字压在 400 / 21,000 这两条网格线上（"断轴"文字在左栏，不冲突）。
      const labelY = y + mark.offset;
      ctx.strokeStyle = mark.halo;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(x, y + Math.sign(mark.offset) * 4);
      ctx.lineTo(x, labelY - Math.sign(mark.offset) * 4);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.font = font(9.5);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      fillLabel(mark.label, x - 8, labelY, mark.color);
    }
  }

  function drawNoradMarker() {
    if (!state.norad) return;
    const entry = entries.find((item) => item.row[0] === state.norad);
    if (!entry) return;
    const height = M.heightOf(entry.row, state.datum);
    if (height == null) return;
    const y = yOf(height);
    ctx.strokeStyle = COLORS.cyan;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(layout.p1x0 - 4, y);
    ctx.lineTo(layout.p2x1, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = COLORS.cyan;
    ctx.font = font(10);
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    fillLabel(`${entry.row[1]} · ${count.format(Math.round(height))} km`, layout.p1x0 + 4, y - 3, COLORS.cyan);
  }

  /* ---------- 侧栏与详情 ---------- */
  function updateSidebar(profile) {
    const list = byId("layer-list");
    const html = profile.layers
      .map(
        (layer) => `
        <button type="button" class="layer-item${layer.total ? "" : " is-empty"}"
          data-layer="${layer.key}" aria-pressed="${layer.key === state.layer}">
          <span class="layer-name">${layer.label}<span class="layer-claim">${layer.claim}</span></span>
          <span class="layer-count">${layer.total ? count.format(layer.total) : "0"}</span>
        </button>`
      )
      .join("");
    // 只在内容真的变了时重建，重建后把焦点还给原来那个层按钮
    if (list.dataset.rendered !== html) {
      const focusedLayer = document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.layer
        : null;
      list.innerHTML = html;
      list.dataset.rendered = html;
      if (focusedLayer) {
        const restored = list.querySelector(`button[data-layer="${focusedLayer}"]`);
        if (restored) restored.focus();
      }
    }
    byId("layer-total").textContent = `${count.format(profile.inFrame)} 个`;
    byId("overview-total").textContent = count.format(fullProfile.total);
    byId("overview-layers").textContent = "6";
    byId("overview-gap").textContent = "0";
    byId("kind-pay").textContent = count.format(entries.filter((e) => e.kind === "PAY").length);
    byId("kind-deb").textContent = count.format(entries.filter((e) => e.kind === "DEB").length);
    byId("kind-rb").textContent = count.format(entries.filter((e) => e.kind === "RB").length);
    byId("datum-note").textContent = M.DATUMS[state.datum].note;
    byId("datum-diff").innerHTML =
      `两种口径下 <b>${count.format(disagreement.moved)}</b> 个物体会换层；` +
      `<b>${count.format(disagreement.wide)}</b> 个物体的近地点与远地点相差超过 1,000 km，它们不是点，是一段区间。`;
    byId("datum-banner").innerHTML =
      state.datum === "perigee"
        ? `近地点口径 · 六层之和 = <b>${count.format(profile.inFrame)}</b>`
        : `半长轴口径 · <b>${count.format(profile.outOfFrame)}</b> 个在 40,000 km 以外，不计入层`;
    for (const button of byId("datum-switch").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.datum === state.datum));
    }
  }

  function updateInspector(profile, layer) {
    byId("detail-name").textContent = layer.label;
    byId("detail-range").textContent = layer.key === "gap" ? "0–100 km" : `${count.format(layer.from)}–${count.format(layer.to)} km`;
    byId("detail-claim").textContent = layer.claimLong || layer.claim;
    const bucket = profile.layers.find((item) => item.key === layer.key);
    byId("detail-total").textContent = count.format(bucket.total);
    updateObjectCard(profile, layer);

    const composition = M.layerComposition(viewEntries(), state.datum, layer.key);
    const box = byId("composition");
    const emptyNote = byId("composition-empty");
    if (!composition.length) {
      box.innerHTML = "";
      emptyNote.hidden = false;
      emptyNote.textContent = layer.key === "gap"
        ? "这一层没有任何在轨编目物体。不是物理真空，而是这里的物体再入周期短于编目更新周期。"
        : "当前筛选下这一层没有物体。";
      return;
    }
    emptyNote.hidden = true;
    const total = composition.reduce((sum, item) => sum + item.count, 0);
    box.innerHTML = composition
      .slice(0, 6)
      .map((item) => {
        const ratio = (item.count / Math.max(1, total)) * 100;
        const kindClass = item.label === "火箭体" ? "is-rocket" : item.label.includes("载荷") || item.label === "国际空间站" ? "" : "is-debris";
        return `<div class="composition-row ${kindClass}">
          <span>${item.label}</span><span class="mono">${count.format(item.count)} · ${ratio.toFixed(1)}%</span>
          <span class="composition-bar"><i style="width:${ratio.toFixed(1)}%"></i></span>
        </div>`;
      })
      .join("");
  }

  /**
   * 右栏"物体"卡：不再是死胡同。
   * 选中某一层（点柱子、点层、点相图格子）后，这里给出这层的构成；
   * 深链 ?norad= 进来时先显示物体本身，用户再选层就切回层构成。
   */
  function updateObjectCard(profile, layer) {
    const objectLink = byId("object-link");
    const body = byId("object-body");

    if (state.focusNorad) {
      const entry = entries.find((item) => item.row[0] === state.focusNorad);
      if (entry) {
        const height = M.heightOf(entry.row, state.datum);
        const kind = M.KIND_LABELS[entry.kind];
        body.innerHTML = `
          <span class="object-type" style="font-size:10px;color:var(--cyan)">${kind}${entry.isStation ? " · 参照" : ""}</span>
          <h3>${entry.row[1]}</h3>
          <p class="object-id mono">NORAD ${entry.row[0]} · ${entry.row[2]}</p>
          <dl class="object-facts">
            <div><dt>近地点 / 远地点</dt><dd>${count.format(entry.row[M.PERI])} / ${count.format(entry.row[M.APO])} km</dd></div>
            <div><dt>当前口径高度</dt><dd>${count.format(Math.round(height))} km</dd></div>
            <div><dt>倾角</dt><dd>${entry.row[M.INCLINATION].toFixed(2)}°</dd></div>
            <div><dt>偏心率</dt><dd>${entry.row[M.ECCENTRICITY].toFixed(4)}</dd></div>
          </dl>`;
        objectLink.href = `02-三维图谱.html?norad=${entry.row[0]}&region=all`;
        return;
      }
    }

    const bucket = profile.layers.find((item) => item.key === layer.key) ||
      { total: 0, PAY: 0, DEB: 0, RB: 0, starlink: 0 };
    // 国际空间站在剖面里单列（3.1 表的 L2 构成是 载荷 12,128 / ISS 1）；
    // 关闭"载荷"筛选时它也一起隐藏，不能再计入。
    const stationCount = state.kinds.PAY
      ? entries.reduce((sum, entry) => {
        if (!entry.isStation) return sum;
        const height = M.heightOf(entry.row, state.datum);
        return height != null && height >= layer.from && height < layer.to ? sum + 1 : sum;
      }, 0)
      : 0;
    const payload = Math.max(0, bucket.PAY - stationCount);

    const parts = [];
    if (payload) parts.push(`载荷 ${count.format(payload)}`);
    if (bucket.DEB) parts.push(`碎片 ${count.format(bucket.DEB)}`);
    if (bucket.RB) parts.push(`火箭体 ${count.format(bucket.RB)}`);
    if (stationCount) parts.push(`国际空间站 ${count.format(stationCount)}`);
    const composition = parts.length ? parts.join(" · ") : "没有在轨编目物体";
    const starlink = bucket.starlink
      ? `，其中 Starlink ${count.format(bucket.starlink)}`
      : "";
    const actorNote = layer.key === "L1"
      ? `<p><span class="actor-chip is-station">天宫</span>在 ${ACTORS.station.peri}–${ACTORS.station.apo} km，就贴在这一层的上沿。</p>`
      : layer.key === "L6"
        ? `<p><span class="actor-chip is-beidou">北斗</span>${ACTORS.beidouActive} 颗 active 全部在这一层（MEO 约 ${count.format(ACTORS.beidouMeoKm)} km）。</p>`
        : "";

    body.innerHTML = `
      <span class="object-type" style="font-size:10px;color:var(--cyan)">${layer.label} · 层构成</span>
      <p>这一层 <b>${count.format(bucket.total)}</b> 个：${composition}${starlink}。</p>
      ${actorNote}
      <p>点柱子、层或相图格子，都会换成那一层的构成。</p>`;
    objectLink.href = `02-三维图谱.html?region=all&layer=${layer.key}`;
  }

  function updateScaleNote(globalMax) {
    byId("scale-note").innerHTML =
      `横轴 = (数量/${count.format(globalMax)})^(1/3)，刻度不等距；` +
      `变换只作用于标尺，柱长与刻度严格对应；零 bin 只留 1 px 刻度`;
    byId("coverage-note").textContent =
      `28,055 个物体 = 8 个碎裂事件 4,288 + 扩展编目 23,766 + 国际空间站 1` +
      ` · 有可用 GP 根数的子集，SATCAT 全目录 71,523 条 · 100 km 以下无在轨编目`;
  }

  /* ---------- 交互 ---------- */
  /** 把倾角夹进 0–178° 的格子里；180° 落在最后一格，不会越界。 */
  function incIndex(degrees) {
    return Math.max(0, Math.min(INC_BANDS.length - 1, Math.floor(degrees / 2)));
  }

  function hitTest(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x >= layout.p1x0 && x <= layout.p1x1) {
      for (const hit of barHits) {
        // x 也要检查：命中区不再铺满整个剖面宽度，只跟柱宽（含 7 px 下限）走
        if (x >= hit.x0 && x <= hit.x1 && y >= hit.y0 && y < hit.y1) return { type: "bar", hit };
      }
      return { type: "bar", hit: null };
    }
    if (x >= layout.p2x0 && x <= layout.p2x1) {
      const rowBands = M.LAYERS.map((layer) => [layer.from, layer.to]);
      for (let index = 0; index < rowBands.length; index += 1) {
        // 与绘制一致：行带按段裁剪，断轴缝里没有行
        for (const piece of bandPieces(rowBands[index][0], rowBands[index][1])) {
          if (y >= piece.yTop && y < piece.yBottom) {
            const degrees = ((x - layout.p2x0) / (layout.p2x1 - layout.p2x0)) * 180;
            return { type: "phase", row: index, degrees: Math.min(178, Math.floor(degrees / 2) * 2) };
          }
        }
      }
    }
    return null;
  }

  function onMove(event) {
    const targetHit = hitTest(event);
    if (!targetHit) { tip.hidden = true; return; }
    if (targetHit.type === "bar" && targetHit.hit) {
      const { bin } = targetHit.hit;
      // 幂律模式不堆叠，构成必须留在提示里：总量 / 载荷 / 碎片 / 火箭体四个数
      tip.innerHTML = `<b>${count.format(Math.round(bin.from))}–${count.format(Math.round(bin.to))} km</b>
        总量 ${count.format(bin.total)} 个<br><span>载荷 ${count.format(bin.PAY)} · 碎片 ${count.format(bin.DEB)} · 火箭体 ${count.format(bin.RB)}</span>`;
      tip.hidden = false;
      positionTip(event);
      return;
    }
    if (targetHit.type === "phase") {
      const layer = M.LAYERS[targetHit.row];
      const value = (phaseGrid && phaseGrid.cells.get(`${targetHit.row}|${incIndex(targetHit.degrees)}`)) || 0;
      tip.innerHTML = `<b>${layer.label} · ${targetHit.degrees}–${targetHit.degrees + 2}°</b>
        ${count.format(value)} 个`;
      tip.hidden = false;
      positionTip(event);
      return;
    }
    tip.hidden = true;
  }

  function positionTip(event) {
    // tip 的定位基准是 .profile-stage，不是 canvas，要换算掉面板标题那一段高度
    const host = tip.offsetParent ? tip.offsetParent.getBoundingClientRect() : canvas.getBoundingClientRect();
    const left = Math.min(host.width - 210, Math.max(6, event.clientX - host.left + 14));
    const top = Math.min(host.height - 60, Math.max(4, event.clientY - host.top + 10));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function onClick(event) {
    const targetHit = hitTest(event);
    if (!targetHit) return;
    if (targetHit.type === "bar" && targetHit.hit) {
      const { bin } = targetHit.hit;
      const mid = (bin.from + bin.to) / 2;
      const key = M.layerOf(mid);
      if (key && key !== "out") selectLayer(key);
      return;
    }
    if (targetHit.type === "phase") selectLayer(M.LAYERS[targetHit.row].key);
  }

  function selectLayer(key) {
    state.layer = key;
    state.focusNorad = null;
    state.norad = null;
    try {
      const url = new URL(location.href);
      url.searchParams.set("layer", key);
      url.searchParams.delete("norad");
      if (state.datum !== "perigee") url.searchParams.set("datum", state.datum);
      history.replaceState(null, "", url);
    } catch (error) {
      // file:// 下某些浏览器会以 SecurityError 拒绝改写 URL；页面不依赖它，静默降级
    }
    draw();
  }

  /* ---------- 绑定 ---------- */
  byId("datum-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-datum]");
    if (!button) return;
    state.datum = button.dataset.datum;
    draw();
  });

  byId("layer-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-layer]");
    if (button) selectLayer(button.dataset.layer);
  });

  byId("kind-toggles").addEventListener("change", (event) => {
    const input = event.target.closest("input[data-kind]");
    if (!input) return;
    state.kinds[input.dataset.kind] = input.checked;
    draw();
  });

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", () => { tip.hidden = true; });
  canvas.addEventListener("click", onClick);

  window.addEventListener("resize", () => draw());

  // canvas 的 CSS 高度来自 flex，右栏内容（层构成）渲染完才会定下来。
  // 只靠首次 getBoundingClientRect 会把位图画小、再被 CSS 拉伸，所以跟住实际尺寸。
  if (typeof ResizeObserver === "function") {
    const sizeObserver = new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const dpr = window.devicePixelRatio || 1;
      if (
        canvas.width === Math.max(1, Math.round(rect.width * dpr)) &&
        canvas.height === Math.max(1, Math.round(rect.height * dpr))
      ) {
        return;
      }
      draw();
    });
    sizeObserver.observe(canvas);
  }

  // 物体深链：只负责把选中层定位到物体所在层；物体卡的渲染统一走 updateObjectCard。
  if (state.norad) {
    const entry = entries.find((item) => item.row[0] === state.norad);
    if (entry) {
      const height = M.heightOf(entry.row, state.datum);
      const layerKey = M.layerOf(height);
      if (layerKey && layerKey !== "out") state.layer = layerKey;
    }
  }

  draw();
})();
