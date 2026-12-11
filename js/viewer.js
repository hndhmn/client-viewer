import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Rhino3dmLoader } from 'three/addons/loaders/3DMLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { config } from './config.js';
import { initFeatures } from './features.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const root = document.documentElement;

/* ---------- Branding and text ---------- */
$('studio').textContent = config.studioName;
if (config.logo) { $('logo').src = config.logo; $('logo').hidden = false; }
const title = params.get('t');
const client = params.get('c');
if (title) { $('title').textContent = title; document.title = title; }
if (client) $('subtitle').textContent = client;
if (!root.dataset.theme) root.dataset.theme = config.defaultTheme;

/* ---------- Renderer, scene, camera ---------- */
const canvas = $('canvas');
const viewport = $('viewport');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0); // the page colour shows through behind the model
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;
// Cut planes shared by every model material (local clipping also clips shadows).
const cutPlanes = [];

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
camera.position.set(10, 8, 10);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.screenSpacePanning = true;

// Soft studio sky: gives the gentle reflections.
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.4;

// Warm sun, cool sky: sunny and shaded sides read clearly apart.
const hemi = new THREE.HemisphereLight('#dde7f5', '#cdc3b0', 0.85);
const sun = new THREE.DirectionalLight('#fff0dc', 3.4);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0001;
scene.add(hemi, sun, sun.target);

// Ground that catches shadows, plus a soft pad under the model so it doesn't float.
const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.18 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
ground.visible = false;
scene.add(ground);
const pad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: { tint: { value: new THREE.Color('#5b5345') }, strength: { value: 0.16 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 tint; uniform float strength; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(tint, strength * (1.0 - smoothstep(0.25, 1.0, d))); }',
}));
pad.rotation.x = -Math.PI / 2;
pad.renderOrder = -1;
pad.visible = false;
scene.add(pad);

// Multisampled buffers keep edges smooth with the ambient occlusion pass on.
const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, 300, 300);
gtao.output = GTAOPass.OUTPUT.Default;
gtao.blendIntensity = 1;
gtao.normalMaterial.clippingPlanes = cutPlanes;
composer.addPass(gtao);
composer.addPass(new OutputPass());

const edgeMat = new THREE.LineBasicMaterial({ color: 0x1e1e1e, transparent: true, opacity: 0.28, clippingPlanes: cutPlanes });
const CLAY = new THREE.Color('#efeeea');

/* ---------- State ---------- */
const opts = { ao: true, edges: true, shadows: true, clay: false, exact: false };
let sunTime = 0.62;
let model = null;
let meshes = [];
let layerGroups = [];
let radius = 10;
let center = new THREE.Vector3();
let modelBox = new THREE.Box3();
let unit = 1; // metres per model unit
let option = null; // active design option, if the model has any
let needsRender = true;
const invalidate = () => { needsRender = true; };
controls.addEventListener('change', invalidate);

/* ---------- Theme ---------- */
function applyTheme(t) {
  root.dataset.theme = t;
  const dark = t === 'dark';
  hemi.groundColor.set(dark ? '#5a554c' : '#cdc3b0');
  ground.material.opacity = dark ? 0.34 : 0.18;
  pad.material.uniforms.tint.value.set(dark ? '#000000' : '#5b5345');
  pad.material.uniforms.strength.value = dark ? 0.3 : 0.16;
  $('themeBtn').setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  invalidate();
}
applyTheme(root.dataset.theme);
$('themeBtn').addEventListener('click', () => {
  const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('viewer-theme', t); } catch (e) { /* storage unavailable */ }
  applyTheme(t);
});

/* ---------- Size and render loop ---------- */
const ro = new ResizeObserver(() => {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  invalidate();
});
ro.observe(viewport);

const frameHooks = [];
function renderNow() {
  if (opts.ao && model) composer.render();
  else renderer.render(scene, camera);
}
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  frameHooks.forEach((f) => f(now));
  if (controls.update()) needsRender = true;
  if (!needsRender) return;
  needsRender = false;
  renderNow();
  frameHooks.forEach((f) => f(now, true));
}
loop();

/* ---------- UI helpers ---------- */
function show(which, text) {
  $('empty').hidden = which !== 'empty';
  $('loading').hidden = which !== 'loading';
  $('error').hidden = which !== 'error';
  if (which === 'error') $('errText').textContent = text;
  if (which === 'loading') { $('loadText').textContent = text || 'Loading model…'; $('loadBar').style.width = '0%'; }
}
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

/* ---------- Loading ---------- */
function normalizeLink(u) {
  const url = new URL(u, location.href);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only web links are supported.');
  if (/(^|\.)dropbox\.com$/i.test(url.hostname)) {
    url.hostname = 'dl.dropboxusercontent.com';
    url.searchParams.delete('dl');
    url.searchParams.delete('raw');
  }
  return url;
}

async function loadFromLink(link) {
  show('loading', 'Downloading model…');
  let url;
  try { url = normalizeLink(link); } catch (e) { show('error', e.message); return; }
  let res;
  try { res = await fetch(url.href); } catch (e) {
    show('error', 'The file could not be downloaded. Check that the Dropbox link is shared with “Anyone with the link” and has not been removed.');
    return;
  }
  if (!res.ok) { show('error', `The server answered ${res.status}. The link may have expired or been unshared.`); return; }
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    $('loadText').textContent = total ? `Downloading ${mb(got)} of ${mb(total)}` : `Downloading ${mb(got)}`;
    $('loadBar').style.width = total ? `${(got / total) * 100}%` : `${Math.min(90, got / 4e5)}%`;
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  await parseBuffer(buf.buffer, url.pathname);
}

async function loadFromFile(file) {
  if (!file) return;
  show('loading', `Reading ${file.name}…`);
  if (!title) { $('title').textContent = file.name.replace(/\.[^.]+$/, ''); }
  await parseBuffer(await file.arrayBuffer(), file.name);
}

function isGLB(buf) {
  return buf.byteLength > 4 && new TextDecoder().decode(new Uint8Array(buf, 0, 4)) === 'glTF';
}

async function parseBuffer(buf, name) {
  $('loadText').textContent = 'Building the model…';
  $('loadBar').style.width = '95%';
  try {
    if (isGLB(buf) || /\.gltf$/i.test(name)) {
      const gltf = await new GLTFLoader().parseAsync(buf, '');
      setupModel(gltf.scene, 'gltf');
    } else {
      const loader = new Rhino3dmLoader();
      loader.setLibraryPath(new URL('../vendor/rhino3dm/', import.meta.url).href);
      const obj = await new Promise((resolve, reject) => loader.parse(buf, resolve, reject));
      loader.dispose();
      setupModel(obj, '3dm');
    }
  } catch (e) {
    console.error(e);
    show('error', 'This file could not be read. Rhino .3dm (version 7 or 8) and .glb files are supported.');
  }
}

/* ---------- Model setup ---------- */
function rhinoColor(o, layers) {
  const a = o.userData.attributes;
  if (a && a.drawColor) {
    return new THREE.Color().setRGB(a.drawColor.r / 255, a.drawColor.g / 255, a.drawColor.b / 255, THREE.SRGBColorSpace);
  }
  const m = Array.isArray(o.material) ? o.material[0] : o.material;
  return m && m.color ? m.color.clone() : CLAY.clone();
}

const GLASS = new THREE.Color('#a8c3cf');
// Section cuts: the inside of a cut solid is drawn as flat poché.
const capUniforms = { capColor: { value: new THREE.Color('#45423e') }, capOn: { value: 0 } };
function addCap(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.capColor = capUniforms.capColor;
    sh.uniforms.capOn = capUniforms.capOn;
    sh.fragmentShader = 'uniform vec3 capColor;\nuniform float capOn;\n' + sh.fragmentShader.replace(
      '#include <dithering_fragment>',
      '#include <dithering_fragment>\n  if (capOn > 0.5 && !gl_FrontFacing) gl_FragColor = vec4(capColor, 1.0);');
  };
  return mat;
}

// What a surface is, guessed from its layer, object or material name.
function roleOf(name, src) {
  if (/glass|glaz|curtain|window|vitr|skylight/.test(name)) return 'glass';
  if (src && src.transparent && src.opacity < 0.9) return 'glass';
  if (/pool|water|pond|fountain/.test(name)) return 'water';
  if (/grass|lawn|turf|green|plant|tree|shrub|hedge|landscap|veget/.test(name)) return 'plant';
  if (/metal|steel|alum|chrome|rail|track.?light/.test(name)) return 'metal';
  return 'solid';
}

function makeMaterial(role, src) {
  const base = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, clippingPlanes: cutPlanes, clipShadows: true };
  switch (role) {
    case 'glass': return new THREE.MeshStandardMaterial({ ...base, roughness: 0.05, metalness: 0.1, envMapIntensity: 2.2, transparent: true, opacity: src && src.transparent && src.opacity < 0.9 ? src.opacity : 0.3, depthWrite: false });
    case 'water': return new THREE.MeshStandardMaterial({ ...base, roughness: 0.06, metalness: 0, envMapIntensity: 2, transparent: true, opacity: 0.88 });
    case 'plant': return addCap(new THREE.MeshStandardMaterial({ ...base, roughness: 0.95, metalness: 0, envMapIntensity: 0.4 }));
    case 'metal': return addCap(new THREE.MeshStandardMaterial({ ...base, roughness: 0.35, metalness: 0.5, envMapIntensity: 1.2 }));
    default: return addCap(new THREE.MeshStandardMaterial({ ...base, roughness: 0.62, metalness: 0, envMapIntensity: 1 }));
  }
}

// Presentation-model colour care: no pure black, no shouting colours.
function soften(c) {
  const hsl = c.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  let { h, s, l } = hsl;
  if (s > 0.35) s = 0.35 + (s - 0.35) * 0.35;
  if (l < 0.2) l = 0.2 + l * 0.5;
  if (l > 0.94) l = 0.94;
  return new THREE.Color().setHSL(h, s, l, THREE.SRGBColorSpace);
}

function paint() {
  meshes.forEach((m) => {
    const d = m.userData;
    m.material.color.copy(opts.clay && d.role !== 'glass' ? CLAY : opts.exact ? d.baseColor : d.softColor);
  });
  invalidate();
}

function placeSun() {
  // 0 = morning (east), 1 = evening (west); north is Rhino's +Y.
  const az = THREE.MathUtils.degToRad(90 + 180 * sunTime);
  const el = THREE.MathUtils.degToRad(12 + 50 * Math.sin(Math.PI * sunTime));
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  sun.position.copy(center).addScaledVector(dir, radius * 3);
  sun.target.position.copy(center);
  sun.color.set(sunTime < 0.15 || sunTime > 0.85 ? '#ffd9b0' : '#fff0dc');
  // Low sun casts long shadows: widen the shadow area to match.
  const ext = radius * (1.1 + 1.2 * (1 - Math.sin(el)));
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -ext;
  sc.right = sc.top = ext;
  sc.near = radius * 0.5;
  sc.far = radius * 6;
  sc.updateProjectionMatrix();
  // Scale-aware offset: stops striped "shadow acne" on large or millimetre models.
  sun.shadow.normalBias = (ext * 2 / sun.shadow.mapSize.x) * 1.5;
  invalidate();
}

function setupModel(obj, kind) {
  if (model) { scene.remove(model); disposeModel(model); }
  model = obj;
  meshes = [];
  const layers = obj.userData.layers || [];
  if (kind === '3dm') obj.rotation.x = -Math.PI / 2; // Rhino is Z-up

  const drop = [];
  obj.traverse((o) => {
    if (o.isLight) { drop.push(o); return; }
    if (o.isLine || o.isPoints || o.isSprite) { o.visible = false; return; }
    if (!o.isMesh) return;
    const src = Array.isArray(o.material) ? o.material[0] : o.material;
    const layer = layers[o.userData.attributes?.layerIndex];
    const lname = `${layer?.fullPath || layer?.name || ''} ${o.name || ''} ${src?.name || ''}`.toLowerCase();
    const role = roleOf(lname, src);
    const color = rhinoColor(o, layers);
    o.userData.baseColor = color;
    o.userData.softColor = role === 'glass' ? color.clone().lerp(GLASS, 0.75) : soften(color);
    o.userData.role = role;
    o.material = makeMaterial(role, src);
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    o.castShadow = role !== 'glass';
    o.receiveShadow = true;
    meshes.push(o);
  });
  drop.forEach((o) => o.parent && o.parent.remove(o));

  // A model drawn only in black (Rhino's default layer colour) reads better in clay.
  const darkCount = meshes.filter((m) => m.userData.baseColor.getHSL({ h: 0, s: 0, l: 0 }).l < 0.04).length;
  setOpt('clay', meshes.length > 0 && darkCount / meshes.length > 0.8);
  paint();

  meshes.forEach((m) => { m.userData.layerOn = m.visible; });
  scene.add(obj);
  obj.updateMatrixWorld(true);
  frameScene();
  unit = kind === '3dm' ? unitOf(obj.userData.settings, radius) : 1;
  buildLayers(obj, kind, layers);
  show('none');
  $('navDock').hidden = false;
  $('panelToggle').hidden = false;
  features.onModel();
  home();
  invalidate();
  setTimeout(buildEdges, 30);
}

// Metres per model unit, from the Rhino file's unit setting (or a guess from its size).
function unitOf(settings, r) {
  const v = settings?.modelUnitSystem?.value ?? settings?.modelUnitSystem;
  const table = { 1: 1e-6, 2: 1e-3, 3: 1e-2, 4: 1, 5: 1e3, 8: 0.0254, 9: 0.3048 };
  if (table[v]) return table[v];
  return r > 2000 ? 1e-3 : 1;
}

function disposeModel(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material && o.material !== edgeMat) [].concat(o.material).forEach((m) => m.dispose());
  });
}

function frameScene() {
  const box = new THREE.Box3();
  meshes.forEach((m) => { if (m.visible) box.expandByObject(m); });
  if (box.isEmpty()) box.setFromObject(model);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  radius = Math.max(sphere.radius, 0.01);
  center = sphere.center;
  modelBox = box;

  ground.position.set(center.x, box.min.y - radius * 0.002, center.z);
  ground.scale.setScalar(radius * 20);
  ground.visible = opts.shadows;
  pad.position.set(center.x, box.min.y - radius * 0.003, center.z);
  pad.scale.setScalar(radius * 3.2);

  placeSun();

  camera.near = radius / 500;
  camera.far = radius * 60;
  camera.updateProjectionMatrix();

  gtao.updateGtaoMaterial({ radius: radius * 0.035, distanceExponent: 1.5, thickness: radius * 0.02, scale: 1.5, samples: 16, distanceFallOff: 1 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
}

// Camera position and target that frame the whole model from a direction.
function viewFor(dir) {
  const fov = THREE.MathUtils.degToRad(camera.fov);
  let dist = radius / Math.sin(fov / 2) * 0.88;
  if (camera.aspect < 1) dist /= camera.aspect;
  return { pos: center.clone().addScaledVector(dir.clone().normalize(), dist * 0.95), target: center.clone() };
}
const homeView = () => viewFor(new THREE.Vector3(1, 0.75, 1));
const topView = () => viewFor(new THREE.Vector3(0, 1, 0.0001));
function home() {
  const v = homeView();
  camera.position.copy(v.pos);
  controls.target.copy(v.target);
  controls.update();
  invalidate();
}

/* ---------- Edges (built in small batches so the page stays responsive) ---------- */
function buildEdges() {
  const list = meshes.slice();
  let i = 0;
  const step = () => {
    const end = Math.min(i + 40, list.length);
    for (; i < end; i++) {
      const m = list[i];
      if (m.userData.edges || !m.parent) continue;
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), edgeMat);
      line.raycast = () => {};
      m.add(line);
      m.userData.edges = line;
    }
    invalidate();
    if (i < list.length) setTimeout(step, 0);
  };
  step();
}

/* ---------- Layers panel ---------- */
function buildLayers(obj, kind, layers) {
  const groups = new Map();
  if (kind === '3dm') {
    meshes.forEach((m) => {
      const idx = m.userData.attributes?.layerIndex ?? -1;
      if (!groups.has(idx)) {
        const L = layers[idx] || {};
        const full = L.fullPath || L.name || 'Default';
        const c = L.color ? new THREE.Color().setRGB(L.color.r / 255, L.color.g / 255, L.color.b / 255, THREE.SRGBColorSpace) : null;
        groups.set(idx, { name: full.split('::').pop(), full, color: c, items: [] });
      }
      groups.get(idx).items.push(m);
    });
  } else {
    obj.children.forEach((child, n) => {
      const items = [];
      child.traverse((o) => { if (o.isMesh) items.push(o); });
      if (items.length) groups.set(n, { name: child.name || `Part ${n + 1}`, full: child.name, color: items[0].userData.baseColor, items });
    });
  }
  layerGroups = [...groups.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  buildOptions();
  const box = $('layers');
  box.textContent = '';
  if (layerGroups.length > 60 || layerGroups.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = kind === '3dm' ? 'This model has no layers to list.' : 'Layer toggles are available for .3dm files.';
    box.append(p);
    return;
  }
  layerGroups.forEach((g) => {
    const b = document.createElement('button');
    b.className = 'row';
    const on = g.items.some((m) => m.visible);
    b.setAttribute('aria-pressed', String(on));
    b.title = g.full || g.name;
    const sw = document.createElement('span');
    sw.className = 'sw';
    if (g.color) sw.style.background = '#' + g.color.getHexString(THREE.SRGBColorSpace);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = g.name;
    b.append(sw, nm, document.createElement('span'));
    b.addEventListener('click', () => {
      const v = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(v));
      g.items.forEach((m) => { m.userData.layerOn = v; });
      applyVisibility();
    });
    g.button = b;
    box.append(b);
  });
}
$('allLayers').addEventListener('click', () => {
  layerGroups.forEach((g) => { g.items.forEach((m) => { m.userData.layerOn = true; }); g.button?.setAttribute('aria-pressed', 'true'); });
  applyVisibility();
});

function applyVisibility() {
  meshes.forEach((m) => { m.visible = m.userData.layerOn && (!m.userData.opt || m.userData.opt === option); });
  invalidate();
}

/* ---------- Design options: layers named "OPT-A", "Option B", "Option 2"… ---------- */
function buildOptions() {
  const re = /^(?:opt|option)[\s._-]*([a-z0-9]+)(?=$|[\s._-])/i;
  const keys = new Set();
  layerGroups.forEach((g) => {
    const seg = (g.full || g.name || '').split('::').find((part) => re.test(part.trim()));
    const key = seg ? seg.trim().match(re)[1].toUpperCase() : null;
    g.items.forEach((m) => { m.userData.opt = key; });
    if (key) keys.add(key);
  });
  const list = [...keys].sort();
  const box = $('options');
  box.textContent = '';
  $('optSec').hidden = list.length < 2;
  if (list.length < 2) {
    meshes.forEach((m) => { m.userData.opt = null; });
    option = null;
    return;
  }
  option = list[0];
  list.forEach((k) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `Option ${k}`;
    b.setAttribute('aria-pressed', String(k === option));
    b.addEventListener('click', () => {
      option = k;
      box.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      applyVisibility();
    });
    box.append(b);
  });
  applyVisibility();
}

/* ---------- Display options ---------- */
function setOpt(key, val) {
  opts[key] = val;
  document.querySelector(`[data-opt="${key}"]`)?.setAttribute('aria-pressed', String(val));
  if (key === 'edges') edgeMat.visible = val;
  if (key === 'shadows') { sun.castShadow = val; ground.visible = val && !!model; }
  if (key === 'clay' || key === 'exact') paint();
  invalidate();
}
document.querySelectorAll('[data-opt]').forEach((b) => {
  b.addEventListener('click', () => setOpt(b.dataset.opt, !opts[b.dataset.opt]));
});

/* ---------- Panel ---------- */
$('sun').addEventListener('input', (e) => { sunTime = e.target.value / 100; placeSun(); });
$('panelToggle').addEventListener('click', () => {
  const open = $('panel').classList.toggle('open');
  $('panelToggle').setAttribute('aria-expanded', String(open));
});

/* ---------- Files ---------- */
['fileInput', 'fileInput2'].forEach((id) => $(id).addEventListener('change', (e) => loadFromFile(e.target.files[0])));
viewport.addEventListener('dragover', (e) => { e.preventDefault(); $('empty').classList.add('drag'); });
viewport.addEventListener('dragleave', () => $('empty').classList.remove('drag'));
viewport.addEventListener('drop', (e) => {
  e.preventDefault();
  $('empty').classList.remove('drag');
  loadFromFile(e.dataTransfer.files[0]);
});

/* ---------- Tools: walk, views, tour, cuts, measure, screenshot ---------- */
const features = initFeatures({
  THREE, scene, camera, controls, renderer, canvas, viewport, frameHooks, capUniforms, edgeMat, cutPlanes,
  invalidate, renderNow, homeView, topView,
  get meshes() { return meshes; },
  get box() { return modelBox; },
  get center() { return center; },
  get radius() { return radius; },
  get unit() { return unit; },
  get title() { return $('title').textContent; },
  modelLink: params.get('m'),
  editing: !params.get('m') || params.get('edit') === '1',
  savedViews: params.get('v'),
});

/* ---------- Start ---------- */
const link = params.get('m');
if (link) {
  $('openLabel').hidden = true; // clients see the model only
  loadFromLink(link);
} else {
  show('empty');
}

// For testing in a browser console.
window.viewer = { scene, camera, controls, renderer, opts, setOpt, home, invalidate };
