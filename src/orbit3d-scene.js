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
  let bounds = [];
  let boundsVisible = true;
  let boundsLeo = false;
  let boundsFocus = null;
  const sun = new THREE.Vector3(-0.63, 0.45, 0.69);
  const reference = new THREE.Group();
  const planes = new THREE.Group();
  const boundsGroup = new THREE.Group();
  const earth = createEarth(texture, requestRender);
  const swarm = dots(capacity, renderer.getPixelRatio());
  const light = createAtmosphere();
  const lights = createLights();
  scene.add(earth, light, reference, planes, boundsGroup, swarm, lights.ambient, lights.sun, lights.bounce);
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
    samples.forEach(({ object, state, offset }, index) => {
      const [x, y, z] = sceneCoordinates(state.position);
      position.setXYZ(index, x + (offset?.[0] ?? 0), y + (offset?.[1] ?? 0), z + (offset?.[2] ?? 0));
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

  // Layer boundaries: one dashed equator ring per layer. Depth testing stays on so a ring
  // behind the planet is hidden by the earth; renderOrder sits above the point cloud.
  function applyBoundsState() {
    for (const bound of bounds) {
      const visible = boundsVisible && (bound.detail === "overview" || boundsLeo);
      bound.equator.visible = visible;
      if (bound.halo) bound.halo.visible = visible;
      bound.equator.material.opacity = boundsFocus == null ? 0.95 : bound.key === boundsFocus ? 1 : 0.55;
    }
    requestRender();
  }

  function writeBounds(specs) {
    clearGroup(boundsGroup);
    bounds = specs.map((spec) => {
      const equatorPoints = [];
      for (let i = 0; i <= 192; i++) {
        const angle = Math.PI * 2 * i / 192;
        equatorPoints.push([spec.radius * Math.cos(angle), 0, spec.radius * Math.sin(angle)]);
      }
      // renderOrder 必须高于点云的 3：点云 depthWrite=false，环要压在点云之上才读得出来。
      // 深色底衬先铺一条实线，彩色虚线压在上面，低轨那团白点云里也咬得住。
      const halo = lineFrom(equatorPoints, { color: "#05070d", opacity: 0.8, order: 3.5 });
      const equator = lineFrom(equatorPoints, { color: spec.color, opacity: 0.95, dashed: true, order: 3.6 });
      boundsGroup.add(halo, equator);
      return { key: spec.key, detail: spec.detail, equator, halo };
    });
    applyBoundsState();
  }

  function setBoundsDetail(leo) {
    boundsLeo = Boolean(leo);
    applyBoundsState();
  }

  function setBoundsVisible(on) {
    boundsVisible = Boolean(on);
    applyBoundsState();
  }

  function setBoundsFocus(key) {
    boundsFocus = key ?? null;
    applyBoundsState();
  }

  function project(point) {
    const vector = new THREE.Vector3(...sceneCoordinates(point)).project(camera);
    return { x: (vector.x + 1) * width / 2, y: (1 - vector.y) * height / 2, depth: vector.z };
  }

  function projectScene(vector) {
    const projected = new THREE.Vector3(...vector).project(camera);
    return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2, depth: projected.z };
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

  // 相机补间没有外部取消入口时，切视图会与仍在跑的 flyTo 抢镜头。
  function cancelFly() {
    flyToken++;
    controls.enabled = true;
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas.parentElement);
  return {
    writePoints, writeTracks, writeRings, writeModels, updateModelFrame, setModelFade, warmModels,
    writeBounds, setBoundsDetail, setBoundsVisible, setBoundsFocus,
    setOrbitVisible(visible) {
      swarm.visible = visible;
      reference.visible = visible;
      planes.visible = visible;
      requestRender();
    },
    project, projectScene, unobstructed, requestRender, zoom, rotate, flyTo, applyView, setZoomRange,
    viewHalfHeight, worldPerPixel, size: () => ({ width, height }), cancelFly,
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
