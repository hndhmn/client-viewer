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
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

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
scene.environmentIntensity = 0.55;

const hemi = new THREE.HemisphereLight(0xffffff, 0xbdb8ad, 0.7);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0003;
scene.add(hemi, sun, sun.target);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.16 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
ground.visible = false;
scene.add(ground);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, 300, 300);
gtao.output = GTAOPass.OUTPUT.Default;
gtao.blendIntensity = 1;
composer.addPass(gtao);
composer.addPass(new OutputPass());

const edgeMat = new THREE.LineBasicMaterial({ color: 0x141414, transparent: true, opacity: 0.4 });
const CLAY = new THREE.Color('#efeeea');

/* ---------- State ---------- */
const opts = { ao: true, edges: true, shadows: true, clay: false };
let model = null;
let meshes = [];
let layerGroups = [];
let radius = 10;
let center = new THREE.Vector3();
let needsRender = true;
const invalidate = () => { needsRender = true; };
controls.addEventListener('change', invalidate);

/* ---------- Theme ---------- */
function applyTheme(t) {
  root.dataset.theme = t;
  const dark = t === 'dark';
  hemi.groundColor.set(dark ? '#55534e' : '#bdb8ad');
  ground.material.opacity = dark ? 0.32 : 0.16;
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

function loop() {
  requestAnimationFrame(loop);
  if (controls.update()) needsRender = true;
  if (!needsRender) return;
  needsRender = false;
  if (opts.ao && model) composer.render();
  else renderer.render(scene, camera);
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
    const lname = (layer?.fullPath || layer?.name || '').toLowerCase();
    let opacity = src && src.transparent && src.opacity < 1 ? src.opacity : 1;
    if (opacity === 1 && /glass|glaz|vitr/.test(lname)) opacity = 0.35;
    const color = rhinoColor(o, layers);
    o.userData.baseColor = color;
    o.material = new THREE.MeshStandardMaterial({
      color: color.clone(), roughness: 0.55, metalness: 0,
      side: THREE.DoubleSide, transparent: opacity < 1, opacity, depthWrite: opacity >= 1,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    o.castShadow = opacity >= 1;
    o.receiveShadow = true;
    meshes.push(o);
  });
  drop.forEach((o) => o.parent && o.parent.remove(o));

  // A model drawn only in black (Rhino's default layer colour) reads better in clay.
  const darkCount = meshes.filter((m) => m.userData.baseColor.getHSL({ h: 0, s: 0, l: 0 }).l < 0.04).length;
  setOpt('clay', meshes.length > 0 && darkCount / meshes.length > 0.8);

  scene.add(obj);
  obj.updateMatrixWorld(true);
  frameScene();
  buildLayers(obj, kind, layers);
  show('none');
  $('navDock').hidden = false;
  $('panelToggle').hidden = false;
  home();
  invalidate();
  setTimeout(buildEdges, 30);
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

  ground.position.set(center.x, box.min.y - radius * 0.002, center.z);
  ground.scale.setScalar(radius * 20);
  ground.visible = opts.shadows;

  const dir = new THREE.Vector3(-0.55, 0.85, 0.45).normalize(); // light from upper left
  sun.position.copy(center).addScaledVector(dir, radius * 3);
  sun.target.position.copy(center);
  const s = sun.shadow.camera;
  s.left = s.bottom = -radius * 1.15;
  s.right = s.top = radius * 1.15;
  s.near = radius * 0.5;
  s.far = radius * 6;
  s.updateProjectionMatrix();
  sun.shadow.normalBias = radius * 0.0015;

  camera.near = radius / 500;
  camera.far = radius * 60;
  camera.updateProjectionMatrix();

  gtao.updateGtaoMaterial({ radius: radius * 0.05, distanceExponent: 2, thickness: radius * 0.03, scale: 1.2, samples: 16, distanceFallOff: 1 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
}

function viewFrom(dir) {
  const fov = THREE.MathUtils.degToRad(camera.fov);
  let dist = radius / Math.sin(fov / 2) * 0.88;
  if (camera.aspect < 1) dist /= camera.aspect;
  camera.position.copy(center).addScaledVector(dir.clone().normalize(), dist * 0.95);
  controls.target.copy(center);
  controls.update();
  invalidate();
}
const home = () => viewFrom(new THREE.Vector3(1, 0.75, 1));
const top = () => viewFrom(new THREE.Vector3(0, 1, 0.0001));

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
      g.items.forEach((m) => { m.visible = v; });
      invalidate();
    });
    g.button = b;
    box.append(b);
  });
}
$('allLayers').addEventListener('click', () => {
  layerGroups.forEach((g) => { g.items.forEach((m) => { m.visible = true; }); g.button?.setAttribute('aria-pressed', 'true'); });
  invalidate();
});

/* ---------- Display options ---------- */
function setOpt(key, val) {
  opts[key] = val;
  document.querySelector(`[data-opt="${key}"]`)?.setAttribute('aria-pressed', String(val));
  if (key === 'edges') edgeMat.visible = val;
  if (key === 'shadows') { sun.castShadow = val; ground.visible = val && !!model; }
  if (key === 'clay') meshes.forEach((m) => m.material.color.copy(val ? CLAY : m.userData.baseColor));
  invalidate();
}
document.querySelectorAll('[data-opt]').forEach((b) => {
  b.addEventListener('click', () => setOpt(b.dataset.opt, !opts[b.dataset.opt]));
});

/* ---------- Navigation ---------- */
function setMode(pan) {
  controls.mouseButtons.LEFT = pan ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = pan ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  controls.touches.ONE = pan ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  $('orbitBtn').classList.toggle('on', !pan);
  $('panBtn').classList.toggle('on', pan);
  $('orbitBtn').setAttribute('aria-pressed', String(!pan));
  $('panBtn').setAttribute('aria-pressed', String(pan));
}
$('orbitBtn').addEventListener('click', () => setMode(false));
$('panBtn').addEventListener('click', () => setMode(true));
$('homeBtn').addEventListener('click', home);
$('topBtn').addEventListener('click', top);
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

/* ---------- Start ---------- */
const link = params.get('m');
if (link) {
  $('openLabel').hidden = true; // clients see the model only
  loadFromLink(link);
} else {
  show('empty');
}

// For testing in a browser console.
window.viewer = { scene, camera, controls, opts, setOpt, home };
