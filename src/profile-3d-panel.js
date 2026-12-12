/** 竖向剖面的视图切换、筛选同步与三维控件。 */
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
  const warnEl = byId("p3d-warn");
  const tiersEl = byId("p3d-c-tiers");
  const bCutEl = byId("p3d-b-cut");
  const bCutRangeEl = byId("p3d-b-cut-range");
  const bCutValueEl = byId("p3d-b-cut-value");
  const chartTipEl = byId("chart-tip");
  if (!M || !S || !profileCanvas || !profileStage || !stageEl || !viewsEl) return;

  const entries = M.collect(window.ORBIT3D, window.ORBIT_LAYERS);
  const referenceMax = Math.max(1, ...["perigee", "mean"].flatMap((datum) =>
    S.shellsFor(M.buildProfile(entries, datum)).map((shell) => shell.count)
  ));

  const state = {
    view: "bars",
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
    bCut: S.B_VIEW.cutDeg,
    leo: { count: 0, share: 0, basis: 0 },
    geo: null,
  };

  try {
    const params = new URLSearchParams(location.search);
    const pointsParam = params.get("points");
    if (pointsParam === "all") state.points = "all";
    else if (pointsParam === "14000") state.points = 14000;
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
    // file:// 下读取失败就保持默认 7,000 点 / 0° 开口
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
  let webglOk = typeof G === "object" && G && typeof G.create === "function" ? probeWebGL2() : false;

  const caption = byId("p3d-caption");
  const resetEl = byId("p3d-reset");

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
    state.rings = {
      referenceMax,
      rings: state.shells.map(({ key, from, to, count, rIn, rOut }) => ({
        key, from, to, total: count, rIn, rOut, rMid: (rIn + rOut) / 2,
      })),
    };
    // 点云按当前筛选结果分层抽样。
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

    updateCaption();

    if (controller) {
      controller.setShells(state.shells);
      controller.setSelected(state.selected);
      if (state.view === "a") controller.setRingPlan(state.rings);
      if (state.view === "b") controller.setBPlan(state.plan);
      // 有些嵌入环境会暂停 rAF；状态变化后同步出一帧，保证画面与数据一致。
      if (typeof controller.renderNow === "function") controller.renderNow();
    }
  }

  function updateCaption() {
    caption.hidden = state.view === "bars";
    if (state.view === "a") caption.textContent = "凸起按物体总数的平方根缩放 · 半径按轨道高度分段";
    if (state.view === "b" && state.plan) {
      caption.textContent = `抽样 ${fmt(state.plan.rendered)} / ${fmt(state.profile.inFrame)} 个物体 · 半径分段压缩`;
    }
  }

  function layoutPane() {
    if (state.view !== "b" && state.view !== "a") return;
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
        warnEl.textContent = "此浏览器没有 WebGL 2：三维视图不可用，柱状图不受影响。";
      }
    }
    return ok;
  }

  function updateButtons() {
    const inA = state.view === "a";
    const inB = state.view === "b";
    const in3d = inA || inB;
    for (const button of viewsEl.querySelectorAll("button[data-view]")) {
      const active = button.dataset.view === state.view;
      button.setAttribute("aria-pressed", String(active));
      if ((button.dataset.view === "b" || button.dataset.view === "a") && !webglOk) {
        button.disabled = true;
      }
    }
    for (const button of tiersEl ? tiersEl.querySelectorAll("button[data-points]") : []) {
      button.setAttribute("aria-pressed", String(button.dataset.points === String(state.points)));
    }
    profileStage.classList.toggle("is-3d", in3d);
    updateCaption();
    if (tiersEl) tiersEl.hidden = !inB;
    if (bCutEl) bCutEl.hidden = !inB;
    if (bCutRangeEl) bCutRangeEl.value = String(state.bCut);
    if (bCutValueEl) bCutValueEl.textContent = `${state.bCut}°`;
  }

  function writeUrl() {
    try {
      const url = new URL(location.href);
      if (state.view === "bars") url.searchParams.delete("view");
      else url.searchParams.set("view", state.view);
      if (
        (state.view === "b") &&
        state.points !== S.POINT_DEFAULT &&
        state.points !== 7000
      ) {
        url.searchParams.set("points", String(state.points));
      } else {
        url.searchParams.delete("points");
      }
      url.searchParams.delete("cut");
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
        entries,
        fields: window.ORBIT3D ? window.ORBIT3D.fields : null,
        baseTime: window.ORBIT3D ? Date.parse(window.ORBIT3D.baseTime) : Date.now(),
        layerColors: S.LAYER_COLORS,
        onSelect: (key) => selectLayer(key),
        onHover: (info) => updateRingTip(info),
      });
    } catch (error) {
      if (typeof console !== "undefined" && console.error) console.error(error);
      controller = null;
      webglOk = false;
      if (warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = "三维视图启动失败。";
      }
      return null;
    }

    controller.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      if (warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = "WebGL 上下文丢失，正在恢复三维视图（柱状图不受影响）。";
      }
    });
    controller.canvas.addEventListener("webglcontextrestored", () => {
      if (warnEl) warnEl.hidden = true;
      controller.rebuild();
    });
    return controller;
  }

  function updateRingTip(info) {
    if (!chartTipEl) return;
    if (!info || state.view !== "a") {
      chartTipEl.hidden = true;
      return;
    }
    chartTipEl.innerHTML = `<b>${fmt(info.from)}–${fmt(info.to)} km</b> · ${fmt(info.count)} 个`;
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
    if (next !== "bars" && next !== "a" && next !== "b") return;
    if (next === state.view) {
      layoutPane();
      return;
    }
    if (next === "a" || next === "b") {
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
      chartTipEl.hidden = true;
      ctrl.setMode(next);
      updateButtons();
      layoutPane();
      ctrl.show();
      sync();
      writeUrl();
      return;
    }

    if (controller) controller.hide();
    stageEl.hidden = true;
    state.view = "bars";
    if (chartTipEl) chartTipEl.hidden = true;
    updateButtons();
    writeUrl();
  }

  /** 选层只有一个入口：点左栏那个层按钮，让 profile.js 自己改 URL 与色带。 */
  function selectLayer(key) {
    if (!key) {
      // 三维里点空白：只取消三维的选中态（全部恢复满亮），左栏当前层不动。
      // 不走 sync()：那会重算抽样计划并重建点云几何，这里只改高亮，没必要。
      if (state.selected == null) return;
      state.selected = null;
      if (controller) controller.setSelected(null);
      return;
    }
    state.selected = key;
    const button = document.querySelector(`#layer-list button[data-layer="${key}"]`);
    if (button) button.click();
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
      if (state.view === "b") sync();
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
      if (controller && state.view === "b") controller.setBCut(state.bCut);
      writeUrl();
    });
  }

  resetEl.addEventListener("click", () => {
    if (controller) controller.resetView();
  });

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
  // 直接点柱子也会换层：profile.js 的 canvas 监听先注册，这里拿到的是新状态
  profileCanvas.addEventListener("click", () => {
    readLayer();
    state.selected = state.layer;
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
  if ((wantedView === "a" || wantedView === "b") && webglOk) {
    setView(wantedView);
  } else {
    state.view = "bars";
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
        rings: {
          ringCount: state.rings.rings.length,
          sums: state.rings.rings.map((ring) => ring.total),
        },
        ringScene:
          controller && typeof controller.describeRings === "function"
            ? controller.describeRings()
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
    /** 切换 B 壳层的抽样点数档位。 */
    setPoints(value) {
      state.points = value === "all" ? "all" : Number(value);
      updateButtons();
      if (state.view === "b") sync();
      writeUrl();
    },
    /** 切 B 的开口（0–350，默认 0 即完整球）；测试与截图用。 */
    setBCut(value) {
      state.bCut = Math.max(
        S.B_VIEW.cutMinDeg,
        Math.min(S.B_VIEW.cutMaxDeg, Number(value) || 0)
      );
      updateButtons();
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
