/**
 * 04 竖向剖面 · 视图切换框架 + B 半剖球壳的 DOM 层（经典 IIFE，不参与 esbuild）。
 *
 * 职责边界：
 *   - 四个切换按钮（相图 / A / B / C），A 与 C 本轮禁用；
 *   - URL ?view=phase|a|b|c，保留 layer / datum / norad；
 *   - 面板显隐与 WebGL 生命周期：一个页面只建一个 renderer，切回相图只隐藏 + 停 RAF；
 *   - 标签列、LEO 嵌图、空带图注这些 2D 文字层；
 *   - 不重画左剖面：计数一律走 ProfileModel，与 profile.js 同一份数据同一口径。
 *
 * 依赖：window.ProfileModel、window.Profile3DModel、window.Profile3D（bundle）。
 */
(() => {
  "use strict";

  const M = window.ProfileModel;
  const S = window.Profile3DModel;
  const G = window.Profile3D;

  const byId = (id) => document.getElementById(id);
  const nf = new Intl.NumberFormat("zh-CN");
  const fmt = (value) => nf.format(value);

  const profileCanvas = byId("profile-canvas");
  const profileStage = profileCanvas ? profileCanvas.closest(".profile-stage") : null;
  const viewsEl = byId("p3d-views");
  const stageEl = byId("p3d-stage");
  const globeEl = byId("p3d-globe");
  const labelsEl = byId("p3d-labels");
  const insetEl = byId("p3d-inset");
  const warnEl = byId("p3d-warn");
  const calloutEl = byId("p3d-callout");
  const hudBEl = byId("p3d-b-hud");
  const hudAEl = byId("p3d-a-hud");
  const hudCEl = byId("p3d-c-hud");
  const tiersEl = byId("p3d-c-tiers");
  const cutEl = byId("p3d-cut");
  const cutRangeEl = byId("p3d-cut-range");
  const cutValueEl = byId("p3d-cut-value");
  const bCutEl = byId("p3d-b-cut");
  const bCutRangeEl = byId("p3d-b-cut-range");
  const bCutValueEl = byId("p3d-b-cut-value");
  const bRenderEl = byId("p3d-b-render");
  const bLegendEl = byId("p3d-b-legend");
  const bCutReadEl = byId("p3d-b-cut-read");
  const bNoteEl = byId("p3d-b-note");
  const insetCardEl = byId("p3d-inset-card");
  const chartTipEl = byId("chart-tip");
  const replayEl = byId("p3d-replay");
  const cCanvasEl = byId("p3d-c-canvas");
  const cCtx = cCanvasEl ? cCanvasEl.getContext("2d") : null;

  if (!M || !S || !profileCanvas || !profileStage || !stageEl || !viewsEl) return;

  const entries = M.collect(window.ORBIT3D, window.ORBIT_LAYERS);

  const state = {
    view: "phase",
    datum: "perigee",
    kinds: { PAY: true, DEB: true, RB: true },
    layer: "L2",
    // B 的选中层：null = 未选中（全部满亮）；点左栏/三维里的点后才进入选中态。
    selected: null,
    profile: null,
    shells: [],
    rings: null,
    plan: null,
    points: S.POINT_DEFAULT,
    cut: S.STACK.cutDeg,
    bCut: S.B_VIEW.cutDeg,
    leo: { count: 0, share: 0, basis: 0 },
    geo: null,
  };

  try {
    const params = new URLSearchParams(location.search);
    const pointsParam = params.get("points");
    if (pointsParam === "all") state.points = "all";
    else if (pointsParam === "14000") state.points = 14000;
    if (params.has("cut")) {
      const cutParam = Number(params.get("cut"));
      if (
        Number.isFinite(cutParam) &&
        cutParam >= S.STACK.cutMinDeg &&
        cutParam <= S.STACK.cutMaxDeg
      ) {
        state.cut = cutParam;
      }
    }
    if (params.has("bcut")) {
      const bCutParam = Number(params.get("bcut"));
      if (
        Number.isFinite(bCutParam) &&
        bCutParam >= S.B_VIEW.cutMinDeg &&
        bCutParam <= S.B_VIEW.cutMaxDeg
      ) {
        state.bCut = bCutParam;
      }
    }
  } catch (error) {
    // file:// 下读取失败就保持默认 7,000 / C 180° / B 180°
  }

  function readForcedNorad() {
    try {
      const norad = Number(new URLSearchParams(location.search).get("norad"));
      return Number.isFinite(norad) && norad > 0 ? norad : null;
    } catch (error) {
      return null;
    }
  }

  let controller = null;
  let insetLayout = null;
  let cloudCache = null;
  let cloudTiming = { ms: null, failures: 0, total: 0 };
  let cloud2dLayout = null;
  let cloud2dStats = null;
  let webglOk = typeof G === "object" && G && typeof G.create === "function" ? probeWebGL2() : false;

  const footNote = profileStage.querySelector(".p3d-foot");
  const secondTitle = profileStage.querySelectorAll(".panel-head h2")[1] || null;
  const phaseTitle = secondTitle ? secondTitle.textContent : "";
  const resetEl = byId("p3d-reset");
  // 重置按钮的提示语按视图切换。
  const B_RESET_TITLE = `回到默认视角（从切面平分线偏 35°、仰角 ${S.CUT.elevationDeg}°，外曲面在左）`;
  const A_RESET_TITLE = `回到默认视角（方位 ${S.RING_VIEW.azimuthDeg}°、仰角 ${S.RING_VIEW.elevationDeg}°）`;
  const C_RESET_TITLE = `回到默认视角（方位 ${S.STACK.azimuthDeg}°、仰角 ${S.STACK.elevationDeg}°）`;
  const A_FOOT =
    "<b>六环 = 六层；95 根柱 = 95 个高度 bin；柱高 = (bin 数量 / 全局 max)^(1/3)。</b>" +
    "半径用与 B 相同的三段断轴（0–2,000 占 55%、2,000–21,000 占 15%、21,000–40,000 占 30%），" +
    "角度只由 bin 的高度范围决定；环之间留暗缝，每环地面是 #101b2c 的环带。" +
    "没有点云、没有剖切；柱高跨环共用一个全局 max，可以直接比。";
  const B_FOOT =
    "<b>层间以边界线分隔；点的高度即真实高度；厚度不另编码，数字见标签。</b>" +
    "七条虚线环分别落在 100 / 400 / 600 / 900 / 2,000 / 21,000 / 40,000 km，" +
    "点和线共用同一套三段压缩半径（否则 LEO 四层只差几像素，读不出来）。" +
    "开口 0° = 完整球、180° = 半球、350° = 只剩 350°–360° 的一小片；" +
    "切口内的点与线不画。点数为抽样，颜色 = 层。" +
    "<b>赤道面上那条扁环是 GEO/MEO 的真实轨道面（倾角 ≈ 0°），不是边界线。</b>" +
    "它们被 14° 仰角压到 0.24 倍，只有几百个点，所以看上去像一条虚线。";
  const C_FOOT =
    "<b>板厚 = 断轴压缩后的层厚，不是数量；数量看左栏。</b>" +
    "竖直轴 = 高度，沿用左图三段压缩；地球穹顶在底部，六块板从下往上叠。" +
    "六块板同半径（画布宽度的 42%），层间留 3 px 空隙；" +
    "每块板上下各有一圈虚线边界。点的 y = 压缩高度，x/z = 水平位置按板半径归一后的投影" +
    "（方位保留真实值，径向按层内水平距离排序归一，避免近圆轨道缩成中心一团）；" +
    "剖切角 0° = 完整一圈、180° = 默认半圆（切面斜 35° 对着视线，左侧露出外壁）、" +
    "350° = 只剩一小片。地球半径不按比例，只做识别，故用纯色不贴图。";

  function shortBaseTime() {
    const iso = (window.ORBIT3D && window.ORBIT3D.baseTime) || "";
    try {
      return iso.replace("T", " ").replace(/:\d{2}Z$/, " UTC").replace(/Z$/, " UTC");
    } catch (error) {
      return iso;
    }
  }
  const BASE_TIME_LABEL = shortBaseTime();
  function cloudFoot() {
    const datum = state.datum === "mean" ? "半长轴" : "近地点";
    return (
      `位置 = SGP4 在 ${BASE_TIME_LABEL} 的位置；颜色 = ${datum}层；点数为抽样，非全量。` +
      "左栏与右栏的计数始终是全量，不随抽样变化。"
    );
  }

  /* ------------------------------------------------------------------ *
   * 状态读取：一切以页面上已经渲染出来的控件为准，不复制 profile.js 的内部状态
   * ------------------------------------------------------------------ */
  function readDatum() {
    const button = document.querySelector('#datum-switch button[aria-pressed="true"]');
    return button && M.DATUMS[button.dataset.datum] ? button.dataset.datum : state.datum;
  }

  function readKinds() {
    for (const input of document.querySelectorAll("#kind-toggles input[data-kind]")) {
      state.kinds[input.dataset.kind] = input.checked;
    }
  }

  function readLayer() {
    const button = document.querySelector("#layer-list button[aria-pressed='true']");
    if (button && button.dataset.layer) state.layer = button.dataset.layer;
  }

  function geoRing(active) {
    const bin = M.binRange(active, state.datum, S.GEO_BIN.from, S.GEO_BIN.to, S.GEO_BIN.step)[0];
    const l6 = state.shells.find((shell) => shell.key === "L6");
    const count = bin ? bin.total : 0;
    return {
      from: S.GEO_BIN.from,
      to: S.GEO_BIN.to,
      count,
      share: l6 && l6.count ? count / l6.count : 0,
      // 断轴之后 GEO 环也在同一套径向映射里
      radius: S.radiusOfAlt((S.GEO_BIN.from + S.GEO_BIN.to) / 2),
    };
  }

  function sync() {
    state.datum = readDatum();
    readKinds();
    readLayer();

    const active = entries.filter((entry) => state.kinds[entry.kind]);
    state.profile = M.buildProfile(active, state.datum);
    state.shells = S.shellsFor(state.profile);
    const binsByKey = {};
    for (const key of S.SHELL_KEYS) {
      const spec = S.RING_BINS[key];
      binsByKey[key] = M.binRange(active, state.datum, spec.from, spec.to, spec.step);
    }
    state.rings = S.buildRings(binsByKey);
    // 抽样：按当前口径/筛选把物体分到六层，再按最大余额法定名额。
    // 副本上带上 height：剖面视图要用它算 radiusOfAlt(自己的高度)，C 只读 row。
    const entriesByKey = {};
    for (const key of S.SHELL_KEYS) entriesByKey[key] = [];
    for (const entry of active) {
      const height = M.heightOf(entry.row, state.datum);
      const key = M.layerOf(height);
      if (key && entriesByKey[key]) entriesByKey[key].push({ ...entry, height });
    }
    const pointTotal = state.points === "all" ? null : state.points;
    state.plan = S.planSamples(entriesByKey, pointTotal, readForcedNorad());
    state.leo = S.leoGroup(state.profile);
    state.geo = geoRing(active);

    renderLabels();
    updateHud();

    if (controller) {
      controller.setShells(state.shells);
      controller.setSelected(state.selected);
      if (state.view === "a") controller.setRingPlan(state.rings);
      if (state.view === "b") controller.setBPlan(state.plan);
      if (state.view === "c") {
        controller.setStackPlan(state.plan);
        controller.setStackCut(state.cut);
      }
      // 有些嵌入环境会暂停 rAF；状态变化后同步出一帧，保证画面与数据一致。
      if (typeof controller.renderNow === "function") controller.renderNow();
    }
    updateLabelSelection();
  }

  /* ------------------------------------------------------------------ *
   * 标签列：六层范围 + 计数 + 40 px 小条，常驻可见
   * ------------------------------------------------------------------ */
  function renderLabels() {
    if (state.view === "a" && state.rings) {
      renderRingLabels();
      return;
    }
    const max = Math.max(1, ...state.shells.map((shell) => shell.count));
    const fragment = document.createDocumentFragment();

    const head = document.createElement("p");
    head.className = "p3d-labels-head";
    head.innerHTML = `壳层 <span class="mono">${M.DATUMS[state.datum].short}</span> · 计数`;
    fragment.appendChild(head);

    for (const shell of [...state.shells].reverse()) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "p3d-row";
      row.dataset.shell = shell.key;
      row.setAttribute("aria-pressed", String(shell.key === state.layer));
      if (!shell.count) row.classList.add("is-empty");

      const top = document.createElement("span");
      top.className = "p3d-row-top";
      const dot = document.createElement("i");
      dot.className = "p3d-dot";
      dot.style.opacity = String(Math.min(1, 0.22 + shell.alpha * 1.5));
      const range = document.createElement("span");
      range.className = "p3d-range";
      range.textContent = `${fmt(shell.from)}–${fmt(shell.to)}`;
      const count = document.createElement("span");
      count.className = "p3d-count mono";
      count.textContent = fmt(shell.count);
      top.append(dot, range, count);

      const bottom = document.createElement("span");
      bottom.className = "p3d-row-bottom";
      const bar = document.createElement("span");
      bar.className = "p3d-bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(shell.count ? 1.5 : 0, (shell.count / max) * 40).toFixed(2)}px`;
      bar.appendChild(fill);
      const thickness = document.createElement("span");
      thickness.className = "p3d-thick";
      thickness.textContent = `厚 ${fmt(shell.thicknessKm)} km`;
      bottom.append(bar, thickness);
      row.append(top, bottom);
      fragment.appendChild(row);

      if (shell.key === "L6" && state.geo && state.geo.count) {
        const geo = document.createElement("p");
        geo.className = "p3d-geo";
        geo.title = `占 L6 的 ${(state.geo.share * 100).toFixed(1)}%`;
        geo.innerHTML =
          `<span aria-hidden="true">↳</span> ${fmt(state.geo.from)}–${fmt(state.geo.to)} · ` +
          `<b class="mono">${fmt(state.geo.count)}</b>`;
        fragment.appendChild(geo);
      }
    }

    const gap = document.createElement("p");
    gap.className = "p3d-gap-row";
    gap.innerHTML = `<span class="p3d-gap-key">0–100</span><span class="mono">0</span>`;
    fragment.appendChild(gap);

    const leo = document.createElement("p");
    leo.className = "p3d-leo";
    leo.title = "L1–L4 四层合计占层内总数的比例";
    leo.innerHTML =
      `<span>LEO 合计</span><b class="mono">${fmt(state.leo.count)}</b>` +
      `<span class="p3d-leo-share">${(state.leo.share * 100).toFixed(1)}%</span>`;
    fragment.appendChild(leo);

    labelsEl.replaceChildren(fragment);
  }

  /** B 的选中态：有选中时只亮那一行，其余行压暗；未选中时全部正常。 */
  function updateLabelSelection() {
    if (!labelsEl) return;
    const inB = state.view === "b";
    labelsEl.classList.toggle("has-selection", inB && Boolean(state.selected));
    for (const row of labelsEl.querySelectorAll(".p3d-row")) {
      row.dataset.selected = String(inB && row.dataset.shell === state.selected);
    }
  }

  /* ------------------------------------------------------------------ *
   * A 的常驻标签列：每环 range · count，与 3D 里的环标签同一份数字
   * ------------------------------------------------------------------ */  function renderRingLabels() {
    const rings = state.rings.rings;
    const max = Math.max(1, ...rings.map((ring) => ring.total));
    const fragment = document.createDocumentFragment();

    const head = document.createElement("p");
    head.className = "p3d-labels-head";
    head.innerHTML = `环 <span class="mono">${M.DATUMS[state.datum].short}</span> · 计数`;
    fragment.appendChild(head);

    for (const ring of [...rings].reverse()) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "p3d-row";
      row.dataset.shell = ring.key;
      row.setAttribute("aria-pressed", String(ring.key === state.layer));

      const top = document.createElement("span");
      top.className = "p3d-row-top";
      const dot = document.createElement("i");
      dot.className = "p3d-dot";
      const range = document.createElement("span");
      range.className = "p3d-range";
      range.textContent = `${fmt(ring.from)}–${fmt(ring.to)}`;
      const count = document.createElement("span");
      count.className = "p3d-count mono";
      count.textContent = fmt(ring.total);
      top.append(dot, range, count);

      const bottom = document.createElement("span");
      bottom.className = "p3d-row-bottom";
      const bar = document.createElement("span");
      bar.className = "p3d-bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(ring.total ? 1.5 : 0, (ring.total / max) * 40).toFixed(2)}px`;
      bar.appendChild(fill);
      const radius = document.createElement("span");
      radius.className = "p3d-thick";
      radius.textContent = `r ${ring.rIn.toFixed(2)}–${ring.rOut.toFixed(2)} R⊕`;
      bottom.append(bar, radius);
      row.append(top, bottom);
      fragment.appendChild(row);
    }

    // 收尾三行刻意复用 B 的 .p3d-geo / .p3d-gap-row / .p3d-leo 三类版式：
    //   ① 最大 bin（对应 B 的 GEO 注解）② 0–100 空带（A 不画它，但要说清它不进入环）
    //   ③ 汇总（对应 B 的 LEO 合计）。
    // 这样两张卡片的孩子数与行高节奏一致，切 A↔B 时卡片高度不变，
    // 半透明卡片的 backdrop-filter 不会被重新栅格化——B 的画面因此逐像素不变。
    const top = state.rings.topBins[0];
    if (top) {
      const geo = document.createElement("p");
      geo.className = "p3d-geo";
      geo.title = `全 95 个 bin 里最大的一根，柱高按它归一`;
      geo.innerHTML =
        `<span aria-hidden="true">↳</span> 最大 ${fmt(top.from)}–${fmt(top.to)} · ` +
        `<b class="mono">${fmt(top.total)}</b>`;
      fragment.appendChild(geo);
    }

    const gap = document.createElement("p");
    gap.className = "p3d-gap-row";
    gap.innerHTML = `<span class="p3d-gap-key">0–100</span><span class="mono">0</span>`;
    fragment.appendChild(gap);

    const summary = document.createElement("p");
    summary.className = "p3d-leo";
    summary.title = "六环共用一把线性尺；柱高是绝对数量，跨环可以比";
    summary.innerHTML =
      `<span>${state.rings.binCount} 个 bin</span><b class="mono">${fmt(state.rings.maxBin)}</b>` +
      `<span class="p3d-leo-share">max</span>`;
    fragment.appendChild(summary);

    labelsEl.replaceChildren(fragment);
  }

  function updateHud() {
    const datum = byId("p3d-datum");
    if (datum) datum.textContent = M.DATUMS[state.datum].short;
    const total = byId("p3d-total");
    if (total) total.textContent = fmt(state.profile ? state.profile.inFrame : 0);

    const aRender = byId("p3d-a-render");
    if (aRender && state.rings) {
      const sum = state.rings.rings.reduce((acc, ring) => acc + ring.total, 0);
      const zeroCount = state.rings.rings.reduce((acc, ring) => acc + ring.bins.filter((bin) => bin.zero).length, 0);
      aRender.innerHTML =
        `<b class="mono">${state.rings.binCount}</b> 个 bin（${zeroCount} 个空 bin）· ` +
        `<b class="mono">${fmt(sum)}</b> 个物体 · max <b class="mono">${fmt(state.rings.maxBin)}</b>`;
      aRender.title = "95 个高度 bin 全部画成柱子；零 bin 保留为环带上的空位";
    }
    const aLegend = byId("p3d-a-legend");
    if (aLegend && state.rings) {
      aLegend.innerHTML = state.rings.rings
        .map(
          (ring) =>
            `<span class="p3d-c-key"><i style="background:${S.LAYER_COLORS[ring.key]}"></i>${ring.key}` +
            `<em>${fmt(ring.total)}</em></span>`
        )
        .join("");
    }

    const bRender = bRenderEl;
    if (bRender && state.plan && state.profile) {
      bRender.innerHTML =
        `<b class="mono">${fmt(state.plan.rendered)}</b> / <b class="mono">${fmt(state.profile.inFrame)}</b>`;
      bRender.title =
        "每层按该层物体数等比抽样，固定种子；点数与 C 共用同一份抽样，切档不洗牌";
    }
    if (bLegendEl && state.plan) {
      // 图例写法：抽样 N / 共 M。紧挨层名不能再出现裸的抽样数（3.1 表 #4）。
      bLegendEl.innerHTML = state.plan.keys
        .map(
          (key, index) =>
            `<span class="p3d-c-key"><i style="background:${S.LAYER_COLORS[key]}"></i>${key}` +
            `<em>抽样 ${fmt(state.plan.counts[index])} / 共 ${fmt(state.plan.layers[index].total)}</em></span>`
        )
        .join("");
    }
    if (bCutReadEl) bCutReadEl.textContent = `${state.bCut}°`;
    if (bNoteEl) {
      bNoteEl.textContent =
        state.bCut > 0
          ? "中心暗盘 = 地球切面（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗"
          : "完整地球（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗";
    }

    const cRender = byId("p3d-c-render");
    if (cRender && state.plan && state.profile) {
      cRender.innerHTML =
        `渲染 <b class="mono">${fmt(state.plan.rendered)}</b> / <b class="mono">${fmt(state.profile.inFrame)}</b>` +
        `（按层抽样：<span class="mono">${state.plan.counts.map((value) => fmt(value)).join(" / ")}</span>）`;
      cRender.title =
        "与 B 共用同一份传播结果与抽样；左栏与右栏仍是全量计数，不受抽样影响";
    }
    const cLegend = byId("p3d-c-legend");
    if (cLegend && state.plan) {
      cLegend.innerHTML = state.plan.keys
        .map(
          (key, index) =>
            `<span class="p3d-c-key"><i style="background:${S.LAYER_COLORS[key]}"></i>${key}` +
            `<em>抽样 ${fmt(state.plan.counts[index])} / 共 ${fmt(state.plan.layers[index].total)}</em></span>`
        )
        .join("");
    }
  }

  /* ------------------------------------------------------------------ *
   * 右下角嵌图：真实比例全图（地球 + 全 40,000 km，1:1）
   * 主图被断轴压缩过，所以"到底有多挤"要靠这张不压缩的图来说。
   * ------------------------------------------------------------------ */
  function drawInset() {
    if (!insetEl) return;
    const rect = insetEl.getBoundingClientRect();
    if (rect.width < 30 || rect.height < 30) {
      insetLayout = null;
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    insetEl.width = Math.max(1, Math.round(rect.width * dpr));
    insetEl.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = insetEl.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    // 真实比例：地球半径 R0，外缘 7.2715 R0（= 1 + 6.27）
    const outerRatio = S.radiusOf(40000);
    const earthRadius = Math.max(10, Math.min((rect.height - 20) / outerRatio, 34));
    const cx = earthRadius + 12;
    const cy = rect.height - 10;
    const outer = earthRadius * outerRatio;
    const bands = S.insetBands().map((band) => ({
      ...band,
      r0: band.rIn * earthRadius,
      r1: band.rOut * earthRadius,
    }));

    const sector = (r0, r1) => {
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.4, r1), -Math.PI / 2, 0);
      if (r0 > 0.4) ctx.arc(cx, cy, r0, 0, -Math.PI / 2, true);
      else ctx.lineTo(cx, cy);
      ctx.closePath();
    };

    const gradient = ctx.createRadialGradient(cx, cy, earthRadius * 0.2, cx, cy, earthRadius);
    gradient.addColorStop(0, "#173a5c");
    gradient.addColorStop(1, "#0a1c30");
    ctx.fillStyle = gradient;
    sector(0, earthRadius);
    ctx.fill();

    const maxCount = Math.max(1, ...state.shells.map((shell) => shell.count));
    const drawn = [];
    for (const band of bands) {
      const shell = state.shells.find((item) => item.key === band.key);
      const count = shell ? shell.count : 0;
      // 与主图同一套 alpha；地板 0.12 只影响 L5（0.158 已经在上面）
      const alpha = band.key === "gap" ? 0.5 : Math.max(0.12, S.alphaOf(count, maxCount));
      ctx.fillStyle =
        band.key === "gap"
          ? `rgba(255,92,92,${alpha.toFixed(3)})`
          : `rgba(143,232,224,${alpha.toFixed(3)})`;
      sector(band.r0, band.r1);
      ctx.fill();
      ctx.strokeStyle = band.key === "gap" ? "rgba(255,150,150,0.9)" : "rgba(228,255,251,0.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.4, band.r1), -Math.PI / 2, 0);
      ctx.stroke();
      for (const angle of [-Math.PI / 2, 0]) {
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * band.r0, cy + Math.sin(angle) * band.r0);
        ctx.lineTo(cx + Math.cos(angle) * band.r1, cy + Math.sin(angle) * band.r1);
        ctx.stroke();
      }
      drawn.push({ ...band, count, thickness: band.r1 - band.r0 });
    }

    // 地球外缘（真实比例的 1 R⊕）
    ctx.strokeStyle = "rgba(228,255,251,0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, earthRadius, -Math.PI / 2, 0);
    ctx.stroke();

    ctx.textBaseline = "middle";
    const INSIDE_ANGLE = (-45 * Math.PI) / 180;

    // 厚的带（L5 / L6）：计数写在带内，沿弧线
    for (const band of drawn) {
      if (band.key === "gap" || band.thickness < 14) continue;
      const shell = state.shells.find((item) => item.key === band.key);
      ctx.save();
      ctx.translate(cx + Math.cos(INSIDE_ANGLE) * ((band.r0 + band.r1) / 2), cy + Math.sin(INSIDE_ANGLE) * ((band.r0 + band.r1) / 2));
      ctx.rotate(INSIDE_ANGLE + Math.PI / 2);
      ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
      ctx.textAlign = "center";
      ctx.strokeStyle = "rgba(7,12,21,0.9)";
      ctx.lineWidth = 3;
      ctx.strokeText(`${fmt(shell.count)}`, 0, 0);
      ctx.fillStyle = "#f1fffd";
      ctx.fillText(`${fmt(shell.count)}`, 0, 0);
      ctx.restore();
    }

    // LEO 四层 + 空带：真实比例下全都只有 1–4 px，合成一个引线组，逐层写数不省略
    const leoTextX = cx + outer + 18;
    const leoAnchorY = cy - earthRadius * 1.06;
    ctx.strokeStyle = "rgba(180,220,225,0.55)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx + outer * 0.55, leoAnchorY - 2);
    ctx.lineTo(leoTextX - 6, leoAnchorY - 2);
    ctx.stroke();
    ctx.setLineDash([]);

    if (leoTextX + 40 < rect.width) {
      const rows = drawn.filter((band) => band.key !== "L5" && band.key !== "L6");
      const top = Math.max(8, Math.min(cy - outer * 0.62, rect.height - rows.length * 12 - 22));
      ctx.textAlign = "left";
      ctx.font = '9px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = "#97a8bd";
      ctx.fillText("0–2,000 km：真实比例下共 7 px", leoTextX, top);
      let y = top + 12;
      for (const band of rows) {
        const label = band.key === "gap" ? "空带" : band.key;
        const px = Math.max(0.4, band.thickness).toFixed(1);
        ctx.fillStyle = band.key === "gap" ? "rgba(255,140,140,0.95)" : "rgba(186,244,238,0.9)";
        ctx.fillText(label, leoTextX, y);
        ctx.fillStyle = "#6f8399";
        ctx.fillText(`${px} px`, leoTextX + 34, y);
        ctx.fillStyle = "#cfe4e2";
        ctx.fillText(fmt(band.count), leoTextX + 78, y);
        y += 12;
      }
      ctx.fillStyle = "#5d7489";
      ctx.fillText("其余 5,000 / 19,000 km 才是这两条宽带", leoTextX, y + 4);
    }

    insetLayout = {
      cx,
      cy,
      earthRadius,
      outer,
      outerRatio,
      dpr,
      width: rect.width,
      height: rect.height,
      bands: drawn.map((band) => ({ key: band.key, r0: band.r0, r1: band.r1, count: band.count })),
    };
  }

  /* ------------------------------------------------------------------ *
   * 布局：主图覆盖右半格；窄到放不下时改成图上另起一块
   * ------------------------------------------------------------------ */
  /** B/A 模式下 3D 独占 .profile-stage：尺寸完全交给 CSS，这里只负责让渲染器跟上。 */
  function layoutPane() {
    if (state.view !== "b" && state.view !== "a" && state.view !== "c") return;
    if (controller) controller.resize();
  }

  /* ------------------------------------------------------------------ *
   * 视图切换
   * ------------------------------------------------------------------ */
  function hasWebGL2() {
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2");
      if (!gl) return false;
      const lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
      return true;
    } catch (error) {
      return false;
    }
  }

  function probeWebGL2() {
    const ok = hasWebGL2();
    if (!ok) {
      for (const view of ["a", "b"]) {
        const button = viewsEl ? viewsEl.querySelector(`button[data-view="${view}"]`) : null;
        if (button) {
          button.disabled = true;
          button.title = "此浏览器没有 WebGL 2，三维视图不可用";
        }
      }
      if (warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = "此浏览器没有 WebGL 2：三维视图不可用，相图不受影响。";
      }
    }
    return ok;
  }

  function updateButtons() {
    const inA = state.view === "a";
    const inB = state.view === "b";
    const inC = state.view === "c";
    const in3d = inA || inB || inC;
    for (const button of viewsEl.querySelectorAll("button[data-view]")) {
      const active = button.dataset.view === state.view;
      button.setAttribute("aria-pressed", String(active));
      if ((button.dataset.view === "b" || button.dataset.view === "a" || button.dataset.view === "c") && !webglOk) {
        button.disabled = true;
      }
    }
    for (const button of tiersEl ? tiersEl.querySelectorAll("button[data-points]") : []) {
      button.setAttribute("aria-pressed", String(button.dataset.points === String(state.points)));
    }
    // 3D 模式下换掉相图标题与三段断轴脚注，避免"共用纵轴"的误读（FC-1）
    profileStage.classList.toggle("is-3d", in3d);
    profileStage.classList.toggle("is-a", inA);
    profileStage.classList.toggle("is-b", inB);
    profileStage.classList.toggle("is-c", inC);
    if (footNote) {
      footNote.hidden = !in3d;
      if (in3d) footNote.innerHTML = inC ? C_FOOT : inA ? A_FOOT : B_FOOT;
    }
    if (secondTitle) {
      secondTitle.textContent = inA
        ? "把 95 根柱子绕成六环"
        : inB
          ? "半球切开之后，点落在哪一层"
          : inC
            ? "地球在下面，层往上叠"
            : phaseTitle;
    }
    if (hudBEl) hudBEl.hidden = !inB;
    if (hudAEl) hudAEl.hidden = !inA;
    if (hudCEl) hudCEl.hidden = !inC;
    // B 现在只保留地球 + 边界线 + 点，真实比例嵌图不再参与叙事
    if (insetCardEl) insetCardEl.hidden = true;
    if (resetEl) resetEl.title = inA ? A_RESET_TITLE : inC ? C_RESET_TITLE : B_RESET_TITLE;
    if (replayEl) replayEl.hidden = !inA;
    // 点数档位在 B 与 C 都用：同一份抽样计划，切档不洗牌。
    if (tiersEl) tiersEl.hidden = !(inC || inB);
    if (cutEl) cutEl.hidden = !inC;
    if (cutRangeEl) cutRangeEl.value = String(state.cut);
    if (cutValueEl) cutValueEl.textContent = `${state.cut}°`;
    if (bCutEl) bCutEl.hidden = !inB;
    if (bCutRangeEl) bCutRangeEl.value = String(state.bCut);
    if (bCutValueEl) bCutValueEl.textContent = `${state.bCut}°`;
  }

  function writeUrl() {
    try {
      const url = new URL(location.href);
      if (state.view === "phase") url.searchParams.delete("view");
      else url.searchParams.set("view", state.view);
      if (
        (state.view === "c" || state.view === "b") &&
        state.points !== S.POINT_DEFAULT &&
        state.points !== 7000
      ) {
        url.searchParams.set("points", String(state.points));
      } else {
        url.searchParams.delete("points");
      }
      if (state.view === "c" && state.cut !== S.STACK.cutDeg) {
        url.searchParams.set("cut", String(state.cut));
      } else {
        url.searchParams.delete("cut");
      }
      if (state.view === "b" && state.bCut !== S.B_VIEW.cutDeg) {
        url.searchParams.set("bcut", String(state.bCut));
      } else {
        url.searchParams.delete("bcut");
      }
      history.replaceState(null, "", url);
    } catch (error) {
      // file:// 下个别浏览器拒绝改写 URL；页面不依赖它，静默降级
    }
  }

  function ensureController() {
    if (controller) return controller;
    if (!webglOk || !G || typeof G.create !== "function") return null;
    try {
      controller = G.create(globeEl, {
        shells: state.shells,
        cut: S.CUT,
        gap: { ...S.GAP, rIn: S.radiusOfAlt(S.GAP.from), rOut: S.radiusOfAlt(S.GAP.to) },
        geo: state.geo,
        selected: state.selected,
        bCutDeg: state.bCut,
        radiusOfAlt: S.radiusOfAlt,
        boundaryAlts: S.STACK.boundaryAlts,
        ringView: S.RING_VIEW,
        stackView: S.STACK,
        stack: {
          axisFraction: S.axisFraction,
          boundaries: S.STACK.boundaryAlts.map((alt) => ({
            alt,
            radius: S.radiusOfAlt(alt),
          })),
        },
        sectionView: S.SECTION,
        sectionCutDeg: state.cut,
        section: {
          radiusOfAlt: S.radiusOfAlt,
          boundaries: S.SECTION.boundaryAlts.map((alt) => ({
            alt,
            radius: S.radiusOfAlt(alt),
          })),
          gap: {
            from: S.GAP.from,
            to: S.GAP.to,
            rIn: S.radiusOfAlt(S.GAP.from),
            rOut: S.radiusOfAlt(S.GAP.to),
          },
        },
        entries,
        fields: window.ORBIT3D ? window.ORBIT3D.fields : null,
        baseTime: window.ORBIT3D ? Date.parse(window.ORBIT3D.baseTime) : Date.now(),
        layerColors: S.LAYER_COLORS,
        cloudView: S.C_VIEW,
        onSelect: (key) => selectLayer(key),
        onHover: (info) => updateRingTip(info),
        onRender: () => updateCallout(),
      });
    } catch (error) {
      if (typeof console !== "undefined" && console.error) console.error(error);
      controller = null;
      webglOk = false;
      if (warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = "三维场景启动失败：B 壳层不可用，相图不受影响。";
      }
      return null;
    }

    controller.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      if (warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = "WebGL 上下文丢失，正在恢复三维视图（相图不受影响）。";
      }
    });
    controller.canvas.addEventListener("webglcontextrestored", () => {
      if (warnEl) warnEl.hidden = true;
      controller.rebuild();
    });
    return controller;
  }

  /** B 已去掉接缝高亮与装饰，旧图注不再使用。 */
  function updateCallout() {
    if (calloutEl) calloutEl.hidden = true;
  }

  /** A 的悬停提示：高度范围 · 数量（空 bin 也如实说 0，不藏）。 */
  function updateRingTip(info) {
    if (!chartTipEl) return;
    if (!info || state.view !== "a") {
      chartTipEl.hidden = true;
      return;
    }
    const layer = M.LAYERS.find((item) => item.key === info.key);
    const zero = info.count === 0;
    chartTipEl.innerHTML =
      `<b>${fmt(info.from)}–${fmt(info.to)} km</b> ${fmt(info.count)} 个` +
      `<br><span>${layer ? layer.label : info.key}${zero ? " · 空 bin（当前筛选下没有物体）" : ""}</span>`;
    chartTipEl.hidden = false;
    const host = chartTipEl.offsetParent
      ? chartTipEl.offsetParent.getBoundingClientRect()
      : profileStage.getBoundingClientRect();
    const left = Math.min(host.width - 210, Math.max(6, info.clientX - host.left + 14));
    const top = Math.min(host.height - 60, Math.max(4, info.clientY - host.top + 10));
    chartTipEl.style.left = `${left}px`;
    chartTipEl.style.top = `${top}px`;
  }

  function setView(next) {
    if (next !== "phase" && next !== "a" && next !== "b" && next !== "c") return;
    if (next === state.view) {
      layoutPane();
      return;
    }
    if (next === "a" || next === "b" || next === "c") {
      if (!webglOk) {
        probeWebGL2();
        updateButtons();
        return;
      }
      stageEl.hidden = false;
      const ctrl = ensureController();
      if (!ctrl) {
        stageEl.hidden = true;
        updateButtons();
        return;
      }
      state.view = next;
      ctrl.setMode(next);
      updateButtons();
      layoutPane();
      ctrl.show();
      sync();
      // 从 A/C（688 px 画布）切回 B（498 px）时，重置按钮的半透明边缘会被
      // 复用上一帧的合成缓存，出现 1–2 个色阶的差（WebGL 本身逐像素相同）。
      // 让按钮强制重栅格一次，B 的截图就与改动前的基线完全一致。
      if (next === "b" && resetEl) {
        resetEl.style.display = "none";
        void resetEl.offsetWidth;
        resetEl.style.display = "";
      }
      writeUrl();
      return;
    }

    if (controller) controller.hide();
    stageEl.hidden = true;
    state.view = "phase";
    if (chartTipEl) chartTipEl.hidden = true;
    updateButtons();
    writeUrl();
  }

  /** 选层只有一个入口：点左栏那个层按钮，让 profile.js 自己改 URL 与色带。 */
  function selectLayer(key) {
    if (!key) return;
    state.selected = key;
    const button = document.querySelector(`#layer-list button[data-layer="${key}"]`);
    if (button) button.click();
    else {
      updateLabelSelection();
      if (controller) controller.setSelected(state.selected);
    }
  }

  /* ------------------------------------------------------------------ *
   * 事件
   * ------------------------------------------------------------------ */
  viewsEl.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button || button.disabled) return;
    setView(button.dataset.view);
  });

  if (tiersEl) {
    tiersEl.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-points]");
      if (!button || button.disabled) return;
      state.points =
        button.dataset.points === "all" ? "all" : Number(button.dataset.points);
      updateButtons();
      if (state.view === "c" || state.view === "b") sync();
      writeUrl();
    });
  }

  if (cutRangeEl) {
    cutRangeEl.addEventListener("input", () => {
      state.cut = Math.max(
        S.STACK.cutMinDeg,
        Math.min(S.STACK.cutMaxDeg, Number(cutRangeEl.value) || 0)
      );
      if (cutValueEl) cutValueEl.textContent = `${state.cut}°`;
      if (controller && state.view === "c") controller.setStackCut(state.cut);
      writeUrl();
    });
  }

  if (bCutRangeEl) {
    bCutRangeEl.addEventListener("input", () => {
      state.bCut = Math.max(
        S.B_VIEW.cutMinDeg,
        Math.min(S.B_VIEW.cutMaxDeg, Number(bCutRangeEl.value) || 0)
      );
      if (bCutValueEl) bCutValueEl.textContent = `${state.bCut}°`;
      if (bCutReadEl) bCutReadEl.textContent = `${state.bCut}°`;
    if (bNoteEl) {
      bNoteEl.textContent =
        state.bCut > 0
          ? "中心暗盘 = 地球切面（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗"
          : "完整地球（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗";
    }
      if (controller && state.view === "b") controller.setBCut(state.bCut);
      writeUrl();
    });
  }

  labelsEl.addEventListener("click", (event) => {
    const row = event.target.closest("button[data-shell]");
    if (row) selectLayer(row.dataset.shell);
  });

  /**
   * 点了 B 画布空白处 = 取消选中，六层全部恢复常态。
   * B 上可以拖动旋转视角，所以必须把「拖拽」和「点击」分开：
   * 位移 < 5 px 且按下到抬起 < 400 ms 才算点击，否则一次旋转就会把选择清掉。
   */
  function clearSelection() {
    if (!state.selected) return;
    state.selected = null;
    if (controller) controller.setSelected(null);
    updateLabelSelection();
  }

  if (globeEl) {
    let downAt = null;
    globeEl.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      downAt = { x: event.clientX, y: event.clientY, t: Date.now(), prev: state.selected };
    });
    globeEl.addEventListener("pointerup", (event) => {
      if (!downAt || event.button !== 0) return;
      const dx = event.clientX - downAt.x;
      const dy = event.clientY - downAt.y;
      const quick = Date.now() - downAt.t < 400;
      const still = Math.hypot(dx, dy) < 5;
      const prev = downAt.prev;
      downAt = null;
      if (!quick || !still) return;
      if (event.target.closest("button, .p3d-hud, .p3d-labels")) return;
      if (state.view !== "b") return;
      // 放到微任务之后再判断：如果这一下点中了某个层，控制器会先把 state.selected
      // 改成新层，这里就不能再清空（否则「点层选中」会被自己立刻取消）。
      setTimeout(() => {
        if (state.selected === prev && state.selected) clearSelection();
      }, 0);
    });
  }

  if (resetEl) {
    resetEl.addEventListener("click", () => {
      if (controller) controller.resetView();
    });
  }

  if (replayEl) {
    replayEl.addEventListener("click", () => {
      if (controller) controller.replayEntrance();
    });
  }

  // profile.js 先注册，同名元素上它的监听先跑；这里读到的一定是它画完后的新状态
  const datumSwitch = byId("datum-switch");
  if (datumSwitch) datumSwitch.addEventListener("click", () => sync());
  const kindToggles = byId("kind-toggles");
  if (kindToggles) kindToggles.addEventListener("change", () => sync());
  const layerList = byId("layer-list");
  if (layerList) {
    layerList.addEventListener("click", (event) => {
      const row = event.target.closest("button[data-layer]");
      if (row) state.selected = row.dataset.layer;
      sync();
    });
  }
  // 直接点左图柱子/格子也会换层：profile.js 的 canvas 监听先注册，这里拿到的是新状态
  profileCanvas.addEventListener("click", () => {
    state.selected = readLayer();
    sync();
  });

  window.addEventListener("resize", () => layoutPane());
  if (typeof ResizeObserver === "function") {
    let lastSize = "";
    const observer = new ResizeObserver(() => {
      const rect = profileCanvas.getBoundingClientRect();
      const size = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
      if (size === lastSize) return;
      lastSize = size;
      layoutPane();
    });
    observer.observe(profileCanvas);
  }

  /* ------------------------------------------------------------------ *
   * 初始化
   * ------------------------------------------------------------------ */
  updateButtons();
  sync();

  const params = new URLSearchParams(location.search);
  const wantedView = params.get("view");
  if ((wantedView === "a" || wantedView === "b" || wantedView === "c") && webglOk) {
    setView(wantedView);
  } else {
    state.view = "phase";
    updateButtons();
    if (params.has("view")) writeUrl();
  }

  // 测试与调试用出口（页面本身不依赖）
  window.Profile3DPanel = {
    debug() {
      return {
        view: state.view,
        datum: state.datum,
        layer: state.layer,
        selected: state.selected,
        bCut: state.bCut,
        cut: state.cut,
        kinds: { ...state.kinds },
        webgl2: webglOk,
        contextsCreated: G && typeof G.contextsCreated === "function" ? G.contextsCreated() : 0,
        renderer: controller ? controller.stats() : null,
        scene: controller ? controller.describe() : null,
        b: controller && typeof controller.describeB === "function" ? controller.describeB() : null,
        bPoints:
          controller && typeof controller.describeBPoints === "function"
            ? controller.describeBPoints()
            : null,
        shells: state.shells.map((shell) => ({
          key: shell.key,
          from: shell.from,
          to: shell.to,
          thicknessKm: shell.thicknessKm,
          rIn: shell.rIn,
          rOut: shell.rOut,
          count: shell.count,
          alpha: shell.alpha,
        })),
        leo: state.leo,
        geo: state.geo,
        rings: state.rings
          ? {
              ringCount: state.rings.rings.length,
              binCount: state.rings.binCount,
              maxBin: state.rings.maxBin,
              topBins: state.rings.topBins.map((bin) => ({
                key: bin.key,
                from: bin.from,
                to: bin.to,
                total: bin.total,
              })),
              sums: state.rings.rings.map((ring) =>
                ring.bins.reduce((sum, bin) => sum + bin.total, 0)
              ),
              angleSums: state.rings.rings.map((ring) =>
                ring.bins.reduce((sum, bin) => sum + (bin.angleTo - bin.angleFrom), 0)
              ),
              zeroBins: state.rings.rings.map((ring) => ({
                key: ring.key,
                zeros: ring.bins.filter((bin) => bin.zero).map((bin) => [bin.from, bin.to]),
              })),
            }
          : null,
        ringScene:
          controller && typeof controller.describeRings === "function"
            ? controller.describeRings()
            : null,
        stack:
          controller && typeof controller.describeStack === "function"
            ? controller.describeStack()
            : null,
        // 兼容旧字段名
        section:
          controller && typeof controller.describeStack === "function"
            ? controller.describeStack()
            : null,
        animation: controller ? controller.describeAnimation() : null,
        points: {
          tier: state.points,
          counts: state.plan ? state.plan.counts.slice() : [],
          rendered: state.plan ? state.plan.rendered : 0,
          layerTotals: state.plan ? state.plan.layers.map((layer) => layer.total) : [],
          forcedIncluded: state.plan ? state.plan.forcedIncluded : false,
          inFrame: state.profile ? state.profile.inFrame : 0,
        },
        cloud: controller ? controller.describeCloud() : null,
        inset: insetLayout,
        insetBands: S.insetBands(),
        stage: (() => {
          const globe = globeEl.getBoundingClientRect();
          const canvas = profileCanvas.getBoundingClientRect();
          return {
            globe: { width: globe.width, height: globe.height },
            chartHidden: getComputedStyle(profileCanvas).display === "none",
            chart: { width: canvas.width, height: canvas.height },
          };
        })(),
      };
    },
    setView,
    /** 选中某一层；传 null 取消选中（B 的其余层恢复满亮）。 */
    select(key) {
      if (key == null) {
        state.selected = null;
        if (controller) controller.setSelected(null);
        updateLabelSelection();
        return;
      }
      selectLayer(key);
    },
    replayEntrance() {
      if (controller) controller.replayEntrance();
    },
    /** 嵌入环境 rAF 暂停时，测试与截图用：同步渲染当前 scene。 */
    renderNow() {
      if (controller && typeof controller.renderNow === "function") controller.renderNow();
    },
    /** 切点数档位（7000 / 14000 / "all"），B 与 C 共用，测试与截图用。 */
    setPoints(value) {
      state.points = value === "all" ? "all" : Number(value);
      updateButtons();
      if (state.view === "c" || state.view === "b") sync();
      writeUrl();
    },
    /** 切 C 的剖切角（0–350），只改绘制与筛选；测试与截图用。 */
    setCut(value) {
      state.cut = Math.max(
        S.STACK.cutMinDeg,
        Math.min(S.STACK.cutMaxDeg, Number(value) || 0)
      );
      updateButtons();
      if (controller && state.view === "c") controller.setStackCut(state.cut);
      writeUrl();
    },
    /** C 的分组显隐开关（排查"第几层"用）。 */
    setStackDebug(flags) {
      if (controller && typeof controller.setStackDebug === "function") {
        controller.setStackDebug(flags);
      }
    },
    /** 切 B 的半球开口（0–350，默认 180）；测试与截图用。 */
    setBCut(value) {
      state.bCut = Math.max(
        S.B_VIEW.cutMinDeg,
        Math.min(S.B_VIEW.cutMaxDeg, Number(value) || 0)
      );
      updateButtons();
      if (bCutReadEl) bCutReadEl.textContent = `${state.bCut}°`;
    if (bNoteEl) {
      bNoteEl.textContent =
        state.bCut > 0
          ? "中心暗盘 = 地球切面（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗"
          : "完整地球（未按比例）· 赤道扁环 = GEO/MEO 真实轨道面 · 选中一层，其余层变暗";
    }
      if (controller && state.view === "b") controller.setBCut(state.bCut);
      writeUrl();
    },
    /** 某个 NORAD 在 C 缓存里的三维坐标，与 02 页同函数比对用。 */
    cloudPositionOf(norad) {
      if (!controller) return null;
      return controller.cloudPositionOf(norad);
    },
    /** 相机对比图用：只改方位角/仰角，其余外观不动 */
    orient(azimuthDeg, elevationDeg) {
      if (controller) controller.setOrientation(azimuthDeg, elevationDeg);
    },
    /** 诊断：某个客户端坐标上 raycaster 实际命中了什么（核对投影与拾取一致） */
    pick(clientX, clientY) {
      if (!controller || typeof controller.pickAt !== "function") return null;
      return controller.pickAt(clientX, clientY);
    },
  };
})();
