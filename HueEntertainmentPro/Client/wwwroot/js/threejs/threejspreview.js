import * as THREE from './three.module.min.js';
import { OrbitControls } from './OrbitControls.js';
import { EffectComposer } from './postprocessing/EffectComposer.js';
import { RenderPass } from './postprocessing/RenderPass.js';
import { UnrealBloomPass } from './postprocessing/UnrealBloomPass.js';
import { OutputPass } from './postprocessing/OutputPass.js';
import { ShaderPass } from './postprocessing/ShaderPass.js';

const FLOOR_Y = -3;
const ROOM_SIZE = 15;
const HALF_ROOM = ROOM_SIZE / 2;
const CEILING_Y = FLOOR_Y + 7.5;
const WALL_CENTER_Y = FLOOR_Y + 3.75;
const HOME_POSITION = new THREE.Vector3(8.2, 4.6, 14.8);
const HOME_TARGET = new THREE.Vector3(0, -0.5, -0.4);
const INTRO_FROM_POSITION = new THREE.Vector3(0, 10, 25);
const INTRO_FROM_TARGET = new THREE.Vector3(0, -0.2, -1);
const INTRO_DURATION = 2.6;

let camera, scene, renderer, hemiLight, controls, clock;
let floorMat, wallMat, baseboardMat;
let composer, bloomPass, renderPass, outputPass, vignettePass;
let reflectionRT, mirrorCamera;
let floorMesh;
let floorDecals = [];
let wallBars = [];
let signMat, signTexture;
let discoBall, discoHalo;
let dustNear, dustFar, glowTexture, splashTexture;
let envRenderTarget;
let sharedBulbGeo, sharedBeamGeo, sharedSplashGeo;
const beamTimeUniform = { value: 0 };
let resizeObserver = null;
let containerEl = null;
let pollRaf = 0;
let disposed = false;
let introActive = true;
let introTime = 0;
let lastInteraction = 0;
let userInteracting = false;
let camReset = null;
let hudTimer = 0;

const textureMatrix = new THREE.Matrix4();
const lightMap = new Map(); // key -> light
let lastUpdate = 0;
let pendingLightData = null;
const updateInterval = 100; // ms

// Scratch objects reused every frame to avoid per-frame allocations
const _avgColor = new THREE.Color();
const _domColor = new THREE.Color();
const _showColor = new THREE.Color();
const _targetShowColor = new THREE.Color();
const _accentColor = new THREE.Color();
const _idleColor = new THREE.Color(0x2a1e66);
const _skyBase = new THREE.Color(0xcfe4ff);
const _groundBase = new THREE.Color(0x0f0e1c);
const _baseboardBase = new THREE.Color(0x3a2a80);
const _tmpColor = new THREE.Color();
const _colorScratch = new THREE.Color();
const _hsl = { h: 0, s: 0, l: 0 };
const _mirrorPlanePoint = new THREE.Vector3(0, FLOOR_Y, 0);
const _mirrorNormal = new THREE.Vector3(0, 1, 0);
const _mirrorView = new THREE.Vector3();
const _mirrorLook = new THREE.Vector3();

const BEAM_VERTEX = `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;
void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
}`;

const BEAM_FRAGMENT = `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uTime;
uniform float uPhase;
uniform float uCore;
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;
void main() {
  float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float soft = pow(facing, mix(1.7, 3.2, uCore));
  float along = mix(0.28, 1.0, smoothstep(0.0, 0.85, vUv.y));
  float shimmer = 0.88 + 0.12 * sin(uTime * 2.1 + uPhase + vUv.y * 7.0);
  float alpha = soft * along * shimmer * uIntensity;
  gl_FragColor = vec4(uColor, alpha);
}`;

const FLOOR_VERTEX = `
uniform mat4 uTextureMatrix;
varying vec3 vWorldPos;
varying vec4 vReflectCoord;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vReflectCoord = uTextureMatrix * worldPos;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}`;

const FLOOR_FRAGMENT = `
uniform sampler2D tReflection;
uniform vec3 uAvgColor;
uniform vec3 uAccentColor;
uniform vec3 uCameraPos;
uniform float uTime;
uniform float uEnergy;
varying vec3 vWorldPos;
varying vec4 vReflectCoord;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = vReflectCoord.xy / max(vReflectCoord.w, 0.0001);
  vec2 ripple = vec2(
    sin(vWorldPos.x * 1.7 + uTime * 1.1),
    cos(vWorldPos.z * 1.9 - uTime * 0.9)
  ) * 0.0016;
  vec2 ruv = uv + ripple;
  float blur = 0.0022;
  vec3 refl = texture2D(tReflection, ruv).rgb * 0.4;
  refl += texture2D(tReflection, ruv + vec2(blur, 0.0)).rgb * 0.15;
  refl += texture2D(tReflection, ruv - vec2(blur, 0.0)).rgb * 0.15;
  refl += texture2D(tReflection, ruv + vec2(0.0, blur)).rgb * 0.15;
  refl += texture2D(tReflection, ruv - vec2(0.0, blur)).rgb * 0.15;

  vec3 viewDir = normalize(uCameraPos - vWorldPos);
  float fresnel = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 2.1);
  float reflStrength = mix(0.16, 0.62, fresnel);

  // LED dance floor tiles
  vec2 grid = vWorldPos.xz / 1.5;
  vec2 cell = floor(grid);
  vec2 f = fract(grid);
  float h = hash21(cell);
  float edge = max(abs(f.x - 0.5), abs(f.y - 0.5));
  float tileMask = smoothstep(0.48, 0.44, edge);
  float seam = smoothstep(0.455, 0.5, edge);
  float wave = 0.5 + 0.5 * sin(uTime * 1.8 - length(cell - vec2(5.0)) * 0.9 + h * 6.2831);
  float tilePulse = smoothstep(0.22, 1.0, wave);
  vec3 tileCol = mix(uAvgColor, uAccentColor, h);
  vec3 color = vec3(0.007, 0.008, 0.018);
  color += tileCol * tileMask * (0.02 + 0.075 * tilePulse * (0.45 + uEnergy) + h * 0.014);
  color += mix(uAvgColor, vec3(0.35, 0.6, 1.0), 0.35) * seam * (0.03 + 0.09 * uEnergy);
  color += refl * reflStrength;
  color += uAvgColor * 0.005 * smoothstep(7.5, 0.0, length(vWorldPos.xz));
  gl_FragColor = vec4(color, 1.0);
}`;

const VignetteShader = {
  name: 'VignetteGrainShader',
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.3 }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 q = vUv - 0.5;
      float vig = smoothstep(0.18, 0.78, dot(q, q));
      c.rgb *= 1.0 - uVignette * vig;
      float n = fract(sin(dot(gl_FragCoord.xy + uTime * 17.0, vec2(12.9898, 78.233))) * 43758.5453);
      c.rgb += (n - 0.5) * 0.012;
      gl_FragColor = c;
    }`
};

export function renderPreviewGrid() {
  disposePreview();
  disposed = false;

  const tryStart = () => {
    if (disposed) return;
    const container = document.getElementById('container');
    if (!container) {
      pollRaf = requestAnimationFrame(tryStart);
      return;
    }
    initPreview(container);
  };
  tryStart();
}

function initPreview(container) {
  containerEl = container;
  disposed = false;
  lightMap.clear();
  floorDecals = [];
  wallBars = [];
  pendingLightData = null;
  lastUpdate = 0;
  introActive = true;
  introTime = 0;
  userInteracting = false;
  camReset = null;
  hudTimer = 0;
  _showColor.copy(_idleColor);
  _targetShowColor.copy(_idleColor);

  clock = new THREE.Clock();

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x020208);
  scene.fog = new THREE.FogExp2(0x02020a, 0.011);

  envRenderTarget = createEnvironment(renderer);
  scene.environment = envRenderTarget.texture;

  camera = new THREE.PerspectiveCamera(46, 1, 0.1, 140);
  camera.position.copy(INTRO_FROM_POSITION);
  camera.lookAt(INTRO_FROM_TARGET);

  hemiLight = new THREE.HemisphereLight(0xddeeff, 0x0f0e1c, 0.02);
  scene.add(hemiLight);

  glowTexture = createGlowTexture();
  splashTexture = createSplashTexture();

  // Geometry shared by every light fixture
  sharedBulbGeo = new THREE.SphereGeometry(0.35, 24, 16);
  sharedBeamGeo = new THREE.ConeGeometry(1, 1, 32, 1, true);
  sharedBeamGeo.translate(0, -0.5, 0); // apex at origin, base at y = -1
  sharedSplashGeo = new THREE.PlaneGeometry(1, 1);

  reflectionRT = new THREE.WebGLRenderTarget(512, 512, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true
  });
  mirrorCamera = new THREE.PerspectiveCamera();

  floorMat = new THREE.ShaderMaterial({
    uniforms: {
      tReflection: { value: reflectionRT.texture },
      uTextureMatrix: { value: textureMatrix },
      uAvgColor: { value: new THREE.Color(0x2a1e66) },
      uAccentColor: { value: new THREE.Color(0x166a9c) },
      uCameraPos: { value: new THREE.Vector3(0, 4, 15) },
      uTime: { value: 0 },
      uEnergy: { value: 0 }
    },
    vertexShader: FLOOR_VERTEX,
    fragmentShader: FLOOR_FRAGMENT
  });

  buildRoom();
  buildDiscoBall();
  buildDust();

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(INTRO_FROM_TARGET);
  controls.minDistance = 5;
  controls.maxDistance = 28;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = Math.PI / 2 - 0.04;
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.rotateSpeed = 0.7;
  controls.zoomSpeed = 0.8;
  controls.autoRotateSpeed = 0.35;
  controls.addEventListener('start', onControlStart);
  controls.addEventListener('end', onControlEnd);
  renderer.domElement.addEventListener('dblclick', onDoubleClick);

  const composerTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: 4
  });
  composer = new EffectComposer(renderer, composerTarget);
  renderPass = new RenderPass(scene, camera);
  bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.82, 0.6, 0.55);
  outputPass = new OutputPass();
  vignettePass = new ShaderPass(VignetteShader);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(vignettePass);

  resizeRenderer();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => resizeRenderer());
    resizeObserver.observe(containerEl);
  }
  window.addEventListener('resize', onWindowResize);

  renderer.setAnimationLoop(animate);
}

function buildRoom() {
  wallMat = new THREE.MeshStandardMaterial({
    color: 0x20202b,
    roughness: 0.62,
    metalness: 0.22,
    envMapIntensity: 0.4,
    emissive: 0x000000
  });

  const floorGeometry = new THREE.PlaneGeometry(ROOM_SIZE, ROOM_SIZE);
  floorMesh = new THREE.Mesh(floorGeometry, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.y = FLOOR_Y;
  scene.add(floorMesh);

  const wallGeometry = new THREE.PlaneGeometry(ROOM_SIZE, 7.5);

  const backWall = new THREE.Mesh(wallGeometry, wallMat);
  backWall.position.set(0, WALL_CENTER_Y, -HALF_ROOM);
  scene.add(backWall);

  const rightWall = new THREE.Mesh(wallGeometry, wallMat);
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.position.set(HALF_ROOM, WALL_CENTER_Y, 0);
  scene.add(rightWall);

  const leftWall = new THREE.Mesh(wallGeometry, wallMat);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-HALF_ROOM, WALL_CENTER_Y, 0);
  scene.add(leftWall);

  const ceilingMat = new THREE.MeshStandardMaterial({
    color: 0x08080f,
    roughness: 0.9,
    metalness: 0.1,
    envMapIntensity: 0.2
  });
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_SIZE, ROOM_SIZE), ceilingMat);
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = CEILING_Y;
  scene.add(ceiling);

  // Neon baseboard strips along the floor edges; tinted by the lights in animate()
  baseboardMat = new THREE.MeshBasicMaterial({
    color: _baseboardBase,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false
  });
  const stripGeo = new THREE.BoxGeometry(ROOM_SIZE, 0.06, 0.06);
  for (const [x, z, rotY] of [
    [0, -HALF_ROOM, 0],
    [0, HALF_ROOM, 0],
    [-HALF_ROOM, 0, Math.PI / 2],
    [HALF_ROOM, 0, Math.PI / 2]
  ]) {
    const strip = new THREE.Mesh(stripGeo, baseboardMat);
    strip.position.set(x, FLOOR_Y + 0.04, z);
    strip.rotation.y = rotY;
    scene.add(strip);
  }

  buildWallBars();
  buildNeonSign();
}

function buildWallBars() {
  const barGeo = new THREE.PlaneGeometry(0.085, 4.3);
  const addBar = (x, z, rotY, phase, alt) => {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false
    });
    const mesh = new THREE.Mesh(barGeo, mat);
    mesh.position.set(x, -0.75, z);
    mesh.rotation.y = rotY;
    mesh.userData.phase = phase;
    mesh.userData.alt = alt;
    scene.add(mesh);
    wallBars.push(mesh);
  };

  for (let i = 0; i < 13; i++) {
    const x = -6 + i;
    addBar(x, -HALF_ROOM + 0.06, 0, i * 0.55, i % 2 === 1);
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 11; i++) {
      const z = -5 + i;
      addBar(
        side * (HALF_ROOM - 0.06),
        z,
        side > 0 ? -Math.PI / 2 : Math.PI / 2,
        6.5 + i * 0.55 + (side > 0 ? 0.3 : 0),
        i % 2 === 0
      );
    }
  }
}

function buildNeonSign() {
  signTexture = createSignTexture(renderer);
  signMat = new THREE.MeshBasicMaterial({
    map: signTexture,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false
  });
  const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 1.44), signMat);
  signMesh.position.set(0, 2.75, -HALF_ROOM + 0.08);
  scene.add(signMesh);
}

function buildDiscoBall() {
  const ballMat = new THREE.MeshStandardMaterial({
    color: 0xe4ecff,
    metalness: 1,
    roughness: 0.12,
    flatShading: true,
    envMapIntensity: 2.2
  });
  discoBall = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 2), ballMat);
  discoBall.position.set(0, 3.3, 0);
  scene.add(discoBall);

  const chainMat = new THREE.MeshStandardMaterial({
    color: 0x3a3f55,
    roughness: 0.35,
    metalness: 0.9
  });
  const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.6, 8), chainMat);
  chain.position.set(0, 4.2, 0);
  scene.add(chain);

  const haloMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0x8899ff,
    transparent: true,
    opacity: 0.25,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false
  });
  discoHalo = new THREE.Sprite(haloMat);
  discoHalo.position.copy(discoBall.position);
  discoHalo.scale.set(3.6, 3.6, 1);
  scene.add(discoHalo);
}

function buildDust() {
  dustNear = createDust(160, 0.24, 0.3);
  dustFar = createDust(260, 0.12, 0.45);
  scene.add(dustNear);
  scene.add(dustFar);
}

function createDust(count, size, opacity) {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * ROOM_SIZE * 0.95;
    positions[i * 3 + 1] = FLOOR_Y + 0.2 + Math.random() * 7.0;
    positions[i * 3 + 2] = (Math.random() - 0.5) * ROOM_SIZE * 0.95;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0x8899cc,
    size,
    map: glowTexture,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true
  });
  return new THREE.Points(geometry, material);
}

function createGlowTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.18, 'rgba(255,255,255,0.65)');
  gradient.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createSplashTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.16, 'rgba(255,255,255,0.85)');
  gradient.addColorStop(0.4, 'rgba(255,255,255,0.35)');
  gradient.addColorStop(0.7, 'rgba(255,255,255,0.1)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 94, 0, Math.PI * 2);
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createSignTexture(rendererRef) {
  const width = 2048;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '10px';
  ctx.font = '800 118px "Segoe UI", "Helvetica Neue", Arial, sans-serif';

  ctx.strokeStyle = 'rgba(150,220,255,0.8)';
  ctx.lineWidth = 4;
  ctx.shadowColor = '#35c8ff';
  ctx.shadowBlur = 16;
  ctx.beginPath();
  ctx.moveTo(70, height / 2 + 60);
  ctx.lineTo(360, height / 2 + 60);
  ctx.moveTo(width - 360, height / 2 + 60);
  ctx.lineTo(width - 70, height / 2 + 60);
  ctx.stroke();

  const text = 'HUE ENTERTAINMENT PRO';
  const passes = [
    { color: '#ff2fd6', blur: 58 },
    { color: '#22d3ff', blur: 28 },
    { color: '#e9fbff', blur: 8 }
  ];
  for (const pass of passes) {
    ctx.shadowColor = pass.color;
    ctx.shadowBlur = pass.blur;
    ctx.fillStyle = pass.color;
    ctx.fillText(text, width / 2, height / 2 - 6);
  }
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.fillText(text, width / 2, height / 2 - 6);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = rendererRef.capabilities.getMaxAnisotropy();
  return texture;
}

function createEnvironment(rendererRef) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0, '#010208');
  gradient.addColorStop(0.38, '#04041a');
  gradient.addColorStop(0.48, '#1a0b46');
  gradient.addColorStop(0.54, '#0a0826');
  gradient.addColorStop(1, '#010104');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1024, 512);

  const blobs = [
    [180, 250, 230, 'rgba(255, 45, 200, 0.4)'],
    [512, 230, 260, 'rgba(90, 70, 255, 0.35)'],
    [850, 260, 220, 'rgba(30, 200, 255, 0.38)'],
    [1024, 250, 160, 'rgba(255, 45, 200, 0.28)'],
    [0, 250, 160, 'rgba(30, 200, 255, 0.28)']
  ];
  for (const [x, y, r, color] of blobs) {
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, color);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(rendererRef);
  const target = pmrem.fromEquirectangular(texture);
  texture.dispose();
  pmrem.dispose();
  return target;
}

function onControlStart() {
  introActive = false;
  camReset = null;
  userInteracting = true;
  lastInteraction = clock ? clock.elapsedTime : 0;
}

function onControlEnd() {
  userInteracting = false;
  lastInteraction = clock ? clock.elapsedTime : 0;
}

function onDoubleClick() {
  introActive = false;
  userInteracting = false;
  camReset = {
    fromPos: camera.position.clone(),
    fromTarget: controls.target.clone(),
    time: 0
  };
}

function onWindowResize() {
  resizeRenderer();
}

function resizeRenderer() {
  if (!renderer || !camera) return;
  let width = containerEl ? containerEl.clientWidth : 0;
  let height = containerEl ? containerEl.clientHeight : 0;
  if (width < 50 || height < 50) {
    width = window.innerWidth;
    height = window.innerHeight;
  }
  width = Math.max(1, width);
  height = Math.max(1, height);
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();

  if (composer) {
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);
  }
  if (reflectionRT) {
    const rw = Math.max(256, Math.floor(width * pixelRatio * 0.5));
    const rh = Math.max(256, Math.floor(height * pixelRatio * 0.5));
    reflectionRT.setSize(rw, rh);
  }
}

function updateAccentColor(source, target) {
  _colorScratch.copy(source).convertLinearToSRGB();
  _colorScratch.getHSL(_hsl);
  _colorScratch.setHSL(
    (_hsl.h + 0.38) % 1,
    Math.min(1, _hsl.s * 0.95 + 0.15),
    Math.max(_hsl.l, 0.42)
  );
  target.copy(_colorScratch).convertSRGBToLinear();
}

function updateWallBars(t, energy) {
  const bri = Math.min(energy, 1.5);
  for (const bar of wallBars) {
    const phase = bar.userData.phase;
    const wave = 0.5 + 0.5 * Math.sin(t * 1.9 - phase * 0.8);
    const wave2 = 0.5 + 0.5 * Math.sin(t * 3.1 + phase * 1.3 + 1.0);
    const intensity = (0.06 + 0.1 * wave + 0.04 * wave2) * (0.35 + bri * 1.5) + bri * 0.1 * wave;
    _tmpColor.copy(_idleColor).lerp(_showColor, 0.35 + 0.65 * Math.min(bri, 1));
    if (bar.userData.alt) _tmpColor.lerp(_accentColor, 0.35);
    _tmpColor.multiplyScalar(Math.max(0.04, intensity * 2.0));
    bar.material.color.copy(_tmpColor);
  }
}

function updateHud(energy) {
  const now = performance.now();
  if (now - hudTimer < 150) return;
  hudTimer = now;
  if (!containerEl) return;
  const wrapper = containerEl.closest('.preview-wrapper') || document.getElementById('threejsPreviewWrapper');
  if (!wrapper) return;
  const lightsEl = wrapper.querySelector('[data-hud="lights"]');
  const meterEl = wrapper.querySelector('[data-hud="meter"]');
  const energyEl = wrapper.querySelector('[data-hud="energy"]');
  const swatchEl = wrapper.querySelector('[data-hud="swatch"]');
  if (lightsEl) lightsEl.textContent = String(lightMap.size);
  const clamped = Math.max(0, Math.min(1, energy));
  if (meterEl) meterEl.style.transform = `scaleX(${clamped.toFixed(3)})`;
  if (energyEl) energyEl.textContent = Math.round(clamped * 100) + '%';
  if (swatchEl) {
    const hex = '#' + _showColor.getHexString();
    swatchEl.style.backgroundColor = hex;
    swatchEl.style.boxShadow = `0 0 10px ${hex}`;
  }
}

function updateCamera(dt, t) {
  if (introActive) {
    introTime += dt / INTRO_DURATION;
    const e = introTime >= 1 ? 1 : 1 - Math.pow(1 - introTime, 3);
    camera.position.lerpVectors(INTRO_FROM_POSITION, HOME_POSITION, e);
    controls.target.lerpVectors(INTRO_FROM_TARGET, HOME_TARGET, e);
    if (introTime >= 1) {
      introActive = false;
      introTime = 1;
      lastInteraction = t;
    }
  } else if (camReset) {
    camReset.time += dt / 1.1;
    const e = camReset.time >= 1 ? 1 : 1 - Math.pow(1 - camReset.time, 3);
    camera.position.lerpVectors(camReset.fromPos, HOME_POSITION, e);
    controls.target.lerpVectors(camReset.fromTarget, HOME_TARGET, e);
    if (camReset.time >= 1) camReset = null;
  }

  controls.autoRotate = !userInteracting && !camReset && !introActive && (t - lastInteraction > 4) && !document.hidden;
  controls.update();
}

function updateMirrorCamera() {
  camera.updateMatrixWorld();

  // Virtual camera mirrored across the floor plane
  _mirrorView.subVectors(_mirrorPlanePoint, camera.position);
  _mirrorView.reflect(_mirrorNormal).negate().add(_mirrorPlanePoint);
  mirrorCamera.position.copy(_mirrorView);

  _mirrorLook.set(0, 0, -1).applyQuaternion(camera.quaternion).add(camera.position);
  _mirrorView.subVectors(_mirrorPlanePoint, _mirrorLook);
  _mirrorView.reflect(_mirrorNormal).negate().add(_mirrorPlanePoint);

  mirrorCamera.up.set(0, 1, 0).applyQuaternion(camera.quaternion).reflect(_mirrorNormal);
  mirrorCamera.lookAt(_mirrorView);
  mirrorCamera.near = camera.near;
  mirrorCamera.far = camera.far;
  mirrorCamera.updateMatrixWorld();
  mirrorCamera.projectionMatrix.copy(camera.projectionMatrix);
  mirrorCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse);

  textureMatrix.set(
    0.5, 0.0, 0.0, 0.5,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );
  textureMatrix.multiply(mirrorCamera.projectionMatrix);
  textureMatrix.multiply(mirrorCamera.matrixWorldInverse);
}

function renderReflection() {
  updateMirrorCamera();

  floorMesh.visible = false;
  for (const decal of floorDecals) decal.visible = false;

  renderer.setRenderTarget(reflectionRT);
  renderer.clear();
  renderer.render(scene, mirrorCamera);
  renderer.setRenderTarget(null);

  floorMesh.visible = true;
  for (const decal of floorDecals) decal.visible = true;
}

function animate() {
  if (!renderer || disposed) return;

  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  const k = 1 - Math.exp(-12 * dt);

  if (pendingLightData && performance.now() - lastUpdate > updateInterval) {
    flushLightUpdate();
  }

  let weightSum = 0;
  let cr = 0, cg = 0, cb = 0;
  let briSum = 0;
  let domWeight = -1;

  for (const light of lightMap.values()) {
    const target = light.userData.target;
    const cur = light.userData.cur;

    light.position.lerp(target.position, k);
    cur.color.lerp(target.color, k);
    cur.bri += (target.bri - cur.bri) * k;

    applyLightState(light, cur, t);

    const b = Math.max(cur.bri, 0);
    cr += cur.color.r * b;
    cg += cur.color.g * b;
    cb += cur.color.b * b;
    weightSum += b;
    briSum += b;

    if (b > domWeight) {
      domWeight = b;
      _domColor.copy(cur.color);
    }
  }

  let energy = 0;
  if (weightSum > 0.0001) {
    _avgColor.setRGB(cr / weightSum, cg / weightSum, cb / weightSum);
    // Stay vivid even when many differently colored lights are active
    _avgColor.lerp(_domColor, 0.55);
    energy = briSum / Math.max(lightMap.size, 1);
  } else {
    _avgColor.setRGB(0, 0, 0);
    energy = 0;
  }
  energy = Math.max(0, Math.min(energy, 1.5));

  _targetShowColor.copy(_idleColor).lerp(_avgColor, Math.min(1, energy * 1.8));
  if (energy > 0.02) {
    _colorScratch.copy(_targetShowColor).convertLinearToSRGB();
    _colorScratch.getHSL(_hsl);
    _colorScratch.setHSL(
      _hsl.h,
      Math.min(1, _hsl.s * 1.2 + 0.1),
      Math.min(0.6, Math.max(0.38, _hsl.l))
    );
    _targetShowColor.copy(_colorScratch).convertSRGBToLinear();
  }
  _showColor.lerp(_targetShowColor, 1 - Math.exp(-2.2 * dt));
  updateAccentColor(_showColor, _accentColor);

  // Ambient bounce: the room's ambience follows the overall light color/energy
  hemiLight.color.lerpColors(_skyBase, _showColor, 0.55);
  hemiLight.groundColor.lerpColors(_groundBase, _showColor, 0.45);
  hemiLight.intensity = 0.08 + energy * 0.6;

  // Walls catch a soft wash of the dominant show color
  wallMat.emissive.copy(_showColor).multiplyScalar(0.04 + energy * 0.13);

  // Baseboards pick up the dominant color and breathe with the energy
  const basePulse = 0.45 + energy * 0.9 + 0.07 * Math.sin(t * 2.0);
  baseboardMat.color.lerpColors(_baseboardBase, _showColor, 0.7).multiplyScalar(basePulse);

  floorMat.uniforms.uTime.value = t;
  floorMat.uniforms.uAvgColor.value.copy(_showColor);
  floorMat.uniforms.uAccentColor.value.copy(_accentColor);
  floorMat.uniforms.uEnergy.value = energy;
  floorMat.uniforms.uCameraPos.value.copy(camera.position);

  updateWallBars(t, energy);

  // Gentle pulsing neon sign
  const signBrightness = 0.75 + 0.15 * Math.sin(t * 2.0) + 0.04 * Math.sin(t * 15.0) + energy * 0.4;
  signMat.color.setRGB(signBrightness, signBrightness, signBrightness);

  if (discoBall) {
    discoBall.rotation.y = t * 0.4;
    discoBall.rotation.x = Math.sin(t * 0.27) * 0.12;
    discoBall.position.y = 3.3 + Math.sin(t * 0.8) * 0.04;
    discoHalo.position.copy(discoBall.position);
    discoHalo.material.color.copy(_showColor);
    discoHalo.material.opacity = 0.1 + energy * 0.18;
    const haloScale = 3.2 + energy * 0.8 + Math.sin(t * 3.1) * 0.15;
    discoHalo.scale.set(haloScale, haloScale, 1);
  }

  // Slow drifting, faintly twinkling dust for atmosphere
  if (dustNear && dustFar) {
    dustNear.rotation.y = t * 0.015;
    dustFar.rotation.y = -t * 0.011;
    dustNear.position.y = Math.sin(t * 0.24) * 0.16;
    dustFar.position.y = Math.cos(t * 0.18) * 0.1;
    dustNear.material.opacity = 0.14 + 0.09 * Math.sin(t * 0.7) + energy * 0.16;
    dustFar.material.opacity = 0.18 + 0.08 * Math.cos(t * 0.55);
    dustNear.material.color.copy(_skyBase).lerp(_showColor, 0.75);
    dustFar.material.color.copy(_skyBase).lerp(_showColor, 0.6);
  }

  bloomPass.strength = 0.5 + energy * 0.25 + Math.sin(t * 1.8) * 0.02;
  bloomPass.radius = 0.5;
  bloomPass.threshold = 0.65;
  vignettePass.uniforms.uTime.value = t;
  vignettePass.uniforms.uVignette.value = 0.34;
  beamTimeUniform.value = t;

  updateCamera(dt, t);
  updateHud(energy);

  renderReflection();
  composer.render(dt);
}

export function scheduleLightUpdate(newLightData) {
  pendingLightData = newLightData;

  const now = performance.now();
  if (now - lastUpdate > updateInterval) {
    flushLightUpdate();
  }
}

function flushLightUpdate() {
  if (pendingLightData) {
    updateLights(pendingLightData);
    pendingLightData = null;
    lastUpdate = performance.now();
  }
}

export function updateLights(newLightData) {
  if (!scene || !newLightData) return;

  for (const light of newLightData) {
    const hex = String(light.hex ?? '000000').replace('#', '');
    let color = parseInt(hex, 16);
    if (!Number.isFinite(color)) color = 0;
    const bri = Number.isFinite(Number(light.bri)) ? Number(light.bri) : 0;
    const key = `${light.bridge ?? ''}${light.id}`;

    let existingLight = lightMap.get(key);

    if (bri == 0) {
      color = 0x000000;
    }

    const position = new THREE.Vector3(
      (Number(light.x) || 0) * 5,
      (Number(light.z) || 0) * 2,
      (Number(light.y) || 0) * -5
    );

    if (existingLight) {
      // Only update the target; the animation loop eases toward it
      existingLight.userData.target.position.copy(position);
      existingLight.userData.target.color.setHex(color);
      existingLight.userData.target.bri = bri;
    } else {
      const newLight = createLight(color, position, bri);
      newLight.userData.id = light.id;
      scene.add(newLight);
      lightMap.set(key, newLight);
    }
  }
}

// Applies the current (eased) color/brightness state to all parts of a light
function applyLightState(light, cur, t) {
  const bri = Math.max(cur.bri, 0);

  light.color.copy(cur.color);
  light.intensity = bri * 30;

  const bulb = light.userData.bulb;
  bulb.material.color.copy(cur.color).multiplyScalar(0.25);
  bulb.material.emissive.copy(cur.color);
  bulb.material.emissiveIntensity = 1.0 + bri * 2.2;
  const bulbScale = 0.15 + bri;
  bulb.scale.set(bulbScale, bulbScale, bulbScale);

  const glow = light.userData.glow;
  glow.material.color.copy(cur.color);
  glow.material.opacity = Math.min(bri * 0.75, 0.85);
  const glowScale = 1.3 + bri * 3.2;
  glow.scale.set(glowScale, glowScale, 1);

  const beamHeight = Math.max(light.position.y - FLOOR_Y, 0.01);
  const beamSpread = 1.0 + bri * 1.0;

  const beam = light.userData.beam;
  beam.material.uniforms.uColor.value.copy(cur.color);
  beam.material.uniforms.uIntensity.value = bri * 0.22;
  beam.scale.set(beamSpread, beamHeight, beamSpread);

  const beamInner = light.userData.beamInner;
  beamInner.material.uniforms.uColor.value.copy(cur.color);
  beamInner.material.uniforms.uIntensity.value = bri * 0.4;
  beamInner.scale.set(beamSpread * 0.42, beamHeight, beamSpread * 0.42);

  const splash = light.userData.splash;
  splash.material.color.copy(cur.color);
  splash.material.opacity = Math.min(bri * 0.34, 0.55);
  splash.position.set(light.position.x, FLOOR_Y + 0.03, light.position.z);
  const splashScale = 1.9 + bri * 3.5;
  splash.scale.set(splashScale, splashScale, 1);
  splash.rotation.z = t * 0.12 + splash.userData.phase;
}

// Creates a light fixture: point light + emissive bulb + glow sprite + volumetric beams + floor splash
function createLight(color, position, bri = 1) {
  const light = new THREE.PointLight(color, 1, 100, 2);
  light.position.copy(position);

  const bulbMaterial = new THREE.MeshStandardMaterial({
    emissive: color,
    emissiveIntensity: 1.2,
    color: 0xffffff,
    roughness: 0.25,
    metalness: 0,
    envMapIntensity: 0.3
  });
  const bulbMesh = new THREE.Mesh(sharedBulbGeo, bulbMaterial);
  light.add(bulbMesh);

  const glowMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color: color,
    transparent: true,
    opacity: 1,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false
  });
  const glowSprite = new THREE.Sprite(glowMaterial);
  light.add(glowSprite);

  const beamMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uIntensity: { value: 0 },
      uTime: beamTimeUniform,
      uPhase: { value: Math.random() * 10 },
      uCore: { value: 0 }
    },
    vertexShader: BEAM_VERTEX,
    fragmentShader: BEAM_FRAGMENT,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false
  });
  const beamMesh = new THREE.Mesh(sharedBeamGeo, beamMaterial);
  light.add(beamMesh);

  const beamInnerMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uIntensity: { value: 0 },
      uTime: beamTimeUniform,
      uPhase: { value: Math.random() * 10 },
      uCore: { value: 1 }
    },
    vertexShader: BEAM_VERTEX,
    fragmentShader: BEAM_FRAGMENT,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false
  });
  const beamInnerMesh = new THREE.Mesh(sharedBeamGeo, beamInnerMaterial);
  light.add(beamInnerMesh);

  // Color pool on the floor where the beam lands (world space, not a child)
  const splashMaterial = new THREE.MeshBasicMaterial({
    map: splashTexture,
    color: color,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false
  });
  const splashMesh = new THREE.Mesh(sharedSplashGeo, splashMaterial);
  splashMesh.rotation.x = -Math.PI / 2;
  splashMesh.userData.phase = Math.random() * Math.PI * 2;
  scene.add(splashMesh);
  floorDecals.push(splashMesh);

  light.userData.bulb = bulbMesh;
  light.userData.glow = glowSprite;
  light.userData.beam = beamMesh;
  light.userData.beamInner = beamInnerMesh;
  light.userData.splash = splashMesh;
  light.userData.target = {
    position: position.clone(),
    color: new THREE.Color(color),
    bri: bri
  };
  light.userData.cur = {
    color: new THREE.Color(color),
    bri: bri
  };

  applyLightState(light, light.userData.cur, 0);

  return light;
}

export function disposePreview() {
  disposed = true;

  if (pollRaf) {
    cancelAnimationFrame(pollRaf);
    pollRaf = 0;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  window.removeEventListener('resize', onWindowResize);

  if (renderer) {
    renderer.setAnimationLoop(null);
    renderer.domElement.removeEventListener('dblclick', onDoubleClick);
    if (renderer.domElement) renderer.domElement.remove();
  }
  if (controls) {
    controls.removeEventListener('start', onControlStart);
    controls.removeEventListener('end', onControlEnd);
    controls.dispose();
    controls = null;
  }
  if (scene) {
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const material of materials) {
          if (material.map) material.map.dispose();
          material.dispose();
        }
      }
    });
  }
  if (glowTexture) { glowTexture.dispose(); glowTexture = null; }
  if (splashTexture) { splashTexture.dispose(); splashTexture = null; }
  if (signTexture) { signTexture.dispose(); signTexture = null; }
  if (envRenderTarget) { envRenderTarget.dispose(); envRenderTarget = null; }
  if (reflectionRT) { reflectionRT.dispose(); reflectionRT = null; }
  if (composer) { composer.dispose(); composer = null; }
  if (renderer) { renderer.dispose(); renderer = null; }

  scene = null;
  camera = null;
  floorMesh = null;
  floorMat = null;
  wallMat = null;
  baseboardMat = null;
  signMat = null;
  discoBall = null;
  discoHalo = null;
  dustNear = null;
  dustFar = null;
  mirrorCamera = null;
  bloomPass = null;
  renderPass = null;
  outputPass = null;
  vignettePass = null;
  containerEl = null;
  floorDecals = [];
  wallBars = [];
  lightMap.clear();
  pendingLightData = null;
  lastUpdate = 0;
  introActive = true;
  introTime = 0;
  camReset = null;
  userInteracting = false;
  hudTimer = 0;
}
