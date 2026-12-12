/**
 * 04 竖向剖面：按高度展示在轨物体数量。
 * 依赖 window.ProfileModel（src/profile-model.js）。
 */
(() => {
  "use strict";

  const M = window.ProfileModel;
  if (!M) throw new Error("ProfileModel 未加载");

  const byId = (id) => document.getElementById(id);
  const count = new Intl.NumberFormat("zh-CN");
  const LAYER_COLORS = window.Profile3DModel.LAYER_COLORS;
  const COLORS = {
    grid: "#2a3d55",
    axisText: "#bacadd",
    axisTitle: "#e4edf8",
    peak: "#ffd396",
    empty: "#ff9eaa",
    line: "#456078",
  };
  const textFont = (size, weight = 400) =>
    `${weight} ${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;

  const canvas = byId("profile-canvas");
  const ctx = canvas.getContext("2d");
  const tip = byId("chart-tip");

  const entries = M.collect(window.ORBIT3D, window.ORBIT_LAYERS);
  const kindTotals = {};
  for (const kind of Object.keys(M.KIND_LABELS)) {
    kindTotals[kind] = entries.filter((entry) => entry.kind === kind).length;
  }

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
  const BREAK_PX = 13;
  // 横轴全图统一为幂律尺：width = (count / globalMax)^POWER_P × 宽。
  // 指数可调，默认 1/3（立方根）：既不像线性那样把 MEO/GEO 压成一条缝，
  // 也不像对数那样把 123 抬到主峰的 52%。变换同时作用于柱长和刻度位置。
  const POWER_P = 1 / 3;
  // 非零柱至少留 0.6 px 可见；零 bin 不画柱，只留 1 px 短刻度。
  // 命中区不能跟着缩到 0.6 px，否则细柱点不中，给一个 7 px 的下限。
  const MIN_BAR_PX = 0.6;
  const MIN_HIT_PX = 7;
  let layout = null;
  let barHits = [];

  function viewEntries() {
    return entries.filter((entry) => state.kinds[entry.kind]);
  }

  function computeLayout() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const compact = rect.width < 480;
    const padLeft = compact ? 57 : 76;
    const padRight = compact ? 9 : 18;
    const padTop = 36;
    const padBottom = 55;
    const plotH = rect.height - padTop - padBottom;
    const usable = plotH - BREAK_PX * 2;
    const heights = SEGMENTS.map((segment) => usable * segment.frac);
    layout = {
      width: rect.width,
      height: rect.height,
      compact,
      heights,
      p1x0: padLeft,
      p1x1: rect.width - padRight,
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
   * 高亮带跨段裁剪，断轴缝保持留白。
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

  /* ---------- 绘制 ---------- */
  function draw() {
    const active = viewEntries();
    const profile = M.buildProfile(active, state.datum);
    const selected = profile.layers.find((layer) => layer.key === state.layer);
    updateSidebar(profile);
    updateInspector(selected);
    if (!canvas.clientWidth) return;

    computeLayout();
    ctx.clearRect(0, 0, layout.width, layout.height);

    drawSelectedBand(selected);

    // 每段的柱子共用一把横轴尺：先取三段所有 bin 的全局最大（当前筛选与口径下）。
    barHits = [];
    const segmentBins = SEGMENTS.map((segment) =>
      M.binRange(active, state.datum, segment.from, segment.to, segment.step)
    );
    let globalMax = 0;
    for (const bins of segmentBins) {
      for (const bin of bins) if (bin.total > globalMax) globalMax = bin.total;
    }

    drawValueGrid(globalMax);
    for (let index = 0; index < segmentBins.length; index += 1) {
      drawBars(segmentBins[index], globalMax, index);
    }

    drawAxes(globalMax);
    drawPeak(globalMax);
    drawNoradMarker();
  }

  /** 十进位刻度：1 / 10 / 100 / …（不超过 globalMax）；幂律下彼此不等距。 */
  function decadeTicks(globalMax) {
    const ticks = [];
    for (let value = 1; value <= globalMax; value *= 10) ticks.push(value);
    return ticks;
  }

  /** 幂律标尺：count = 0 时宽度为 0；刻度与柱长共用同一个变换。 */
  function powerWidth(count, globalMax, maxWidth) {
    if (!globalMax) return 0;
    return Math.pow(count / globalMax, POWER_P) * maxWidth;
  }

  function drawValueGrid(globalMax) {
    const { p1x0, p1x1, bottom } = layout;
    const maxWidth = p1x1 - p1x0;
    const top = segmentTopY(SEGMENTS.length - 1);
    ctx.strokeStyle = COLORS.grid;
    ctx.globalAlpha = 0.8;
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
    const { p1x0, p1x1 } = layout;
    ctx.fillStyle = "rgba(255,92,112,0.10)";
    ctx.fillRect(p1x0, yOf(100), p1x1 - p1x0, yOf(0) - yOf(100));
    if (layer.key === "gap") return;
    ctx.fillStyle = "rgba(140,192,232,0.095)";
    for (const { yTop, yBottom } of bandPieces(layer.from, layer.to)) {
      ctx.fillRect(p1x0, yTop, p1x1 - p1x0, yBottom - yTop);
    }
  }

  function drawBars(bins, scaleMax, segmentIndex) {
    const { p1x0, p1x1 } = layout;
    const maxWidth = p1x1 - p1x0;
    for (const bin of bins) {
      if (!bin.total) continue;
      const y0 = yOfIn(segmentIndex, bin.to);
      const y1 = yOfIn(segmentIndex, bin.from);
      const width = Math.max(MIN_BAR_PX, powerWidth(bin.total, scaleMax, maxWidth));
      const layer = M.layerOf(bin.mid);
      ctx.fillStyle = bin.total === scaleMax ? COLORS.peak : LAYER_COLORS[layer];
      ctx.globalAlpha = bin.total === scaleMax || layer === state.layer ? 1 : 0.83;
      ctx.fillRect(p1x0, y0 + 0.5, width, Math.max(1, y1 - y0 - 1));
      ctx.globalAlpha = 1;
      barHits.push({ x0: p1x0, x1: p1x0 + Math.min(maxWidth, Math.max(width, MIN_HIT_PX)), y0, y1, bin });
    }
  }

  function drawAxes(globalMax) {
    const { p1x0, p1x1, bottom, compact, height } = layout;
    const tickSize = compact ? 11 : 13;
    ctx.font = textFont(tickSize, 550);
    ctx.textBaseline = "middle";
    ctx.strokeStyle = COLORS.grid;
    ctx.fillStyle = COLORS.axisText;
    ctx.textAlign = "right";

    for (const tick of [0, 100, 400, 600, 900, 2000, 21000, 40000]) {
      const index = SEGMENTS.findIndex((segment) => tick <= segment.to);
      const y = yOfIn(index, tick);
      ctx.beginPath();
      ctx.moveTo(p1x0 - 4, y);
      ctx.lineTo(p1x1, y);
      ctx.stroke();
      if (tick !== 100 || bottom - y >= tickSize + 4) {
        ctx.fillText(count.format(tick), p1x0 - 9, y);
      }
    }

    for (let index = 0; index < SEGMENTS.length - 1; index += 1) {
      const y = segmentTopY(index) - BREAK_PX / 2;
      ctx.strokeStyle = COLORS.line;
      ctx.beginPath();
      ctx.moveTo(p1x0 - 5, y + 3);
      ctx.lineTo(p1x0 + 1, y - 3);
      ctx.moveTo(p1x0, y + 3);
      ctx.lineTo(p1x0 + 6, y - 3);
      ctx.stroke();
    }

    const valueTicks = [0, ...decadeTicks(globalMax)];
    for (const [index, value] of valueTicks.entries()) {
      const x = p1x0 + powerWidth(value, globalMax, p1x1 - p1x0);
      ctx.strokeStyle = COLORS.line;
      ctx.beginPath();
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, bottom + 5);
      ctx.stroke();
      ctx.textAlign = index === valueTicks.length - 1 && value ? "right" : "center";
      ctx.fillText(count.format(value), x, bottom + 16);
    }

    ctx.fillStyle = COLORS.axisTitle;
    ctx.font = textFont(compact ? 12 : 14, 650);
    ctx.textAlign = "left";
    ctx.fillText("高度（km）", 2, 12);
    ctx.fillStyle = COLORS.axisText;
    ctx.textAlign = "right";
    ctx.fillText("高度轴分段", p1x1, 12);
    ctx.textAlign = "center";
    ctx.fillText("物体数量（个） · 立方根刻度", (p1x0 + p1x1) / 2, height - 12);
  }

  function drawPeak(globalMax) {
    const peak = barHits.find(({ bin }) => bin.total === globalMax);
    const { p1x0, p1x1, compact, height } = layout;
    ctx.font = textFont(compact ? 12 : 14, 700);
    ctx.textBaseline = "middle";
    if (!peak) {
      ctx.textAlign = "center";
      fillLabel("当前筛选无数据", (p1x0 + p1x1) / 2, height / 2, COLORS.axisText);
      return;
    }
    const { bin, y0, y1 } = peak;
    const text = `${count.format(bin.from)}–${count.format(bin.to)} km · ${count.format(bin.total)} 个`;
    const y = y0 > 58 ? y0 - 10 : y1 + 11;
    ctx.textAlign = "right";
    fillLabel(text, p1x1 - 4, y, COLORS.peak);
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

  function drawNoradMarker() {
    if (!state.norad) return;
    const entry = entries.find((item) => item.row[0] === state.norad);
    if (!entry) return;
    const height = M.heightOf(entry.row, state.datum);
    if (height == null) return;
    const y = yOf(height);
    ctx.strokeStyle = "#d9fff7";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(layout.p1x0 - 4, y);
    ctx.lineTo(layout.p1x1, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#d9fff7";
    ctx.font = textFont(12, 650);
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    fillLabel(`${entry.row[1]} · ${count.format(Math.round(height))} km`, layout.p1x0 + 4, y - 3, "#d9fff7");
  }

  /* ---------- 侧栏与详情 ---------- */
  function updateSidebar(profile) {
    const list = byId("layer-list");
    const html = profile.layers
      .map(
        (layer) => `
        <button type="button" class="layer-item${layer.total ? "" : " is-empty"}"
          data-layer="${layer.key}" aria-pressed="${layer.key === state.layer}"
          style="--layer-color:${LAYER_COLORS[layer.key] || COLORS.empty}">
          <span class="layer-dot" aria-hidden="true"></span>
          <span class="layer-name">${layer.key === "gap" ? "低于 100" : `${count.format(layer.from)}–${count.format(layer.to)}`}</span>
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
    const total = byId("overview-total");
    total.textContent = count.format(profile.inFrame);
    total.title = profile.outOfFrame ? `${count.format(profile.outOfFrame)} 个高于图示范围` : "";
    byId("kind-pay").textContent = count.format(kindTotals.PAY);
    byId("kind-deb").textContent = count.format(kindTotals.DEB);
    byId("kind-rb").textContent = count.format(kindTotals.RB);
    for (const button of byId("datum-switch").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.datum === state.datum));
    }
  }

  function updateInspector(layer) {
    byId("detail-name").textContent = layer.label;
    byId("detail-total").textContent = count.format(layer.total);
    byId("composition").innerHTML = layer.total
      ? Object.entries(M.KIND_LABELS).map(([kind, label]) =>
          `<div class="composition-row"><span>${label}</span><span class="mono">${count.format(layer[kind])}</span></div>`
        ).join("")
      : "";
    updateObjectCard(layer);
  }

  function updateObjectCard(layer) {
    const objectLink = byId("object-link");
    const body = byId("object-body");

    body.hidden = true;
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
        body.hidden = false;
        objectLink.href = `02-三维图谱.html?norad=${entry.row[0]}&region=all`;
        return;
      }
    }

    objectLink.href = `02-三维图谱.html?region=all&layer=${layer.key}`;
  }

  /* ---------- 交互 ---------- */
  function hitTest(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    return barHits.find((hit) => x >= hit.x0 && x <= hit.x1 && y >= hit.y0 && y < hit.y1);
  }

  function onMove(event) {
    const targetHit = hitTest(event);
    if (!targetHit) { tip.hidden = true; return; }
    const { bin } = targetHit;
    // 单柱表示总量，分类计数在提示中展示。
    tip.innerHTML = `<b>${count.format(Math.round(bin.from))}–${count.format(Math.round(bin.to))} km</b>
        总量 ${count.format(bin.total)} 个<br><span>载荷 ${count.format(bin.PAY)} · 碎片 ${count.format(bin.DEB)} · 火箭体 ${count.format(bin.RB)}</span>`;
    tip.hidden = false;
    positionTip(event);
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
    const { bin } = targetHit;
    const key = M.layerOf((bin.from + bin.to) / 2);
    if (key && key !== "out") selectLayer(key);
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
    const url = new URL(location.href);
    if (state.datum === "perigee") url.searchParams.delete("datum");
    else url.searchParams.set("datum", state.datum);
    try { history.replaceState(null, "", url); } catch (error) { /* file:// 降级 */ }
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

  // 画布在切回柱状图和窗口缩放时重算实际尺寸。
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
