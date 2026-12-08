/**
 * 04 竖向剖面 · B 半剖球壳的三维场景（ESM 入口，由 esbuild 打成 IIFE）。
 *
 * 只 import three、OrbitControls、orbit3d-model.js——与 02 页共用同一套
 * EQUATOR_KM / initialize / stateAt / sceneCoordinates，坐标与参考时刻因此同源。
 *
 * 场景几何：
 *   - 地球与六层壳共切 90° 楔形（φ 0–90° 被拿掉），两个切面各是一个半环；
 *   - 壳半径 1:1 真实高度（rOut = 1 + to/6378.137），壳厚不编码数量；
 *   - 数量编码在壳表面/切面的透明度（alpha 由调用方算好传进来）；
 *   - 0–100 km 空带画成放大的红色接缝（按像素反算世界厚度，保证 ≥2 px）。
 *
 * 本模块不做 DOM 布局、不读 URL，只负责"给一块 host，画出来、能转、能选层"。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EQUATOR_KM, initialize, stateAt, sceneCoordinates } from "./orbit3d-model.js";

export const version = "1.1.0";

/** 统计用来给测试做"上下文只建一次"的硬证据。 */
let rendererCount = 0;
export function contextsCreated() {
  return rendererCount;
}

/**
 * 参考时刻的瞬时位置（Earth 单位）。C 视图用；本阶段只保证导出存在且与 02 同源。
 * row / fields 来自 data/ORBIT3D.js，time 为毫秒时间戳。
 */
export function propagate(row, fields, time) {
  const object = initialize(row, fields);
  const state = stateAt(object, time);
  return state ? sceneCoordinates(state.position) : null;
}

const deg = THREE.MathUtils.degToRad;

/**
 * 切口里的平面半环（实心体那一半）。
 * phiDeg 是切面所在方位角；solidSign = +1 表示实体在 φ 增大一侧（start 面），
 * -1 表示实体在 φ 减小一侧（end 面）。返回的法线统一指向切口空腔。
 */
function halfAnnulus(rIn, rOut, phiDeg, solidSign, segments) {
  const phi = deg(phiDeg);
  const u = new THREE.Vector3(-Math.cos(phi), 0, Math.sin(phi));
  const v = new THREE.Vector3(0, 1, 0);
  const tangent = new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi));
  const normal = tangent.clone().multiplyScalar(solidSign);
  const offset = normal.clone().multiplyScalar(0.0016);

  const count = segments || 72;
  const positions = new Float32Array((count + 1) * 2 * 3);
  const inner = new THREE.Vector3();
  const outer = new THREE.Vector3();
  for (let i = 0; i <= count; i += 1) {
    const theta = -Math.PI / 2 + (i / count) * Math.PI;
    inner.copy(u).multiplyScalar(Math.cos(theta) * rIn).addScaledVector(v, Math.sin(theta) * rIn).add(offset);
    outer.copy(u).multiplyScalar(Math.cos(theta) * rOut).addScaledVector(v, Math.sin(theta) * rOut).add(offset);
    positions.set([inner.x, inner.y, inner.z], (i * 2) * 3);
    positions.set([outer.x, outer.y, outer.z], (i * 2 + 1) * 3);
  }

  const indices = [];
  for (let i = 0; i < count; i += 1) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = i * 2 + 2;
    const d = i * 2 + 3;
    indices.push(a, b, d, a, d, c);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
}

/** 切面上的一段圆弧线（层界线 / 选中描边），material 由调用方给。 */
function arcLine(radius, phiDeg, material) {
  const phi = deg(phiDeg);
  const u = new THREE.Vector3(-Math.cos(phi), 0, Math.sin(phi));
  const v = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi)).multiplyScalar(0.0022);
  const points = [];
  for (let i = 0; i <= 72; i += 1) {
    const theta = -Math.PI / 2 + (i / 72) * Math.PI;
    points.push(
      u.clone().multiplyScalar(Math.cos(theta) * radius)
        .addScaledVector(v, Math.sin(theta) * radius)
        .add(normal)
    );
  }
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
}

/** 切口的两条"轴线边"：两个切面在这条轴上相接，画出折痕才看得出是 V 形开口。 */
function axisEdges(rIn, rOut, material) {
  // 沿两切面法线的角平分方向前移一点，避免与切面共面闪烁
  const offset = new THREE.Vector3(-0.012, 0, 0.012);
  const points = [
    new THREE.Vector3(0, -rIn, 0).add(offset),
    new THREE.Vector3(0, -rOut, 0).add(offset),
    new THREE.Vector3(0, rIn, 0).add(offset),
    new THREE.Vector3(0, rOut, 0).add(offset),
  ];
  return new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), material);
}

export function create(host, options = {}) {
  // 仰角 50°：45°/50° 是相机对比图里唯一能同时读出「90° 缺口 + 贴地亮皮 + 外层大暗壳」的一档。
  // 18° 时两张切面几乎正对相机、铺满投影，看不见缺口。
  const cut = Object.assign({ startDeg: 0, endDeg: 90, azimuthDeg: 45, elevationDeg: 50, halfShort: 5.02 }, options.cut);
  const gap = Object.assign({ from: 0, to: 100, seamPx: 2 }, options.gap);
  const shellsIn = Array.isArray(options.shells) ? options.shells : [];

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  rendererCount += 1;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = "p3d-webgl";
  canvas.tabIndex = 0;
  canvas.setAttribute(
    "aria-label",
    "B 半剖球壳：地球切掉 90 度楔形，露出六层真实比例的球壳；壳越亮，那一层的物体越多。可拖动旋转、滚轮缩放。"
  );
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 120);
  const home = new THREE.Vector3(
    -Math.cos(deg(cut.azimuthDeg)) * Math.cos(deg(cut.elevationDeg)),
    Math.sin(deg(cut.elevationDeg)),
    Math.sin(deg(cut.azimuthDeg)) * Math.cos(deg(cut.elevationDeg))
  ).multiplyScalar(48);
  camera.position.copy(home);
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = false;
  controls.rotateSpeed = 0.7;
  controls.zoomSpeed = 0.8;
  controls.minZoom = 0.55;
  controls.maxZoom = 7;
  controls.target.set(0, 0, 0);
  controls.update();

  /* ---------- 常量几何 ---------- */
  const solidStart = deg(cut.endDeg);
  const solidLength = deg(360 - (cut.endDeg - cut.startDeg));

  const earthGroup = new THREE.Group();
  const shellGroup = new THREE.Group();
  const accentGroup = new THREE.Group();
  scene.add(earthGroup, shellGroup, accentGroup);

  // 地球（同样切掉楔形，切面填实，读得出"这是实体"）
  // 贴图来自 data/ORBIT_EARTH.js（NASA Blue Marble，与 02 页同一份 data URL），
  // 用 Phong + 一盏跟着相机的平行光，保证转到任何角度都有明暗、不是一块平色。
  const sun = new THREE.Vector3(-0.63, 0.45, 0.69).normalize();
  const sunLight = new THREE.DirectionalLight(0xffffff, 1.75);
  sunLight.position.copy(sun).multiplyScalar(50);
  scene.add(sunLight, new THREE.AmbientLight(0x2c4358, 2.2));

  const earthMapUrl = typeof window !== "undefined" ? window.ORBIT_EARTH : null;
  const earthTexture = earthMapUrl
    ? new THREE.TextureLoader().load(earthMapUrl, () => requestRender())
    : null;
  if (earthTexture) {
    earthTexture.colorSpace = THREE.SRGBColorSpace;
    earthTexture.anisotropy = 4;
  }
  const earthSurface = new THREE.Mesh(
    new THREE.SphereGeometry(1, 128, 80, solidStart, solidLength),
    earthTexture
      ? new THREE.MeshPhongMaterial({ map: earthTexture, shininess: 4, specular: 0x0a1622 })
      : new THREE.MeshBasicMaterial({ color: 0x0b1c2e })
  );
  earthGroup.add(earthSurface);
  // 切面用中性石板色：深蓝会和背景连成"空洞"，读者会以为地球被挖穿了。
  // 不画地核/地幔分层——那是没有的数据，加了就是编。
  const earthFaceMaterial = new THREE.MeshBasicMaterial({ color: 0x2f4a63, side: THREE.DoubleSide });
  earthGroup.add(
    new THREE.Mesh(halfAnnulus(0, 1, cut.startDeg, 1, 64), earthFaceMaterial),
    new THREE.Mesh(halfAnnulus(0, 1, cut.endDeg, -1, 64), earthFaceMaterial)
  );

  // 经纬网：没有贴图时给球面一点"方向感"，也让旋转看得出来
  function graticule(radius, color, opacity, meridians, parallelStep) {
    const lines = [];
    for (let meridian = cut.endDeg; meridian <= 360; meridian += meridians) {
      const a = deg(meridian);
      for (let step = 0; step < 36; step += 1) {
        const t0 = -Math.PI / 2 + (step / 36) * Math.PI;
        const t1 = -Math.PI / 2 + ((step + 1) / 36) * Math.PI;
        const point = (theta) => [
          -Math.cos(a) * Math.cos(theta) * radius,
          Math.sin(theta) * radius,
          Math.sin(a) * Math.cos(theta) * radius,
        ];
        lines.push(...point(t0), ...point(t1));
      }
    }
    for (let latitude = -60; latitude <= 60; latitude += parallelStep) {
      const theta = deg(latitude);
      for (let step = 0; step < 72; step += 1) {
        const a0 = deg(cut.endDeg) + (step / 72) * solidLength;
        const a1 = deg(cut.endDeg) + ((step + 1) / 72) * solidLength;
        const point = (a) => [
          -Math.cos(a) * Math.cos(theta) * radius,
          Math.sin(theta) * radius,
          Math.sin(a) * Math.cos(theta) * radius,
        ];
        lines.push(...point(a0), ...point(a1));
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(lines), 3));
    return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
  }


  /* ---------- 六层壳 ---------- */
  const shellViews = new Map();
  for (const shell of shellsIn) {
    const surfaceMaterial = new THREE.MeshBasicMaterial({
      color: 0x7fe6dd,
      transparent: true,
      opacity: surfaceOpacity(shell.alpha),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      // 只画外表面：背面被剔除，切口里才不会又被"壳的内壁"填满，
      // 才能看见 90° 楔形是真的被拿掉了。
      side: THREE.FrontSide,
    });
    const faceMaterial = new THREE.MeshBasicMaterial({
      color: 0x9df0e7,
      transparent: true,
      opacity: faceOpacity(shell.alpha),
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const outer = new THREE.Mesh(
      new THREE.SphereGeometry(shell.rOut, 72, 48, solidStart, solidLength),
      surfaceMaterial
    );
    const faceStart = new THREE.Mesh(halfAnnulus(shell.rIn, shell.rOut, cut.startDeg, 1, 96), faceMaterial);
    const faceEnd = new THREE.Mesh(halfAnnulus(shell.rIn, shell.rOut, cut.endDeg, -1, 96), faceMaterial);
    faceStart.userData.shellKey = shell.key;
    faceEnd.userData.shellKey = shell.key;

    // 切面上的层界线：没有这两道弧，六个半环会糊成一整片
    const contourMaterial = new THREE.LineBasicMaterial({ color: 0xd4fdf7, transparent: true, opacity: 0.5 });
    const contours = [];
    for (const phiDeg of [cut.startDeg, cut.endDeg]) {
      for (const radius of [shell.rIn, shell.rOut]) {
        contours.push(arcLine(radius, phiDeg, contourMaterial));
      }
    }

    shellGroup.add(outer, faceStart, faceEnd, ...contours, axisEdges(shell.rIn, shell.rOut, contourMaterial));
    shellViews.set(shell.key, { shell, outer, faceStart, faceEnd, contours, surfaceMaterial, faceMaterial });
  }

  // 最外层壳的经纬网：让"这是一个球"一眼看得出来（切面是平的，需要球面来平衡）
  const outermost = shellsIn.length
    ? shellsIn.reduce((a, b) => (b.rOut > a.rOut ? b : a), shellsIn[0])
    : null;
  if (outermost) shellGroup.add(graticule(outermost.rOut * 1.0015, 0x2f6a7e, 0.4, 45, 30));

  // 球的外轮廓：任何视角都画一圈，球感不依赖经纬网
  const silhouette = outermost
    ? new THREE.LineLoop(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color: 0x7fe6dd, transparent: true, opacity: 0.38 })
      )
    : null;
  if (silhouette) accentGroup.add(silhouette);

  function updateSilhouette() {
    if (!silhouette) return;
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right).normalize();
    const radius = outermost.rOut * 1.0015;
    const points = [];
    for (let i = 0; i < 96; i += 1) {
      const angle = (i / 96) * Math.PI * 2;
      points.push(
        right.clone().multiplyScalar(Math.cos(angle) * radius)
          .addScaledVector(up, Math.sin(angle) * radius)
      );
    }
    silhouette.geometry.dispose();
    silhouette.geometry = new THREE.BufferGeometry().setFromPoints(points);
  }

  /* ---------- 空带接缝（0–100 km） ---------- */
  // 断轴之后 0–100 km 本身就有 ~0.11 个地球半径（约 8 px），
  // 所以不再靠"按像素放大线宽"，直接按 mapped 半径画一条真实的窄环 + 一道亮边。
  const seamGroup = new THREE.Group();
  accentGroup.add(seamGroup);
  const seamRIn = Number.isFinite(gap.rIn) ? gap.rIn : 1;
  const seamROut = Number.isFinite(gap.rOut) ? gap.rOut : 1.11;
  {
    const seamMaterial = new THREE.MeshBasicMaterial({
      color: 0xff5c5c,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const edgeMaterial = new THREE.LineBasicMaterial({ color: 0xff7a7a, transparent: true, opacity: 0.95 });
    for (const phiDeg of [cut.startDeg, cut.endDeg]) {
      const sign = phiDeg === cut.startDeg ? 1 : -1;
      const band = new THREE.Mesh(halfAnnulus(seamRIn, seamROut, phiDeg, sign, 48), seamMaterial);
      band.renderOrder = 5;
      seamGroup.add(band);
      const edge = arcLine(seamROut, phiDeg, edgeMaterial);
      edge.renderOrder = 6;
      seamGroup.add(edge);
    }
  }

  /* ---------- GEO 环 ---------- */
  const geoState = { line: null, material: null };
  function ensureGeoRing() {
    if (geoState.line) return;
    const radius = options.geo && options.geo.radius ? options.geo.radius : 1 + 35786 / EQUATOR_KM;
    const points = [];
    const from = deg(cut.endDeg);
    const to = deg(360);
    for (let i = 0; i <= 180; i += 1) {
      const a = from + ((to - from) * i) / 180;
      points.push(new THREE.Vector3(-Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    geoState.material = new THREE.LineBasicMaterial({ color: 0xa8fff4, transparent: true, opacity: 0.9 });
    geoState.line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), geoState.material);
    geoState.line.renderOrder = 7;
    accentGroup.add(geoState.line);
  }
  if (options.geo && options.geo.count > 0) ensureGeoRing();

  /* ---------- 选中壳描边 ---------- */
  let selectedKey = options.selected || null;
  function drawSelection() {
    for (const child of [...accentGroup.children]) {
      if (child === geoState.line) continue;
      if (child.userData.selection) {
        accentGroup.remove(child);
        child.geometry.dispose();
        child.material.dispose();
      }
    }
    for (const view of shellViews.values()) {
      const on = view.shell.key === selectedKey;
      view.faceMaterial.opacity = faceOpacity(view.shell.alpha) * (on ? 1.5 : 1);
      view.surfaceMaterial.opacity = surfaceOpacity(view.shell.alpha) * (on ? 1.35 : 1);
      if (!on) continue;
      for (const phiDeg of [cut.startDeg, cut.endDeg]) {
        for (const radius of [view.shell.rIn, view.shell.rOut]) {
          const material = new THREE.LineBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.95,
            depthTest: true,
          });
          const line = arcLine(radius, phiDeg, material);
          line.userData.selection = true;
          line.renderOrder = 8;
          accentGroup.add(line);
        }
      }
    }
    requestRender();
  }

  function surfaceOpacity(alpha) {
    return Math.min(0.42, alpha * 0.35);
  }
  function faceOpacity(alpha) {
    // 切面是主读数面。这是 alpha 的仿射映射（0.08→0.06、0.50→0.80），
    // 只做整体提亮，不改变六层之间"谁更亮"的比例：L5 仍然几乎全黑。
    return Math.min(0.85, 0.06 + Math.max(0, alpha - 0.08) * 1.76);
  }

  /* ================================================================== *
   * 剖面（原 A 环形）：六层环带 + 真实方位点云
   *
   * 与 B 共用同一个 WebGLRenderer / canvas / 上下文，但用独立的 sceneA +
   * cameraA：B 的几何、相机、材质、贴图一行都不动。切换视图只改
   * renderer.render 的参数，因此 contextsCreated 恒为 1。
   *
   * 视觉编码：
   *   - 半径 = radiusOfAlt(物体自己的高度)：与 B 同一套三段断轴；
   *   - 方位 = 参考时刻 ECI 位置在赤道平面内（scene 的 XZ 平面）的真实方位；
   *   - 颜色 = 近地点/半长轴所在的层（六色）；
   *   - 剖切角 = 从方位 0° 起被挖掉的扇形：0° 不切、90° 默认、350° 只剩
   *     350°–360° 的一小片。滑块只改 uniform 与扇形几何，不重算任何点。
   * 原来的柱状图（barHeightOf）不再用于绘制；环带里铺的是该层的真实点。
   * ================================================================== */
  const sectionView = Object.assign(
    {
      cutDeg: 90,
      cutMinDeg: 0,
      cutMaxDeg: 350,
      cutStepDeg: 5,
      elevationDeg: 55,
      azimuthDeg: 45,
      halfWidth: 7.5,
      halfHeight: 4.7,
      pointSizePx: 1.8,
      alphaIn: 0.7,
      alphaOut: 0.98,
      entranceLayerStepMs: 190,
      entranceFadeMs: 520,
      boundaryAlts: [100, 400, 600, 900, 2000, 21000, 40000],
    },
    options.sectionView
  );
  const sectionRadiusOfAlt =
    options.section && typeof options.section.radiusOfAlt === "function"
      ? options.section.radiusOfAlt
      : (alt) => 1 + (alt / 40000) * 4;
  const sectionBoundaries =
    options.section && Array.isArray(options.section.boundaries)
      ? options.section.boundaries
      : sectionView.boundaryAlts.map((alt) => ({ alt, radius: sectionRadiusOfAlt(alt) }));
  const sectionGap = Object.assign(
    { from: 0, to: 100, rIn: sectionRadiusOfAlt(0), rOut: sectionRadiusOfAlt(100) },
    options.section && options.section.gap
  );
  const sectionShellByKey = new Map(shellsIn.map((shell) => [shell.key, shell]));

  const layerColors = options.layerColors || {};

  const sceneA = new THREE.Scene();
  const cameraA = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 220);
  const sectionHome = new THREE.Vector3(
    Math.cos(deg(sectionView.azimuthDeg)) * Math.cos(deg(sectionView.elevationDeg)),
    Math.sin(deg(sectionView.elevationDeg)),
    Math.sin(deg(sectionView.azimuthDeg)) * Math.cos(deg(sectionView.elevationDeg))
  ).multiplyScalar(80);
  cameraA.position.copy(sectionHome);
  cameraA.lookAt(0, 0, 0);

  const controlsA = new OrbitControls(cameraA, canvas);
  controlsA.enablePan = false;
  controlsA.enableDamping = false;
  controlsA.rotateSpeed = 0.7;
  controlsA.zoomSpeed = 0.8;
  controlsA.minZoom = 0.6;
  controlsA.maxZoom = 7;
  controlsA.target.set(0, 0, 0);
  controlsA.enabled = false;
  controlsA.update();

  const sectionBandGroup = new THREE.Group();
  const sectionGapGroup = new THREE.Group();
  const sectionBoundaryGroup = new THREE.Group();
  const sectionCutGroup = new THREE.Group();
  const sectionPointGroup = new THREE.Group();
  sceneA.add(
    sectionBandGroup,
    sectionGapGroup,
    sectionBoundaryGroup,
    sectionCutGroup,
    sectionPointGroup
  );

  // 地球：与 B/C 同一张 Blue Marble；半径 1 与 radiusOfAlt(0) 对齐。
  const sectionEarth = new THREE.Mesh(
    new THREE.SphereGeometry(1, 96, 64),
    earthTexture
      ? new THREE.MeshPhongMaterial({ map: earthTexture, shininess: 4, specular: 0x0a1622 })
      : new THREE.MeshBasicMaterial({ color: 0x0b1c2e })
  );
  sectionEarth.renderOrder = 0;
  const sectionLight = new THREE.DirectionalLight(0xffffff, 1.7);
  sectionLight.position.copy(sun).multiplyScalar(50);
  sceneA.add(sectionEarth, sectionLight, new THREE.AmbientLight(0x2c4358, 2.2));

  const ringFmt = new Intl.NumberFormat("zh-CN");
  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(name, attrs) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    return node;
  }

  /** 世界角 φ（+X 向 +Z）→ 环平面上的点。 */
  function sectionPoint(radius, angle, y) {
    return new THREE.Vector3(Math.cos(angle) * radius, y || 0, Math.sin(angle) * radius);
  }

  /** 世界角 [start, start + length] 的圆弧点列（含两端）。 */
  function sectionArcPoints(radius, start, length, segments, y) {
    const count = Math.max(2, segments || 160);
    const points = [];
    for (let i = 0; i <= count; i += 1) {
      points.push(sectionPoint(radius, start + (length * i) / count, y));
    }
    return points;
  }

  function normalizeAngle(angle) {
    let value = angle % (Math.PI * 2);
    if (value < 0) value += Math.PI * 2;
    return value;
  }

  /** 把落在切口里的锚点推到剩余扇区内侧，避免引线指向空白。 */
  function pushAngleOutOfCut(angle, cutRad) {
    const value = normalizeAngle(angle);
    if (!(cutRad > 1e-6) || value >= cutRad) return value;
    const margin = deg(4);
    const toStart = value;
    const toEnd = cutRad - value;
    if (toStart < toEnd) return Math.PI * 2 - margin;
    return Math.min(Math.PI * 2 - margin, cutRad + margin);
  }

  /* ---------- 环带 / 空带 / 虚线边界 / 切面边缘 ---------- */
  const sectionFloorMaterials = new Map();
  for (const key of ["L1", "L2", "L3", "L4", "L5", "L6"]) {
    sectionFloorMaterials.set(
      key,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(layerColors[key] || "#8fe8e0"),
        transparent: true,
        opacity: 0.075,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
  }
  const sectionGapMaterial = new THREE.MeshBasicMaterial({
    color: 0xff5c5c,
    transparent: true,
    opacity: 0.14,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const sectionBoundaryMaterial = new THREE.LineDashedMaterial({
    color: 0x59748f,
    transparent: true,
    opacity: 0.8,
    dashSize: 0.07,
    gapSize: 0.055,
  });
  const sectionOuterMaterial = new THREE.LineDashedMaterial({
    color: 0x8fe8e0,
    transparent: true,
    opacity: 0.85,
    dashSize: 0.07,
    gapSize: 0.055,
  });
  const sectionGapEdgeMaterial = new THREE.LineDashedMaterial({
    color: 0xff7a7a,
    transparent: true,
    opacity: 0.9,
    dashSize: 0.05,
    gapSize: 0.04,
  });
  const sectionCutMaterial = new THREE.LineBasicMaterial({
    color: 0xd8fff9,
    transparent: true,
    opacity: 0.9,
  });

  /** 带剖切的环带：theta 从 +X 向 +Z（与 sectionPoint 的方位一致）。 */
  function annulusGeometry(rIn, rOut, start, length, segments) {
    const geometry = new THREE.RingGeometry(
      rIn,
      rOut,
      Math.max(8, segments || 160),
      1,
      start,
      length
    );
    geometry.rotateX(Math.PI / 2);
    return geometry;
  }

  function disposeSectionGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
  }

  function rebuildSectionStatic() {
    disposeSectionGroup(sectionBandGroup);
    disposeSectionGroup(sectionGapGroup);
    disposeSectionGroup(sectionBoundaryGroup);
    disposeSectionGroup(sectionCutGroup);

    const start = sectionCutRad;
    const length = Math.PI * 2 - sectionCutRad;

    // 六层环带：颜色极淡，只为让"六个同心带"在地面上分得开。
    for (const shell of shellsIn) {
      const material = sectionFloorMaterials.get(shell.key);
      if (!material) continue;
      const floor = new THREE.Mesh(
        annulusGeometry(shell.rIn, shell.rOut, start, length, 180),
        material
      );
      floor.renderOrder = 1;
      sectionBandGroup.add(floor);
    }

    // 0–100 km：暗红窄环 + 内缘红虚线（外缘 100 km 的虚线在下面 7 条边界里），没有点。
    if (sectionGap.rOut > sectionGap.rIn) {
      const gapFloor = new THREE.Mesh(
        annulusGeometry(sectionGap.rIn, sectionGap.rOut, start, length, 120),
        sectionGapMaterial
      );
      gapFloor.renderOrder = 2;
      sectionGapGroup.add(gapFloor);
      // 只画内缘：外缘 100 km 本身就是 7 条层边界之一，下面统一按红色虚线画，
      // 避免两条虚线在同一个半径上叠出摩尔纹。
      const edge = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(
          sectionArcPoints(sectionGap.rIn, start, length, 160, 0.012)
        ),
        sectionGapEdgeMaterial
      );
      edge.computeLineDistances();
      edge.renderOrder = 3;
      sectionGapGroup.add(edge);
    }

    // 7 条层边界虚线：100 / 400 / 600 / 900 / 2,000 / 21,000 / 40,000。
    for (const boundary of sectionBoundaries) {
      const material =
        Math.abs(boundary.alt - 100) < 1e-9
          ? sectionGapEdgeMaterial
          : Math.abs(boundary.alt - 40000) < 1e-9
            ? sectionOuterMaterial
            : sectionBoundaryMaterial;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(
          sectionArcPoints(boundary.radius, start, length, 220, 0.008)
        ),
        material
      );
      line.computeLineDistances();
      line.renderOrder = 3;
      line.userData.boundaryAlt = boundary.alt;
      line.userData.boundaryRadius = boundary.radius;
      sectionBoundaryGroup.add(line);
    }

    // 剖切面的两条径向切线（切口边缘）。
    if (sectionCutRad > 1e-6) {
      const rIn = sectionGap.rIn;
      const rOut = sectionBoundaries.reduce((max, item) => Math.max(max, item.radius), 0);
      for (const angle of [0, sectionCutRad]) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
            sectionPoint(rIn, angle, 0.016),
            sectionPoint(rOut, angle, 0.016),
          ]),
        sectionCutMaterial
      );
        line.renderOrder = 4;
        sectionCutGroup.add(line);
      }
    }
  }

  /* ---------- 点云 ---------- */
  let mode = options.mode === "a" ? "a" : "b";
  const sectionPointViews = new Map();
  let sectionPlan = options.sectionPlan || null;
  let sectionCutDeg = Math.max(
    sectionView.cutMinDeg,
    Math.min(
      sectionView.cutMaxDeg,
      Number.isFinite(options.sectionCutDeg) ? options.sectionCutDeg : sectionView.cutDeg
    )
  );
  let sectionCutRad = deg(sectionCutDeg);
  let sectionBuildMs = null;
  let sectionFailures = 0;
  let sectionAnimations = [];
  const anim = { playing: false, pending: false, start: 0, raf: 0 };

  // 六层环带 / 空带 / 7 条虚线 / 切面边缘：只依赖 shells 与剖切角，先建一次。
  rebuildSectionStatic();

  function sectionPointMaterial(key) {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(layerColors[key] || "#8fe8e0") },
        uOpacity: { value: anim.playing ? 0 : 1 },
        uSizePx: { value: sectionView.pointSizePx * renderer.getPixelRatio() },
        uCutRad: { value: sectionCutRad },
      },
      vertexShader: `
        uniform float uOpacity;
        uniform float uSizePx;
        uniform float uCutRad;
        uniform vec3 uColor;
        attribute float aAlpha;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          float angle = atan(position.z, position.x);
          if (angle < 0.0) angle += 6.28318530718;
          float hidden = (uCutRad > 0.0001 && angle < uCutRad) ? 1.0 : 0.0;
          vAlpha = uOpacity * aAlpha * (1.0 - hidden);
          vColor = uColor;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSizePx;
        }`,
      fragmentShader: `
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          if (vAlpha < 0.002) discard;
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float edge = smoothstep(0.5, 0.30, d);
          gl_FragColor = vec4(vColor, vAlpha * edge);
          #include <colorspace_fragment>
        }`,
    });
  }

  /** 层内高度 → 点的 alpha（内缘 alphaIn → 外缘 alphaOut）。 */
  function sectionAlphaOf(height, from, to) {
    const span = to - from;
    const t =
      span > 0 && Number.isFinite(height)
        ? Math.max(0, Math.min(1, (height - from) / span))
        : 0;
    return sectionView.alphaIn + (sectionView.alphaOut - sectionView.alphaIn) * t;
  }

  function updateSectionPointScale() {
    const px = sectionView.pointSizePx * renderer.getPixelRatio();
    for (const view of sectionPointViews.values()) {
      view.material.uniforms.uSizePx.value = px;
    }
  }

  /**
   * 把抽样计划铺进六层 Points。位置只在计划变化（档位/筛选/口径）时重算：
   * 半径 = radiusOfAlt(entry.height)，方位 = 传播位置在 XZ 平面的 atan2。
   */
  function applySectionPlan(plan) {
    sectionPlan = plan;
    if (!plan) return;
    const flat = [];
    for (const layer of plan.layers) {
      for (const entry of layer.entries) flat.push(entry);
    }
    const cache = ensureCloudData(flat);
    const started = performance.now();
    sectionFailures = 0;
    const live = new Set();

    for (const layer of plan.layers) {
      live.add(layer.key);
      const shell = sectionShellByKey.get(layer.key);
      const from = shell ? shell.from : Number.isFinite(layer.from) ? layer.from : 0;
      const to = shell ? shell.to : Number.isFinite(layer.to) ? layer.to : 40000;
      const size = layer.entries.length;
      const positions = new Float32Array(size * 3);
      const alphas = new Float32Array(size);
      const azimuths = new Float32Array(size);
      const heights = new Float32Array(size);
      const radii = new Float32Array(size);
      let count = 0;

      for (const entry of layer.entries) {
        const coord = cache.get(entry.row[0]);
        if (!coord) {
          sectionFailures += 1;
          continue;
        }
        const height = Number.isFinite(entry.height) ? entry.height : from;
        const radius = sectionRadiusOfAlt(height);
        let angle = Math.atan2(coord[2], coord[0]);
        if (angle < 0) angle += Math.PI * 2;
        const offset = count * 3;
        positions[offset] = Math.cos(angle) * radius;
        positions[offset + 1] = 0.02;
        positions[offset + 2] = Math.sin(angle) * radius;
        alphas[count] = sectionAlphaOf(height, from, to);
        azimuths[count] = angle;
        heights[count] = height;
        radii[count] = radius;
        count += 1;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));
      geometry.setDrawRange(0, count);
      geometry.computeBoundingSphere();

      let view = sectionPointViews.get(layer.key);
      if (!view) {
        const material = sectionPointMaterial(layer.key);
        const points = new THREE.Points(geometry, material);
        points.frustumCulled = false;
        points.renderOrder = 6;
        sectionPointGroup.add(points);
        view = { key: layer.key, material, points, geometry };
        sectionPointViews.set(layer.key, view);
      } else {
        view.points.geometry.dispose();
        view.points.geometry = geometry;
        view.geometry = geometry;
      }

      view.material.uniforms.uCutRad.value = sectionCutRad;
      view.material.uniforms.uOpacity.value = anim.playing ? 0 : 1;
      view.layer = layer;
      view.from = from;
      view.to = to;
      view.count = count;
      view.entries = size;
      view.azimuths = azimuths;
      view.heights = heights;
      view.radii = radii;
      view.points.visible = true;
    }

    // 计划里没出现的层（理论上没有）不画。
    for (const [key, view] of sectionPointViews) {
      if (!live.has(key)) view.points.visible = false;
    }

    updateSectionPointScale();
    prepareSectionAnimation();
    sectionBuildMs = performance.now() - started;
    updateSectionLabelDom();
    applySectionSelection();

    if (mode === "a" && (anim.pending || anim.playing)) playEntrance();
    requestRender();
  }

  function prepareSectionAnimation() {
    sectionAnimations = [];
    for (const [index, key] of ["L1", "L2", "L3", "L4", "L5", "L6"].entries()) {
      const view = sectionPointViews.get(key);
      if (view) {
        sectionAnimations.push({
          view,
          index,
          delay: index * sectionView.entranceLayerStepMs,
        });
      }
    }
  }

  function setSectionCut(value) {
    const next = Math.max(
      sectionView.cutMinDeg,
      Math.min(sectionView.cutMaxDeg, Number.isFinite(value) ? value : sectionView.cutDeg)
    );
    if (Math.abs(next - sectionCutDeg) < 1e-9) {
      layoutSectionLabels();
      requestRender();
      return;
    }
    sectionCutDeg = next;
    sectionCutRad = deg(next);
    // 不重算位置：只改 shader 的剖切 uniform 与扇形几何。
    for (const view of sectionPointViews.values()) {
      view.material.uniforms.uCutRad.value = sectionCutRad;
    }
    rebuildSectionStatic();
    layoutSectionLabels();
    requestRender();
  }

  function visibleSectionCounts() {
    const byLayer = [];
    let total = 0;
    for (const view of sectionPointViews.values()) {
      let count = 0;
      const azimuths = view.azimuths || [];
      for (let i = 0; i < (view.count || 0); i += 1) {
        if (!(sectionCutRad > 1e-6 && azimuths[i] < sectionCutRad)) count += 1;
      }
      byLayer.push(count);
      total += count;
    }
    return { total, byLayer };
  }

  function cutCountAt(value) {
    const cut = deg(value);
    let total = 0;
    for (const view of sectionPointViews.values()) {
      const azimuths = view.azimuths || [];
      for (let i = 0; i < (view.count || 0); i += 1) {
        if (!(cut > 1e-6 && azimuths[i] < cut)) total += 1;
      }
    }
    return total;
  }

  /* ---------- 标签 DOM ---------- */
  const ringOverlay = document.createElement("div");
  ringOverlay.className = "p3d-a-labels";
  ringOverlay.hidden = true;
  ringOverlay.setAttribute("aria-hidden", "true");
  host.appendChild(ringOverlay);

  let sectionLabelItems = [];
  let sectionLeaderItems = [];
  let sectionGapTag = null;
  let sectionGapLeader = null;
  let sectionCutTag = null;
  let sectionLabelLayout = [];

  function updateSectionLabelDom() {
    ringOverlay.replaceChildren();
    sectionLabelItems = [];
    sectionLeaderItems = [];
    sectionLabelLayout = [];
    sectionGapTag = null;
    sectionGapLeader = null;
    sectionCutTag = null;
    if (!sectionPlan) return;

    const svg = svgEl("svg", { class: "p3d-a-leaders", "aria-hidden": "true" });
    ringOverlay.appendChild(svg);
    const leaderGroup = svgEl("g", {});
    svg.appendChild(leaderGroup);

    for (const ring of sectionPlan.layers) {
      const shell = sectionShellByKey.get(ring.key);
      const from = shell ? shell.from : Number.isFinite(ring.from) ? ring.from : 0;
      const to = shell ? shell.to : Number.isFinite(ring.to) ? ring.to : 40000;
      const el = document.createElement("p");
      el.className = "p3d-a-ring-label";
      el.dataset.ring = ring.key;
      const color = layerColors[ring.key] || "#8fe8e0";
      el.innerHTML =
        `<i class="p3d-a-dot" style="background:${color}"></i>` +
        `<span class="p3d-a-range mono">${ringFmt.format(from)}–${ringFmt.format(to)} km</span>` +
        ` · <b class="mono">${ringFmt.format(ring.total)}</b>`;
      ringOverlay.appendChild(el);

      const line = svgEl("polyline", { class: "p3d-a-leader" });
      const dot = svgEl("circle", { class: "p3d-a-anchor", r: "2.5" });
      leaderGroup.append(line, dot);
      sectionLabelItems.push({ el, ring, side: null });
      sectionLeaderItems.push({ ring, line, dot });
    }

    sectionGapTag = document.createElement("p");
    sectionGapTag.className = "p3d-a-gap-tag";
    sectionGapTag.innerHTML =
      `<b class="mono">0–100 km</b> · 0 个编目物体`;
    ringOverlay.appendChild(sectionGapTag);
    sectionGapLeader = svgEl("line", { class: "p3d-a-gap-leader" });
    leaderGroup.appendChild(sectionGapLeader);

    sectionCutTag = document.createElement("p");
    sectionCutTag.className = "p3d-a-cut-tag";
    ringOverlay.appendChild(sectionCutTag);

    layoutSectionLabels();
  }

  function projectSection(worldPoint) {
    const projected = worldPoint.clone().project(cameraA);
    return {
      x: ((projected.x + 1) / 2) * width,
      y: ((1 - projected.y) / 2) * height,
      visible: projected.z <= 1,
    };
  }

  function spreadLabelRows(items, minGap, top, bottom) {
    items.sort((a, b) => a.y - b.y);
    let previous = top - minGap;
    for (const item of items) {
      item.labelY = Math.max(top, item.y, previous + minGap);
      previous = item.labelY;
    }
    if (!items.length) return;
    const overflow = items[items.length - 1].labelY - bottom;
    if (overflow > 0) {
      for (const item of items) item.labelY = Math.max(top, item.labelY - overflow);
    }
  }

  function layoutSectionLabels() {
    if (mode !== "a" || !sectionPlan || width < 2 || height < 2) return;
    const compact = width < 620;
    ringOverlay.classList.toggle("is-compact", compact);
    const svg = ringOverlay.querySelector("svg.p3d-a-leaders");
    if (svg) svg.style.display = compact ? "none" : "block";

    if (sectionGapTag) sectionGapTag.hidden = compact || sectionCutDeg < 1e-6;
    if (sectionGapLeader) sectionGapLeader.style.display = compact || sectionCutDeg < 1e-6 ? "none" : "inline";
    if (sectionCutTag) sectionCutTag.hidden = compact || sectionCutDeg < 12;

    if (compact) {
      const rows = Math.ceil(sectionLabelItems.length / 2);
      for (const [index, item] of sectionLabelItems.entries()) {
        const column = index < rows ? 0 : 1;
        const row = index % rows;
        item.side = "compact";
        item.el.hidden = false;
        item.el.style.transform = "translate(-50%, -50%)";
        item.el.style.left = `${(width * (column === 0 ? 0.27 : 0.76)).toFixed(1)}px`;
        item.el.style.top = `${(height - 34 - (rows - 1 - row) * 16).toFixed(1)}px`;
      }
      for (const item of sectionLeaderItems) {
        item.line.style.display = "none";
        item.dot.style.display = "none";
      }
      sectionLabelLayout = [];
      return;
    }

    const cameraAz = Math.atan2(cameraA.position.z, cameraA.position.x);
    const LABEL_W = 124;
    const pad = 8;
    const leftEdge = pad + LABEL_W + 6;
    const rightEdge = width - pad - LABEL_W - 6;
    const leftItems = [];
    const rightItems = [];
    sectionLabelLayout = [];

    // 剖切超过半圈时，六个锚点全挤在一条细缝里：左右分列会让引线横穿整幅空白。
    // 这时改成单侧竖排（右侧），锚点取剩余扇区的平分线，六条引线像梳子一样展开。
    const singleSide = sectionCutDeg >= 180;
    const sliceMid = sectionCutRad + (Math.PI * 2 - sectionCutRad) / 2;

    for (const [index, item] of sectionLabelItems.entries()) {
      const ring = item.ring;
      const shell = sectionShellByKey.get(ring.key);
      if (!shell) continue;
      const side = singleSide ? "right" : index % 2 === 0 ? "left" : "right";
      const pair = Math.floor(index / 2);
      const offset = side === "left" ? [-0.58, 0, 0.58][pair] : [0.58, 0, -0.58][pair];
      // three 的 screen right = (sinA, 0, -cosA)，所以世界角 A+90° 才落在画面左侧。
      let angle = singleSide
        ? sliceMid
        : cameraAz + (side === "left" ? Math.PI / 2 : -Math.PI / 2) + offset;
      angle = pushAngleOutOfCut(angle, sectionCutRad);

      const mid = (shell.rIn + shell.rOut) / 2;
      const anchor = projectSection(sectionPoint(mid, angle, 0));
      item.side = side;
      item.anchor = anchor;
      item.y = anchor.y;
      (side === "left" ? leftItems : rightItems).push(item);
    }

    if (singleSide) {
      // 单侧竖排：内层在上、外层在下，六行均分，与锚点由内到外的顺序一致。
      const top = 16;
      const bottom = height - 16;
      const step = (bottom - top) / Math.max(1, rightItems.length - 1);
      rightItems.sort((a, b) => a.ring.index - b.ring.index);
      for (const [index, item] of rightItems.entries()) item.labelY = top + step * index;
    } else {
      spreadLabelRows(leftItems, 24, 14, height - 14);
      spreadLabelRows(rightItems, 24, 14, height - 14);
    }

    for (const [side, items] of [["left", leftItems], ["right", rightItems]]) {
      for (const item of items) {
        const { el, anchor } = item;
        el.hidden = false;
        el.style.transform =
          side === "left" ? "translate(0, -50%)" : "translate(-100%, -50%)";
        el.style.left = side === "left" ? `${pad}px` : `${width - pad}px`;
        el.style.top = `${item.labelY.toFixed(1)}px`;
        const edgeX = side === "left" ? leftEdge : rightEdge;
        const line = sectionLeaderItems.find((entry) => entry.ring === item.ring);
        if (line) {
          // 两段直线：锚点 → 标签边缘。中间不再折返到环外再折回，
          // 否则标签与环相切时引线会在标签底下兜一圈。
          line.line.setAttribute(
            "points",
            `${anchor.x.toFixed(1)},${anchor.y.toFixed(1)} ` +
              `${edgeX.toFixed(1)},${item.labelY.toFixed(1)}`
          );
          line.dot.setAttribute("cx", anchor.x.toFixed(1));
          line.dot.setAttribute("cy", anchor.y.toFixed(1));
          line.line.style.display = "inline";
          line.dot.style.display = "inline";
        }
        sectionLabelLayout.push({
          key: item.ring.key,
          side,
          anchor: {
            x: +anchor.x.toFixed(2),
            y: +anchor.y.toFixed(2),
            angleDeg: +((Math.atan2(anchor.y - height / 2, anchor.x - width / 2) * 180) / Math.PI).toFixed(2),
          },
          label: {
            x: side === "left" ? pad : width - pad - LABEL_W,
            y: +item.labelY.toFixed(2),
            w: LABEL_W,
            h: 18,
          },
        });
      }
    }

    // 0–100 km 空带标注：钉在切口的空扇形里（那里保证没有点），引线指回窄环。
    // 角度取被挖掉的扇形内 62%，剖切越大小标签越远离剩下的那一片。
    if (sectionGapTag && sectionCutRad > 1e-6) {
      const mid = (sectionGap.rIn + sectionGap.rOut) / 2;
      // 锚点落在剩余扇区的起点（红虚线真正开始的地方），标签压在空扇形里，
      // 引线短且始终在地球轮廓之外。
      const anchorAngle = sectionCutRad + 0.01;
      const tagAngle = Math.max(0.02, sectionCutRad * 0.5);
      const anchor = projectSection(sectionPoint(mid, anchorAngle, 0.02));
      const tagPoint = projectSection(sectionPoint(1.75, tagAngle, 0.02));
      sectionGapTag.hidden = false;
      sectionGapTag.style.left = `${Math.min(Math.max(tagPoint.x, 70), width - 70).toFixed(1)}px`;
      sectionGapTag.style.top = `${Math.min(Math.max(tagPoint.y, 12), height - 12).toFixed(1)}px`;
      if (sectionGapLeader) {
        sectionGapLeader.setAttribute("x1", anchor.x.toFixed(1));
        sectionGapLeader.setAttribute("y1", anchor.y.toFixed(1));
        sectionGapLeader.setAttribute("x2", tagPoint.x.toFixed(1));
        sectionGapLeader.setAttribute("y2", tagPoint.y.toFixed(1));
        sectionGapLeader.style.display = "inline";
      }
    }

    if (sectionCutTag && sectionCutRad > deg(12)) {
      // 放在空扇形的另一侧、更靠外，与 0–100 km 标注分开。
      const point = projectSection(sectionPoint(4.35, Math.max(0.02, sectionCutRad * 0.32), 0.02));
      sectionCutTag.textContent = `挖掉 ${Math.round(sectionCutDeg)}° 扇形`;
      sectionCutTag.hidden = false;
      sectionCutTag.style.left = `${point.x.toFixed(1)}px`;
      sectionCutTag.style.top = `${point.y.toFixed(1)}px`;
    }
  }

  function applySectionSelection() {
    for (const item of sectionLabelItems) {
      item.el.classList.toggle("is-selected", item.ring.key === selectedKey);
    }
  }

  /* ---------- 入场：L1→L6 依次淡入 ---------- */
  function entranceDurationMs() {
    return (
      ((sectionPlan ? sectionPlan.layers.length : 6) - 1) *
        sectionView.entranceLayerStepMs +
      sectionView.entranceFadeMs
    );
  }

  function skipEntrance() {
    try {
      if (new URLSearchParams(location.search).get("anim") === "0") return true;
    } catch (error) {
      // file:// 下个别浏览器拒绝 URLSearchParams 之外的读取；静默降级
    }
    return Boolean(
      typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function easeOutCubic(t) {
    const clamped = Math.max(0, Math.min(1, t));
    return 1 - Math.pow(1 - clamped, 3);
  }

  function finishEntrance(render) {
    if (anim.raf) {
      cancelAnimationFrame(anim.raf);
      anim.raf = 0;
    }
    anim.playing = false;
    anim.pending = false;
    for (const view of sectionPointViews.values()) {
      view.material.uniforms.uOpacity.value = 1;
    }
    if (render !== false) {
      layoutSectionLabels();
      requestRender();
    }
  }

  function tickEntrance(now) {
    if (!anim.playing) return;
    const elapsed = now - anim.start;
    const fade = Math.max(1, sectionView.entranceFadeMs);
    for (const item of sectionAnimations) {
      const t = easeOutCubic((elapsed - item.delay) / fade);
      item.view.material.uniforms.uOpacity.value = t;
    }
    cameraA.updateMatrixWorld();
    renderer.render(sceneA, cameraA);
    layoutSectionLabels();
    if (elapsed >= entranceDurationMs()) {
      finishEntrance();
      return;
    }
    anim.raf = requestAnimationFrame(tickEntrance);
  }

  function playEntrance() {
    if (mode !== "a" || !sectionPlan) return;
    if (!visible) {
      anim.pending = true;
      return;
    }
    anim.pending = false;
    if (skipEntrance()) {
      finishEntrance();
      return;
    }
    if (anim.raf) cancelAnimationFrame(anim.raf);
    anim.playing = true;
    anim.start = performance.now();
    prepareSectionAnimation();
    for (const view of sectionPointViews.values()) {
      view.material.uniforms.uOpacity.value = 0;
    }
    anim.raf = requestAnimationFrame(tickEntrance);
  }

  function replayEntrance() {
    if (mode !== "a") return;
    playEntrance();
  }

  const B_ARIA_LABEL = canvas.getAttribute("aria-label");
  const A_ARIA_LABEL =
    "剖面：六层环带按压缩半径套成同心圆。环里的每个点是一个编目物体：半径是它的真实高度（已分段压缩），方位是它在参考时刻的真实方位；默认挖掉方位 0–90° 的扇形，可用剖切角滑块调整。可拖动旋转、滚轮缩放。";

  function setMode(next) {
    const prev = mode;
    const nextMode = next === "c" ? "c" : next === "a" ? "a" : "b";
    if (prev === "a" && nextMode !== "a") finishEntrance(false);
    mode = nextMode;
    controls.enabled = mode === "b";
    controlsA.enabled = mode === "a";
    controlsC.enabled = mode === "c";
    ringOverlay.hidden = mode !== "a";
    canvas.setAttribute(
      "aria-label",
      mode === "a" ? A_ARIA_LABEL : mode === "c" ? C_ARIA_LABEL : B_ARIA_LABEL
    );
    if (mode === "a") {
      anim.pending = true;
      layoutSectionLabels();
      if (visible && sectionPlan) playEntrance();
    }
    // 第一次进 C：在这里把 28,055 个传播一遍（只此一次）
    if (mode === "c") {
      ensureCloudData();
      if (!cloudInteracted) fitCloudCamera();
    }
    requestRender();
  }

  /** 测试钩子：当前剖切角下每层实际可见的点数 / 三档剖切角的点数。 */
  function describeSection() {
    const visible = visibleSectionCounts();
    const shellByKey = new Map(shellsIn.map((shell) => [shell.key, shell]));
    const layers = [];
    const records = [];

    for (const view of sectionPointViews.values()) {
      const shell = shellByKey.get(view.key);
      let rMin = Infinity;
      let rMax = -Infinity;
      let inBand = true;
      for (let i = 0; i < (view.count || 0); i += 1) {
        const radius = view.radii[i];
        if (radius < rMin) rMin = radius;
        if (radius > rMax) rMax = radius;
        if (
          shell &&
          (radius < shell.rIn - 1e-6 || radius > shell.rOut + 1e-6)
        ) {
          inBand = false;
        }
        records.push({
          key: view.key,
          from: view.from,
          to: view.to,
          height: view.heights[i],
          radius,
          azimuthDeg: (view.azimuths[i] * 180) / Math.PI,
        });
      }
      layers.push({
        key: view.key,
        from: view.from,
        to: view.to,
        rIn: shell ? shell.rIn : null,
        rOut: shell ? shell.rOut : null,
        expectedRIn: sectionRadiusOfAlt(view.from),
        expectedROut: sectionRadiusOfAlt(view.to),
        entries: view.entries,
        sampled: view.count || 0,
        rMin: Number.isFinite(rMin) ? rMin : null,
        rMax: Number.isFinite(rMax) ? rMax : null,
        inBand,
      });
    }

    const totalRecords = records.length;
    const sampleStep = Math.max(1, Math.floor(totalRecords / 100));
    const samples = [];
    for (let i = 0; i < totalRecords && samples.length < 100; i += sampleStep) {
      const record = records[i];
      const shell = shellByKey.get(record.key);
      samples.push({
        ...record,
        rIn: shell ? shell.rIn : null,
        rOut: shell ? shell.rOut : null,
        pass: shell
          ? record.radius >= shell.rIn - 1e-6 && record.radius <= shell.rOut + 1e-6
          : false,
      });
    }

    let gapPoints = 0;
    for (const record of records) {
      if (record.height >= sectionGap.from && record.height < sectionGap.to) gapPoints += 1;
    }

    const boundaries = [...sectionBoundaryGroup.children].map((line) => {
      const position = line.geometry.getAttribute("position");
      const measured =
        position && position.count
          ? Math.hypot(position.getX(0), position.getZ(0))
          : null;
      return {
        alt: line.userData.boundaryAlt,
        radius: line.userData.boundaryRadius,
        measuredRadius: measured,
        dashed: Boolean(line.material && line.material.isLineDashedMaterial),
        points: position ? position.count : 0,
      };
    });

    const cameraAz = THREE.MathUtils.radToDeg(Math.atan2(cameraA.position.z, cameraA.position.x));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(cameraA.position.y / Math.max(1e-9, cameraA.position.length()))
    );

    return {
      mode,
      cutDeg: sectionCutDeg,
      cutRad: sectionCutRad,
      rendered: sectionPlan ? sectionPlan.rendered : 0,
      counts: sectionPlan ? sectionPlan.counts.slice() : [],
      tier: sectionPlan ? (sectionPlan.requested == null ? "all" : sectionPlan.requested) : null,
      visible: visible.total,
      visibleByLayer: visible.byLayer,
      cutCounts: {
        0: cutCountAt(0),
        90: cutCountAt(90),
        350: cutCountAt(350),
      },
      layers,
      boundaries,
      gap: {
        from: sectionGap.from,
        to: sectionGap.to,
        rIn: sectionGap.rIn,
        rOut: sectionGap.rOut,
        points: gapPoints,
        band: sectionGapGroup.children.length > 0,
      },
      cutLines: sectionCutGroup.children.length,
      samples,
      labels: sectionLabelLayout,
      camera: {
        azimuthDeg: cameraAz,
        elevationDeg: elevation,
        zoom: cameraA.zoom,
      },
      pointSizePx: sectionView.pointSizePx,
      pixelRatio: renderer.getPixelRatio(),
      propagationMs: cloudTiming.ms,
      propagationFailures: cloudTiming.failures,
      propagationTotal: cloudTiming.total,
      buildMs: sectionBuildMs,
      failures: sectionFailures,
      drawCalls: renderer.info.render.calls,
    };
  }

  /** 动画事实：层数、每层起跑延时、当前不透明度（测试/截图用）。 */
  function describeAnimation() {
    const opacity = [];
    for (const key of ["L1", "L2", "L3", "L4", "L5", "L6"]) {
      const view = sectionPointViews.get(key);
      opacity.push(view ? +view.material.uniforms.uOpacity.value.toFixed(4) : null);
    }
    return {
      playing: anim.playing,
      pending: anim.pending,
      durationMs: entranceDurationMs(),
      layerStepMs: sectionView.entranceLayerStepMs,
      fadeMs: sectionView.entranceFadeMs,
      elapsedMs: anim.playing ? performance.now() - anim.start : null,
      layers: sectionAnimations.length,
      opacity,
    };
  }

  /* ---------- 选层：点击 B 的切面（剖面视图不做点选） ---------- */
  let downPoint = null;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function faceTargets() {
    const targets = [];
    for (const view of shellViews.values()) targets.push(view.faceStart, view.faceEnd);
    return targets;
  }

  function onPointerDown(event) {
    downPoint = [event.clientX, event.clientY];
  }

  function onPointerUp(event) {
    if (!downPoint) return;
    const moved = Math.hypot(event.clientX - downPoint[0], event.clientY - downPoint[1]);
    downPoint = null;
    if (moved > 4 || mode !== "b") return;
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(faceTargets(), false);
    if (!hits.length) return;
    const key = hits[0].object.userData.shellKey;
    if (key && typeof options.onSelect === "function") options.onSelect(key);
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);

  /* ================================================================== *
   * C 点云
   *
   * 位置：initialize(row, ORBIT3D.fields) + stateAt(obj, baseTime)
   *       + sceneCoordinates()，baseTime 固定取 ORBIT3D.baseTime，
   *       与 02 页共用同一份 orbit3d-model.js，不用 Date.now()。
   * 传播：第一次进 C 时把 28,055 个全部算一遍（约 1 s）存进 Map，
   *       之后切档位/筛选都只读缓存，不重算。
   * 抽样：每层按 hash32(norad ^ 0x9E3779B9) 升序，名额用最大余额法分配；
   *       6 个 THREE.Points（每层一个）各用 drawRange 切前 k 个，因此
   *       7,000 必然是 14,000 的前缀，切档不洗牌。
   * ================================================================== */
  const cloudView = Object.assign(
    {
      fov: 42,
      elevationDeg: 24,
      azimuthDeg: -62,
      distance: 19.5,
      pointSize: 0.055,
      minPointPx: 1.6,
      maxPointPx: 5,
    },
    options.cloudView
  );

  const sceneC = new THREE.Scene();
  const cameraC = new THREE.PerspectiveCamera(cloudView.fov, 1, 0.1, 300);
  const cloudHome = new THREE.Vector3(
    Math.cos(deg(cloudView.azimuthDeg)) * Math.cos(deg(cloudView.elevationDeg)),
    Math.sin(deg(cloudView.elevationDeg)),
    Math.sin(deg(cloudView.azimuthDeg)) * Math.cos(deg(cloudView.elevationDeg))
  ).multiplyScalar(cloudView.distance);
  cameraC.position.copy(cloudHome);
  cameraC.lookAt(0, 0, 0);

  const controlsC = new OrbitControls(cameraC, canvas);
  controlsC.enablePan = false;
  controlsC.enableDamping = false;
  controlsC.rotateSpeed = 0.7;
  controlsC.zoomSpeed = 0.8;
  controlsC.minDistance = 7;
  controlsC.maxDistance = 70;
  controlsC.target.set(0, 0, 0);
  controlsC.enabled = false;
  controlsC.update();
  let cloudInteracted = false;
  controlsC.addEventListener("start", () => {
    cloudInteracted = true;
  });

  const cloudGroup = new THREE.Group();
  sceneC.add(cloudGroup);

  // 地球：与 02/B 同一份 NASA Blue Marble data URL
  const cloudSky = new THREE.Vector3(-0.63, 0.45, 0.69).normalize();
  const cloudTextureUrl = typeof window !== "undefined" ? window.ORBIT_EARTH : null;
  const cloudTexture = cloudTextureUrl
    ? new THREE.TextureLoader().load(cloudTextureUrl, () => requestRender())
    : null;
  if (cloudTexture) {
    cloudTexture.colorSpace = THREE.SRGBColorSpace;
    cloudTexture.anisotropy = 4;
  }
  const cloudEarth = new THREE.Mesh(
    new THREE.SphereGeometry(1, 96, 64),
    cloudTexture
      ? new THREE.MeshPhongMaterial({ map: cloudTexture, shininess: 6, specular: 0x0a1622 })
      : new THREE.MeshBasicMaterial({ color: 0x0b1c2e })
  );
  const cloudLight = new THREE.DirectionalLight(0xffffff, 1.7);
  cloudLight.position.copy(cloudSky).multiplyScalar(50);
  sceneC.add(cloudEarth, cloudLight, new THREE.AmbientLight(0x2c4358, 1.6));

  const cloudLayerViews = new Map();
  let cloudCache = null;
  let cloudCacheComplete = false;
  let cloudPlan = null;
  let cloudTiming = { ms: null, failures: 0, total: 0 };
  let cloudBuildMs = null;

  function cloudPointMaterial(color, layerKey) {
    // 外层点更大一点：透视衰减会让 GEO 的点更小，而它只有 325 个，
    // 不补一点尺寸就几乎看不见那一圈。
    const boost = { L1: 1, L2: 1, L3: 1.05, L4: 1.1, L5: 1.2, L6: 1.7 }[layerKey] || 1;
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uSize: { value: cloudView.pointSize * boost },
        uScale: { value: 800 },
        uMinPx: { value: cloudView.minPointPx },
        uMaxPx: { value: cloudView.maxPointPx },
      },
      vertexShader: `
        uniform vec3 uColor;
        uniform float uSize;
        uniform float uScale;
        uniform float uMinPx;
        uniform float uMaxPx;
        varying vec3 vColor;
        void main() {
          vColor = uColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float pixels = uSize * uScale / max(0.1, -mv.z);
          gl_PointSize = clamp(pixels, uMinPx, uMaxPx);
        }`,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float alpha = 1.0 - smoothstep(0.30, 0.50, d);
          gl_FragColor = vec4(vColor, alpha * 0.92);
          #include <colorspace_fragment>
        }`,
    });
  }

  /**
   * 传播位置并缓存：C 一次要全部 28,055 个；剖面只要抽样里的那批，
   * 所以允许传 only（只补缺失的 NORAD），先进入剖面时不用等全量传播。
   * 不带参数 = 补齐全量，之后 C 直接读缓存。
   */
  function ensureCloudData(only) {
    if (cloudCache && cloudCacheComplete) return cloudCache;
    if (!cloudCache) cloudCache = new Map();
    const started = performance.now();
    const list = Array.isArray(only)
      ? only
      : Array.isArray(options.entries)
        ? options.entries
        : [];
    const fields = options.fields;
    const baseTime = options.baseTime;
    let failures = 0;
    for (const entry of list) {
      const norad = entry.row[0];
      if (cloudCache.has(norad)) continue;
      try {
        const object = initialize(entry.row, fields);
        const state = stateAt(object, baseTime);
        if (!state) {
          failures += 1;
          continue;
        }
        cloudCache.set(norad, sceneCoordinates(state.position));
      } catch (error) {
        failures += 1;
      }
    }
    if (!Array.isArray(only)) cloudCacheComplete = true;
    cloudTiming = {
      ms: (cloudTiming.ms || 0) + (performance.now() - started),
      failures: (cloudTiming.failures || 0) + failures,
      total: cloudCache.size,
    };
    return cloudCache;
  }

  /** 竖屏时 GEP 环在水平方向会被裁掉：按宽高比把相机后退到刚好装下 7.4 R⊕。 */
  function cloudFitDistance() {
    const aspect = Math.max(1e-3, width / height);
    const half = 7.4;
    const tan = Math.tan(deg(cloudView.fov) / 2);
    return Math.max(cloudView.distance, half / (tan * Math.max(0.35, Math.min(1, aspect))));
  }

  function fitCloudCamera() {
    cameraC.position.copy(cloudHome).normalize().multiplyScalar(cloudFitDistance());
    cameraC.lookAt(0, 0, 0);
    controlsC.target.set(0, 0, 0);
    controlsC.update();
  }

  function updateCloudPointScale() {
    const scale = (height * renderer.getPixelRatio()) / (2 * Math.tan(deg(cloudView.fov) / 2));
    for (const view of cloudLayerViews.values()) {
      view.material.uniforms.uScale.value = scale;
    }
  }

  /** 把抽样计划写进六层 Points：每层一个 buffer，drawRange 切前 k 个。 */
  function applyCloudPlan(plan) {
    cloudPlan = plan;
    if (!plan) return;
    const cache = ensureCloudData();
    const started = performance.now();
    for (const layer of plan.layers) {
      let view = cloudLayerViews.get(layer.key);
      if (!view) {
        const geometry = new THREE.BufferGeometry();
        const positions = new THREE.BufferAttribute(new Float32Array(layer.entries.length * 3), 3);
        geometry.setAttribute("position", positions);
        const material = cloudPointMaterial(layerColors[layer.key] || "#8fe8e0", layer.key);
        const points = new THREE.Points(geometry, material);
        points.frustumCulled = false;
        points.renderOrder = 3;
        cloudGroup.add(points);
        view = { key: layer.key, geometry, material, points, rendered: 0 };
        cloudLayerViews.set(layer.key, view);
      }
      let attribute = view.geometry.getAttribute("position");
      if (attribute.count !== layer.entries.length) {
        attribute = new THREE.BufferAttribute(new Float32Array(layer.entries.length * 3), 3);
        view.geometry.setAttribute("position", attribute);
      }
      const array = attribute.array;
      for (let i = 0; i < layer.entries.length; i += 1) {
        const coord = cache.get(layer.entries[i].row[0]);
        const offset = i * 3;
        if (coord) {
          array[offset] = coord[0];
          array[offset + 1] = coord[1];
          array[offset + 2] = coord[2];
        } else {
          array[offset] = 0;
          array[offset + 1] = 0;
          array[offset + 2] = 0;
        }
      }
      attribute.needsUpdate = true;
      view.geometry.setDrawRange(0, layer.count);
      view.geometry.computeBoundingSphere();
      view.rendered = layer.count;
    }
    updateCloudPointScale();
    cloudBuildMs = performance.now() - started;
    requestRender();
  }

  function describeCloud() {
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(cameraC.position.z, cameraC.position.x));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(cameraC.position.y / Math.max(1e-9, cameraC.position.length()))
    );
    return {
      mode,
      tier: cloudPlan ? (cloudPlan.requested == null ? "all" : cloudPlan.requested) : null,
      counts: cloudPlan ? cloudPlan.counts.slice() : [],
      layerTotals: cloudPlan ? cloudPlan.layers.map((layer) => layer.total) : [],
      rendered: cloudPlan ? cloudPlan.rendered : 0,
      norads: cloudPlan
        ? cloudPlan.layers.flatMap((layer) => layer.entries.map((entry) => entry.row[0]))
        : [],
      forcedIncluded: cloudPlan ? cloudPlan.forcedIncluded : false,
      cacheSize: cloudCache ? cloudCache.size : 0,
      propagationMs: cloudTiming.ms,
      propagationFailures: cloudTiming.failures,
      propagationTotal: cloudTiming.total,
      buildMs: cloudBuildMs,
      camera: {
        azimuthDeg: azimuth,
        elevationDeg: elevation,
        distance: cameraC.position.length(),
      },
      fov: cloudView.fov,
      pointSize: cloudView.pointSize,
      minPointPx: cloudView.minPointPx,
      pixelRatio: renderer.getPixelRatio(),
      drawCalls: renderer.info.render.calls,
    };
  }

  /** 某个 NORAD 在 C 里实际写入 buffer 的三维坐标（Earth 单位）。 */
  function cloudPositionOf(norad) {
    if (!cloudCache) return null;
    const coord = cloudCache.get(Number(norad));
    return coord ? coord.slice() : null;
  }

  const C_ARIA_LABEL =
    "C 点云：28,055 个编目物体按 SGP4 在 2026-12-07 06:00 UTC 的位置放回地球周围，颜色表示所在的近地点层，点数为抽样。可拖动旋转、滚轮缩放。";


  let width = 1;
  let height = 1;
  let visible = false;
  let raf = 0;

  function requestRender() {
    if (!visible) return;
    if (anim.playing) return;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!visible) return;
      if (mode === "c") {
        cameraC.updateMatrixWorld();
        cloudLight.position
          .copy(cloudSky)
          .transformDirection(cameraC.matrixWorld)
          .multiplyScalar(50);
        renderer.render(sceneC, cameraC);
      } else if (mode === "a") {
        cameraA.updateMatrixWorld();
        renderer.render(sceneA, cameraA);
        layoutSectionLabels();
      } else {
        // 光随相机转：太阳方向固定在"屏幕空间"，和 02 页一致，任何视角都不会整球全黑
        sunLight.position.copy(sun).transformDirection(camera.matrixWorld).multiplyScalar(50);
        renderer.render(scene, camera);
      }
      if (typeof options.onRender === "function") options.onRender();
    });
  }

  /** 一个地球半径在屏幕上占多少 CSS px（验证壳厚像素时用）。 */
  function pixelsPerUnit() {
    return (height / Math.max(1e-6, camera.top - camera.bottom)) * camera.zoom;
  }

  /**
   * 剖面的正交取景：统一比例尺装下半径 5 的斜圆环，左右留出标签列。
   * 与 B 的 resize 完全分开，B 的 halfShort 公式不受影响。
   */
  function resizeA() {
    // 窄屏没有左右引线标签（改成底部两列），不必留 124 px 的边距：把环放大。
    const compact = width < 620;
    const halfWidth = compact ? 5.5 : sectionView.halfWidth;
    const scale = Math.max(
      halfWidth / Math.max(1, width / 2),
      sectionView.halfHeight / Math.max(1, height / 2)
    );
    cameraA.right = scale * (width / 2);
    cameraA.left = -cameraA.right;
    cameraA.top = scale * (height / 2);
    cameraA.bottom = -cameraA.top;
    cameraA.updateProjectionMatrix();
  }

  function resize() {
    const nextWidth = Math.max(1, host.clientWidth);
    const nextHeight = Math.max(1, host.clientHeight);
    if (nextWidth === width && nextHeight === height && renderer.domElement.width > 1) return;
    width = nextWidth;
    height = nextHeight;
    const aspect = width / height;
    camera.right = cut.halfShort * Math.max(1, aspect);
    camera.top = cut.halfShort * Math.max(1, 1 / aspect);
    camera.left = -camera.right;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    resizeA();
    cameraC.aspect = width / height;
    cameraC.updateProjectionMatrix();
    if (!cloudInteracted) fitCloudCamera();
    renderer.setSize(width, height, false);
    updateCloudPointScale();
    updateSectionPointScale();
    // 点的屏幕尺寸固定，不随取景缩放；只需把标签重新排到新的边距里。
    layoutSectionLabels();
    requestRender();
  }

  const observer = new ResizeObserver(() => resize());
  observer.observe(host);
  controls.addEventListener("change", () => {
    updateSilhouette();
    requestRender();
  });
  controlsA.addEventListener("change", () => {
    layoutSectionLabels();
    requestRender();
  });

  /* ---------- 对外接口 ---------- */
  return {
    canvas,
    scene,
    camera,
    renderer,

    show() {
      visible = true;
      resize();
      updateSilhouette();
      if (mode === "a" && anim.pending && sectionPlan) playEntrance();
      else requestRender();
    },

    hide() {
      finishEntrance(false);
      visible = false;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    },

    resize,

    resetView() {
      if (mode === "c") {
        cloudInteracted = false;
        fitCloudCamera();
        requestRender();
        return;
      }
      if (mode === "a") {
        cameraA.position.copy(sectionHome);
        cameraA.zoom = 1;
        cameraA.up.set(0, 1, 0);
        cameraA.lookAt(0, 0, 0);
        cameraA.updateProjectionMatrix();
        controlsA.target.set(0, 0, 0);
        controlsA.update();
        layoutSectionLabels();
        requestRender();
        return;
      }
      camera.position.copy(home);
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      controls.update();
      updateSilhouette();
      requestRender();
    },

    setMode,

    setSelected(key) {
      selectedKey = key;
      drawSelection();
      applySectionSelection();
    },

    setSectionPlan(plan) {
      applySectionPlan(plan);
    },

    setSectionCut(value) {
      setSectionCut(value);
    },

    setCloudPlan(plan) {
      applyCloudPlan(plan);
    },

    describeCloud,

    describeSection,

    cloudPositionOf,

    describeAnimation,

    replayEntrance,

    setShells(shells) {
      for (const shell of shells) {
        const view = shellViews.get(shell.key);
        if (!view) continue;
        view.shell = shell;
        view.faceMaterial.opacity = faceOpacity(shell.alpha);
        view.surfaceMaterial.opacity = surfaceOpacity(shell.alpha);
      }
      drawSelection();
    },

    setGeo(geo) {
      const had = Boolean(geoState.line);
      if (geo && geo.count > 0 && !had) {
        ensureGeoRing();
      } else if (geo && geo.count > 0 && geoState.line) {
        geoState.material.opacity = 0.55 + 0.45 * Math.min(1, geo.share || 1);
      } else if ((!geo || !geo.count) && geoState.line) {
        accentGroup.remove(geoState.line);
        geoState.line.geometry.dispose();
        geoState.line.material.dispose();
        geoState.line = null;
      }
      requestRender();
    },

    render: requestRender,

    /** 重建场景内容（context lost/restored 后调用），renderer 与上下文保持不变。 */
    rebuild() {
      drawSelection();
      if (sectionPlan) {
        rebuildSectionStatic();
        applySectionPlan(sectionPlan);
      }
      resize();
      updateSilhouette();
      requestRender();
    },

    /** 把球面上的点投影到画布 CSS 像素，图注用它钉在接缝上。 */
    project(radius, phiDeg, thetaDeg) {
      const phi = deg(phiDeg);
      const theta = deg(thetaDeg);
      const point = new THREE.Vector3(
        -Math.cos(phi) * Math.cos(theta) * radius,
        Math.sin(theta) * radius,
        Math.sin(phi) * Math.cos(theta) * radius
      );
      point.project(camera);
      return {
        x: ((point.x + 1) / 2) * width,
        y: ((1 - point.y) / 2) * height,
        behind: point.z > 1,
      };
    },

    /** 把相机放到指定方位角/仰角（测试与相机对比图用）。 */
    setOrientation(azimuthDeg, elevationDeg) {
      camera.position.set(
        -Math.cos(deg(azimuthDeg)) * Math.cos(deg(elevationDeg)),
        Math.sin(deg(elevationDeg)),
        Math.sin(deg(azimuthDeg)) * Math.cos(deg(elevationDeg))
      ).multiplyScalar(48);
      camera.lookAt(0, 0, 0);
      controls.target.set(0, 0, 0);
      controls.update();
      updateSilhouette();
      requestRender();
    },

    /** 给测试看的场景事实：切口角度、壳半径、相机方位，全部从真几何里读。 */
    describe() {
      const azimuth = THREE.MathUtils.radToDeg(Math.atan2(camera.position.z, -camera.position.x));
      const elevation = THREE.MathUtils.radToDeg(
        Math.asin(camera.position.y / camera.position.length())
      );
      const shells = [];
      for (const view of shellViews.values()) {
        const params = view.outer.geometry.parameters;
        shells.push({
          key: view.shell.key,
          rIn: view.shell.rIn,
          rOut: view.shell.rOut,
          phiStartDeg: THREE.MathUtils.radToDeg(params.phiStart),
          phiLengthDeg: THREE.MathUtils.radToDeg(params.phiLength),
          faceStartHalf: view.faceStart.geometry.attributes.position.count,
        });
      }
      return {
        camera: { azimuthDeg: azimuth, elevationDeg: elevation, zoom: camera.zoom },
        solidStartDeg: THREE.MathUtils.radToDeg(solidStart),
        solidLengthDeg: THREE.MathUtils.radToDeg(solidLength),
        pixelsPerUnit: pixelsPerUnit(),
        shells,
        meshes: scene.children.reduce((sum, group) => sum + group.children.length, 0),
      };
    },

    stats() {
      let geometries = 0;
      let materials = 0;
      const seenGeometry = new Set();
      const seenMaterial = new Set();
      scene.traverse((object) => {
        if (object.geometry && !seenGeometry.has(object.geometry)) {
          seenGeometry.add(object.geometry);
          geometries += 1;
        }
        const material = object.material;
        if (!material) return;
        for (const item of Array.isArray(material) ? material : [material]) {
          if (seenMaterial.has(item)) continue;
          seenMaterial.add(item);
          materials += 1;
        }
      });
      return {
        geometries,
        materials,
        memoryGeometries: renderer.info.memory.geometries,
        memoryTextures: renderer.info.memory.textures,
        drawCalls: renderer.info.render.calls,
      };
    },

    dispose() {
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointermove", onPointerMoveA);
      canvas.removeEventListener("pointerleave", onPointerLeaveA);
      controls.dispose();
      controlsA.dispose();
      controlsC.dispose();
      scene.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          for (const item of Array.isArray(object.material) ? object.material : [object.material]) item.dispose();
        }
      });
      sceneA.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          for (const item of Array.isArray(object.material) ? object.material : [object.material]) item.dispose();
        }
      });
      sceneC.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          for (const item of Array.isArray(object.material) ? object.material : [object.material]) item.dispose();
        }
      });
      if (ringOverlay.parentNode) ringOverlay.parentNode.removeChild(ringOverlay);
      renderer.dispose();
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };
}
