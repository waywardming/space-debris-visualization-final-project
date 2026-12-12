import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EQUATOR_KM, POLAR_KM, sceneCoordinates } from "./orbit3d-model.js";

const flatness = POLAR_KM / EQUATOR_KM;
const MODEL_FADE_MS = 250;
const MODEL_ORDER = 2.5;

function earthGeometry() {
  const geometry = new THREE.SphereGeometry(1, 112, 72);
  const positions = geometry.attributes.position;
  const eccentricitySquared = 1 - flatness * flatness;
  // Each source sphere latitude indexes a geodetic latitude in the equirectangular map.
  for (let i = 0; i < positions.count; i++) {
    const sineLatitude = positions.getY(i);
    const radius = 1 / Math.sqrt(1 - eccentricitySquared * sineLatitude ** 2);
    positions.setXYZ(i, positions.getX(i) * radius, sineLatitude * radius * (1 - eccentricitySquared),
      positions.getZ(i) * radius);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function createEarth(textureUrl, render) {
  const texture = new THREE.TextureLoader().load(textureUrl, render);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const vertexShader = `
    varying vec2 texCoord;
    varying vec3 viewNormal;
    void main() {
      texCoord = uv;
      viewNormal = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  return new THREE.Mesh(earthGeometry(), new THREE.ShaderMaterial({
    vertexShader,
    uniforms: {
      earthMap: { value: texture },
      sunView: { value: new THREE.Vector3(-0.63, 0.45, 0.69) },
    },
    fragmentShader: `
      uniform sampler2D earthMap;
      uniform vec3 sunView;
      varying vec2 texCoord;
      varying vec3 viewNormal;
      void main() {
        vec3 n = normalize(viewNormal);
        float sunAngle = dot(n, sunView);
        float lit = smoothstep(-0.10, 0.44, sunAngle);
        vec3 surface = texture2D(earthMap, texCoord).rgb;
        surface = surface * (0.25 + 0.89 * lit) + vec3(0.004, 0.009, 0.020);
        float limb = pow(1.0 - max(n.z, 0.0), 4.5) * (0.33 + 0.67 * lit);
        surface += vec3(0.024, 0.15, 0.34) * limb;
        gl_FragColor = vec4(surface, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
}

function createAtmosphere() {
  const atmosphere = new THREE.Mesh(new THREE.SphereGeometry(1.042, 96, 64), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    vertexShader: `
      varying vec3 viewNormal;
      void main() {
        viewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 viewNormal;
      void main() {
        vec3 n = normalize(viewNormal);
        float edge = smoothstep(0.0, 0.27, abs(n.z));
        gl_FragColor = vec4(0.12, 0.41, 0.82, edge * 0.30);
      }`,
  }));
  atmosphere.scale.y = flatness;
  atmosphere.renderOrder = 1;
  return atmosphere;
}

function dots(capacity, pixelRatio) {
  const geometry = new THREE.BufferGeometry();
  const attribute = (size) =>
    new THREE.BufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", attribute(3));
  geometry.setAttribute("aTint", attribute(3));
  geometry.setAttribute("aSize", attribute(1));
  geometry.setDrawRange(0, 0);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { pixelRatio: { value: pixelRatio } },
    vertexShader: `
      uniform float pixelRatio;
      attribute vec3 aTint;
      attribute float aSize;
      varying vec3 pointTint;
      void main() {
        pointTint = aTint;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * pixelRatio;
      }`,
    fragmentShader: `
      varying vec3 pointTint;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        if (d > 0.5) discard;
        float bright = 1.0 - smoothstep(0.10, 0.24, d);
        float edge = 1.0 - smoothstep(0.19, 0.48, d);
        gl_FragColor = vec4(mix(pointTint, vec3(1.0), bright * 0.38), edge * 0.88 + bright * 0.12);
        #include <colorspace_fragment>
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 3;
  return points;
}

// Sun key light plus a weak ambient term so the night side of a model never goes fully black.
// The bounce light is re-aimed at the model so the lit side follows the earthshine direction.
function createLights() {
  return {
    sun: new THREE.DirectionalLight(0xfff6e8, 2.3),
    ambient: new THREE.AmbientLight(0xdbe7ff, 0.44),
    bounce: new THREE.DirectionalLight(0x6fa8ff, 0.5),
  };
}

function shellMaterial(color) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 0 },
      uCutA: { value: new THREE.Vector3(0, 0, 1) },
      uCutB: { value: new THREE.Vector3(1, 0, 0) },
      uCut: { value: 0 },
    },
    vertexShader: `
      varying vec3 viewNormal;
      varying vec3 localPosition;
      void main() {
        localPosition = position;
        viewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform vec3 uCutA;
      uniform vec3 uCutB;
      uniform float uCut;
      varying vec3 viewNormal;
      varying vec3 localPosition;
      void main() {
        if (uCut > 0.5 && dot(localPosition, uCutA) > 0.0 && dot(localPosition, uCutB) > 0.0) discard;
        float rim = pow(1.0 - abs(normalize(viewNormal).z), 2.4);
        gl_FragColor = vec4(uColor, uOpacity * (0.06 + 0.94 * rim));
        #include <colorspace_fragment>
      }`,
  });
}

function lineFrom(points, { color, opacity = 0.4, dashed = false, order = 1 }) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points.map((point) => new THREE.Vector3(...point)));
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, opacity, transparent: true, depthWrite: false, dashSize: 0.11, gapSize: 0.075 })
    : new THREE.LineBasicMaterial({ color, opacity, transparent: true, depthWrite: false });
  const line = new THREE.Line(geometry, material);
  if (dashed) line.computeLineDistances();
  line.renderOrder = order;
  return line;
}

function clearGroup(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.geometry?.dispose();
    child.material?.dispose();
  }
}

const easeInOut = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);

export function createOrbitScene(canvas, texture, capacity, onRender) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.01, 110);
  camera.position.set(9, 5, -17);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.zoomToCursor = true;
  controls.minZoom = 0.24;
  controls.maxZoom = 6.5;
  controls.rotateSpeed = 0.74;
  controls.zoomSpeed = 0.8;
  controls.update();

  let halfShort = 1.55;
  let width = 1;
  let height = 1;
  let frameRequested = false;
  let cameraRange = 20;
  let models = [];
  let modelFade = 0;
  let fadeToken = 0;
  let flyToken = 0;
  let shells = [];
  let shellOpacity = {};
  const wedge = { start: 0, enabled: false };
  const sun = new THREE.Vector3(-0.63, 0.45, 0.69);
  const reference = new THREE.Group();
  const planes = new THREE.Group();
  const shellGroup = new THREE.Group();
  const earth = createEarth(texture, requestRender);
  const swarm = dots(capacity, renderer.getPixelRatio());
  const light = createAtmosphere();
  const lights = createLights();
  scene.add(earth, light, reference, planes, shellGroup, swarm, lights.ambient, lights.sun, lights.bounce);
  controls.addEventListener("change", requestRender);

  function requestRender() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      camera.updateMatrixWorld();
      earth.material.uniforms.sunView.value.copy(sun).transformDirection(camera.matrixWorldInverse);
      lights.sun.position.copy(sun).multiplyScalar(40);
      layoutModels();
      renderer.render(scene, camera);
      onRender();
    });
  }

  function resize() {
    const previousHalf = camera.top / camera.zoom;
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    const ratio = width / height;
    camera.right = halfShort * Math.max(1, ratio);
    camera.top = halfShort * Math.max(1, 1 / ratio);
    camera.left = -camera.right;
    camera.bottom = -camera.top;
    // 画布变窄时"contain"会放大纵向视野；已经推近的镜头保持纵向视野不变，
    // 否则窗口一缩窄就会把近景挤出阈值。
    if (previousHalf < halfShort) camera.zoom = camera.top / previousHalf;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    requestRender();
  }

  // Models keep a constant on-screen size: the world scale is recomputed from the current
  // kilometres-per-pixel every frame, so zooming never changes how large the model looks.
  function layoutModels() {
    if (!models.length) return;
    const perPixel = 2 * camera.top / (camera.zoom * height);
    const basis = new THREE.Matrix4();
    for (const model of models) {
      basis.makeBasis(model.basis.x, model.basis.y, model.basis.z);
      model.node.position.copy(model.position);
      model.node.quaternion.setFromRotationMatrix(basis);
      model.node.scale.setScalar(model.pixels * perPixel / model.span);
      model.node.visible = modelFade > 0.002;
    }
    lights.bounce.position.copy(models[0].position).normalize().negate().multiplyScalar(40);
  }

  function applyModelFade(value) {
    modelFade = value;
    for (const model of models) {
      for (const material of model.materials) material.opacity = material.userData.baseOpacity * value;
    }
    requestRender();
  }

  function setModelFade(value, animate = false) {
    const token = ++fadeToken;
    if (!animate) return applyModelFade(value);
    const from = modelFade;
    const start = performance.now();
    const step = (now) => {
      if (token !== fadeToken) return;
      const k = Math.min(1, (now - start) / MODEL_FADE_MS);
      applyModelFade(from + (value - from) * k);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function writeModels(list) {
    for (const model of models) scene.remove(model.node);
    models = list.map((spec) => {
      const materials = new Set();
      spec.node.traverse((child) => {
        if (!child.isMesh) return;
        child.renderOrder = MODEL_ORDER;
        for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
          material.transparent = true;
          if (material.userData.baseOpacity === undefined) material.userData.baseOpacity = material.opacity;
          materials.add(material);
        }
      });
      scene.add(spec.node);
      return {
        node: spec.node,
        position: new THREE.Vector3(...spec.position),
        basis: {
          x: new THREE.Vector3(...spec.basis.x),
          y: new THREE.Vector3(...spec.basis.y),
          z: new THREE.Vector3(...spec.basis.z),
        },
        pixels: spec.pixels,
        span: spec.span,
        materials: [...materials],
      };
    });
    applyModelFade(modelFade);
  }

  function updateModelFrame(position, basis) {
    for (const model of models) {
      model.position.set(...position);
      model.basis.x.set(...basis.x);
      model.basis.y.set(...basis.y);
      model.basis.z.set(...basis.z);
    }
    layoutModels();
    requestRender();
  }

  // Compile the model materials ahead of the first near view, so entering it does not hitch.
  function warmModels(nodes) {
    const added = nodes.map((node) => {
      node.traverse((child) => {
        if (!child.isMesh) return;
        for (const material of Array.isArray(child.material) ? child.material : [child.material]) material.transparent = true;
      });
      scene.add(node);
      return node;
    });
    renderer.compile(scene, camera);
    for (const node of added) scene.remove(node);
  }

  function writePoints(samples, selected, emphasize) {
    const { position, aTint, aSize } = swarm.geometry.attributes;
    samples.forEach(({ object, state }, index) => {
      position.setXYZ(index, ...sceneCoordinates(state.position));
      const color = object.group.tint;
      aTint.setXYZ(index, color.r, color.g, color.b);
      const size = emphasize ? 5.5 : samples.length > 14000 ? 3.0 : samples.length > 5000 ? 3.45 : 3.8;
      aSize.setX(index, object === selected ? 9.2 : object.id === 25544 ? 7 : size);
    });
    swarm.geometry.setDrawRange(0, samples.length);
    position.needsUpdate = aTint.needsUpdate = aSize.needsUpdate = true;
    requestRender();
  }

  function writeTracks(tracks) {
    clearGroup(reference);
    for (const { arc, color, opacity, order } of tracks) {
      if (!arc.length) continue;
      const coords = new Float32Array(arc.length * 3);
      arc.forEach((point, index) => coords.set(sceneCoordinates(point), index * 3));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(coords, 3));
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, opacity, transparent: true, depthWrite: false }));
      line.renderOrder = order;
      reference.add(line);
    }
    requestRender();
  }

  // Persistent rings (constellation planes on 02, dashed layer outlines on 05). Scene coordinates.
  function writeRings(rings) {
    clearGroup(planes);
    for (const ring of rings) if (ring.points.length > 1) planes.add(lineFrom(ring.points, ring));
    requestRender();
  }

  function wedgeNormals() {
    const a = wedge.start;
    return {
      uCutA: new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)),
      uCutB: new THREE.Vector3(Math.sin(a + Math.PI / 2), 0, -Math.cos(a + Math.PI / 2)),
    };
  }

  function cutOutline(radius) {
    const points = [];
    const steps = 180;
    const span = wedge.enabled ? Math.PI * 1.5 : Math.PI * 2;
    for (let i = 0; i <= steps; i++) {
      const angle = wedge.start + span * i / steps;
      points.push([radius * Math.cos(angle), 0, radius * Math.sin(angle)]);
    }
    return points;
  }

  function cutArcs(radius) {
    const arcs = [];
    for (const angle of [wedge.start, wedge.start + Math.PI / 2]) {
      const points = [];
      for (let i = 0; i <= 72; i++) {
        const t = -Math.PI / 2 + Math.PI * i / 72;
        points.push([radius * Math.cos(t) * Math.cos(angle), radius * Math.sin(t), radius * Math.cos(t) * Math.sin(angle)]);
      }
      arcs.push(points);
    }
    return arcs;
  }

  // One entry per layer: { key, inner, outer, color }. Opacity is pushed later through updateShells.
  function writeShells(specs, { start = 0, cut = false } = {}) {
    clearGroup(shellGroup);
    wedge.start = start;
    wedge.enabled = cut;
    shellOpacity = {};
    shells = specs.map((spec) => {
      const surfaces = [shellMaterial(spec.color), shellMaterial(spec.color)];
      const outer = new THREE.Mesh(new THREE.SphereGeometry(spec.outer, 96, 48), surfaces[0]);
      const inner = new THREE.Mesh(new THREE.SphereGeometry(spec.inner, 96, 48), surfaces[1]);
      outer.renderOrder = inner.renderOrder = 2;
      const faceMaterial = new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
      const faces = [wedge.start, wedge.start + Math.PI / 2].map((angle) => {
        const face = new THREE.Mesh(new THREE.RingGeometry(spec.inner, spec.outer, 72, 1, -Math.PI / 2, Math.PI), faceMaterial);
        face.rotation.y = -angle;
        face.renderOrder = 2.2;
        face.userData.key = spec.key;
        return face;
      });
      const outline = new THREE.Group();
      outline.add(lineFrom(cutOutline(spec.outer), { color: spec.color, opacity: 0.55, dashed: true, order: 2.4 }));
      for (const arc of cutArcs(spec.outer)) outline.add(lineFrom(arc, { color: spec.color, opacity: 0.55, dashed: true, order: 2.4 }));
      shellGroup.add(inner, outer, ...faces, outline);
      return { key: spec.key, surfaces, faceMaterial, faces, outline };
    });
    applyShellState();
  }

  function applyShellState() {
    const normals = wedgeNormals();
    for (const shell of shells) {
      const opacity = Math.max(0, shellOpacity[shell.key] ?? 0);
      const visible = opacity > 0.004;
      for (const surface of shell.surfaces) {
        surface.uniforms.uOpacity.value = opacity;
        surface.uniforms.uCut.value = wedge.enabled ? 1 : 0;
        surface.uniforms.uCutA.value.copy(normals.uCutA);
        surface.uniforms.uCutB.value.copy(normals.uCutB);
      }
      shell.faceMaterial.opacity = Math.min(0.92, opacity * 0.72);
      shell.faces[0].visible = shell.faces[1].visible = visible && wedge.enabled;
      shell.outline.visible = visible;
    }
    requestRender();
  }

  function updateShells(opacityByKey) {
    shellOpacity = { ...opacityByKey };
    applyShellState();
  }

  function setShellCut(enabled) {
    wedge.enabled = enabled;
    applyShellState();
  }

  function project(point) {
    const vector = new THREE.Vector3(...sceneCoordinates(point)).project(camera);
    return { x: (vector.x + 1) * width / 2, y: (1 - vector.y) * height / 2, depth: vector.z };
  }

  function projectScene(vector) {
    const projected = new THREE.Vector3(...vector).project(camera);
    return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2, depth: projected.z };
  }

  // Which cut face is under the cursor, and at what radius (Earth radii): the 05 page reads the layer off it.
  function pickShell(x, y) {
    if (!wedge.enabled || !shells.length) return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1), camera);
    const hits = raycaster.intersectObjects(shells.flatMap((shell) => shell.faces), false);
    if (!hits.length) return null;
    return { key: hits[0].object.userData.key, radius: hits[0].point.length() };
  }

  function unobstructed(point) {
    const [x, y, z] = sceneCoordinates(point);
    const position = new THREE.Vector3(x, y / flatness, z);
    const direction = camera.getWorldDirection(new THREE.Vector3()).negate();
    direction.y /= flatness;
    const t = -position.dot(direction) / direction.lengthSq();
    return t <= 0 || position.addScaledVector(direction, t).lengthSq() > 1;
  }

  function zoom(factor) {
    camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
    camera.updateProjectionMatrix();
    requestRender();
  }

  function rotate(yaw, pitch) {
    const view = new THREE.Spherical().setFromVector3(camera.position);
    view.theta += yaw;
    view.phi = THREE.MathUtils.clamp(view.phi + pitch, 0.05, Math.PI - 0.05);
    camera.position.setFromSpherical(view);
    controls.update();
    requestRender();
  }

  function viewHalfHeight() {
    return camera.top / camera.zoom;
  }

  function worldPerPixel() {
    return 2 * camera.top / (camera.zoom * height);
  }

  // zoom = camera.top / halfHeight, so the limits are expressed as visible half-heights in Earth radii.
  function setZoomRange(minHalf, maxHalf) {
    controls.minZoom = camera.top / maxHalf;
    controls.maxZoom = camera.top / minHalf;
    if (camera.zoom < controls.minZoom) camera.zoom = controls.minZoom;
    if (camera.zoom > controls.maxZoom) camera.zoom = controls.maxZoom;
    camera.updateProjectionMatrix();
    requestRender();
  }

  function applyView(view) {
    controls.target.copy(view.target);
    camera.position.copy(view.target).addScaledVector(view.direction, view.distance);
    camera.zoom = view.zoom;
    camera.updateProjectionMatrix();
    controls.update();
    requestRender();
  }

  // Tween target, view direction, distance and zoom together; `done` fires once the camera lands.
  function flyTo(view, duration = 700, done) {
    const token = ++flyToken;
    const from = {
      target: controls.target.clone(),
      direction: camera.position.clone().sub(controls.target).normalize(),
      distance: camera.position.distanceTo(controls.target),
      zoom: camera.zoom,
    };
    const to = {
      target: new THREE.Vector3(...view.target),
      direction: new THREE.Vector3(...view.direction).normalize(),
      distance: view.distance ?? from.distance,
      zoom: view.zoom ?? from.zoom,
    };
    const turn = new THREE.Quaternion().setFromUnitVectors(from.direction, to.direction);
    const identity = new THREE.Quaternion();
    const limits = [controls.minZoom, controls.maxZoom];
    // Interpolate the visible half-height rather than the raw zoom, so a resize mid-flight
    // (which changes camera.top) cannot push the framing past the caller's target.
    const fromHalf = camera.top / from.zoom;
    const toHalf = view.halfHeight ?? camera.top / to.zoom;
    controls.minZoom = 1e-4;
    controls.maxZoom = 1e5;
    controls.enabled = false;
    const start = performance.now();
    const step = (now) => {
      if (token !== flyToken) return;
      const k = Math.min(1, Math.max(0, (now - start) / duration));
      const e = easeInOut(k);
      const direction = from.direction.clone().applyQuaternion(identity.clone().slerp(turn, e));
      const half = Math.exp(Math.log(fromHalf) + (Math.log(toHalf) - Math.log(fromHalf)) * e);
      applyView({
        target: from.target.clone().lerp(to.target, e),
        direction,
        distance: from.distance + (to.distance - from.distance) * e,
        zoom: camera.top / half,
      });
      if (k < 1) return requestAnimationFrame(step);
      controls.minZoom = limits[0];
      controls.maxZoom = limits[1];
      controls.enabled = true;
      done?.();
    };
    requestAnimationFrame(step);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas.parentElement);
  return {
    writePoints, writeTracks, writeRings, writeModels, updateModelFrame, setModelFade, warmModels, pickShell,
    writeShells, updateShells, setShellCut,
    setOrbitVisible(visible) {
      swarm.visible = visible;
      reference.visible = visible;
      planes.visible = visible;
      requestRender();
    },
    project, projectScene, unobstructed, requestRender, zoom, rotate, flyTo, applyView, setZoomRange,
    viewHalfHeight, worldPerPixel, size: () => ({ width, height }),
    halfShort: () => halfShort,
    cameraRange: () => cameraRange,
    zoomForHalfHeight: (half) => camera.top / half,
    view: () => ({
      target: controls.target.toArray(),
      direction: camera.position.clone().sub(controls.target).normalize().toArray(),
      distance: camera.position.distanceTo(controls.target),
      zoom: camera.zoom,
    }),
    orientEarth(angle, sunVector) {
      earth.rotation.y = angle;
      sun.set(...sunVector);
      requestRender();
    },
    fit(apogee, framingLimit = apogee, margin = 1.18) {
      halfShort = (1 + Math.max(500, Math.min(apogee, framingLimit)) / EQUATOR_KM) * margin;
      cameraRange = Math.max(20, 4 + apogee / EQUATOR_KM);
      controls.target.set(0, 0, 0);
      camera.position.setLength(cameraRange);
      controls.update();
      resize();
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      requestRender();
    },
    lookFrom(point) {
      controls.target.set(0, 0, 0);
      camera.position.set(...sceneCoordinates(point));
      camera.position.setLength(Math.max(cameraRange, 3 + camera.position.length()));
      controls.update();
      requestRender();
    },
    kilometersPerPixel() { return worldPerPixel() * EQUATOR_KM; },
  };
}

export function tint(hex) {
  return new THREE.Color(hex);
}
