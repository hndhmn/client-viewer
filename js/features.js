// Tools on top of the viewer: navigation modes, walk, saved views and tour,
// plan and section cuts, measuring and screenshots.
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

export function initFeatures(ctx) {
  const { THREE, scene, camera, controls, canvas, frameHooks, capUniforms, cutPlanes, invalidate } = ctx;
  THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
  THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
  THREE.Mesh.prototype.raycast = acceleratedRaycast;

  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
  const metres = (d) => d * ctx.unit; // model units → metres
  const units = (m) => m / ctx.unit; // metres → model units

  /* ---------- Camera flights ---------- */
  let flight = null;
  function flyTo(pos, target, ms = 900, done) {
    if (reduceMotion) ms = 0;
    flight = { p0: camera.position.clone(), t0: controls.target.clone(), pos: pos.clone(), target: target.clone(), start: performance.now(), ms, done };
    controls.enabled = false;
    invalidate();
  }
  frameHooks.push((now, rendered) => {
    if (rendered || !flight) return;
    const k = flight.ms ? Math.min(1, (now - flight.start) / flight.ms) : 1;
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    camera.position.lerpVectors(flight.p0, flight.pos, e);
    controls.target.lerpVectors(flight.t0, flight.target, e);
    camera.lookAt(controls.target);
    invalidate();
    if (k >= 1) {
      const f = flight;
      flight = null;
      controls.enabled = true;
      controls.update();
      if (f.done) f.done();
    }
  });

  /* ---------- Picking (fast, respects hidden layers and cuts) ---------- */
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let bvhReady = false;
  function ensureBVH() {
    if (bvhReady) return;
    ctx.meshes.forEach((m) => { if (!m.geometry.boundsTree) m.geometry.computeBoundsTree(); });
    bvhReady = true;
  }
  function pick(ev, { skipGlass = false } = {}) {
    ensureBVH();
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const list = ctx.meshes.filter((m) => m.visible && !(skipGlass && m.userData.role === 'glass'));
    const planes = cutPlanes;
    const hits = ray.intersectObjects(list, false);
    const hit = hits.find((h) => planes.every((p) => p.distanceToPoint(h.point) >= 0));
    if (!hit) return null;
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : V(0, 1, 0);
    if (n.dot(ray.ray.direction) > 0) n.negate();
    return { point: hit.point.clone(), normal: n, hit, sx: ev.clientX - r.left, sy: ev.clientY - r.top };
  }
  const toScreen = (p) => {
    const v = p.clone().project(camera);
    return { x: (v.x + 1) / 2 * canvas.clientWidth, y: (1 - v.y) / 2 * canvas.clientHeight, behind: v.z > 1 };
  };

  /* ---------- Modes: orbit, pan, walk, measure ---------- */
  let mode = 'orbit';
  const modeBtns = { orbit: $('orbitBtn'), pan: $('panBtn'), walk: $('walkBtn'), measure: $('measureBtn') };
  const hints = {
    walk: 'Click a floor to walk there · drag to look around · scroll to step',
    measure: 'Click two points to measure · Esc to cancel',
  };
  function setHint(text) { $('hint').textContent = text || ''; $('hint').hidden = !text; }

  function setMode(next) {
    const wasWalk = mode === 'walk';
    mode = next;
    Object.entries(modeBtns).forEach(([k, b]) => { b.classList.toggle('on', k === next); b.setAttribute('aria-pressed', String(k === next)); });
    canvas.classList.toggle('walk', next === 'walk');
    canvas.classList.toggle('measure', next === 'measure');
    const pan = next === 'pan';
    controls.mouseButtons.LEFT = pan ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = pan ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.touches.ONE = pan ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    if (next === 'walk') {
      controls.enableZoom = false;
      controls.enablePan = false;
      controls.rotateSpeed = -0.35;
      controls.minPolarAngle = 0.25;
      controls.maxPolarAngle = Math.PI - 0.25;
      ensureBVH();
    } else {
      controls.enableZoom = true;
      controls.enablePan = true;
      controls.rotateSpeed = 1;
      controls.minPolarAngle = 0;
      controls.maxPolarAngle = Math.PI;
      if (wasWalk) {
        // Step back out: orbit around a point ahead instead of the eye.
        const dir = camera.getWorldDirection(V());
        controls.target.copy(camera.position).addScaledVector(dir, ctx.radius * 0.35);
        controls.update();
      }
    }
    if (next !== 'measure') cancelMeasure();
    ring.visible = false;
    $('snapDot').hidden = true;
    setHint(hints[next]);
    invalidate();
  }
  Object.entries(modeBtns).forEach(([k, b]) => b.addEventListener('click', () => { stopTour(); setMode(k); }));
  $('homeBtn').addEventListener('click', () => { stopTour(); setMode('orbit'); const v = ctx.homeView(); flyTo(v.pos, v.target); });
  $('topBtn').addEventListener('click', () => { stopTour(); setMode('orbit'); const v = ctx.topView(); flyTo(v.pos, v.target); });

  /* ---------- Walk ---------- */
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 1, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
  ring.renderOrder = 5;
  ring.visible = false;
  scene.add(ring);
  const eyeHeight = () => units(1.6);
  const lookEps = () => units(0.05);

  function walkTo(point) {
    const eye = point.clone();
    eye.y += eyeHeight();
    const dir = camera.getWorldDirection(V());
    dir.y = 0;
    if (dir.lengthSq() < 1e-8) dir.set(0, 0, -1);
    dir.normalize();
    flyTo(eye, eye.clone().addScaledVector(dir, lookEps()), 1000);
  }
  // Scroll steps forward and back while walking.
  canvas.addEventListener('wheel', (e) => {
    if (mode !== 'walk') return;
    e.preventDefault();
    const dir = camera.getWorldDirection(V());
    dir.y = 0;
    dir.normalize().multiplyScalar(units(0.5) * (e.deltaY < 0 ? 1 : -1));
    camera.position.add(dir);
    controls.target.add(dir);
    invalidate();
  }, { passive: false });

  /* ---------- Measure ---------- */
  const measures = [];
  let mStart = null;
  let snapPoint = null;
  const lineMat = new THREE.LineBasicMaterial({ color: 0xe85d2a, depthTest: false, transparent: true });
  const rubber = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(), V()]), lineMat);
  rubber.renderOrder = 10;
  rubber.visible = false;
  scene.add(rubber);

  const fmt = (d) => {
    const m = metres(d);
    return m < 1 ? `${Math.round(m * 1000)} mm` : `${m.toFixed(2)} m`;
  };
  function snapTo(p) {
    // Snap to the nearest corner of the face under the cursor, if close on screen.
    const { hit } = p;
    if (!hit.face) return p.point;
    const pos = hit.object.geometry.attributes.position;
    let best = null, bestD = 14;
    for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
      const w = V().fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld);
      const s = toScreen(w);
      const d = Math.hypot(s.x - p.sx, s.y - p.sy);
      if (d < bestD) { bestD = d; best = w; }
    }
    return best || p.point;
  }
  function addMeasure(a, b) {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), lineMat);
    line.renderOrder = 10;
    scene.add(line);
    const label = document.createElement('span');
    label.className = 'mlabel';
    label.textContent = fmt(a.distanceTo(b));
    $('labels').append(label);
    measures.push({ a, b, line, label });
    $('clearMeasure').hidden = false;
    invalidate();
  }
  function cancelMeasure() {
    mStart = null;
    rubber.visible = false;
    invalidate();
  }
  function clearMeasures() {
    measures.forEach((m) => { scene.remove(m.line); m.line.geometry.dispose(); m.label.remove(); });
    measures.length = 0;
    $('clearMeasure').hidden = true;
    cancelMeasure();
  }
  $('clearMeasure').addEventListener('click', clearMeasures);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mode === 'measure') cancelMeasure();
  });
  frameHooks.push((now, rendered) => {
    if (!rendered) return;
    measures.forEach((m) => {
      const s = toScreen(m.a.clone().lerp(m.b, 0.5));
      m.label.style.display = s.behind ? 'none' : '';
      m.label.style.left = `${s.x}px`;
      m.label.style.top = `${s.y}px`;
    });
    if (snapPoint && mode === 'measure') {
      const s = toScreen(snapPoint);
      $('snapDot').style.left = `${s.x}px`;
      $('snapDot').style.top = `${s.y}px`;
    }
  });

  /* ---------- Pointer handling for walk and measure ---------- */
  let down = null;
  let moveQueued = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; stopTour(); });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 5 || !ctx.meshes.length) return;
    if (mode === 'walk') {
      const p = pick(e, { skipGlass: true });
      if (p && p.normal.y > 0.7) walkTo(p.point);
    } else if (mode === 'measure') {
      const p = pick(e);
      if (!p) return;
      const pt = snapTo(p);
      if (!mStart) {
        mStart = pt;
      } else {
        addMeasure(mStart, pt);
        cancelMeasure();
      }
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if ((mode !== 'walk' && mode !== 'measure') || e.buttons) return;
    if (!moveQueued) requestAnimationFrame(() => { hover(moveQueued); moveQueued = null; });
    moveQueued = e;
  });
  canvas.addEventListener('pointerleave', () => { ring.visible = false; $('snapDot').hidden = true; invalidate(); });

  function hover(e) {
    if (!e || !ctx.meshes.length) return;
    if (mode === 'walk') {
      const p = pick(e, { skipGlass: true });
      ring.visible = !!(p && p.normal.y > 0.7);
      if (ring.visible) {
        ring.position.copy(p.point).addScaledVector(p.normal, units(0.02));
        ring.lookAt(p.point.clone().add(p.normal));
        ring.scale.setScalar(units(0.3));
      }
      invalidate();
    } else if (mode === 'measure') {
      const p = pick(e);
      snapPoint = p ? snapTo(p) : null;
      $('snapDot').hidden = !snapPoint;
      if (mStart && snapPoint) {
        rubber.geometry.setFromPoints([mStart, snapPoint]);
        rubber.visible = true;
      }
      invalidate();
    }
  }

  /* ---------- Plan and section cuts ---------- */
  const levelPlane = new THREE.Plane(V(0, -1, 0), 0);
  const sectionPlane = new THREE.Plane(V(-1, 0, 0), 0);
  const cut = { height: null, axis: 'off', pos: 0.5, flip: false };
  let levels = [];

  function applyCuts() {
    const planes = [];
    const box = ctx.box;
    if (cut.height !== null) {
      levelPlane.constant = cut.height;
      planes.push(levelPlane);
    }
    if (cut.axis !== 'off') {
      const ax = cut.axis;
      const lo = box.min[ax], hi = box.max[ax];
      const at = lo + (hi - lo) * cut.pos;
      const s = cut.flip ? 1 : -1;
      sectionPlane.normal.set(ax === 'x' ? s : 0, 0, ax === 'z' ? s : 0);
      sectionPlane.constant = -s * at;
      planes.push(sectionPlane);
    }
    cutPlanes.length = 0;
    cutPlanes.push(...planes);
    capUniforms.capOn.value = planes.length ? 1 : 0;
    const box2 = ctx.box;
    $('cutHVal').textContent = cut.height === null ? 'Off' : `${metres(cut.height - box2.min.y).toFixed(1)} m`;
    $('cutH').value = cut.height === null ? 1000 : Math.round((cut.height - box2.min.y) / (box2.max.y - box2.min.y) * 1000);
    $('levels').querySelectorAll('button').forEach((b) => {
      const y = b.dataset.y === 'all' ? null : Number(b.dataset.y);
      b.setAttribute('aria-pressed', String(y === null ? cut.height === null : Math.abs(cut.height - (y + units(1.2))) < units(0.05)));
    });
    invalidate();
  }

  // Floors: large, thin, horizontal pieces, grouped by height.
  function findLevels() {
    const box = ctx.box;
    const foot = (box.max.x - box.min.x) * (box.max.z - box.min.z);
    const tops = [];
    const b = new THREE.Box3();
    ctx.meshes.forEach((m) => {
      if (m.userData.role === 'glass') return;
      b.setFromObject(m, true);
      const thin = b.max.y - b.min.y < units(0.8);
      const area = (b.max.x - b.min.x) * (b.max.z - b.min.z);
      if (thin && area > foot * 0.03) tops.push(b.max.y);
    });
    tops.sort((a, c) => a - c);
    const out = [];
    tops.forEach((y) => {
      const last = out[out.length - 1];
      if (last === undefined || y - last > units(2.2)) out.push(y);
      else if (y - last < units(0.6)) out[out.length - 1] = Math.max(last, y);
    });
    return out.filter((y) => box.max.y - y > units(2));
  }

  function buildLevelButtons() {
    const box = $('levels');
    box.textContent = '';
    const add = (label, y) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.y = y;
      b.addEventListener('click', () => {
        cut.height = y === 'all' ? null : y + units(1.2);
        applyCuts();
      });
      box.append(b);
    };
    add('All', 'all');
    levels.forEach((y, i) => add(i === 0 ? 'Ground' : `Level ${i}`, y));
    box.hidden = levels.length < 1;
  }

  $('cutH').addEventListener('input', (e) => {
    const box = ctx.box;
    const v = Number(e.target.value);
    cut.height = v >= 1000 ? null : box.min.y + (box.max.y - box.min.y) * v / 1000;
    applyCuts();
  });
  $('secAxis').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    cut.axis = b.dataset.axis;
    $('secAxis').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('secRow').hidden = cut.axis === 'off';
    applyCuts();
  }));
  $('secPos').addEventListener('input', (e) => { cut.pos = e.target.value / 1000; applyCuts(); });
  $('secFlip').addEventListener('click', () => { cut.flip = !cut.flip; applyCuts(); });

  /* ---------- Screenshot ---------- */
  $('shotBtn').addEventListener('click', () => {
    ring.visible = false;
    ctx.renderNow();
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const g = out.getContext('2d');
    const cs = getComputedStyle(document.documentElement);
    g.fillStyle = cs.getPropertyValue('--bg').trim() || '#f4f3ef';
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(canvas, 0, 0);
    const k = out.width / canvas.clientWidth;
    g.fillStyle = cs.getPropertyValue('--muted').trim() || '#5f5e5a';
    g.font = `600 ${14 * k}px Inter, system-ui, sans-serif`;
    g.fillText(ctx.title, 20 * k, out.height - 20 * k);
    out.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const d = new Date();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      a.download = `${ctx.title.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'model'}-${day}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, 'image/png');
  });

  /* ---------- Saved views and tour ---------- */
  let views = [];
  const storeKey = `viewer-views:${ctx.modelLink || 'local'}`;
  const round = (v) => Number(v.toPrecision(7));
  const encode = (list) => btoa(unescape(encodeURIComponent(JSON.stringify(list)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decode = (str) => JSON.parse(decodeURIComponent(escape(atob(str.replace(/-/g, '+').replace(/_/g, '/')))));
  function isView(v) {
    return v && typeof v.n === 'string' && Array.isArray(v.p) && Array.isArray(v.t) && v.p.length === 3 && v.t.length === 3 && v.p.concat(v.t).every(Number.isFinite);
  }
  function loadViews() {
    let list = [];
    try { if (ctx.savedViews) list = decode(ctx.savedViews); } catch (e) { list = []; }
    if (ctx.editing) {
      try { const s = localStorage.getItem(storeKey); if (s) list = JSON.parse(s); } catch (e) { /* none saved */ }
    }
    views = Array.isArray(list) ? list.filter(isView).map((v) => ({ n: v.n.slice(0, 40), p: v.p, t: v.t, w: !!v.w })) : [];
  }
  function saveViews() {
    try { localStorage.setItem(storeKey, JSON.stringify(views)); } catch (e) { /* storage unavailable */ }
    renderViews();
  }
  function goToView(v, ms = 1100, done) {
    setMode(v.w ? 'walk' : 'orbit');
    setHint('');
    flyTo(V(...v.p), V(...v.t), ms, done);
  }
  function renderViews() {
    const box = $('viewChips');
    box.textContent = '';
    views.forEach((v, i) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = v.n;
      b.addEventListener('click', () => { stopTour(); goToView(v); });
      chip.append(b);
      if (ctx.editing) {
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'x';
        x.textContent = '×';
        x.setAttribute('aria-label', `Delete view ${v.n}`);
        x.addEventListener('click', () => { views.splice(i, 1); saveViews(); });
        chip.append(x);
      }
      box.append(chip);
    });
    $('tourBtn').hidden = views.length < 2;
    $('addViewBtn').hidden = !ctx.editing;
    $('shareBtn').hidden = !ctx.editing || !ctx.modelLink;
    $('viewsBar').hidden = !ctx.meshes.length || (!views.length && !ctx.editing);
  }
  $('addViewBtn').addEventListener('click', () => {
    $('nameBox').hidden = false;
    $('viewName').value = '';
    $('viewName').focus();
  });
  $('nameCancel').addEventListener('click', () => { $('nameBox').hidden = true; });
  $('nameBox').addEventListener('submit', (e) => {
    e.preventDefault();
    const n = $('viewName').value.trim() || `View ${views.length + 1}`;
    views.push({ n, p: camera.position.toArray().map(round), t: controls.target.toArray().map(round), w: mode === 'walk' });
    $('nameBox').hidden = true;
    saveViews();
  });
  $('shareBtn').addEventListener('click', async () => {
    const url = new URL(location.href);
    url.searchParams.delete('edit');
    if (views.length) url.searchParams.set('v', encode(views)); else url.searchParams.delete('v');
    const btn = $('shareBtn');
    try {
      await navigator.clipboard.writeText(url.href);
      btn.textContent = 'Link copied';
    } catch (e) {
      window.prompt('Copy the client link:', url.href);
    }
    setTimeout(() => { btn.textContent = 'Copy client link'; }, 2000);
  });

  let tour = null;
  function stopTour() {
    if (!tour) return;
    clearTimeout(tour.timer);
    tour = null;
    $('tourBtn').textContent = 'Play tour';
    $('caption').hidden = true;
    setHint(hints[mode]);
  }
  function tourStep() {
    if (!tour) return;
    const v = views[tour.i % views.length];
    $('caption').textContent = v.n;
    $('caption').hidden = false;
    goToView(v, 1800, () => {
      if (!tour) return;
      tour.timer = setTimeout(() => { if (!tour) return; tour.i += 1; tourStep(); }, 2600);
    });
  }
  $('tourBtn').addEventListener('click', () => {
    if (tour) { stopTour(); return; }
    tour = { i: 0, timer: null };
    $('tourBtn').textContent = 'Stop tour';
    tourStep();
  });

  /* ---------- When a model opens ---------- */
  function onModel() {
    bvhReady = false;
    clearMeasures();
    cut.height = null;
    cut.axis = 'off';
    $('secRow').hidden = true;
    $('secAxis').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.axis === 'off')));
    levels = findLevels();
    buildLevelButtons();
    applyCuts();
    setMode('orbit');
    loadViews();
    renderViews();
  }

  return { onModel, setMode };
}
