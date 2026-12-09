// Procedural hero models: the Tiangong complex (天和 + 问天 + 梦天) and a generic Beidou
// navigation satellite. Everything is assembled from three.js primitives in metres, so the
// project stays offline, licence-free and parametric; no glTF or third-party asset is used.
//
// Model frame is LVLH: +X along the velocity vector, +Z towards the Earth centre (nadir),
// +Y completes the right-handed triad (Y = Z × X).

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const UP = new THREE.Vector3(0, 1, 0);
const TEXTURE_SPAN_M = 4.4; // one texture tile covers 4.4 m of solar wing, so cells stay square
const CELL_GRID = 4;

function panelTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d");
  context.fillStyle = "#0a1f47";
  context.fillRect(0, 0, 256, 256);
  const cell = 256 / CELL_GRID;
  for (let row = 0; row < CELL_GRID; row++) {
    for (let column = 0; column < CELL_GRID; column++) {
      const x = column * cell + 3;
      const y = row * cell + 3;
      const size = cell - 6;
      const gradient = context.createLinearGradient(x, y, x + size, y + size);
      gradient.addColorStop(0, "#2b63c4");
      gradient.addColorStop(1, "#143a80");
      context.fillStyle = gradient;
      context.fillRect(x, y, size, size);
      context.fillStyle = "rgba(164, 206, 255, 0.22)";
      context.fillRect(x + size / 2 - 1, y + 3, 2, size - 6);
      context.fillStyle = "rgba(6, 21, 47, 0.55)";
      context.fillRect(x, y + size / 2 - 1, size, 2);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

function createMaterials() {
  const map = panelTexture();
  const standard = (options) => new THREE.MeshStandardMaterial(options);
  return {
    hull: standard({ color: 0xf4f8ff, roughness: 0.75, metalness: 0.04 }),
    shade: standard({ color: 0xc3cfdd, roughness: 0.82, metalness: 0.06 }),
    metal: standard({ color: 0x97a5b5, roughness: 0.4, metalness: 0.68, side: THREE.DoubleSide }),
    dark: standard({ color: 0x27313e, roughness: 0.5, metalness: 0.4 }),
    panel: standard({
      map, color: 0xffffff, roughness: 0.36, metalness: 0.18, side: THREE.DoubleSide,
      // 背光时仍保留一点电池片纹理，模型在任何太阳角下都读得出太阳翼。
      emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.3,
    }),
    textures: [map],
  };
}

function panelGeometry(length, width) {
  const geometry = new THREE.BoxGeometry(length, width, 0.07);
  const uv = geometry.attributes.uv;
  const normal = geometry.attributes.normal;
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(normal.getZ(i)) < 0.5) continue;
    uv.setXY(i, uv.getX(i) * length / TEXTURE_SPAN_M, uv.getY(i) * width / TEXTURE_SPAN_M);
  }
  return geometry;
}

class Parts {
  constructor() {
    this.buckets = new Map();
  }

  push(material, geometry, matrix) {
    if (matrix) geometry.applyMatrix4(matrix);
    if (!this.buckets.has(material)) this.buckets.set(material, []);
    this.buckets.get(material).push(geometry);
  }

  // Cylinder (or cone frustum) from point a to point b; rA is the radius at a, rB at b.
  tube(material, a, b, rA, rB = rA, radial = 28) {
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const axis = to.clone().sub(from);
    const geometry = new THREE.CylinderGeometry(rB, rA, axis.length(), radial, 1, false);
    const rotation = new THREE.Quaternion().setFromUnitVectors(UP, axis.normalize());
    this.push(material, geometry, new THREE.Matrix4().compose(from.add(to).multiplyScalar(0.5), rotation, new THREE.Vector3(1, 1, 1)));
  }

  sphere(material, center, radius, scale = [1, 1, 1]) {
    const geometry = new THREE.SphereGeometry(radius, 28, 18);
    this.push(material, geometry, new THREE.Matrix4().compose(new THREE.Vector3(...center), new THREE.Quaternion(), new THREE.Vector3(...scale)));
  }

  box(material, center, size, euler = [0, 0, 0]) {
    const geometry = new THREE.BoxGeometry(...size);
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(...euler));
    this.push(material, geometry, new THREE.Matrix4().compose(new THREE.Vector3(...center), rotation, new THREE.Vector3(1, 1, 1)));
  }

  // Parabolic-looking dish: a spherical cap whose concave side looks along `facing`, plus a feed horn.
  dish(material, vertex, facing, rimRadius, depth = 0.42) {
    const direction = new THREE.Vector3(...facing).normalize();
    const radius = rimRadius / Math.sin(depth);
    const rotation = new THREE.Quaternion().setFromUnitVectors(UP, direction.clone().negate());
    const center = new THREE.Vector3(...vertex).addScaledVector(direction, radius);
    this.push(material, new THREE.SphereGeometry(radius, 24, 6, 0, Math.PI * 2, 0, depth),
      new THREE.Matrix4().compose(center, rotation, new THREE.Vector3(1, 1, 1)));
    const tip = new THREE.Vector3(...vertex).addScaledVector(direction, radius * 0.52);
    this.tube(material, vertex, tip.toArray(), 0.035, 0.035, 8);
    this.sphere(material, tip.toArray(), 0.09);
  }

  meshes(materials) {
    const meshes = [];
    for (const [name, list] of this.buckets) {
      const geometry = mergeGeometries(list);
      for (const part of list) part.dispose();
      meshes.push(new THREE.Mesh(geometry, materials[name]));
    }
    return meshes;
  }
}

// Two wings on one hub. `axis` is the direction the wings extend along, `normal` the panel
// normal at zero rotation; track() spins the pair about the axis to face the sun.
function createWingPair({ origin, axis, normal, length, width, gap, materials }) {
  const pivot = new THREE.Group();
  pivot.position.set(...origin);
  const x = new THREE.Vector3(...axis).normalize();
  const z = new THREE.Vector3(...normal).normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  const base = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const panels = new THREE.InstancedMesh(panelGeometry(length, width), materials.panel, 2);
  const booms = new THREE.InstancedMesh(new THREE.BoxGeometry(gap, 0.13, 0.13), materials.metal, 2);
  const offset = gap + length / 2;
  panels.setMatrixAt(0, new THREE.Matrix4().makeTranslation(offset, 0, 0));
  panels.setMatrixAt(1, new THREE.Matrix4().makeTranslation(-offset, 0, 0));
  booms.setMatrixAt(0, new THREE.Matrix4().makeTranslation(gap / 2, 0, 0));
  booms.setMatrixAt(1, new THREE.Matrix4().makeTranslation(-gap / 2, 0, 0));
  panels.instanceMatrix.needsUpdate = booms.instanceMatrix.needsUpdate = true;
  panels.frustumCulled = booms.frustumCulled = false;
  pivot.add(panels, booms);
  const spin = new THREE.Quaternion();
  const localX = new THREE.Vector3(1, 0, 0);
  return {
    node: pivot,
    track(sun) {
      spin.setFromAxisAngle(localX, Math.atan2(-sun.dot(y), sun.dot(z)));
      pivot.quaternion.copy(base).multiply(spin);
    },
  };
}

function assemble(parts, wings, materials, scale = 1) {
  // The scene owns the outer node's scale (constant on-screen size); the inner group carries the
  // per-variant size so `span` below is always the true longest dimension in metres.
  const node = new THREE.Group();
  const body = new THREE.Group();
  body.scale.setScalar(scale);
  body.add(...parts.meshes(materials));
  for (const wing of wings) body.add(wing.node);
  node.add(body);
  const sun = new THREE.Vector3(0, 0, -1);
  return {
    node,
    update(sunDirection) {
      sun.set(...sunDirection).normalize();
      for (const wing of wings) wing.track(sun);
    },
    dispose() {
      node.traverse((child) => {
        if (!child.isMesh) return;
        child.geometry.dispose();
      });
      for (const material of Object.values(materials)) {
        if (material.isMaterial) material.dispose();
      }
      for (const texture of materials.textures) texture.dispose();
    },
  };
}

// 中国空间站 T 字构型：核心舱沿 X，两实验舱沿 ±Y 挂在节点舱上，总跨度约 55 m
// （由问天 / 梦天资源舱太阳翼给出：2 × 26.5 m + 2 × 1.3 m 支臂）。
export function createStationModel() {
  const materials = createMaterials();
  const parts = new Parts();
  const wings = [];
  const ring = (material, x, radius, width = 0.22) => parts.tube(material, [x, 0, 0], [x - width, 0, 0], radius, radius);

  // 天和核心舱：节点舱（球形对接枢纽）→ 小柱段 → 大柱段 → 资源舱
  parts.tube("dark", [8.78, 0, 0], [8.62, 0, 0], 0.6, 0.6);
  parts.tube("hull", [8.62, 0, 0], [8.1, 0, 0], 0.8, 0.8);
  parts.sphere("hull", [6.6, 0, 0], 1.52);
  parts.tube("hull", [5.2, 0, 0], [0.6, 0, 0], 1.4, 1.4);
  parts.tube("shade", [0.6, 0, 0], [-0.2, 0, 0], 1.4, 2.1);
  parts.tube("hull", [-0.2, 0, 0], [-5.4, 0, 0], 2.1, 2.1);
  parts.tube("shade", [-5.4, 0, 0], [-8.6, 0, 0], 2.1, 2.1);
  parts.tube("hull", [-8.6, 0, 0], [-9.2, 0, 0], 2.1, 1.25);
  parts.tube("dark", [-9.2, 0, 0], [-9.45, 0, 0], 0.82, 0.82);
  ring("metal", 5.2, 1.44);
  ring("metal", -0.2, 2.14);
  ring("metal", -5.4, 2.14);
  ring("metal", -8.6, 2.14);
  for (const [x, angle] of [[4.3, 35], [3.1, 145], [2.0, 215], [4.0, 325], [1.2, 90], [2.6, 270]]) {
    const radians = angle * Math.PI / 180;
    const radial = [0, Math.cos(radians), Math.sin(radians)];
    parts.tube("dark", [x, radial[1] * 1.38, radial[2] * 1.38], [x, radial[1] * 1.44, radial[2] * 1.44], 0.24, 0.24, 16);
  }
  // 节点舱四个径向对接口：±Y 挂实验舱，+Z（对地）停载人飞船，−Z（对天）留空
  for (const direction of [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    parts.tube("dark", [6.6 + direction[0] * 1.36, direction[1] * 1.36, direction[2] * 1.36],
      [6.6 + direction[0] * 1.98, direction[1] * 1.98, direction[2] * 1.98], 0.84, 0.84, 24);
  }
  // 资源舱天线与太阳翼支座
  parts.dish("metal", [-6.4, 0, -2.12], [0, 0, -1], 0.62);
  parts.tube("metal", [-7.0, -2.1, 0], [-7.0, 2.1, 0], 0.3, 0.3, 16);
  wings.push(createWingPair({ origin: [-7.0, 0, 0], axis: [0, 1, 0], normal: [0, 0, -1], length: 9.5, width: 2.6, gap: 1.2, materials }));
  // 机械臂（收拢状态，贴着大柱段对天一侧）
  parts.tube("metal", [-2.0, 0, -2.1], [-2.0, 0, -2.45], 0.2, 0.2, 14);
  parts.tube("metal", [-2.0, 0, -2.45], [2.2, 0, -2.62], 0.085, 0.085, 10);
  parts.sphere("metal", [2.2, 0, -2.62], 0.17);
  parts.tube("metal", [2.2, 0, -2.62], [-1.5, 0, -2.9], 0.085, 0.085, 10);
  parts.tube("dark", [-1.5, 0, -2.9], [-1.9, 0, -2.95], 0.13, 0.13, 12);

  // 问天（+Y，气闸舱）与梦天（−Y，载荷舱 + 暴露平台）
  for (const sign of [1, -1]) {
    const along = (value) => [0, sign * value, 0];
    parts.tube("hull", along(1.98), along(7.2), 1.4, 1.4);
    parts.tube("shade", along(7.2), along(8.0), 1.4, 2.1);
    parts.tube("hull", along(8.0), along(13.6), 2.1, 2.1);
    parts.tube("shade", along(13.6), along(17.2), 2.1, 2.1);
    parts.tube("metal", along(8.0), along(7.78), 2.14, 2.14);
    parts.tube("metal", along(10.8), along(10.58), 2.14, 2.14);
    parts.tube("metal", along(13.6), along(13.38), 2.14, 2.14);
    parts.tube("metal", along(17.2), along(16.98), 2.14, 2.14);
    parts.tube("metal", [-1.25, sign * 16.4, 0], [1.25, sign * 16.4, 0], 0.32, 0.32, 16);
    wings.push(createWingPair({ origin: [0, sign * 16.4, 0], axis: [1, 0, 0], normal: [0, sign, 0], length: 26.5, width: 4.0, gap: 1.3, materials }));
    if (sign > 0) {
      parts.tube("hull", along(17.2), along(19.0), 1.4, 1.4);
      parts.tube("dark", along(19.0), along(19.3), 0.72, 0.72, 20);
    } else {
      parts.tube("hull", along(17.2), along(19.3), 1.4, 1.4);
      parts.box("metal", [0, sign * 20.0, 0], [1.7, 1.3, 0.22]);
      for (const x of [-0.55, 0, 0.55]) parts.box("dark", [x, sign * 20.0, 0.2], [0.36, 0.9, 0.2]);
    }
    parts.dish("metal", along(15.0).map((value, index) => value + (index === 2 ? -2.12 : 0)), [0, 0, -1], 0.5);
  }

  // 载人飞船（节点舱对地口，+Z）：轨道舱 → 返回舱 → 服务舱
  parts.tube("hull", [6.6, 0, 1.98], [6.6, 0, 4.6], 1.25, 1.25);
  parts.tube("shade", [6.6, 0, 4.6], [6.6, 0, 5.5], 1.25, 1.02);
  parts.tube("hull", [6.6, 0, 5.5], [6.6, 0, 7.3], 1.02, 1.42);
  parts.tube("shade", [6.6, 0, 7.3], [6.6, 0, 9.4], 1.42, 1.42);
  parts.tube("metal", [6.6, -1.42, 8.4], [6.6, 1.42, 8.4], 0.24, 0.24, 14);
  wings.push(createWingPair({ origin: [6.6, 0, 8.4], axis: [0, 1, 0], normal: [1, 0, 0], length: 4.6, width: 1.6, gap: 1.5, materials }));

  // 货运飞船（核心舱后向口，−X）：对接机构 → 货物舱 → 服务舱
  parts.tube("dark", [-9.45, 0, 0], [-9.7, 0, 0], 0.82, 0.82);
  parts.tube("hull", [-9.7, 0, 0], [-11.0, 0, 0], 1.1, 1.1);
  parts.tube("hull", [-11.0, 0, 0], [-15.6, 0, 0], 1.675, 1.675);
  parts.tube("shade", [-15.6, 0, 0], [-18.4, 0, 0], 1.675, 1.45);
  parts.tube("metal", [-18.4, 0, 0], [-19.0, 0, 0], 1.45, 1.0);
  parts.tube("metal", [-17.0, -1.7, 0], [-17.0, 1.7, 0], 0.26, 0.26, 14);
  wings.push(createWingPair({ origin: [-17.0, 0, 0], axis: [0, 1, 0], normal: [0, 0, -1], length: 5.2, width: 1.7, gap: 1.8, materials }));

  const model = assemble(parts, wings, materials);
  return { ...model, span: 55.6, spanKm: 0.055, spanLabel: "约 55 m" };
}

// 北斗导航卫星通用造型：箱体 + 两片太阳翼 + 碟形天线 + 相控阵阵面。
// MEO 与 IGSO / GEO 共用同一模型、两种配色：后者略大、箱体换成暖灰包覆层、碟形天线更大，
// 并多一副侧向星间链路天线。相控阵阵面朝地（+Z），主碟形天线朝上（−Z），近景斜上方机位可见。
export function createNavsatModel(variant = "meo") {
  const high = variant !== "meo";
  const scale = high ? 1.18 : 1;
  const materials = createMaterials();
  if (high) {
    materials.hull.color.set(0xd8c9a4);
    materials.shade.color.set(0xb3a684);
  }
  const parts = new Parts();
  const wings = [];
  const body = { x: 1.9, y: 2.0, z: 2.4 };
  const face = body.z / 2;
  parts.box("hull", [0, 0, 0], [body.x, body.y, body.z]);
  parts.box("shade", [0, 0, 0], [body.x + 0.04, body.y + 0.04, body.z * 0.34]);
  parts.box("shade", [0, 0, face + 0.02], [body.x * 0.92, body.y * 0.92, 0.06]);
  parts.box("metal", [0, 0, -face - 0.03], [body.x * 0.7, body.y * 0.7, 0.08]);
  // 相控阵阵面（对地）：3 × 4 个阵元
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 4; column++) {
      const x = (column - 1.5) * 0.36;
      const y = 0.12 + row * 0.34;
      parts.tube("metal", [x, y, face + 0.04], [x, y, face + 0.17], 0.11, 0.11, 12);
    }
  }
  // 对地小碟、导航天线与朝上的主碟
  parts.dish("metal", [-0.5, -0.62, face + 0.06], [0, 0, 1], high ? 0.5 : 0.4);
  parts.tube("metal", [0.62, -0.6, face + 0.05], [0.62, -0.6, face + 0.55], 0.09, 0.05, 10);
  parts.tube("metal", [-0.3, -0.1, -face], [-0.3, -0.1, -face - 0.42], 0.12, 0.12, 12);
  parts.dish("metal", [-0.3, -0.1, -face - 0.42], [0.25, 0.2, -1], high ? 0.78 : 0.6);
  parts.tube("metal", [0.55, 0.5, -face], [0.55, 0.5, -face - 0.75], 0.07, 0.04, 10);
  if (high) {
    parts.tube("metal", [body.x / 2, 0, 0.2], [body.x / 2 + 0.8, 0, 0.2], 0.05, 0.05, 8);
    parts.dish("metal", [body.x / 2 + 0.8, 0, 0.2], [1, 0, 0.25], 0.4);
  }
  parts.tube("metal", [0, -body.y / 2 - 0.1, 0], [0, body.y / 2 + 0.1, 0], 0.2, 0.2, 14);
  const length = high ? 3.9 : 3.4;
  const gap = body.y / 2 + 0.5;
  wings.push(createWingPair({ origin: [0, 0, 0], axis: [0, 1, 0], normal: [1, 0, 0], length, width: 1.5, gap, materials }));
  const model = assemble(parts, wings, materials, scale);
  const span = (body.y + 2 * (gap + length)) * scale;
  return { ...model, span, spanKm: span / 1000, spanLabel: `约 ${Math.round(span)} m` };
}
