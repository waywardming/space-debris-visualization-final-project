/**
 * 04 竖向剖面 · 三套三维视图（ESM 入口，由 esbuild 打成 IIFE）。
 *
 * 只 import three、OrbitControls、orbit3d-model.js——与 02 页共用同一套
 * EQUATOR_KM / initialize / stateAt / sceneCoordinates，传播结果同源。
 *
 * 三个 scene 共用一个 WebGLRenderer / canvas / 上下文，切视图只换 render()：
 *   A 环形：95 个高度 bin 绕成六环，柱高 = (count/全局 max)^(1/3)；
 *   B 壳层点云：7 条边界线 + 真实高度的点云，没有壳面；
 *   C 水平堆叠：地球穹顶在底部，六块同半径的板从下往上叠。
 *
 * 本模块不做页面布局、不读 URL，只负责“给一块 host，画出来、能转、能选层”。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EQUATOR_KM, initialize, stateAt, sceneCoordinates } from "./orbit3d-model.js";

export const version = "2.0.0";

/** 统计用来给测试做“上下文只建一次”的硬证据。 */
let rendererCount = 0;
export function contextsCreated() {
  return rendererCount;
}

/** 参考时刻的瞬时位置（Earth 单位）。 */
export function propagate(row, fields, time) {
  const object = initialize(row, fields);
  const state = stateAt(object, time);
  return state ? sceneCoordinates(state.position) : null;
}

const deg = THREE.MathUtils.degToRad;
const TAU = Math.PI * 2;
const SHELL_KEYS = ["L1", "L2", "L3", "L4", "L5", "L6"];
const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(name, attrs) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
  return node;
}

function disposeGroup(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    if (child.geometry) child.geometry.dispose();
  }
}

function normalizeAngle(angle) {
  let value = angle % TAU;
  if (value < 0) value += TAU;
  return value;
}

function easeOutCubic(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function barHeightOf(count, maxBin, barMaxWorld, minWorld, power) {
  if (!(count > 0)) return 0;
  const ratio = maxBin > 0 ? count / maxBin : 0;
  const raw = ratio > 0 ? Math.pow(ratio, Number.isFinite(power) ? power : 1 / 3) * barMaxWorld : 0;
  return Math.max(raw, minWorld || 0);
}

/**
 * 切口里的半圆盘（B 的地球切面）。phiDeg 是切面所在方位角；
 * solidSign = +1 表示实体在 φ 增大一侧（start 面），-1 表示实体在 φ 减小一侧。
 * 返回的法线统一指向切口空腔。
 */
function halfAnnulus(rIn, rOut, phiDeg, solidSign, segments) {
  const phi = deg(phiDeg);
  const u = new THREE.Vector3(-Math.cos(phi), 0, Math.sin(phi));
  const v = new THREE.Vector3(0, 1, 0);
  const tangent = new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi));
  const normal = tangent.clone().multiplyScalar(solidSign);
  const offset = normal.clone().multiplyScalar(0.0012);
  const count = Math.max(8, segments || 72);
  const positions = new Float32Array((count + 1) * 2 * 3);
  const inner = new THREE.Vector3();
  const outer = new THREE.Vector3();
  for (let i = 0; i <= count; i += 1) {
    const theta = -Math.PI / 2 + (i / count) * Math.PI;
    inner
      .copy(u)
      .multiplyScalar(Math.cos(theta) * rIn)
      .addScaledVector(v, Math.sin(theta) * rIn)
      .add(offset);
    outer
      .copy(u)
      .multiplyScalar(Math.cos(theta) * rOut)
      .addScaledVector(v, Math.sin(theta) * rOut)
      .add(offset);
    positions.set([inner.x, inner.y, inner.z], i * 2 * 3);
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

/** 切面上的一段半圆弧线（B 的切口边缘）。 */
function arcLine(radius, phiDeg, material) {
  const phi = deg(phiDeg);
  const u = new THREE.Vector3(-Math.cos(phi), 0, Math.sin(phi));
  const v = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi)).multiplyScalar(0.0022);
  const points = [];
  for (let i = 0; i <= 72; i += 1) {
    const theta = -Math.PI / 2 + (i / 72) * Math.PI;
    points.push(
      u
        .clone()
        .multiplyScalar(Math.cos(theta) * radius)
        .addScaledVector(v, Math.sin(theta) * radius)
        .add(normal)
    );
  }
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
}

export function create(host, options = {}) {
  /* ------------------------------------------------------------------ *
   * 共享设置
   * ------------------------------------------------------------------ */
  const cut = Object.assign(
    // halfShort 6.2：相机从切口平分线偏 35° 后，半径 5.0 的最外半弧在屏幕上
    // 斜过来，横向跨度超出原来的 5.02，会从右下角跑出画布。放大到 6.2 才能
    // 把七条半弧完整装进画面。
    { startDeg: 0, endDeg: 90, azimuthDeg: 45, elevationDeg: 50, halfShort: 6.2 },
    options.cut
  );
  const shellsIn = Array.isArray(options.shells) ? options.shells : [];
  const shellBounds = new Map();
  const fallbackBounds = {
    L1: [100, 400],
    L2: [400, 600],
    L3: [600, 900],
    L4: [900, 2000],
    L5: [2000, 21000],
    L6: [21000, 40000],
  };
  for (const key of SHELL_KEYS) shellBounds.set(key, fallbackBounds[key]);
  for (const shell of shellsIn) {
    if (Number.isFinite(shell.from) && Number.isFinite(shell.to)) {
      shellBounds.set(shell.key, [shell.from, shell.to]);
    }
  }

  const radiusOfAlt =
    typeof options.radiusOfAlt === "function"
      ? options.radiusOfAlt
      : typeof options.section === "object" && typeof options.section.radiusOfAlt === "function"
        ? options.section.radiusOfAlt
        : (alt) => 1 + (alt / 40000) * 4;

  const boundaryAlts = Array.isArray(options.boundaryAlts)
    ? options.boundaryAlts
    : [100, 400, 600, 900, 2000, 21000, 40000];

  const layerColors = options.layerColors || {};

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  rendererCount += 1;
  // C 的地球穹顶要用一个世界坐标裁切面把插进 L1 的顶盖裁掉；
  // 只有地球材质挂了 clippingPlanes，A/B 不受影响。
  renderer.localClippingEnabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = "p3d-webgl";
  canvas.tabIndex = 0;
  host.appendChild(canvas);

  let width = 1;
  let height = 1;
  let visible = false;
  let raf = 0;
  let mode = options.mode === "a" || options.mode === "c" ? options.mode : "b";
  let selectedKey = options.selected || null;

  const anim = { playing: false, pending: false, start: 0, raf: 0 };

  function renderNow() {
    if (!visible) return;
    if (mode === "c") {
      cameraC.updateMatrixWorld();
      stackLight.position.copy(stackSky).transformDirection(cameraC.matrixWorld).multiplyScalar(90);
      renderer.render(sceneC, cameraC);
    } else if (mode === "a") {
      cameraA.updateMatrixWorld();
      renderer.render(sceneA, cameraA);
      layoutRingLabels();
      updateRingTopLabels();
    } else {
      camera.updateMatrixWorld();
      sunLight.position.copy(sun).transformDirection(camera.matrixWorld).multiplyScalar(60);
      renderer.render(scene, camera);
    }
    if (typeof options.onRender === "function") options.onRender();
  }

  function requestRender() {
    if (!visible || anim.playing || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      renderNow();
    });
  }

  const sun = new THREE.Vector3(-0.63, 0.45, 0.69).normalize();
  const earthMapUrl = typeof window !== "undefined" ? window.ORBIT_EARTH : null;
  const earthTexture = earthMapUrl
    ? new THREE.TextureLoader().load(earthMapUrl, () => requestRender())
    : null;
  if (earthTexture) {
    earthTexture.colorSpace = THREE.SRGBColorSpace;
    earthTexture.anisotropy = 4;
    // 球面 UV 在经度 0° 处有接缝；完整球（B 开口 0°）正视时最明显。
    earthTexture.wrapS = THREE.RepeatWrapping;
  }

  /* ================================================================== *
   * B：边界线 + 点云（没有壳面）
   * ================================================================== */
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 160);
  let bCutDeg = Math.max(
    0,
    Math.min(
      350,
      Number.isFinite(options.bCutDeg) ? options.bCutDeg : cut.endDeg - cut.startDeg
    )
  );
  let bCutRad = deg(bCutDeg);
  // B 的相机默认从切面平分线再偏 35°，不要正对切面：
  // 开口 180° 时一侧露出平面切面（半圆盘），另一侧露出点云的外曲面，
  // 半球才不会读成整个球。取 −35°，让外曲面落在画面左侧、切面落在右侧。
  const B_CAMERA_SKEW = deg(-35);
  /**
   * B 的默认相机方位：两块切面法线的角平分方向，再偏 35°。
   * 切面在 φ=0 与 φ=cut 处，法线分别指向 90° 与 (90°−cut)；
   * cut=180° 时两法线相反、切面共面，取法线方向 90° 再偏 35°。
   * 开口 0°（完整球）没有切面，保持正视角 90°。
   */
  function bCameraAzimuth() {
    if (bCutDeg < 1e-6) return deg(90);
    let base;
    if (Math.abs(bCutDeg - 180) < 1e-6) {
      base = Math.PI / 2;
    } else {
      const n0 = Math.PI / 2;
      const n1 = normalizeAngle(Math.PI / 2 - bCutRad);
      const diff = ((n1 - n0 + Math.PI * 3) % TAU) - Math.PI;
      base = normalizeAngle(n0 + diff / 2);
    }
    return normalizeAngle(base + B_CAMERA_SKEW);
  }
  function bCameraPosition() {
    const az = bCameraAzimuth();
    const el = deg(cut.elevationDeg);
    return new THREE.Vector3(
      -Math.cos(az) * Math.cos(el),
      Math.sin(el),
      Math.sin(az) * Math.cos(el)
    ).multiplyScalar(48);
  }
  let bInteracted = false;
  camera.position.copy(bCameraPosition());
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
  controls.addEventListener("start", () => {
    bInteracted = true;
  });

  const sunLight = new THREE.DirectionalLight(0xffffff, 1.75);
  sunLight.position.copy(sun).multiplyScalar(60);
  scene.add(sunLight, new THREE.AmbientLight(0x2c4358, 2.2));

  const bEarthGroup = new THREE.Group();
  const bBoundaryGroup = new THREE.Group();
  const bCutGroup = new THREE.Group();
  const bPointGroup = new THREE.Group();
  scene.add(bEarthGroup, bBoundaryGroup, bCutGroup, bPointGroup);

  const bBoundaryViews = [];
  const bCutLines = [];

  /**
   * 环上的半圆弧：phiDeg 是切面方位角，theta 从 -90° 到 +90°。
   *
   * 七条边界线的环平面 = 赤道面（y = 0），与最外面那圈环带同一平面，所以
   * 它们是一组同心、同平面的环。u 与 w 都是水平向量：u 指向切口方向、
   * w = u × ŷ 是同一平面内与它垂直的方向；两者张成 y = 0。
   *
   * 注意：相机仰角只有 14°，所以赤道面上的圆会被压成扁椭圆。这是刻意的
   * ——环必须跟数据盘（GEO/MEO 点构成的扁平带）在同一平面上，才不会读成
   * “立起来的、与数据面垂直的另一套圈”。
   */
  function bFaceArcPoints(radius, phiDeg, segments) {
    const phi = deg(phiDeg);
    const u = new THREE.Vector3(-Math.cos(phi), 0, Math.sin(phi));
    const w = new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi));
    // 偏移沿环平面法线（+Y），避免与点云/地球切面 z-fighting。
    const offset = new THREE.Vector3(0, 0.002, 0);
    const count = Math.max(12, segments || 96);
    const points = [];
    for (let i = 0; i <= count; i += 1) {
      const theta = -Math.PI / 2 + (i / count) * Math.PI;
      points.push(
        u
          .clone()
          .multiplyScalar(Math.cos(theta) * radius)
          .addScaledVector(w, Math.sin(theta) * radius)
          .add(offset)
      );
    }
    return points;
  }

  function bBoundaryArcs(radius) {
    // 0°（完整球）用左右两条半圆弧拼成整圆；一旦有开口，只画 φ=cutDeg
    // 这一条保留侧的切口半弧。若继续画 φ=0 的另一条，两条弧又会拼成整圆，
    // 静止画面看起来还是"没切"。
    const phis = bCutRad < 1e-6 ? [0, 180] : [bCutDeg];
    return phis.map((phi) => bFaceArcPoints(radius, phi, 90));
  }

  function boundaryLayersFor(index) {
    if (index === 0) return ["L1"];
    if (index === boundaryAlts.length - 1) return ["L6"];
    return [SHELL_KEYS[index - 1], SHELL_KEYS[index]];
  }

  /**
   * B 的全部静态几何：地球半球（含暗色切面与边缘线）、7 条边界线、2 条切口径向线。
   * 切口 [0, cutDeg) 被拿掉；cutDeg = 0 时是完整球，180 时是正对相机的半球，
   * 350 时只剩 350°–360° 的一薄片。
   */
  function rebuildBScene() {
    disposeGroup(bEarthGroup);
    disposeGroup(bBoundaryGroup);
    disposeGroup(bCutGroup);
    bBoundaryViews.length = 0;
    bCutLines.length = 0;

    // 地球：方位角范围 [cutDeg, 360]；切面是两块半圆盘，暗色、低透明度、不写深度，
    // 后面的点仍然透得出来。
    const surface = new THREE.Mesh(
      new THREE.SphereGeometry(1, 128, 80, bCutRad, TAU - bCutRad),
      earthTexture
        ? new THREE.MeshPhongMaterial({ map: earthTexture, shininess: 4, specular: 0x0a1622 })
        : new THREE.MeshBasicMaterial({ color: 0x0b1c2e })
    );
    bEarthGroup.add(surface);

    if (bCutRad > 1e-6) {
      const faceMaterial = new THREE.MeshBasicMaterial({
        color: 0x162c40,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      bEarthGroup.add(
        new THREE.Mesh(halfAnnulus(0, 1, bCutDeg, 1, 64), faceMaterial),
        new THREE.Mesh(halfAnnulus(0, 1, 0, -1, 64), faceMaterial)
      );
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: 0x8fe8e0,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
      });
      bEarthGroup.add(arcLine(1.0015, bCutDeg, edgeMaterial), arcLine(1.0015, 0, edgeMaterial));
    }

    // 7 条边界线：与点云同一个半径函数，画在切口平面上，切口内不画。
    // 虚实比从 0.07/0.055 提到 0.13/0.045：GEO 只有 325 个点、点径 1.7 px，
    // 稀疏到会被读成“另一条虚线”。边界必须长得像线（长划短缝），
    // 才能和数据点组成的环分开；最外那条再亮一档，当取景框用。
    for (const [index, alt] of boundaryAlts.entries()) {
      const radius = radiusOfAlt(alt);
      const outermost = index === boundaryAlts.length - 1;
      const material = new THREE.LineDashedMaterial({
        color: outermost ? 0xa8c8e8 : 0x7d9dbe,
        transparent: true,
        opacity: outermost ? 0.95 : 0.8,
        dashSize: 0.13,
        gapSize: 0.045,
        depthTest: false,
      });
      const lines = bBoundaryArcs(radius).map((points) => {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
        line.computeLineDistances();
        line.renderOrder = 5;
        line.userData = { alt, radius, layers: boundaryLayersFor(index) };
        bBoundaryGroup.add(line);
        return line;
      });
      bBoundaryViews.push({
        alt,
        radius,
        layers: boundaryLayersFor(index),
        line: lines[0],
        lines,
        material,
      });
    }

    // 两条切口径向切线：从地球外缘指向最外层边界线。
    // 180° 时不画：此时 [0, cutDeg] 的两条线正好共线，拼成一条横贯画面的
    // 直径亮线，读者会把它当成扫描线或画框，而不是切口边界。180° 的切口
    // 已经由"只在一侧的七条开放半弧 + 被裁掉一半的点云"表达清楚。
    const bRadialCollinear = Math.abs(bCutDeg - 180) < 1e-6;
    if (bCutRad > 1e-6 && !bRadialCollinear) {
      const outer = radiusOfAlt(boundaryAlts[boundaryAlts.length - 1]);
      const material = new THREE.LineBasicMaterial({
        color: 0xd8fff9,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
      });
      for (const phiDeg of [0, bCutDeg]) {
        const angle = deg(phiDeg);
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(-Math.cos(angle), 0, Math.sin(angle)),
            new THREE.Vector3(-Math.cos(angle) * outer, 0, Math.sin(angle) * outer),
          ]),
          material
        );
        line.renderOrder = 6;
        bCutGroup.add(line);
        bCutLines.push(line);
      }
    }
  }

  const bShells = new Map();
  for (const key of SHELL_KEYS) {
    const bounds = shellBounds.get(key);
    bShells.set(key, { key, from: bounds[0], to: bounds[1] });
  }

  function bPointMaterial(key) {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(layerColors[key] || "#8fe8e0") },
        uOpacity: { value: 1 },
        uSizePx: { value: 1.7 * renderer.getPixelRatio() },
        uCutRad: { value: bCutRad },
      },
      vertexShader: `
        uniform float uOpacity;
        uniform float uSizePx;
        uniform float uCutRad;
        varying float vAlpha;
        void main() {
          float angle = atan(position.z, -position.x);
          if (angle < 0.0) angle += 6.28318530718;
          float hidden = (uCutRad > 0.0001 && angle < uCutRad) ? 1.0 : 0.0;
          vAlpha = uOpacity * (1.0 - hidden);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSizePx;
        }`,
      fragmentShader: `
        varying float vAlpha;
        uniform vec3 uColor;
        void main() {
          if (vAlpha < 0.002) discard;
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float edge = smoothstep(0.5, 0.32, d);
          gl_FragColor = vec4(uColor, vAlpha * edge);
          #include <colorspace_fragment>
        }`,
    });
  }

  const bPointViews = new Map();
  let bPlan = null;
  let bFailures = 0;
  let bBuildMs = null;
  let cloudCache = null;
  let cloudCacheComplete = false;
  let cloudTiming = { ms: null, failures: 0, total: 0 };

  /**
   * 传播位置并缓存。参数 only 只补缺失的 NORAD；不传 = 全量。
   * B 只算当前抽样，C 共用同一份缓存，切档不重算已经算过的。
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

  function applyBPlan(plan) {
    bPlan = plan;
    if (!plan) return;
    const flat = [];
    for (const layer of plan.layers) for (const entry of layer.entries) flat.push(entry);
    const cache = ensureCloudData(flat);
    const started = performance.now();
    bFailures = 0;

    for (const layer of plan.layers) {
      const bounds = bShells.get(layer.key) || { from: 0, to: 0 };
      const size = layer.entries.length;
      const positions = new Float32Array(size * 3);
      const heights = new Float32Array(size);
      const radii = new Float32Array(size);
      const azimuths = new Float32Array(size);
      let count = 0;

      for (const entry of layer.entries) {
        const coord = cache.get(entry.row[0]);
        if (!coord) {
          bFailures += 1;
          continue;
        }
        const height = Number.isFinite(entry.height) ? entry.height : bounds.from;
        const radius = radiusOfAlt(height);
        const length = Math.hypot(coord[0], coord[1], coord[2]);
        const offset = count * 3;
        if (length > 1e-9) {
          positions[offset] = (coord[0] / length) * radius;
          positions[offset + 1] = (coord[1] / length) * radius;
          positions[offset + 2] = (coord[2] / length) * radius;
        }
        heights[count] = height;
        radii[count] = radius;
        azimuths[count] = normalizeAngle(Math.atan2(coord[2], -coord[0]));
        count += 1;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setDrawRange(0, count);
      geometry.computeBoundingSphere();

      let view = bPointViews.get(layer.key);
      if (!view) {
        const material = bPointMaterial(layer.key);
        const points = new THREE.Points(geometry, material);
        points.frustumCulled = false;
        points.renderOrder = 4;
        points.userData.layerKey = layer.key;
        bPointGroup.add(points);
        view = { key: layer.key, material, points, geometry };
        bPointViews.set(layer.key, view);
      } else {
        view.points.geometry.dispose();
        view.points.geometry = geometry;
        view.geometry = geometry;
      }
      view.count = count;
      view.entries = size;
      view.from = bounds.from;
      view.to = bounds.to;
      view.heights = heights;
      view.radii = radii;
      view.azimuths = azimuths;
      view.points.visible = true;
    }

    const live = new Set(plan.layers.map((layer) => layer.key));
    for (const [key, view] of bPointViews) {
      if (!live.has(key)) view.points.visible = false;
    }

    updateBPointScale();
    applyBSelection();
    bBuildMs = performance.now() - started;
    requestRender();
  }

  function updateBPointScale() {
    const px = 1.7 * renderer.getPixelRatio();
    for (const view of bPointViews.values()) view.material.uniforms.uSizePx.value = px;
  }

  function applyBSelection() {
    for (const view of bPointViews.values()) {
      const full = !selectedKey || view.key === selectedKey;
      // 选中层不再顶到 1.0：全部点数时层内点互相叠加，1.0 会把中心糊成白斑。
      // 未选中层从 0.2 提到 0.5，保证"其余层还在"这件事看得见，但仍是背景。
      view.material.uniforms.uOpacity.value = full ? 0.95 : 0.38;
    }
    for (const boundary of bBoundaryViews) {
      const on = !selectedKey || boundary.layers.includes(selectedKey);
      boundary.material.opacity = selectedKey ? (on ? 0.9 : 0.3) : 0.7;
    }
    requestRender();
  }

  function bCutCountAt(value) {
    const cut = deg(value);
    let total = 0;
    for (const view of bPointViews.values()) {
      for (let i = 0; i < (view.count || 0); i += 1) {
        if (!(cut > 1e-6 && view.azimuths[i] < cut)) total += 1;
      }
    }
    return total;
  }

  /**
   * B 的开口角：只改几何与 shader 的 uniform，不重算任何点的位置。
   * 0° = 完整球，180° = 半球，350° = 只剩 350°–360° 的一小片。
   */
  function setBCut(value) {
    const next = Math.max(0, Math.min(350, Number.isFinite(value) ? value : 180));
    if (Math.abs(next - bCutDeg) < 1e-9) {
      requestRender();
      return;
    }
    bCutDeg = next;
    bCutRad = deg(next);
    for (const view of bPointViews.values()) view.material.uniforms.uCutRad.value = bCutRad;
    rebuildBScene();
    applyBSelection();
    // 用户没手动转过视角时，相机跟着开口转到正对切面；转动过就尊重用户。
    if (!bInteracted) {
      camera.position.copy(bCameraPosition());
      camera.lookAt(0, 0, 0);
      controls.target.set(0, 0, 0);
      controls.update();
    }
    requestRender();
  }

  function describeBPoints() {
    const layers = [];
    const records = [];
    let total = 0;
    for (const key of SHELL_KEYS) {
      const view = bPointViews.get(key);
      if (!view) continue;
      total += view.count;
      const rIn = radiusOfAlt(view.from);
      const rOut = radiusOfAlt(view.to);
      let pass = true;
      for (let i = 0; i < view.count; i += 1) {
        if (view.radii[i] < rIn - 1e-6 || view.radii[i] > rOut + 1e-6) pass = false;
      }
      layers.push({
        key,
        from: view.from,
        to: view.to,
        rIn,
        rOut,
        count: view.count,
        entries: view.entries,
        pass,
        opacity: view.material.uniforms.uOpacity.value,
      });
      for (let i = 0; i < view.count; i += 1) {
        records.push({
          key,
          from: view.from,
          to: view.to,
          rIn,
          rOut,
          height: view.heights[i],
          radius: view.radii[i],
          pass: view.radii[i] >= rIn - 1e-6 && view.radii[i] <= rOut + 1e-6,
        });
      }
    }
    const samples = [];
    const step = Math.max(1, Math.floor(records.length / 50));
    for (let i = 0; i < records.length && samples.length < 50; i += step) samples.push(records[i]);
    return {
      total,
      counts: layers.map((layer) => layer.count),
      entries: layers.map((layer) => layer.entries),
      layers,
      samples,
      cutCounts: {
        0: bCutCountAt(0),
        180: bCutCountAt(180),
        350: bCutCountAt(350),
      },
      cutDeg: bCutDeg,
      failures: bFailures,
      buildMs: bBuildMs,
      tier: bPlan ? (bPlan.requested == null ? "all" : bPlan.requested) : null,
    };
  }

  function describeB() {
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(camera.position.z, -camera.position.x));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(camera.position.y / Math.max(1e-9, camera.position.length()))
    );
    return {
      mode,
      selected: selectedKey,
      cutDeg: bCutDeg,
      cutStartDeg: cut.startDeg,
      cutEndDeg: cut.endDeg,
      solidStartDeg: bCutDeg,
      solidLengthDeg: 360 - bCutDeg,
      camera: { azimuthDeg: azimuth, elevationDeg: elevation, zoom: camera.zoom },
      earth: {
        phiStartDeg: bCutDeg,
        phiLengthDeg: 360 - bCutDeg,
        cutFaces: bCutRad > 1e-6 ? 2 : 0,
        edgeLines: bCutRad > 1e-6 ? 2 : 0,
      },
      cutLines: bCutLines.length,
      groupChildren: {
        earth: bEarthGroup.children.length,
        boundary: bBoundaryGroup.children.length,
        cut: bCutGroup.children.length,
      },
      boundaries: bBoundaryViews.map((boundary) => ({
        alt: boundary.alt,
        radius: boundary.radius,
        rIn: radiusOfAlt(boundary.alt),
        layers: boundary.layers.slice(),
        dashed: Boolean(boundary.material.isLineDashedMaterial),
        opacity: boundary.material.opacity,
        points: (boundary.lines || [boundary.line]).reduce(
          (sum, line) => sum + line.geometry.getAttribute("position").count,
          0
        ),
      })),
      points: describeBPoints(),
      selection: {
        pointOpacity: Object.fromEntries(
          [...bPointViews].map(([key, view]) => [key, view.material.uniforms.uOpacity.value])
        ),
        boundaryOpacity: bBoundaryViews.map((boundary) => boundary.material.opacity),
      },
      pixelsPerUnit: (height / Math.max(1e-6, camera.top - camera.bottom)) * camera.zoom,
      meshes: scene.children.reduce((sum, group) => sum + group.children.length, 0),
    };
  }

  rebuildBScene();

  /* ================================================================== *
   * A：六环 × 95 根柱
   * ================================================================== */
  const ringView = Object.assign(
    {
      barMaxWorld: 2.6,
      barPower: 1 / 3,
      minBarPx: 1.5,
      elevationDeg: 52,
      azimuthDeg: -45,
      halfWidth: 5.35,
      halfHeight: 5.95,
      radialInset: 0.012,
      barAngleGapPx: 1,
      ringGapPx: 6,
      topLabelCount: 3,
      entranceLayerStepMs: 360,
      entranceIntraMs: 350,
      entranceGrowMs: 650,
    },
    options.ringView
  );

  const sceneA = new THREE.Scene();
  const cameraA = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 220);
  const ringHome = new THREE.Vector3(
    Math.cos(deg(ringView.azimuthDeg)) * Math.cos(deg(ringView.elevationDeg)),
    Math.sin(deg(ringView.elevationDeg)),
    Math.sin(deg(ringView.azimuthDeg)) * Math.cos(deg(ringView.elevationDeg))
  ).multiplyScalar(80);
  cameraA.position.copy(ringHome);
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

  const ringFloorGroup = new THREE.Group();
  const ringBarGroup = new THREE.Group();
  sceneA.add(ringFloorGroup, ringBarGroup);
  sceneA.add(new THREE.AmbientLight(0xffffff, 1));

  let ringPxPerUnit = 60;
  let ringPlan = null;
  let ringBuildMs = null;
  let ringBarMeshes = [];
  const ringBarByBin = new Map();
  const ringBarMaterials = new Map();
  const ringFloorMaterial = new THREE.MeshBasicMaterial({
    color: 0x101b2c,
    side: THREE.DoubleSide,
  });

  function ringMaterial(key) {
    if (!ringBarMaterials.has(key)) {
      ringBarMaterials.set(key, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    }
    return ringBarMaterials.get(key);
  }

  /** 一段扇环柱：底在 y=0，顶在 y=height；顶点色让顶面/侧面分得开。 */
  function barGeometry(rIn, rOut, a0, a1, barHeight, color) {
    const span = Math.max(1e-6, a1 - a0);
    const segments = Math.max(2, Math.ceil(span / deg(3)));
    const positions = [];
    const colors = [];
    const topColor = color.clone().lerp(new THREE.Color(0xffffff), 0.42);
    const sideColor = color.clone().multiplyScalar(0.72);
    const darkColor = color.clone().multiplyScalar(0.46);
    const capColor = color.clone().multiplyScalar(0.9);
    const push = (x, y, z, c) => {
      positions.push(x, y, z);
      colors.push(c.r, c.g, c.b);
    };
    const point = (radius, angle, y) => [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
    const tri = (a, b, c, col) => {
      push(...a, col);
      push(...b, col);
      push(...c, col);
    };

    for (let i = 0; i < segments; i += 1) {
      const t0 = a0 + (span * i) / segments;
      const t1 = a0 + (span * (i + 1)) / segments;
      const i0 = point(rIn, t0, 0);
      const i1 = point(rIn, t1, 0);
      const o0 = point(rOut, t0, 0);
      const o1 = point(rOut, t1, 0);
      const it0 = point(rIn, t0, barHeight);
      const it1 = point(rIn, t1, barHeight);
      const ot0 = point(rOut, t0, barHeight);
      const ot1 = point(rOut, t1, barHeight);

      // 顶面 / 底面：环形扇区，不填中心孔
      tri(it0, ot0, ot1, topColor);
      tri(it0, ot1, it1, topColor);
      tri(i0, o1, o0, darkColor);
      tri(i0, i1, o1, darkColor);
      // 外壁 / 内壁
      tri(o0, o1, ot1, sideColor);
      tri(o0, ot1, ot0, sideColor);
      tri(i0, it1, i1, sideColor);
      tri(i0, it0, it1, sideColor);
    }

    // 两端封口，柱与柱之间的缝里看得到
    const endColor = capColor;
    for (const [angle, flag] of [[a0, 0], [a1, 1]]) {
      const inner = point(rIn, angle, 0);
      const outer = point(rOut, angle, 0);
      const innerTop = point(rIn, angle, barHeight);
      const outerTop = point(rOut, angle, barHeight);
      if (flag === 0) {
        tri(inner, outer, outerTop, endColor);
        tri(inner, outerTop, innerTop, endColor);
      } else {
        tri(inner, outerTop, outer, endColor);
        tri(inner, innerTop, outerTop, endColor);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colors), 3));
    geometry.computeBoundingSphere();
    return geometry;
  }

  function rebuildRings() {
    disposeGroup(ringFloorGroup);
    disposeGroup(ringBarGroup);
    ringBarMeshes = [];
    ringBarByBin.clear();
    if (!ringPlan) return;
    const started = performance.now();
    const ppx = Math.max(1, ringPxPerUnit);
    const minWorld = ringView.minBarPx / ppx;
    const maxBin = ringPlan.maxBin || 0;

    for (const ring of ringPlan.rings) {
      const gapWorld = Math.min(ringView.ringGapPx / ppx, (ring.rOut - ring.rIn) * 0.36);
      const floorIn = ring.rIn + gapWorld / 2;
      const floorOut = ring.rOut - gapWorld / 2;
      const floor = new THREE.Mesh(
        new THREE.RingGeometry(floorIn, floorOut, 180, 1),
        ringFloorMaterial
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.004;
      floor.renderOrder = 1;
      ringFloorGroup.add(floor);

      // A 沿用旧版：95 根柱统一用同一种青绿色；层信息由六环位置和标签承担。
      const color = new THREE.Color("#8fe8e0");
      const halfGap = (ringView.barAngleGapPx / ppx) / Math.max(0.2, ring.rMid);
      for (const [binIndex, bin] of ring.bins.entries()) {
        const height = barHeightOf(
          bin.total,
          maxBin,
          ringView.barMaxWorld,
          minWorld,
          ringView.barPower
        );
        if (!(height > 0)) continue;
        const a0 = bin.angleFrom + halfGap;
        const a1 = bin.angleTo - halfGap;
        if (!(a1 - a0 > 1e-4)) continue;
        const geometry = barGeometry(
          floorIn + ringView.radialInset,
          floorOut - ringView.radialInset,
          a0,
          a1,
          height,
          color
        );
        const mesh = new THREE.Mesh(geometry, ringMaterial("A"));
        mesh.userData = {
          key: ring.key,
          ringIndex: ring.index,
          binIndex,
          from: bin.from,
          to: bin.to,
          count: bin.total,
          height,
          midAngle: bin.midAngle,
          rMid: ring.rMid,
        };
        ringBarGroup.add(mesh);
        ringBarMeshes.push(mesh);
        ringBarByBin.set(`${ring.key}|${bin.from}`, mesh);
      }
    }

    prepareRingAnimation();
    updateRingTopLabels();
    ringBuildMs = performance.now() - started;
  }

  function applyRingPlan(plan) {
    ringPlan = plan;
    if (!plan) return;
    rebuildRings();
    updateRingLabelDom();
    if (mode === "a" && (anim.pending || anim.playing)) playEntrance();
    else requestRender();
  }

  /* ---------- A 标签 DOM ---------- */
  const ringOverlay = document.createElement("div");
  ringOverlay.className = "p3d-a-labels";
  ringOverlay.hidden = true;
  ringOverlay.setAttribute("aria-hidden", "true");
  host.appendChild(ringOverlay);

  let ringLabelItems = [];
  let ringLeaderItems = [];
  let ringTopItems = [];
  let ringLabelLayout = [];
  const ringFmt = new Intl.NumberFormat("zh-CN");

  function updateRingLabelDom() {
    ringOverlay.replaceChildren();
    ringLabelItems = [];
    ringLeaderItems = [];
    ringTopItems = [];
    ringLabelLayout = [];
    if (!ringPlan) return;

    const svg = svgEl("svg", { class: "p3d-a-leaders", "aria-hidden": "true" });
    ringOverlay.appendChild(svg);
    const leaderGroup = svgEl("g", {});
    svg.appendChild(leaderGroup);

    for (const ring of ringPlan.rings) {
      const el = document.createElement("p");
      el.className = "p3d-a-ring-label";
      el.dataset.ring = ring.key;
      const color = layerColors[ring.key] || "#8fe8e0";
      el.innerHTML =
        `<i class="p3d-a-dot" style="background:${color}"></i>` +
        `<span class="p3d-a-range mono">${ringFmt.format(ring.from)}–${ringFmt.format(ring.to)} km</span>` +
        ` · <b class="mono">${ringFmt.format(ring.total)}</b>`;
      ringOverlay.appendChild(el);

      const line = svgEl("polyline", { class: "p3d-a-leader" });
      const dot = svgEl("circle", { class: "p3d-a-anchor", r: "2.5" });
      leaderGroup.append(line, dot);
      ringLabelItems.push({ el, ring, side: null });
      ringLeaderItems.push({ ring, line, dot });
    }

    // 三个柱值标签不再单独浮在柱顶：它们与六个环标签的引线/标签框
    // 抢位置，且规格无法统一。按要求整体去掉（去掉是合格解）。
    layoutRingLabels();
    updateRingTopLabels();
  }

  function projectRing(radius, angle, y) {
    const point = new THREE.Vector3(Math.cos(angle) * radius, y || 0, Math.sin(angle) * radius);
    point.project(cameraA);
    return {
      x: ((point.x + 1) / 2) * width,
      y: ((1 - point.y) / 2) * height,
      visible: point.z <= 1,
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

  function layoutRingLabels() {
    if (mode !== "a" || !ringPlan || width < 2 || height < 2) return;
    const compact = width < 620;
    ringOverlay.classList.toggle("is-compact", compact);
    const svg = ringOverlay.querySelector("svg.p3d-a-leaders");
    if (svg) svg.style.display = compact ? "none" : "block";

    if (compact) {
      const rows = 3;
      for (const [index, item] of ringLabelItems.entries()) {
        const column = index < rows ? 0 : 1;
        const row = index % rows;
        item.side = "compact";
        item.el.hidden = false;
        item.el.style.transform = "translate(-50%, -50%)";
        item.el.style.left = `${(width * (column === 0 ? 0.27 : 0.76)).toFixed(1)}px`;
        item.el.style.top = `${(height - 56 - (rows - 1 - row) * 18).toFixed(1)}px`;
      }
      for (const item of ringLeaderItems) {
        item.line.style.display = "none";
        item.dot.style.display = "none";
      }
      ringLabelLayout = [];
      return;
    }

    const cameraAz = Math.atan2(cameraA.position.z, cameraA.position.x);
    const LABEL_W = 142;
    const pad = 8;
    const leftEdge = pad + LABEL_W + 6;
    const rightEdge = width - pad - LABEL_W - 6;
    const leftItems = [];
    const rightItems = [];
    ringLabelLayout = [];

    for (const [index, item] of ringLabelItems.entries()) {
      const ring = item.ring;
      const side = index % 2 === 0 ? "left" : "right";
      const pair = Math.floor(index / 2);
      const offset = side === "left" ? [-0.58, 0, 0.58][pair] : [0.58, 0, -0.58][pair];
      // three 的 screen right = (sinA, 0, -cosA)，所以世界角 A+90° 才落在画面左侧。
      const angle = normalizeAngle(cameraAz + (side === "left" ? Math.PI / 2 : -Math.PI / 2) + offset);
      const anchor = projectRing(ring.rMid, angle, 0);
      item.side = side;
      item.anchor = anchor;
      item.y = anchor.y;
      (side === "left" ? leftItems : rightItems).push(item);
    }

    spreadLabelRows(leftItems, 24, 14, height - 14);
    spreadLabelRows(rightItems, 24, 14, height - 14);

    for (const [side, items] of [["left", leftItems], ["right", rightItems]]) {
      for (const item of items) {
        const { el, anchor } = item;
        el.hidden = false;
        el.style.transform = side === "left" ? "translate(0, -50%)" : "translate(-100%, -50%)";
        el.style.left = side === "left" ? `${pad}px` : `${width - pad}px`;
        el.style.top = `${item.labelY.toFixed(1)}px`;
        const edgeX = side === "left" ? leftEdge : rightEdge;
        const line = ringLeaderItems.find((entry) => entry.ring === item.ring);
        if (line) {
          const elbowX = anchor.x + (edgeX - anchor.x) * 0.58;
          line.line.setAttribute(
            "points",
            `${anchor.x.toFixed(1)},${anchor.y.toFixed(1)} ` +
              `${elbowX.toFixed(1)},${anchor.y.toFixed(1)} ` +
              `${edgeX.toFixed(1)},${item.labelY.toFixed(1)}`
          );
          line.dot.setAttribute("cx", anchor.x.toFixed(1));
          line.dot.setAttribute("cy", anchor.y.toFixed(1));
          line.line.style.display = "inline";
          line.dot.style.display = "inline";
        }
        ringLabelLayout.push({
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
  }

  function updateRingTopLabels() {
    // 柱值标签已整体移除，保留空实现给动画/渲染路径调用。
  }

  /* ---------- A 入场动画 ---------- */
  let ringAnimations = [];

  function ringEntranceDuration() {
    return 5 * ringView.entranceLayerStepMs + ringView.entranceIntraMs + ringView.entranceGrowMs;
  }

  function prepareRingAnimation() {
    ringAnimations = ringBarMeshes.map((mesh) => {
      const ring = ringPlan.rings[mesh.userData.ringIndex];
      const last = Math.max(1, ring.bins.length - 1);
      return {
        mesh,
        delay:
          mesh.userData.ringIndex * ringView.entranceLayerStepMs +
          (mesh.userData.binIndex / last) * ringView.entranceIntraMs,
      };
    });
  }

  function skipEntrance() {
    try {
      if (new URLSearchParams(location.search).get("anim") === "0") return true;
    } catch (error) {
      // file:// 下静默降级
    }
    return Boolean(
      typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function finishEntrance(render) {
    if (anim.raf) {
      cancelAnimationFrame(anim.raf);
      anim.raf = 0;
    }
    anim.playing = false;
    anim.pending = false;
    for (const mesh of ringBarMeshes) mesh.scale.y = 1;
    if (render !== false) {
      layoutRingLabels();
      updateRingTopLabels();
      requestRender();
    }
  }

  function tickRingEntrance(now) {
    if (!anim.playing) return;
    const elapsed = now - anim.start;
    const grow = Math.max(1, ringView.entranceGrowMs);
    for (const item of ringAnimations) {
      const t = easeOutCubic((elapsed - item.delay) / grow);
      item.mesh.scale.y = Math.max(0.0001, t);
    }
    cameraA.updateMatrixWorld();
    renderer.render(sceneA, cameraA);
    layoutRingLabels();
    updateRingTopLabels();
    if (elapsed >= ringEntranceDuration()) {
      finishEntrance();
      return;
    }
    anim.raf = requestAnimationFrame(tickRingEntrance);
  }

  function playEntrance() {
    if (mode !== "a" || !ringPlan) return;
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
    prepareRingAnimation();
    for (const mesh of ringBarMeshes) mesh.scale.y = 0.0001;
    anim.raf = requestAnimationFrame(tickRingEntrance);
  }

  function replayEntrance() {
    if (mode !== "a") return;
    playEntrance();
  }

  function describeRings() {
    const ringRows = ringPlan
      ? ringPlan.rings.map((ring) => ({
          key: ring.key,
          from: ring.from,
          to: ring.to,
          rIn: ring.rIn,
          rOut: ring.rOut,
          bins: ring.bins.length,
          sum: ring.bins.reduce((sum, bin) => sum + bin.total, 0),
          zeroBins: ring.bins.filter((bin) => bin.zero).length,
          maxCount: Math.max(0, ...ring.bins.map((bin) => bin.total)),
        }))
      : [];
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(cameraA.position.z, cameraA.position.x));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(cameraA.position.y / Math.max(1e-9, cameraA.position.length()))
    );
    return {
      mode,
      ringCount: ringPlan ? ringPlan.rings.length : 0,
      binCount: ringPlan ? ringPlan.binCount : 0,
      barCount: ringBarMeshes.length,
      zeroBins: ringPlan
        ? ringPlan.rings.reduce((sum, ring) => sum + ring.bins.filter((bin) => bin.zero).length, 0)
        : 0,
      maxBin: ringPlan ? ringPlan.maxBin : 0,
      sums: ringRows.map((ring) => ring.sum),
      topBins: ringPlan
        ? ringPlan.topBins.map((bin) => ({ key: bin.key, from: bin.from, to: bin.to, total: bin.total }))
        : [],
      rings: ringRows,
      bars: ringBarMeshes.map((mesh) => ({
        key: mesh.userData.key,
        from: mesh.userData.from,
        to: mesh.userData.to,
        count: mesh.userData.count,
        height: mesh.userData.height,
        scaleY: mesh.scale.y,
      })),
      labels: ringLabelLayout,
      topLabels: ringTopItems.map((item) => {
        const mesh = ringBarByBin.get(`${item.key}|${item.from}`);
        const anchor = mesh
          ? projectRing(
              mesh.userData.rMid,
              mesh.userData.midAngle,
              mesh.userData.height * mesh.scale.y + 0.06
            )
          : null;
        return {
          key: item.key,
          from: item.from,
          hidden: item.el.hidden,
          left: item.el.style.left,
          top: item.el.style.top,
          barHeight: mesh ? mesh.userData.height : null,
          scaleY: mesh ? mesh.scale.y : null,
          anchor,
          width,
          height,
        };
      }),
      camera: { azimuthDeg: azimuth, elevationDeg: elevation, zoom: cameraA.zoom },
      pixelsPerUnit: ringPxPerUnit * cameraA.zoom,
      buildMs: ringBuildMs,
      drawCalls: renderer.info.render.calls,
    };
  }

  /* ================================================================== *
   * C：水平堆叠剖面
   * ================================================================== */
  const stackView = Object.assign(
    {
      cutDeg: 180,
      cutMinDeg: 0,
      cutMaxDeg: 350,
      cutStepDeg: 5,
      elevationDeg: 0,
      azimuthDeg: 125,
      radiusRatio: 0.42,
      gapPx: 3,
      pointSizePx: 1.7,
      earthRadiusRatio: 0.45,
      slabOpacity: 0.42,
      cutFaceOpacity: 0.42,
      boundaryOpacity: 0.55,
      boundaryDash: 5,
      boundaryGap: 3.5,
    },
    options.stackView
  );
  const stackFraction =
    options.stack && typeof options.stack.axisFraction === "function"
      ? options.stack.axisFraction
      : (alt) => Math.min(1, Math.max(0, alt / 40000));

  const sceneC = new THREE.Scene();
  // 远平面在 layoutStack 里按板半径重设（正交相机后退距离也随半径变化），
  // 这里只给一个足够大的初值，避免首帧把远端外壁裁掉。
  const cameraC = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 5000);
  const stackSky = new THREE.Vector3(-0.55, 0.52, 0.65).normalize();
  const stackLight = new THREE.DirectionalLight(0xffffff, 1.7);
  stackLight.position.copy(stackSky).multiplyScalar(140);
  sceneC.add(stackLight, new THREE.AmbientLight(0x2c4358, 2.1));

  const controlsC = new OrbitControls(cameraC, canvas);
  controlsC.enablePan = false;
  controlsC.enableDamping = false;
  controlsC.rotateSpeed = 0.7;
  controlsC.zoomSpeed = 0.8;
  controlsC.minZoom = 0.5;
  controlsC.maxZoom = 6;
  controlsC.enabled = false;
  let stackInteracted = false;
  controlsC.addEventListener("start", () => {
    stackInteracted = true;
  });

  // 地球穹顶的裁切面：只保留 y <= firstBottom 的部分。L1 的切面是半透明的，
  // 若把插进 L1 的 0.16R 顶盖留在几何里，它会透过色带露出，读成"球穿进板"。
  // 法线朝下、constant = firstBottom 时，平面距离 = firstBottom - y；
  // 高于 L1 底面的片元被丢弃，可见接触边正好是 L1 底面。constant 随布局更新。
  const stackEarthClip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);

  const stackEarthGroup = new THREE.Group();
  const stackSlabGroup = new THREE.Group();
  const stackCutFaceGroup = new THREE.Group();
  const stackBoundaryGroup = new THREE.Group();
  const stackCutGroup = new THREE.Group();
  const stackPointGroup = new THREE.Group();
  // 裁切面单独成组：比板身更实（0.30），但不写深度，后面的点仍透得出来。
  sceneC.add(
    stackEarthGroup,
    stackSlabGroup,
    stackCutFaceGroup,
    stackBoundaryGroup,
    stackCutGroup,
    stackPointGroup
  );

  let stackCutDeg = Math.max(
    stackView.cutMinDeg,
    Math.min(
      stackView.cutMaxDeg,
      Number.isFinite(options.sectionCutDeg) ? options.sectionCutDeg : stackView.cutDeg
    )
  );
  let stackCutRad = deg(stackCutDeg);
  let stackLayout = {
    radius: 1,
    earthRadius: 0.2,
    gapWorld: 0,
    H: 1,
    stackTop: 1,
    firstBottom: 0,
    shiftY: 0,
    centerY: 0.5,
    fitZoom: 1,
    sinE: 0,
    cosE: 1,
  };
  let stackPlan = null;
  let stackBuildMs = null;
  let stackFailures = 0;
  let stackPointViews = new Map();

  function stackPlates() {
    return SHELL_KEYS.map((key, index) => {
      const bounds = shellBounds.get(key);
      const fFrom = stackFraction(bounds[0]);
      const fTo = stackFraction(bounds[1]);
      const mappedFrom = fFrom * stackLayout.H;
      const mappedTo = fTo * stackLayout.H;
      const offset = index * stackLayout.gapWorld - stackLayout.shiftY;
      return {
        key,
        index,
        from: bounds[0],
        to: bounds[1],
        fFrom,
        fTo,
        mappedFrom,
        mappedTo,
        gapOffset: offset + stackLayout.shiftY,
        yBottom: mappedFrom + offset,
        yTop: mappedTo + offset,
        thickness: mappedTo - mappedFrom,
      };
    });
  }

  /** 实心扇柱的外侧壁：底面半径从 0 到 radius，挖掉 [0, start) 的扇形。
   *  只保留外壁——不画顶面、不画底面、也不画任何轮廓边线。
   *  顶面必须去掉：仰角 θ 下顶面在屏幕上的纵向高度是 R·sinθ，与板厚无关；
   *  24° 时它就有 114 px，比 L6 的 109 px 还高，静止画面会凭空多出几条带。
   *  去掉后，板厚（= 层高）才是唯一的高度编码。
   *  侧壁亮度沿 z 退晕：接触切面的一侧（z≈0）1.0，远端（z=−R）0.45，
   *  靠这层同色暗调读出"往里弯"，而不是靠边界线。 */
  function sectorSlabGeometry(radius, slabHeight, start, length, segments) {
    const seg = Math.max(12, segments || 96);
    const topY = slabHeight / 2;
    const bottomY = -slabHeight / 2;
    const positions = [];
    const colors = [];
    const fadeOf = (z) => 0.45 + 0.55 * Math.max(0, Math.min(1, 1 + z / radius));
    const vertex = (p) => {
      positions.push(p[0], p[1], p[2]);
      const c = fadeOf(p[2]);
      colors.push(c, c, c);
    };
    const tri = (a, b, c) => {
      vertex(a);
      vertex(b);
      vertex(c);
    };
    const rim = (angle, y) => [Math.cos(angle) * radius, y, Math.sin(angle) * radius];

    for (let i = 0; i < seg; i += 1) {
      const a0 = start + (length * i) / seg;
      const a1 = start + (length * (i + 1)) / seg;
      const p0 = rim(a0, topY);
      const p1 = rim(a1, topY);
      const b0 = rim(a0, bottomY);
      const b1 = rim(a1, bottomY);
      tri(b0, b1, p1);
      tri(b0, p1, p0);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colors), 3));
    geometry.computeBoundingSphere();
    return geometry;
  }

  /** 一块板的平切面：从圆心沿 phi 方向拉出的矩形（局部 y 居中）。 */
  function cutFaceGeometry(radius, slabHeight, phi) {
    const half = slabHeight / 2;
    const ux = Math.cos(phi);
    const uz = Math.sin(phi);
    const positions = new Float32Array([
      0, -half, 0,
      ux * radius, -half, uz * radius,
      ux * radius, half, uz * radius,
      0, -half, 0,
      ux * radius, half, uz * radius,
      0, half, 0,
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    return geometry;
  }

  /** 水平扇盘（地球穹顶的底盖），保留 [start, start+length] 扇区。 */
  function sectorDiskGeometry(radius, start, length, segments) {
    const seg = Math.max(12, segments || 96);
    const positions = [0, 0, 0];
    for (let i = 0; i <= seg; i += 1) {
      const a = start + (length * i) / seg;
      positions.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    }
    const indices = [];
    for (let i = 1; i <= seg; i += 1) indices.push(0, i, i + 1);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  /** 上半穹顶的平切面：竖直平面上的半圆盘（中心在 y=-radius）。 */
  function domeCutFaceGeometry(radius, phi, segments) {
    const seg = Math.max(12, segments || 72);
    const ux = Math.cos(phi);
    const uz = Math.sin(phi);
    const positions = [0, -radius, 0];
    for (let i = 0; i <= seg; i += 1) {
      const theta = (Math.PI * i) / seg;
      positions.push(
        ux * radius * Math.cos(theta),
        -radius + radius * Math.sin(theta),
        uz * radius * Math.cos(theta)
      );
    }
    const indices = [];
    for (let i = 1; i <= seg; i += 1) indices.push(0, i, i + 1);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  function domeCutArcPoints(radius, phi, segments) {
    const seg = Math.max(12, segments || 72);
    const ux = Math.cos(phi);
    const uz = Math.sin(phi);
    const points = [];
    for (let i = 0; i <= seg; i += 1) {
      const theta = (Math.PI * i) / seg;
      points.push(
        new THREE.Vector3(
          ux * radius * Math.cos(theta),
          -radius + radius * Math.sin(theta),
          uz * radius * Math.cos(theta)
        )
      );
    }
    return points;
  }

  function rebuildStackStatic() {
    disposeGroup(stackEarthGroup);
    disposeGroup(stackSlabGroup);
    disposeGroup(stackCutFaceGroup);
    disposeGroup(stackBoundaryGroup);
    disposeGroup(stackCutGroup);

    const { radius, earthRadius } = stackLayout;
    const plates = stackPlates();

    // 地球：只保留 [cut, 360] 的穹顶，和板同一平面、同一扇区；顶点仍在 y=0。
    // SphereGeometry 的 phi 是 (-cos, sin)，要把 C 的 (cos, sin) 扇区映过去，
    // 用 phiStart=-pi、phiLength=2pi-cut。
    // C 的地球不按比例、只做识别，贴图在这里没有信息量：半穹顶在 35° 斜切下
    // 只露出边缘一小片，会读成穿帮的“大陆碎片”，所以 C 一律用纯色。
    const domeMaterial = new THREE.MeshBasicMaterial({ color: 0x102537 });
    // 只画 L1 底面以下的部分：插入段在 L1 板内，不应该透出来。
    domeMaterial.clippingPlanes = [stackEarthClip];
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius, 64, 32, -Math.PI, TAU - stackCutRad, 0, Math.PI / 2),
      domeMaterial
    );
    dome.position.y = -earthRadius;
    dome.renderOrder = 0;
    stackEarthGroup.add(dome);

    const base = new THREE.Mesh(
      sectorDiskGeometry(earthRadius, stackCutRad, TAU - stackCutRad, 96),
      new THREE.MeshBasicMaterial({ color: 0x0b1c2e, side: THREE.DoubleSide })
    );
    base.position.y = -earthRadius + 0.002;
    stackEarthGroup.add(base);

    if (stackCutRad > 1e-6) {
      const earthFaceMaterial = new THREE.MeshBasicMaterial({
        color: 0x162c40,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes: [stackEarthClip],
      });
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: 0x8fe8e0,
        transparent: true,
        opacity: 0.65,
        depthTest: false,
        clippingPlanes: [stackEarthClip],
      });
      // 180° 时两块切面是同一平面的正反两面，只画一次，避免同面叠深。
      const domeFacePhis =
        Math.abs(stackCutDeg - 180) < 1e-6 ? [0] : [0, stackCutRad];
      for (const phi of domeFacePhis) {
        const face = new THREE.Mesh(domeCutFaceGeometry(earthRadius, phi, 64), earthFaceMaterial);
        face.renderOrder = 2;
        stackEarthGroup.add(face);
        const edge = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(domeCutArcPoints(earthRadius * 1.002, phi, 64)),
          edgeMaterial
        );
        edge.renderOrder = 4;
        stackEarthGroup.add(edge);
      }
    }

    for (const plate of plates) {
      const color = new THREE.Color(layerColors[plate.key] || "#8fe8e0");
      // 板身只剩外壁。写深度：上面那层的切面会挡住下面各层外壁投影到
      // 上方的那一截，六条带之间因此只剩 3 px 缝，不会叠出无名弧线。
      // 双面渲染：切面在 z=0、实体在 z<0，从 +z 看过去看到的是外壁的
      // 内侧面；单面渲染会把整圈都裁掉，只在顶端留下一道月牙形空洞。
      // vertexColors 承载沿 z 的退晕（近切面 1.0 → 远端 0.45）。
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: stackView.slabOpacity,
        depthWrite: true,
        side: THREE.DoubleSide,
        vertexColors: true,
      });
      const mesh = new THREE.Mesh(
        sectorSlabGeometry(radius, plate.thickness, stackCutRad, TAU - stackCutRad, 104),
        material
      );
      mesh.position.y = (plate.yBottom + plate.yTop) / 2;
      // 上层先画：上层板身先写深度，下层顶面的远侧后缘会被它挡掉，
      // 不会再横穿到上层色带里变成无名弧线。
      mesh.renderOrder = 20 - plate.index;
      mesh.userData = {
        key: plate.key,
        from: plate.from,
        to: plate.to,
        yBottom: plate.yBottom,
        yTop: plate.yTop,
        thickness: plate.thickness,
      };
      stackSlabGroup.add(mesh);

      // 平切面：两块矩形拼成该层的横带，透明度 0.42，比板身实得多。
      // 切面是主体；外壁 0.30 负责把壳面读成面，但仍不能盖过六条带。
      if (stackCutRad > 1e-6) {
        // 切面写深度：它在 z=0 最靠近相机，挡掉后面各层外壁投影到上方的那
        // 一截，否则那些弧会在上一层的色带里留下"无名弧线"。
        // 切面最先画并写深度：它位于 z=0（离相机最近），把这一条带里
        // 所有更远的几何（下层外壁的弧）挡掉，带内只剩本层截面。
        const faceMaterial = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: stackView.cutFaceOpacity,
          depthWrite: true,
          depthTest: true,
          side: THREE.DoubleSide,
        });
        for (const phi of [0, stackCutRad]) {
          const face = new THREE.Mesh(cutFaceGeometry(radius, plate.thickness, phi), faceMaterial);
          face.position.y = (plate.yBottom + plate.yTop) / 2;
          // 切面最后画、且不测深度：它所在的 z=0 平面离相机最近，
          // 负责把该层的色带完整盖住，任何后缘弧都不会穿过它。
          face.renderOrder = 0;
          face.userData = { key: plate.key, edge: "cut", phi };
          stackCutFaceGroup.add(face);
        }

        // 不再画切面顶边的实线：它原来负责把"这一层的截面"和上面那块顶面
        // 分开，顶面已删除，这条直线只会横穿色带。
      }

      // 12 条虚线层界：落在半圆盘的切面下/上边缘（水平跨度 [-R, R]），
      // 不画外缘圆弧——外缘弧会横穿上一层的色带，凭空多出无名弧线。
      for (const [edge, y] of [["bottom", plate.yBottom], ["top", plate.yTop]]) {
        const materialLine = new THREE.LineDashedMaterial({
          color,
          transparent: true,
          opacity: stackView.boundaryOpacity,
          dashSize: stackView.boundaryDash,
          gapSize: stackView.boundaryGap,
          depthTest: false,
        });
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(-radius, y, 0),
            new THREE.Vector3(radius, y, 0),
          ]),
          materialLine
        );
        line.computeLineDistances();
        line.renderOrder = 96;
        line.userData = { key: plate.key, edge, y, radius };
        stackBoundaryGroup.add(line);
      }
    }

    // 不画横贯画面的切口径向实线；切口由半圆板 + 0.42 的平切面自身说明。
  }

  function stackPointMaterial(key) {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(layerColors[key] || "#8fe8e0") },
        uOpacity: { value: 1 },
        uSizePx: { value: stackView.pointSizePx * renderer.getPixelRatio() },
        uCutRad: { value: stackCutRad },
      },
      vertexShader: `
        uniform float uOpacity;
        uniform float uSizePx;
        uniform float uCutRad;
        attribute float aAngle;
        varying float vAlpha;
        void main() {
          // 方位角必须走 attribute：点被压到 z≈0 的切面上，atan(position.z,
          // position.x) 只会在 0 / π 两个值上跳，180° 切口下全部点都会被判
          // 成"在切口里"而不画。
          float angle = aAngle;
          if (angle < 0.0) angle += 6.28318530718;
          float hidden = (uCutRad > 0.0001 && angle < uCutRad) ? 1.0 : 0.0;
          vAlpha = uOpacity * (1.0 - hidden);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSizePx;
        }`,
      fragmentShader: `
        varying float vAlpha;
        uniform vec3 uColor;
        void main() {
          if (vAlpha < 0.002) discard;
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float edge = smoothstep(0.5, 0.30, d);
          gl_FragColor = vec4(uColor, vAlpha * edge);
          #include <colorspace_fragment>
        }`,
    });
  }

  function applyStackPlan(plan) {
    stackPlan = plan;
    if (!plan) return;
    const flat = [];
    for (const layer of plan.layers) for (const entry of layer.entries) flat.push(entry);
    const cache = ensureCloudData(flat);
    const started = performance.now();
    stackFailures = 0;
    const live = new Set();

    for (const [layerIndex, layer] of plan.layers.entries()) {
      live.add(layer.key);
      const bounds = shellBounds.get(layer.key) || { from: 0, to: 0 };
      const size = layer.entries.length;
      const positions = new Float32Array(size * 3);
      const azimuths = new Float32Array(size);
      const heights = new Float32Array(size);
      const yValues = new Float32Array(size);
      const horiz = new Float32Array(size);
      const normRadii = new Float32Array(size);
      const records = [];

      for (const entry of layer.entries) {
        const coord = cache.get(entry.row[0]);
        if (!coord) {
          stackFailures += 1;
          continue;
        }
        const height = Number.isFinite(entry.height) ? entry.height : bounds.from;
        records.push({
          height,
          angle: normalizeAngle(Math.atan2(coord[2], coord[0])),
          horizontal: Math.hypot(coord[0], coord[2]),
        });
      }

      // 水平投影只保留真实方位；径向按该层内的水平距离排序归一（√ 让点
      // 在板面上按面积均匀铺开）。直接按 7.5 R⊕ 的绝对半径归一，近圆轨道
      // 会缩成板中心的一小团，六块板的点数差异看不出来。
      records.sort((a, b) => a.horizontal - b.horizontal);
      let count = 0;
      for (const [rank, record] of records.entries()) {
        const normRadius = Math.sqrt((rank + 0.5) / Math.max(1, records.length));
        const y =
          stackFraction(record.height) * stackLayout.H +
          layerIndex * stackLayout.gapWorld -
          stackLayout.shiftY;
        const offset = count * 3;
        // 点画在切面上（z≈0）：半圆盘的保留扇区在 z<0，如果按真实 z 放，
        // 斜视下每一层远端的点会被投影抬到上一层色带里。把点压到切面
        // 上，点就稳稳落在自己那条带内，符合"点坐在截面/板面上"。
        // 切口判定因此不能从位置反算方位角，改用 aAngle attribute。
        positions[offset] = Math.cos(record.angle) * normRadius * stackLayout.radius;
        positions[offset + 1] = y;
        positions[offset + 2] = 0.004;
        azimuths[count] = record.angle;
        heights[count] = record.height;
        yValues[count] = y;
        horiz[count] = record.horizontal;
        normRadii[count] = normRadius;
        count += 1;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      // 真实方位角单独成 attribute，给着色器判切口用（点被压在 z≈0，
      // 直接从位置反算 atan 会退化成 0/π，见 stackPointMaterial）。
      geometry.setAttribute("aAngle", new THREE.BufferAttribute(azimuths, 1));
      geometry.setDrawRange(0, count);
      geometry.computeBoundingSphere();

      let view = stackPointViews.get(layer.key);
      if (!view) {
        const material = stackPointMaterial(layer.key);
        const points = new THREE.Points(geometry, material);
        points.frustumCulled = false;
        points.renderOrder = 90;
        stackPointGroup.add(points);
        view = { key: layer.key, material, points, geometry };
        stackPointViews.set(layer.key, view);
      } else {
        view.points.geometry.dispose();
        view.points.geometry = geometry;
        view.geometry = geometry;
      }
      view.count = count;
      view.entries = size;
      view.from = bounds.from;
      view.to = bounds.to;
      view.azimuths = azimuths;
      view.heights = heights;
      view.yValues = yValues;
      view.horizontals = horiz;
      view.normRadii = normRadii;
      view.material.uniforms.uCutRad.value = stackCutRad;
      view.points.visible = true;
    }

    for (const [key, view] of stackPointViews) {
      if (!live.has(key)) view.points.visible = false;
    }

    updateStackPointScale();
    stackBuildMs = performance.now() - started;
    requestRender();
  }

  function updateStackPointScale() {
    const px = stackView.pointSizePx * renderer.getPixelRatio();
    for (const view of stackPointViews.values()) view.material.uniforms.uSizePx.value = px;
  }

  function stackCutCountAt(value) {
    const cut = deg(value);
    let total = 0;
    for (const view of stackPointViews.values()) {
      for (let i = 0; i < (view.count || 0); i += 1) {
        if (!(cut > 1e-6 && view.azimuths[i] < cut)) total += 1;
      }
    }
    return total;
  }

  function setStackCut(value) {
    const next = Math.max(
      stackView.cutMinDeg,
      Math.min(stackView.cutMaxDeg, Number.isFinite(value) ? value : stackView.cutDeg)
    );
    if (Math.abs(next - stackCutDeg) < 1e-9) {
      requestRender();
      return;
    }
    stackCutDeg = next;
    stackCutRad = deg(next);
    for (const view of stackPointViews.values()) {
      view.material.uniforms.uCutRad.value = stackCutRad;
    }
    rebuildStackStatic();
    requestRender();
  }

  function describeStack() {
    const plates = stackPlates();
    const boundaries = [...stackBoundaryGroup.children].map((line) => ({
      key: line.userData.key,
      edge: line.userData.edge,
      y: line.userData.y,
      radius: line.userData.radius,
      dashed: Boolean(line.material && line.material.isLineDashedMaterial),
      points: line.geometry.getAttribute("position").count,
    }));
    const records = [];
    for (const view of stackPointViews.values()) {
      for (let i = 0; i < (view.count || 0); i += 1) {
        records.push({
          key: view.key,
          from: view.from,
          to: view.to,
          height: view.heights[i],
          y: view.yValues[i],
          azimuthDeg: (view.azimuths[i] * 180) / Math.PI,
          horizontal: view.horizontals ? view.horizontals[i] : null,
          rNorm: view.normRadii ? view.normRadii[i] : null,
        });
      }
    }
    const samples = [];
    const step = Math.max(1, Math.floor(records.length / 50));
    for (let i = 0; i < records.length && samples.length < 50; i += step) samples.push(records[i]);

    const visibleCount = stackCutCountAt(stackCutDeg);
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(cameraC.position.z, cameraC.position.x));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(
        (cameraC.position.y - stackLayout.centerY) /
          Math.max(1e-9, cameraC.position.clone().setY(cameraC.position.y - stackLayout.centerY).length())
      )
    );
    const topPoint = new THREE.Vector3(0, 0, 0).project(cameraC);
    const yOf0 = stackFraction(0) * stackLayout.H;
    const projectY = (x, y, z) => {
      const point = new THREE.Vector3(x, y, z).project(cameraC);
      return ((1 - point.y) / 2) * height;
    };
    const rimYs = (y) =>
      [0, 45, 90, 135, 180, 225, 270, 315].map((angle) => {
        const a = deg(angle);
        return projectY(
          Math.cos(a) * stackLayout.radius,
          y,
          Math.sin(a) * stackLayout.radius
        );
      });
    const lastPlate = plates[plates.length - 1];
    const firstPlate = plates[0];
    const screen = {
      canvasHeight: height,
      canvasWidth: width,
      topRim: Math.min(...rimYs(lastPlate.yTop)),
      bottomRim: Math.max(...rimYs(firstPlate.yBottom)),
      domeTop: projectY(0, 0, 0),
      domeBottom: projectY(0, -stackLayout.earthRadius, 0),
      cameraTarget: controlsC.target.toArray(),
    };

    return {
      mode,
      cutDeg: stackCutDeg,
      cutRad: stackCutRad,
      plateCount: plates.length,
      plates: plates.map((plate) => ({
        key: plate.key,
        from: plate.from,
        to: plate.to,
        fFrom: plate.fFrom,
        fTo: plate.fTo,
        mappedFrom: plate.mappedFrom,
        mappedTo: plate.mappedTo,
        gapOffset: plate.gapOffset,
        yBottom: plate.yBottom,
        yTop: plate.yTop,
        thickness: plate.thickness,
      })),
      boundaries,
      boundaryCount: boundaries.length,
      cutLines: stackCutGroup.children.length,
      cutFaces: stackCutFaceGroup.children.length,
      earth: {
        domeTopY: 0,
        yOf0,
        yOf0Px: projectY(0, yOf0, 0),
        domeTopPx: ((1 - topPoint.y) / 2) * height,
        radius: stackLayout.earthRadius,
        sectorFromDeg: stackCutDeg,
        sectorLengthDeg: 360 - stackCutDeg,
        note: "地球未按比例",
      },
      layout: {
        radius: stackLayout.radius,
        radiusPx: stackLayout.radius * cameraC.zoom,
        H: stackLayout.H,
        gapWorld: stackLayout.gapWorld,
        gapPx: stackLayout.gapPxActual,
        fitZoom: stackLayout.fitZoom,
        zoom: cameraC.zoom,
      },
      screen,
      points: {
        total: records.length,
        visible: visibleCount,
        tier: stackPlan ? (stackPlan.requested == null ? "all" : stackPlan.requested) : null,
        counts: [...stackPointViews.values()].map((view) => view.count),
        byLayer: Object.fromEntries([...stackPointViews].map(([key, view]) => [key, view.count])),
        cutCounts: {
          0: stackCutCountAt(0),
          60: stackCutCountAt(60),
          90: stackCutCountAt(90),
          350: stackCutCountAt(350),
        },
        samples,
        buildMs: stackBuildMs,
        failures: stackFailures,
      },
      samples,
      camera: { azimuthDeg: azimuth, elevationDeg: elevation, zoom: cameraC.zoom },
      propagationMs: cloudTiming.ms,
      propagationFailures: cloudTiming.failures,
      propagationTotal: cloudTiming.total,
      drawCalls: renderer.info.render.calls,
    };
  }

  function layoutStack() {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const elevation = deg(stackView.elevationDeg);
    const sinE = Math.sin(elevation);
    const cosE = Math.cos(elevation);
    // 映射高度固定为 0.46242·h：1440×788 画布下 H≈364.4，
    // 板厚因此恒为 30.06 / 20.04 / 30.06 / 110.23 / 54.66 / 109.32。
    // 低仰角造成的纵向压缩由下面的 1/cosE 补偿，不靠改 H。
    const H = Math.max(80, 0.46242 * h);
    const gapWorld = stackView.gapPx / Math.max(0.2, cosE);
    // 半径上限保证"1/cosE 补偿后"整叠内容仍装进 0.99h：
    //   屏幕总高 = (stackTop + earthR) + 2R·tanE，其中 earthR = 0.45R。
    const tanE = Math.tan(elevation);
    const stackTopBase = H + 5 * gapWorld;
    const radiusCap =
      (0.99 * h - stackTopBase) /
      Math.max(0.2, 2 * tanE + stackView.earthRadiusRatio);
    const radius = Math.max(40, Math.min(stackView.radiusRatio * w, radiusCap));
    // 地球半径严格等于板半径的 45%（不再另设 0.14h 上限，否则 0.45R
    // 会在参考画布上被截成 110 px，读不出"板宽的 22%"）。
    const earthRadius = Math.max(12, stackView.earthRadiusRatio * radius);
    // 地球顶点固定在 y=0；把整叠板整体下移，让 L1 底面落在
    // y = -0.16·earthRadius：穹顶有一小截插进 L1，可见接触从"一个点"
    // 变成一个宽度约 2·sqrt(R²-(R-0.16R)²) ≈ 1.1R 的圆环。
    // 板厚、映射端点与 L1 顶面以上的相对位置都不变，只改整体 y 偏移。
    const firstBottomRaw = stackFraction(shellBounds.get("L1")[0]) * H;
    const embedDepth = 0.16 * earthRadius;
    const shiftY = Math.max(0, firstBottomRaw) + embedDepth;
    const stackTop = H + 5 * gapWorld - shiftY;
    // 取景中心对齐"最高板的远端"与"最低板近端"的中点；这两端的水平
    // 深度项在屏幕纵向上正好抵消，内容才会上下居中。
    const firstBottom = firstBottomRaw - shiftY;
    // 裁掉穹顶插进 L1 的那一截（y > firstBottom）：世界坐标平面，
    // 每次布局更新 constant；贴在穹顶材质上的引用不变。
    stackEarthClip.constant = firstBottom;
    const centerY = (stackTop + firstBottom) / 2;
    // 竖直方向被仰角压扁 cosE：用 1/cosE 的 zoom 精确补回，
    // 屏幕上的板厚因此严格等于映射厚度（30.06 / 20.04 / …）。
    const fitZoom = 1 / Math.max(0.2, cosE);
    stackLayout = {
      radius,
      earthRadius,
      gapWorld,
      gapPxActual: gapWorld * cosE,
      H,
      stackTop,
      firstBottom,
      shiftY,
      centerY,
      fitZoom,
      sinE,
      cosE,
    };

    cameraC.left = -w / 2;
    cameraC.right = w / 2;
    cameraC.top = h / 2;
    cameraC.bottom = -h / 2;
    cameraC.updateProjectionMatrix();

    const az = deg(stackView.azimuthDeg);
    // 正交相机沿视线后退的距离只影响近/远裁剪。方位 125° 时切面两端沿
    // 视线的深度差约 R·|cos125°| ≈ 0.574R（1440 画布 R≈346.5 → 199），
    // 固定 180 会把左端推到相机后方、被近平面裁掉。按半径留足余量。
    const cameraDistance = Math.max(180, radius * 2 + 200);
    cameraC.far = Math.max(5000, cameraDistance + radius * 3);
    const dir = new THREE.Vector3(
      Math.cos(az) * Math.cos(elevation),
      Math.sin(elevation),
      Math.sin(az) * Math.cos(elevation)
    ).multiplyScalar(cameraDistance);
    cameraC.position.copy(dir).add(new THREE.Vector3(0, centerY, 0));
    cameraC.lookAt(0, centerY, 0);
    controlsC.target.set(0, centerY, 0);
    cameraC.zoom = stackInteracted ? cameraC.zoom : fitZoom;
    cameraC.updateProjectionMatrix();
    controlsC.update();
  }

  function resizeC() {
    layoutStack();
    rebuildStackStatic();
    if (stackPlan) applyStackPlan(stackPlan);
    updateStackPointScale();
  }

  /* ================================================================== *
   * 交互：B/A 点选、A 悬停、重置
   * ================================================================== */
  let downPoint = null;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function setRayFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  function pickB(event) {
    setRayFromEvent(event);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    const targets = [...bPointViews.values()]
      .filter((view) => view.points.visible)
      .map((view) => view.points);
    raycaster.params.Points.threshold = 0.08;
    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const key = hits[0].object.userData.layerKey;
    return key ? { key, point: hits[0].point.toArray() } : null;
  }

  function pickRingBar(event) {
    setRayFromEvent(event);
    cameraA.updateMatrixWorld();
    raycaster.setFromCamera(pointer, cameraA);
    const hits = raycaster.intersectObjects(ringBarGroup.children, false);
    if (!hits.length) return null;
    return hits[0].object.userData;
  }

  function onPointerDown(event) {
    downPoint = [event.clientX, event.clientY];
  }

  function onPointerUp(event) {
    if (!downPoint) return;
    const moved = Math.hypot(event.clientX - downPoint[0], event.clientY - downPoint[1]);
    downPoint = null;
    if (moved > 4) return;
    if (mode === "b") {
      const hit = pickB(event);
      if (hit && typeof options.onSelect === "function") options.onSelect(hit.key);
      return;
    }
    if (mode === "a") {
      const hit = pickRingBar(event);
      if (hit && typeof options.onSelect === "function") options.onSelect(hit.key);
    }
  }

  function onPointerMove(event) {
    if (mode !== "a" || event.buttons) return;
    const hit = pickRingBar(event);
    if (typeof options.onHover === "function") {
      options.onHover(
        hit
          ? {
              key: hit.key,
              from: hit.from,
              to: hit.to,
              count: hit.count,
              clientX: event.clientX,
              clientY: event.clientY,
            }
          : null
      );
    }
  }

  function onPointerLeave() {
    if (typeof options.onHover === "function") options.onHover(null);
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerleave", onPointerLeave);

  /* ================================================================== *
   * 尺寸 / 视图切换 / 对外接口
   * ================================================================== */
  function resizeA() {
    const scale = Math.max(
      ringView.halfWidth / Math.max(1, width / 2),
      ringView.halfHeight / Math.max(1, height / 2)
    );
    cameraA.left = -scale * (width / 2);
    cameraA.right = scale * (width / 2);
    cameraA.top = scale * (height / 2);
    cameraA.bottom = -scale * (height / 2);
    cameraA.updateProjectionMatrix();
    ringPxPerUnit = 1 / scale;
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
    resizeC();
    renderer.setSize(width, height, false);
    updateBPointScale();
    updateStackPointScale();
    layoutRingLabels();
    updateRingTopLabels();
    requestRender();
  }

  const observer = new ResizeObserver(() => resize());
  observer.observe(host);
  controls.addEventListener("change", () => requestRender());
  controlsA.addEventListener("change", () => {
    layoutRingLabels();
    updateRingTopLabels();
    requestRender();
  });
  controlsC.addEventListener("change", () => requestRender());

  const B_ARIA_LABEL =
    "B 壳层点云：七条边界线标出六层，点按真实高度落在球面上；点掉进 90 度楔形切口的部分不画。可拖动旋转、滚轮缩放，点击点云选中一层。";
  const A_ARIA_LABEL =
    "A 环形径向：六层铺成六个同心环，95 个高度 bin 各是一根柱子；柱高按数量的立方根缩放。可拖动旋转、滚轮缩放。";
  const C_ARIA_LABEL =
    "C 立体剖面：地球穹顶在底部，六块同半径的板从下往上叠，竖直方向是压缩过的高度。可拖动旋转、滚轮缩放，滑块调整剖切角。";

  function setMode(next) {
    const prev = mode;
    const nextMode = next === "a" ? "a" : next === "c" ? "c" : "b";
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
      layoutRingLabels();
      if (visible && ringPlan) playEntrance();
    }
    if (!anim.playing) renderNow();
    else requestRender();
  }

  function placeStackDefault() {
    stackInteracted = false;
    layoutStack();
    cameraC.zoom = stackLayout.fitZoom;
    cameraC.updateProjectionMatrix();
    controlsC.update();
  }

  function describeAnimation() {
    if (mode !== "a" || !ringPlan) {
      return {
        playing: anim.playing,
        pending: anim.pending,
        durationMs: ringEntranceDuration(),
        layers: 0,
        bars: 0,
        scales: [],
      };
    }
    const scales = ringPlan.rings.map((ring) => {
      const values = ringBarMeshes
        .filter((mesh) => mesh.userData.key === ring.key)
        .map((mesh) => +mesh.scale.y.toFixed(4));
      return { key: ring.key, min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null };
    });
    return {
      playing: anim.playing,
      pending: anim.pending,
      durationMs: ringEntranceDuration(),
      layerStepMs: ringView.entranceLayerStepMs,
      intraMs: ringView.entranceIntraMs,
      growMs: ringView.entranceGrowMs,
      elapsedMs: anim.playing ? performance.now() - anim.start : null,
      layers: ringPlan.rings.length,
      bars: ringBarMeshes.length,
      scales,
    };
  }

  return {
    canvas,
    scene,
    sceneA,
    sceneC,
    camera,
    cameraA,
    cameraC,
    renderer,

    show() {
      visible = true;
      resize();
      if (mode === "a" && anim.pending && ringPlan) playEntrance();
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
        placeStackDefault();
        requestRender();
        return;
      }
      if (mode === "a") {
        cameraA.position.copy(ringHome);
        cameraA.zoom = 1;
        cameraA.up.set(0, 1, 0);
        cameraA.lookAt(0, 0, 0);
        cameraA.updateProjectionMatrix();
        controlsA.target.set(0, 0, 0);
        controlsA.update();
        layoutRingLabels();
        updateRingTopLabels();
        requestRender();
        return;
      }
      bInteracted = false;
      camera.position.copy(bCameraPosition());
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      camera.lookAt(0, 0, 0);
      controls.target.set(0, 0, 0);
      controls.update();
      requestRender();
    },

    setMode,

    setSelected(key) {
      selectedKey = key || null;
      applyBSelection();
      requestRender();
    },

    setRingPlan(plan) {
      applyRingPlan(plan);
    },

    setBPlan(plan) {
      applyBPlan(plan);
    },

    setStackPlan(plan) {
      applyStackPlan(plan);
    },

    setStackCut(value) {
      setStackCut(value);
    },

    setBCut(value) {
      setBCut(value);
    },

    /** 测试/排查用：分开关闭 C 的各几何组，确认某一层视觉来源。 */
    setStackDebug(flags) {
      const f = flags || {};
      if (typeof f.slabs === "boolean") stackSlabGroup.visible = f.slabs;
      if (typeof f.faces === "boolean") stackCutFaceGroup.visible = f.faces;
      if (typeof f.boundaries === "boolean") stackBoundaryGroup.visible = f.boundaries;
      if (typeof f.points === "boolean") stackPointGroup.visible = f.points;
      if (typeof f.earth === "boolean") stackEarthGroup.visible = f.earth;
      renderNow();
    },

    // 兼容旧调用：老面板把 C 的点云计划叫 setCloudPlan
    setCloudPlan(plan) {
      applyStackPlan(plan);
    },

    describeB,
    describeBPoints,
    describeRings,
    describeStack,
    describeAnimation,
    replayEntrance,

    setShells(shells) {
      for (const shell of shells) {
        if (!shellBounds.has(shell.key)) continue;
        shellBounds.set(shell.key, [shell.from, shell.to]);
        bShells.set(shell.key, { key: shell.key, from: shell.from, to: shell.to });
      }
      rebuildBScene();
      applyBSelection();
      requestRender();
    },

    setGeo() {
      // B 已去掉 GEO 环装饰；保留空方法避免调用方报错。
    },

    cloudPositionOf(norad) {
      if (!cloudCache) return null;
      const coord = cloudCache.get(Number(norad));
      return coord ? coord.slice() : null;
    },

    describeCloud() {
      return {
        cacheSize: cloudCache ? cloudCache.size : 0,
        propagationMs: cloudTiming.ms,
        propagationFailures: cloudTiming.failures,
        propagationTotal: cloudTiming.total,
        tier: stackPlan ? (stackPlan.requested == null ? "all" : stackPlan.requested) : null,
        counts: stackPlan ? stackPlan.counts.slice() : [],
        rendered: stackPlan ? stackPlan.rendered : 0,
      };
    },

    render: requestRender,
    renderNow,

    rebuild() {
      rebuildBScene();
      if (bPlan) applyBPlan(bPlan);
      if (ringPlan) applyRingPlan(ringPlan);
      resize();
      requestRender();
    },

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

    setOrientation(azimuthDeg, elevationDeg) {
      camera.position
        .set(
          -Math.cos(deg(azimuthDeg)) * Math.cos(deg(elevationDeg)),
          Math.sin(deg(elevationDeg)),
          Math.sin(deg(azimuthDeg)) * Math.cos(deg(elevationDeg))
        )
        .multiplyScalar(48);
      camera.lookAt(0, 0, 0);
      controls.target.set(0, 0, 0);
      controls.update();
      requestRender();
    },

    describe() {
      const azimuth = THREE.MathUtils.radToDeg(Math.atan2(camera.position.z, -camera.position.x));
      const elevation = THREE.MathUtils.radToDeg(
        Math.asin(camera.position.y / camera.position.length())
      );
      return {
        camera: { azimuthDeg: azimuth, elevationDeg: elevation, zoom: camera.zoom },
        cutDeg: bCutDeg,
        cutStartDeg: cut.startDeg,
        cutEndDeg: cut.endDeg,
        solidStartDeg: bCutDeg,
        solidLengthDeg: 360 - bCutDeg,
        cutLines: bCutLines.length,
        earth: {
          phiStartDeg: bCutDeg,
          phiLengthDeg: 360 - bCutDeg,
        },
        selected: selectedKey,
        pixelsPerUnit: (height / Math.max(1e-6, camera.top - camera.bottom)) * camera.zoom,
        boundaries: bBoundaryViews.map((boundary) => ({
          alt: boundary.alt,
          radius: boundary.radius,
          rIn: radiusOfAlt(boundary.alt),
          layers: boundary.layers.slice(),
          dashed: Boolean(boundary.material.isLineDashedMaterial),
        })),
        shells: SHELL_KEYS.map((key) => {
          const bounds = shellBounds.get(key);
          return {
            key,
            from: bounds[0],
            to: bounds[1],
            rIn: radiusOfAlt(bounds[0]),
            rOut: radiusOfAlt(bounds[1]),
          };
        }),
        points: describeBPoints(),
        meshes: scene.children.reduce((sum, group) => sum + group.children.length, 0),
      };
    },

    stats() {
      let geometries = 0;
      let materials = 0;
      const seenGeometry = new Set();
      const seenMaterial = new Set();
      for (const sceneRoot of [scene, sceneA, sceneC]) {
        sceneRoot.traverse((object) => {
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
      }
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
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      controls.dispose();
      controlsA.dispose();
      controlsC.dispose();
      for (const sceneRoot of [scene, sceneA, sceneC]) {
        sceneRoot.traverse((object) => {
          if (object.geometry) object.geometry.dispose();
          if (object.material) {
            for (const item of Array.isArray(object.material) ? object.material : [object.material]) item.dispose();
          }
        });
      }
      if (ringOverlay.parentNode) ringOverlay.parentNode.removeChild(ringOverlay);
      renderer.dispose();
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };
}

// 经典 <script> 通过 window.Profile3D 取用；显式挂到 window 上，
// 这样按设计文档的 esbuild 命令（不带 --global-name）打包后依然可用。
// 作为 ESM 被 import 时，这句只是一个无害的全局赋值。
if (typeof window !== "undefined") {
  window.Profile3D = { version, contextsCreated, propagate, create };
}
