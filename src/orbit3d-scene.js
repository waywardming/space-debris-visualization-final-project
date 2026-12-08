import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EQUATOR_KM, POLAR_KM, sceneCoordinates } from "./orbit3d-model.js";

const flatness = POLAR_KM / EQUATOR_KM;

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

export function createOrbitScene(canvas, texture, capacity, onRender) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.01, 110);
  camera.position.set(9, 5, -17);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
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
  const sun = new THREE.Vector3(-0.63, 0.45, 0.69);
  const reference = new THREE.Group();
  const earth = createEarth(texture, requestRender);
  const swarm = dots(capacity, renderer.getPixelRatio());
  const light = createAtmosphere();
  scene.add(earth, light, reference, swarm);
  controls.addEventListener("change", requestRender);

  function requestRender() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      camera.updateMatrixWorld();
      earth.material.uniforms.sunView.value.copy(sun).transformDirection(camera.matrixWorldInverse);
      renderer.render(scene, camera);
      onRender();
    });
  }

  function resize() {
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    const ratio = width / height;
    camera.right = halfShort * Math.max(1, ratio);
    camera.top = halfShort * Math.max(1, 1 / ratio);
    camera.left = -camera.right;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    requestRender();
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
    for (const line of [...reference.children]) {
      reference.remove(line);
      line.geometry.dispose();
      line.material.dispose();
    }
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

  function project(point) {
    const vector = new THREE.Vector3(...sceneCoordinates(point)).project(camera);
    return { x: (vector.x + 1) * width / 2, y: (1 - vector.y) * height / 2, depth: vector.z };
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

  const observer = new ResizeObserver(resize);
  observer.observe(canvas.parentElement);
  return {
    writePoints, writeTracks, project, unobstructed, requestRender, zoom, rotate,
    orientEarth(angle, sunVector) {
      earth.rotation.y = angle;
      sun.set(...sunVector);
      requestRender();
    },
    fit(apogee, framingLimit = apogee) {
      halfShort = (1 + Math.max(500, Math.min(apogee, framingLimit)) / EQUATOR_KM) * 1.18;
      cameraRange = Math.max(20, 4 + apogee / EQUATOR_KM);
      camera.position.setLength(cameraRange);
      controls.update();
      camera.zoom = 1;
      resize();
    },
    lookFrom(point) {
      camera.position.set(...sceneCoordinates(point));
      camera.position.setLength(Math.max(cameraRange, 3 + camera.position.length()));
      controls.update();
      requestRender();
    },
    kilometersPerPixel() { return 2 * camera.top * EQUATOR_KM / (camera.zoom * height); },
  };
}

export function tint(hex) {
  return new THREE.Color(hex);
}
