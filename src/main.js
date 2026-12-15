import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import * as S from './shaders.js';
import { SpaceAudio } from './audio.js';

const $ = id => document.getElementById(id);
const hasWebGL = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };
if (!hasWebGL()) {
  $('progress-text').textContent = 'הגלקסיה צריכה האצה גרפית (WebGL). נסה בדפדפן Chrome או Safari עדכני, או במכשיר אחר.';
  throw new Error('WebGL not available');
}
const params = new URLSearchParams(location.search);
const TEST = params.has('test'); // used for automated screenshots
const audio = new SpaceAudio();
const isMobile = matchMedia('(max-width: 760px)').matches;

// =====================================================================
// Renderer / scene
// =====================================================================
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: TEST });
const DPR = Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2);
renderer.setPixelRatio(DPR);
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x02030a, 1);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.5, 30000);
camera.position.set(0, 2600, 4200);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.rotateSpeed = 0.55;
controls.zoomSpeed = 0.9;
controls.panSpeed = 0.7;
controls.minDistance = 8;
controls.maxDistance = 5200;
controls.autoRotate = false;
controls.autoRotateSpeed = 0.18;
controls.enabled = false;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.8, 0.6, 0.1);
composer.addPass(bloom);
const finalPass = new ShaderPass(S.finalShader);
composer.addPass(finalPass);
composer.addPass(new OutputPass());

const U = {
  uTime: { value: 0 },
  uIntro: { value: 0 },
  uPixelRatio: { value: DPR },
  uScale: { value: 900 }
};

// =====================================================================
// State
// =====================================================================
const G = {
  N: 0, titles: [], pos: null, size: null, domainOf: null, domains: [], colors: [],
  offs: null, nbrs: null, deg: null, titleIndex: new Map(), searchKeys: [],
  state: null, selected: -1, hovered: -1, focusDomain: -1, path: null, journey: null,
  introDone: false, lastInteraction: performance.now()
};

// =====================================================================
// Loading
// =====================================================================
async function loadData() {
  const res = await fetch('/data/galaxy.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('missing data');
  const total = Number(res.headers.get('content-length')) || 0;
  let text;
  if (res.body && total) {
    const reader = res.body.getReader();
    const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      setProgress(Math.min(got / total, 1) * 0.85);
    }
    const all = new Uint8Array(got); let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    text = new TextDecoder().decode(all);
  } else {
    setProgress(0.5);
    text = await res.text();
  }
  return JSON.parse(text);
}
function setProgress(p) { $('progress-bar').style.width = (p * 100).toFixed(1) + '%'; }

function prepare(data) {
  const N = G.N = data.titles.length;
  G.titles = data.titles;
  G.pos = new Float32Array(data.pos);
  G.size = new Float32Array(data.size);
  G.domainOf = new Int16Array(data.domain);
  G.domains = data.domains.map((d, i) => ({ ...d, index: i, color3: new THREE.Color(d.color), count: 0, centroid: new THREE.Vector3(), spread: 0 }));
  G.other = { name: 'נושאים כלליים', color: '#d9dcff', color3: new THREE.Color('#d9dcff'), index: -1 };
  G.stats = data.stats;

  // adjacency (CSR)
  const E = data.edges;
  const deg = new Int32Array(N);
  for (let i = 0; i < E.length; i += 3) { deg[E[i]]++; deg[E[i + 1]]++; }
  const offs = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) offs[i + 1] = offs[i] + deg[i];
  const fill = offs.slice(0, N);
  const nbrs = new Int32Array(offs[N]), nw = new Uint8Array(offs[N]);
  for (let i = 0; i < E.length; i += 3) { const a = E[i], b = E[i + 1], w = E[i + 2]; nw[fill[a]] = w; nbrs[fill[a]++] = b; nw[fill[b]] = w; nbrs[fill[b]++] = a; }
  G.nw = nw;
  Object.assign(G, { offs, nbrs, deg, edgeData: E });

  // domain centroids & spread
  for (let i = 0; i < N; i++) {
    const d = G.domains[G.domainOf[i]];
    if (!d) continue;
    d.count++;
    d.centroid.x += G.pos[i * 3]; d.centroid.y += G.pos[i * 3 + 1]; d.centroid.z += G.pos[i * 3 + 2];
  }
  for (const d of G.domains) if (d.count) d.centroid.divideScalar(d.count);
  for (let i = 0; i < N; i++) {
    const d = G.domains[G.domainOf[i]];
    if (!d) continue;
    d.spread += Math.hypot(G.pos[i * 3] - d.centroid.x, G.pos[i * 3 + 1] - d.centroid.y, G.pos[i * 3 + 2] - d.centroid.z);
  }
  for (const d of G.domains) if (d.count) d.spread /= d.count;

  G.titles.forEach((t, i) => G.titleIndex.set(t, i));
  G.searchKeys = G.titles.map(norm);
  G.state = new Float32Array(N);
}
const norm = s => s.toLowerCase().replace(/[״"]/g, '"').replace(/[׳']/g, "'").replace(/[֑-ׇ]/g, '').replace(/[-־]/g, ' ').trim();
const colorOf = i => (G.domains[G.domainOf[i]] || G.other).color3;
const domainOf = i => G.domains[G.domainOf[i]] || G.other;
const posOf = (i, v = new THREE.Vector3()) => v.set(G.pos[i * 3], G.pos[i * 3 + 1], G.pos[i * 3 + 2]);
const neighbors = i => G.nbrs.subarray(G.offs[i], G.offs[i + 1]);

// =====================================================================
// Build scene objects
// =====================================================================
let stars, edges, hlLines, pathMesh, nebulae = [], dust;

function buildStars() {
  const N = G.N;
  const geo = new THREE.BufferGeometry();
  const color = new Float32Array(N * 3), size = new Float32Array(N), seed = new Float32Array(N), delay = new Float32Array(N);
  let maxR = 1;
  for (let i = 0; i < N; i++) maxR = Math.max(maxR, Math.hypot(G.pos[i * 3], G.pos[i * 3 + 2]));
  for (let i = 0; i < N; i++) {
    const c = colorOf(i).clone();
    // slight per-star hue/brightness variation for a natural look
    c.offsetHSL((Math.random() - 0.5) * 0.03, 0, (Math.random() - 0.5) * 0.08);
    c.toArray(color, i * 3);
    const s = G.size[i];
    size[i] = 2.4 + Math.pow(s, 2.1) * 30;
    seed[i] = Math.random();
    const r = Math.hypot(G.pos[i * 3], G.pos[i * 3 + 2]) / maxR;
    delay[i] = Math.min(0.35, r * 0.3 + Math.random() * 0.05);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(G.pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  geo.setAttribute('aDelay', new THREE.BufferAttribute(delay, 1));
  const st = new THREE.BufferAttribute(G.state, 1); st.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aState', st);
  G.pxSize = size;
  const mat = new THREE.ShaderMaterial({
    uniforms: U, vertexShader: S.starVert, fragmentShader: S.starFrag,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  stars = new THREE.Points(geo, mat);
  stars.frustumCulled = false;
  stars.renderOrder = 3;
  scene.add(stars);
}

function buildEdges() {
  const E = G.edgeData, M = E.length / 3;
  const pos = new Float32Array(M * 6), col = new Float32Array(M * 6), w = new Float32Array(M * 2);
  const ca = new THREE.Color(), cb = new THREE.Color();
  for (let k = 0; k < M; k++) {
    const a = E[k * 3], b = E[k * 3 + 1], ww = E[k * 3 + 2];
    for (let j = 0; j < 3; j++) { pos[k * 6 + j] = G.pos[a * 3 + j]; pos[k * 6 + 3 + j] = G.pos[b * 3 + j]; }
    ca.copy(colorOf(a)); cb.copy(colorOf(b));
    ca.toArray(col, k * 6); cb.toArray(col, k * 6 + 3);
    const same = G.domainOf[a] === G.domainOf[b];
    // dense hubs would otherwise burn into white: fade links between highly connected stars
    const v = (ww > 1 ? 1 : 0.55) * (same ? 1 : 0.7) * 2.4 / (1 + Math.log(1 + Math.min(G.deg[a], G.deg[b])));
    w[k * 2] = v; w[k * 2 + 1] = v;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aW', new THREE.BufferAttribute(w, 1));
  const density = Math.min(1, 40000 / Math.max(M, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uIntro: U.uIntro, uAlpha: { value: 0.028 * Math.sqrt(density) } },
    vertexShader: S.edgeVert, fragmentShader: S.edgeFrag,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  edges = new THREE.LineSegments(geo, mat);
  edges.frustumCulled = false;
  edges.renderOrder = 1;
  G.edgeAlphaBase = mat.uniforms.uAlpha.value;
  scene.add(edges);
}

function buildNebulae() {
  const quad = new THREE.PlaneGeometry(1, 1);
  G.domains.forEach((d, di) => {
    if (!d.count) return;
    const blobs = 5;
    for (let b = 0; b < blobs; b++) {
      const geo = new THREE.InstancedBufferGeometry();
      geo.index = quad.index;
      geo.attributes.position = quad.attributes.position;
      geo.attributes.uv = quad.attributes.uv;
      const off = new THREE.Vector3((Math.random() - 0.5), (Math.random() - 0.5) * 0.35, (Math.random() - 0.5)).multiplyScalar(d.spread * (b ? 1.1 : 0.2));
      const c = d.centroid.clone().add(off);
      geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(c.toArray()), 3));
      geo.setAttribute('aRot', new THREE.InstancedBufferAttribute(new Float32Array([Math.random() * Math.PI * 2]), 1));
      geo.instanceCount = 1;
      const col = d.color3.clone().lerp(new THREE.Color(b % 2 ? '#6d5dfc' : '#ff6ad5'), 0.18);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: U.uTime, uScale: { value: d.spread * (b ? 2.2 : 3.2) * (0.8 + Math.random() * 0.5) },
          uColor: { value: col }, uSeed: { value: di * 7.3 + b * 1.7 }, uOpacity: { value: b ? 0.07 : 0.055 }, uDim: { value: 0 }
        },
        vertexShader: S.nebulaVert, fragmentShader: S.nebulaFrag,
        transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending
      });
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      m.renderOrder = 0;
      m.userData.domain = di;
      nebulae.push(m);
      scene.add(m);
    }
  });
  // Galactic core glow
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index; geo.attributes.position = quad.attributes.position; geo.attributes.uv = quad.attributes.uv;
  geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array([0, 0, 0]), 3));
  geo.setAttribute('aRot', new THREE.InstancedBufferAttribute(new Float32Array([0]), 1));
  geo.instanceCount = 1;
  const core = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uScale: { value: 1500 }, uColor: { value: new THREE.Color('#8a7dff') }, uSeed: { value: 99 }, uOpacity: { value: 0.08 }, uDim: { value: 0 } },
    vertexShader: S.nebulaVert, fragmentShader: S.nebulaFrag, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending
  }));
  core.frustumCulled = false; core.renderOrder = 0; core.userData.domain = -1;
  nebulae.push(core); scene.add(core);
}

function buildBackground() {
  // sky dome
  const sky = new THREE.Mesh(new THREE.SphereGeometry(20000, 48, 32), new THREE.ShaderMaterial({
    vertexShader: S.skyVert, fragmentShader: S.skyFrag, side: THREE.BackSide, depthWrite: false
  }));
  sky.renderOrder = -2;
  scene.add(sky);
  // distant stars
  const n = 9000;
  const p = new Float32Array(n * 3), s = new Float32Array(n), sd = new Float32Array(n), c = new Float32Array(n * 3);
  const tint = [new THREE.Color('#ffffff'), new THREE.Color('#bcd4ff'), new THREE.Color('#ffe3c4'), new THREE.Color('#d6c8ff')];
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3().randomDirection();
    v.y *= 0.55 + Math.random() * 0.45; // denser toward the plane
    v.normalize().multiplyScalar(9000 + Math.random() * 6000);
    v.toArray(p, i * 3);
    s[i] = Math.random() < 0.97 ? 0.8 + Math.random() * 1.6 : 2.5 + Math.random() * 2.5;
    sd[i] = Math.random();
    tint[Math.floor(Math.random() * tint.length)].clone().multiplyScalar(0.5 + Math.random() * 0.5).toArray(c, i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(s, 1));
  g.setAttribute('aSeed', new THREE.BufferAttribute(sd, 1));
  g.setAttribute('aColor', new THREE.BufferAttribute(c, 3));
  const bg = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: U, vertexShader: S.bgStarVert, fragmentShader: S.bgStarFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  bg.renderOrder = -1;
  scene.add(bg);

  // interstellar dust inside the galaxy disk
  const m = isMobile ? 5000 : 12000;
  const dp = new Float32Array(m * 3), ds = new Float32Array(m), dc = new Float32Array(m * 3);
  for (let i = 0; i < m; i++) {
    const r = Math.pow(Math.random(), 0.7) * 1400;
    const a = Math.random() * Math.PI * 2 + r * 0.0014;
    dp[i * 3] = Math.cos(a) * r; dp[i * 3 + 1] = (Math.random() - 0.5) * 240 * (1 - r / 1700); dp[i * 3 + 2] = Math.sin(a) * r;
    ds[i] = 0.6 + Math.random() * 1.6;
    const d = G.domains[Math.floor(Math.random() * G.domains.length)];
    (d ? d.color3 : new THREE.Color('#fff')).clone().lerp(new THREE.Color('#ffffff'), 0.5).toArray(dc, i * 3);
  }
  const dg = new THREE.BufferGeometry();
  dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  dg.setAttribute('aSize', new THREE.BufferAttribute(ds, 1));
  dg.setAttribute('aColor', new THREE.BufferAttribute(dc, 3));
  dust = new THREE.Points(dg, new THREE.ShaderMaterial({
    uniforms: U, vertexShader: S.dustVert, fragmentShader: S.bgStarFrag.replace('a * vA', 'a * vA'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  dust.frustumCulled = false;
  scene.add(dust);
}

// Highlight lines from the selected star to its neighbours
function buildHighlight(i) {
  if (hlLines) { scene.remove(hlLines); hlLines.geometry.dispose(); hlLines = null; }
  if (i < 0) return;
  const nb = neighbors(i);
  const pos = new Float32Array(nb.length * 6), col = new Float32Array(nb.length * 6), t = new Float32Array(nb.length * 2);
  const ci = colorOf(i);
  nb.forEach((j, k) => {
    for (let a = 0; a < 3; a++) { pos[k * 6 + a] = G.pos[i * 3 + a]; pos[k * 6 + 3 + a] = G.pos[j * 3 + a]; }
    ci.toArray(col, k * 6); colorOf(j).toArray(col, k * 6 + 3);
    t[k * 2] = 0; t[k * 2 + 1] = 1;
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aT', new THREE.BufferAttribute(t, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uReveal: { value: 0 } }, vertexShader: S.hlVert, fragmentShader: S.hlFrag,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  hlLines = new THREE.LineSegments(geo, mat);
  hlLines.frustumCulled = false;
  hlLines.renderOrder = 2;
  scene.add(hlLines);
  tween(1100, k => { mat.uniforms.uReveal.value = k * 1.02; }, easeOutCubic);
}

function buildPath(path) {
  if (pathMesh) { scene.remove(pathMesh); pathMesh.geometry.dispose(); pathMesh = null; }
  if (!path || path.length < 2) return null;
  const pts = path.map(i => posOf(i));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  const geo = new THREE.TubeGeometry(curve, Math.max(64, path.length * 48), 2.4, 10, false);
  const cols = path.slice(0, 48).map(i => colorOf(i).clone());
  while (cols.length < 48) cols.push(new THREE.Color());
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uProgress: { value: 0 }, uCols: { value: cols }, uCount: { value: Math.min(path.length, 48) } },
    vertexShader: S.pathVert, fragmentShader: S.pathFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  pathMesh = new THREE.Mesh(geo, mat);
  pathMesh.frustumCulled = false;
  pathMesh.renderOrder = 4;
  scene.add(pathMesh);
  return mat;
}

// =====================================================================
// Highlight states
// =====================================================================
function refreshStates() {
  const st = G.state;
  st.fill(0);
  const dimAll = G.selected >= 0 || G.focusDomain >= 0 || G.path;
  if (G.focusDomain >= 0 && G.selected < 0 && !G.path) {
    for (let i = 0; i < G.N; i++) st[i] = G.domainOf[i] === G.focusDomain ? 0 : 1;
  } else if (dimAll) st.fill(1);
  if (G.path) for (const i of G.path) st[i] = 4;
  if (G.selected >= 0) {
    for (const j of neighbors(G.selected)) if (st[j] !== 4) st[j] = 2;
    st[G.selected] = 3;
  }
  if (G.hovered >= 0 && G.hovered !== G.selected) st[G.hovered] = 5;
  stars.geometry.attributes.aState.needsUpdate = true;
  const edgeTarget = dimAll ? G.edgeAlphaBase * 0.3 : G.edgeAlphaBase;
  tweenUniform(edges.material.uniforms.uAlpha, edgeTarget, 600);
  for (const n of nebulae) {
    const d = n.userData.domain;
    const target = G.focusDomain >= 0 && G.selected < 0 && !G.path ? (d === G.focusDomain ? 1.4 : 0.25) : (dimAll ? 0.45 : 1);
    tweenUniform(n.material.uniforms.uDim, target, 900);
  }
}

// =====================================================================
// Animation helpers
// =====================================================================
const tweens = new Set();
const easeOutCubic = k => 1 - Math.pow(1 - k, 3);
const easeInOut = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
function tween(ms, fn, ease = easeInOut) {
  return new Promise(resolve => { tweens.add({ t0: performance.now(), ms, fn, ease, resolve }); });
}
function tweenUniform(u, target, ms) {
  const from = u.value;
  if (Math.abs(from - target) < 1e-4) return;
  tween(ms, k => { u.value = from + (target - from) * k; }, easeOutCubic);
}
function runTweens(now) {
  for (const t of tweens) {
    const k = Math.min(1, (now - t.t0) / t.ms);
    t.fn(t.ease(k));
    if (k >= 1) { tweens.delete(t); t.resolve(); }
  }
}

let flight = null;
function flyTo(target, dist, ms = 2200, { dir = null, arc = 0.35 } = {}) {
  const startPos = camera.position.clone(), startTarget = controls.target.clone();
  const d = (dir ? dir.clone() : startPos.clone().sub(startTarget)).normalize();
  const endPos = target.clone().add(d.multiplyScalar(dist));
  const span = startPos.distanceTo(endPos);
  controls.enabled = false;
  flight = { t0: performance.now(), ms, startPos, startTarget, endPos, endTarget: target.clone(), lift: Math.min(span * arc, 900) };
  if (span > 120) audio.whoosh(Math.min(ms / 1000, 2.4));
  return new Promise(r => { flight.resolve = r; });
}
function runFlight(now) {
  if (!flight) return;
  const k = Math.min(1, (now - flight.t0) / flight.ms);
  const e = easeInOut(k);
  controls.target.lerpVectors(flight.startTarget, flight.endTarget, e);
  camera.position.lerpVectors(flight.startPos, flight.endPos, e);
  // arc outward mid-flight so long jumps feel like warp travel
  const lift = Math.sin(e * Math.PI) * flight.lift;
  const out = camera.position.clone().sub(controls.target).normalize();
  camera.position.addScaledVector(out, lift);
  if (k >= 1) {
    const r = flight.resolve; flight = null;
    controls.enabled = true;
    r();
  }
}
const overviewDir = new THREE.Vector3(0, 0.62, 1).normalize();
function home() {
  select(-1);
  return flyTo(new THREE.Vector3(0, 0, 0), isMobile ? 3100 : 2050, 2600, { dir: overviewDir, arc: 0.1 });
}

// =====================================================================
// Picking (screen space — robust for points)
// =====================================================================
const _v = new THREE.Vector3();
function pick(clientX, clientY) {
  if (!G.introDone) return -1;
  const w = innerWidth, h = innerHeight;
  let best = -1, bestScore = Infinity;
  const camPos = camera.position;
  for (let i = 0; i < G.N; i++) {
    _v.set(G.pos[i * 3], G.pos[i * 3 + 1], G.pos[i * 3 + 2]);
    const dist = _v.distanceTo(camPos);
    _v.project(camera);
    if (_v.z > 1 || _v.z < -1) continue;
    const sx = (_v.x + 1) / 2 * w, sy = (1 - _v.y) / 2 * h;
    const dx = sx - clientX, dy = sy - clientY;
    const d2 = dx * dx + dy * dy;
    const r = Math.max(9, Math.min(40, G.pxSize[i] * U.uScale.value / dist * 0.45));
    if (d2 > r * r) continue;
    const dimmed = G.state[i] === 1 ? 2.5 : 1;
    const score = (Math.sqrt(d2) / r) * dimmed + dist * 0.0002;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

// =====================================================================
// Labels
// =====================================================================
const labelLayer = $('labels');
const labelPool = [];
function getLabel(k) {
  if (!labelPool[k]) { const el = document.createElement('div'); el.className = 'label'; labelLayer.appendChild(el); labelPool[k] = { el, idx: -1, cls: '' }; }
  return labelPool[k];
}
const domainLabelEls = [];
function buildDomainLabels() {
  const layer = $('domain-labels');
  G.domains.forEach(d => {
    const el = document.createElement('div');
    el.className = 'dlabel';
    el.textContent = d.name;
    el.style.setProperty('--c', d.color);
    layer.appendChild(el);
    domainLabelEls.push(el);
  });
}

let labelFrame = 0;
let placed = [];
function updateLabels() {
  const w = innerWidth, h = innerHeight, camPos = camera.position;
  if (!G.introDone) { labelPool.forEach(l => (l.el.style.opacity = 0)); return; }
  // Re-choose which stars get labels every 3rd frame, reposition every frame
  if (labelFrame++ % 3 === 0) {
    const forced = new Map();
    if (G.path) G.path.forEach(i => forced.set(i, 'path'));
    if (G.selected >= 0) {
      const nb = Array.from(neighbors(G.selected)).sort((a, b) => G.size[b] - G.size[a]).slice(0, 14);
      nb.forEach(i => { if (!forced.has(i)) forced.set(i, 'nb'); });
      forced.set(G.selected, 'sel');
    }
    if (G.hovered >= 0 && !forced.has(G.hovered)) forced.set(G.hovered, 'big');
    const cand = [];
    for (let i = 0; i < G.N; i++) {
      if (G.state[i] === 1 && !forced.has(i)) continue;
      _v.set(G.pos[i * 3], G.pos[i * 3 + 1], G.pos[i * 3 + 2]);
      const dist = _v.distanceTo(camPos);
      const px = G.pxSize[i] * U.uScale.value / dist;
      if (!forced.has(i) && px < 5.5) continue;
      cand.push([i, forced.has(i) ? 1e6 + (forced.get(i) === 'sel' ? 1e6 : 0) + px : px]);
    }
    cand.sort((a, b) => b[1] - a[1]);
    const boxes = [];
    placed = [];
    const limit = isMobile ? 16 : 30;
    for (const [i] of cand) {
      if (placed.length >= limit + forced.size) break;
      _v.set(G.pos[i * 3], G.pos[i * 3 + 1], G.pos[i * 3 + 2]).project(camera);
      if (_v.z > 1 || Math.abs(_v.x) > 1.05 || Math.abs(_v.y) > 1.05) continue;
      const sx = (_v.x + 1) / 2 * w, sy = (1 - _v.y) / 2 * h;
      const kind = forced.get(i) || (placed.length < 6 ? 'big' : '');
      const fs = kind === 'sel' ? 19 : kind === 'big' || kind === 'path' ? 15 : 12.5;
      const bw = G.titles[i].length * fs * 0.52 + 16, bh = fs + 6;
      const box = [sx - bw - 6, sy - bh / 2, sx - 6, sy + bh / 2];
      if (!forced.has(i) && boxes.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
      boxes.push(box);
      placed.push({ i, kind });
    }
  }
  let k = 0;
  for (const { i, kind } of placed) {
    _v.set(G.pos[i * 3], G.pos[i * 3 + 1], G.pos[i * 3 + 2]);
    const dist = _v.distanceTo(camPos);
    _v.project(camera);
    if (_v.z > 1) continue;
    const sx = (_v.x + 1) / 2 * w, sy = (1 - _v.y) / 2 * h;
    const L = getLabel(k++);
    if (L.idx !== i) { L.el.textContent = G.titles[i]; L.idx = i; L.el.style.setProperty('--c', domainOf(i).color); }
    const cls = 'label' + (kind ? ' ' + kind : '');
    if (L.cls !== cls) { L.el.className = cls; L.cls = cls; }
    const r = Math.max(4, G.pxSize[i] * U.uScale.value / dist * (kind === 'sel' ? 0.5 : 0.25));
    // RTL: label sits to the left of the star
    L.el.style.transform = `translate(${(sx - r).toFixed(1)}px, ${sy.toFixed(1)}px) translate(-100%, -50%)`;
    L.el.style.opacity = kind ? 1 : Math.min(1, 0.35 + (G.pxSize[i] * U.uScale.value / dist) / 22);
  }
  for (; k < labelPool.length; k++) labelPool[k].el.style.opacity = 0;

  // Domain labels: visible from afar, nearest first, no overlaps
  const dl = G.domains.map((d, di) => ({ d, di, dist: d.centroid.distanceTo(camPos) })).sort((a, b) => a.dist - b.dist);
  const dboxes = [];
  for (const { d, di, dist } of dl) {
    const el = domainLabelEls[di];
    if (!d.count) { el.style.opacity = 0; continue; }
    _v.copy(d.centroid).project(camera);
    const vis = _v.z < 1 && G.selected < 0 && !G.path;
    let op = vis ? Math.max(0, Math.min(1, (dist - 700) / 900)) * (G.focusDomain >= 0 && G.focusDomain !== di ? 0.25 : 0.9) : 0;
    const sx = (_v.x + 1) / 2 * w, sy = (1 - _v.y) / 2 * h;
    if (op > 0) {
      const bw = d.name.length * 24 + 50, bh = 60;
      const box = [sx - bw / 2, sy - bh / 2, sx + bw / 2, sy + bh / 2];
      if (dboxes.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) op = 0;
      else dboxes.push(box);
    }
    el.style.opacity = op.toFixed(3);
    if (op > 0) el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -50%)`;
  }
}

// =====================================================================
// Selection + card
// =====================================================================
const summaryCache = new Map();
async function fetchSummary(title) {
  if (summaryCache.has(title)) return summaryCache.get(title);
  const p = fetch('https://he.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')))
    .then(r => (r.ok ? r.json() : null)).catch(() => null);
  summaryCache.set(title, p);
  return p;
}

function select(i, { fly = true, fromJourney = false } = {}) {
  if (G.journey && !fromJourney) stopJourney();
  G.selected = i;
  refreshStates();
  buildHighlight(i);
  const card = $('card');
  setMobileOffset(i >= 0 && !fromJourney);
  if (i < 0) {
    card.classList.remove('open');
    history.replaceState(null, '', location.pathname + location.search);
    return;
  }
  const d = domainOf(i);
  document.documentElement.style.setProperty('--accent', d.color);
  if (!fromJourney) {
    card.classList.add('open');
    fillCard(i);
    history.replaceState(null, '', '#' + encodeURIComponent(G.titles[i]));
  }
  audio.chime(Math.max(0, G.domainOf[i]), true);
  if (fly) {
    const dist = 70 + G.size[i] * 130;
    // approach from slightly above, keeping the current viewing direction
    const dir = camera.position.clone().sub(controls.target).normalize();
    dir.y += 0.15;
    const offset = isMobile ? 0 : 0; // card covers the right side; the star stays central
    return flyTo(posOf(i), dist + offset, 2000, { dir });
  }
}

// On phones the card is a bottom sheet: shift the rendered view up so the star stays visible above it
let viewShift = 0;
function setMobileOffset(on) {
  if (!isMobile) return;
  const from = viewShift, to = on ? 0.26 : 0;
  tween(700, k => { viewShift = from + (to - from) * k; applyViewOffset(); }, easeOutCubic);
}
function applyViewOffset() {
  if (viewShift > 0.001) camera.setViewOffset(innerWidth, innerHeight, 0, innerHeight * viewShift, innerWidth, innerHeight);
  else camera.clearViewOffset();
}

function fillCard(i) {
  const d = domainOf(i), title = G.titles[i];
  $('card-domain').textContent = d.name;
  $('card-title').textContent = title;
  $('card-desc').textContent = '';
  $('card-extract').innerHTML = '<div class="skeleton"></div><div class="skeleton" style="width:92%"></div><div class="skeleton" style="width:78%"></div><div class="skeleton" style="width:85%"></div>';
  const hero = $('card-hero');
  hero.classList.remove('has'); hero.style.backgroundImage = '';
  const nb = Array.from(neighbors(i)).sort((a, b) => G.size[b] - G.size[a]);
  const sameDom = nb.filter(j => G.domainOf[j] === G.domainOf[i]).length;
  $('card-stats').innerHTML = `<span><b>${nb.length}</b>קישורים</span><span><b>${new Set(nb.map(j => G.domainOf[j])).size}</b>תחומים</span><span><b>${Math.round(100 * (1 - sameDom / Math.max(1, nb.length)))}%</b>גשרים לתחומים אחרים</span>`;
  $('card-wiki').href = 'https://he.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_'));
  const box = $('card-neighbors');
  box.innerHTML = '';
  nb.slice(0, 28).forEach((j, k) => {
    const c = document.createElement('button');
    c.className = 'nb-chip';
    c.style.setProperty('--c', domainOf(j).color);
    c.style.animationDelay = (k * 0.025) + 's';
    c.innerHTML = `<span class="dot"></span>${escapeHtml(G.titles[j])}`;
    c.onclick = () => select(j);
    c.onmouseenter = () => { G.hovered = j; refreshStates(); };
    c.onmouseleave = () => { G.hovered = -1; refreshStates(); };
    box.appendChild(c);
  });
  $('card').scrollTop = 0;
  fetchSummary(title).then(s => {
    if (G.selected !== i) return;
    if (!s) { $('card-extract').textContent = 'לא הצלחתי לטעון תקציר מוויקיפדיה כרגע.'; return; }
    $('card-desc').textContent = s.description || '';
    const ex = (s.extract || '').trim();
    $('card-extract').textContent = ex.length > 620 ? ex.slice(0, ex.lastIndexOf(' ', 600)) + '…' : ex;
    const img = s.thumbnail?.source;
    if (img) {
      const big = img.replace(/\/(\d+)px-/, '/640px-');
      const pre = new Image();
      pre.onload = () => { if (G.selected === i) { hero.style.backgroundImage = `url("${big}")`; hero.classList.add('has'); } };
      pre.onerror = () => { pre.onerror = null; pre.src = img; };
      pre.src = big;
    }
  });
}
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// =====================================================================
// Search
// =====================================================================
function searchTitles(q, limit = 8) {
  const n = norm(q);
  if (!n) return [];
  const starts = [], inc = [];
  for (let i = 0; i < G.N; i++) {
    const k = G.searchKeys[i];
    if (k.startsWith(n)) starts.push(i);
    else if (k.includes(n)) inc.push(i);
  }
  const bySize = (a, b) => G.size[b] - G.size[a];
  return [...starts.sort(bySize), ...inc.sort(bySize)].slice(0, limit);
}
function highlightMatch(title, q) {
  const t = escapeHtml(title);
  const idx = norm(title).indexOf(norm(q));
  if (idx < 0 || norm(title).length !== title.length) return t;
  return escapeHtml(title.slice(0, idx)) + '<mark>' + escapeHtml(title.slice(idx, idx + q.trim().length)) + '</mark>' + escapeHtml(title.slice(idx + q.trim().length));
}
function attachAutocomplete(input, list, onPick) {
  let items = [], active = 0;
  const render = () => {
    const q = input.value;
    items = searchTitles(q);
    if (!q.trim()) { list.classList.remove('open'); return; }
    list.innerHTML = items.length ? items.map((i, k) => {
      const d = domainOf(i);
      return `<div class="dd-item${k === active ? ' active' : ''}" data-i="${i}" style="--c:${d.color}"><span class="dot"></span><span>${highlightMatch(G.titles[i], q)}</span><span class="dd-dom">${d.name}</span></div>`;
    }).join('') : '<div class="dd-empty">אין כוכב כזה בגלקסיה (עדיין)</div>';
    list.classList.add('open');
  };
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('focus', render);
  input.addEventListener('blur', () => setTimeout(() => list.classList.remove('open'), 160));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { active = Math.min(active + 1, items.length - 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && items.length) { onPick(items[active]); list.classList.remove('open'); }
    else if (e.key === 'Escape') { input.blur(); }
  });
  list.addEventListener('mousedown', e => {
    const el = e.target.closest('.dd-item');
    if (el) { e.preventDefault(); onPick(Number(el.dataset.i)); list.classList.remove('open'); }
  });
}

// =====================================================================
// Journey
// =====================================================================
// Dijkstra where passing through a giant hub (e.g. "ארצות הברית") costs more,
// so journeys follow meaningful, specific connections instead of hopping through generic articles.
function shortestPath(a, b) {
  if (a === b) return [a];
  const N = G.N;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const heap = [[0, a]];
  dist[a] = 0;
  const push = item => { heap.push(item); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [dv, v] = pop();
    if (v === b) break;
    if (dv > dist[v]) continue;
    for (let k = G.offs[v]; k < G.offs[v + 1]; k++) {
      const u = G.nbrs[k];
      // mutual links are strong semantic ties; one-way links cost more; passing through hubs costs more
      const cost = (G.nw[k] > 1 ? 1 : 1.8) + (u === b ? 0 : 0.2 * Math.log2(1 + G.deg[u]));
      const nd = dv + cost;
      if (nd < dist[u]) { dist[u] = nd; prev[u] = v; push([nd, u]); }
    }
  }
  if (prev[b] < 0) return null;
  const path = [b];
  let x = b;
  while (x !== a) { x = prev[x]; path.push(x); }
  return path.reverse();
}

let journeyFrom = -1, journeyTo = -1;
async function startJourney(a, b) {
  const path = shortestPath(a, b);
  if (!path) { $('j-error').textContent = 'לא נמצא מסלול בין שני הכוכבים האלה.'; return; }
  closeModal();
  select(-1, { fly: false });
  const id = Symbol('journey');
  G.journey = id;
  G.path = path;
  refreshStates();
  const mat = buildPath(path);

  // HUD
  $('jh-title').textContent = `${path.length - 1} קפיצות · ${G.titles[a]} ← ${G.titles[b]}`;
  const chain = $('jh-chain');
  chain.innerHTML = path.map((i, k) => `${k ? '<span class="jh-arrow">‹</span>' : ''}<span class="jh-node" data-k="${k}" style="--c:${domainOf(i).color}"><span class="dot"></span>${escapeHtml(G.titles[i])}</span>`).join('');
  chain.querySelectorAll('.jh-node').forEach(el => el.onclick = () => { const i = path[Number(el.dataset.k)]; stopJourney(); select(i); });
  $('journey-hud').classList.add('open');
  document.body.classList.add('journey');

  // 1. Overview of the whole route
  const box = new THREE.Box3().setFromPoints(path.map(i => posOf(i)));
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(120, box.getSize(new THREE.Vector3()).length() * 0.75);
  await flyTo(center, radius * 1.6, 2400, { dir: new THREE.Vector3(0.3, 0.7, 1) });
  if (G.journey !== id) return;
  tween(1800, k => { mat.uniforms.uProgress.value = k * 0.02; });
  await sleep(500);

  // 2. Travel node by node
  for (let k = 0; k < path.length; k++) {
    if (G.journey !== id) return;
    const i = path[k];
    chain.querySelectorAll('.jh-node').forEach((el, kk) => { el.classList.toggle('cur', kk === k); el.classList.toggle('seen', kk < k); });
    chain.querySelector(`.jh-node[data-k="${k}"]`)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    const from = k ? path[k - 1] : i;
    const travelDir = k ? posOf(i).sub(posOf(from)).normalize() : null;
    // camera trails behind the direction of travel, slightly above
    const dir = travelDir ? travelDir.clone().negate().add(new THREE.Vector3(0, 0.55, 0)).normalize() : null;
    const p0 = (k - 0.0001) / (path.length - 1), p1 = k / (path.length - 1);
    if (k) tween(1500, e => { mat.uniforms.uProgress.value = Math.max(mat.uniforms.uProgress.value, p0 + (p1 - p0) * e); });
    G.selected = i; refreshStates(); buildHighlight(i);
    document.documentElement.style.setProperty('--accent', domainOf(i).color);
    audio.chime(Math.max(0, G.domainOf[i]), k === path.length - 1);
    await flyTo(posOf(i), 85 + G.size[i] * 60, k ? 1700 : 2000, { dir, arc: 0.12 });
    if (G.journey !== id) return;
    await sleep(k === path.length - 1 ? 600 : 1100);
  }
  if (G.journey !== id) return;
  mat.uniforms.uProgress.value = 1;
  // 3. Pull back and show the whole glowing route
  G.selected = -1; buildHighlight(-1); refreshStates();
  chain.querySelectorAll('.jh-node').forEach(el => { el.classList.remove('cur'); el.classList.add('seen'); });
  await flyTo(center, radius * 1.9, 2600, { dir: new THREE.Vector3(-0.4, 0.6, 1) });
  if (G.journey === id) toast('המסע הושלם ✦ לחץ על כוכב במסלול כדי לקרוא עליו');
}
function stopJourney() {
  G.journey = null;
  G.path = null;
  buildPath(null);
  $('journey-hud').classList.remove('open');
  document.body.classList.remove('journey');
  if (flight) { flight.resolve?.(); flight = null; controls.enabled = true; }
  refreshStates();
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function surprisePair() {
  const big = [];
  for (let i = 0; i < G.N; i++) if (G.size[i] > 0.42) big.push(i);
  for (let tries = 0; tries < 60; tries++) {
    const a = big[Math.floor(Math.random() * big.length)], b = big[Math.floor(Math.random() * big.length)];
    if (G.domainOf[a] === G.domainOf[b]) continue;
    const p = shortestPath(a, b);
    if (p && p.length >= 4) return [a, b];
  }
  return [big[0], big[1]];
}

function openModal() {
  $('journey-panel').classList.add('open');
  $('j-error').textContent = '';
  if (G.selected >= 0 && journeyFrom < 0) { journeyFrom = G.selected; $('j-from').value = G.titles[G.selected]; }
  setTimeout(() => ($('j-from').value ? $('j-to') : $('j-from')).focus(), 300);
}
function closeModal() { $('journey-panel').classList.remove('open'); }

// =====================================================================
// UI wiring
// =====================================================================
let toastTimer;
function toast(msg, ms = 4200) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function buildLegend() {
  const lg = $('legend');
  lg.innerHTML = '<button class="lg-toggle" title="תחומים">◐</button><div class="lg-title">עולמות תוכן</div>' + G.domains
    .map((d, i) => ({ d, i })).filter(x => x.d.count).sort((a, b) => b.d.count - a.d.count)
    .map(({ d, i }) => `<div class="lg-item" data-i="${i}" style="--c:${d.color}"><span class="dot"></span>${d.name}<span class="cnt">${d.count.toLocaleString('he-IL')}</span></div>`).join('');
  lg.querySelector('.lg-toggle').onclick = () => lg.classList.add('expanded');
  lg.querySelectorAll('.lg-item').forEach(el => {
    const i = Number(el.dataset.i);
    el.onmouseenter = () => { if (G.selected < 0 && !G.path) { G.focusDomain = i; refreshStates(); } };
    el.onmouseleave = () => { if (!el.classList.contains('on')) { G.focusDomain = -1; refreshStates(); } };
    el.onclick = () => {
      if (G.journey) stopJourney();
      const on = !el.classList.contains('on');
      lg.querySelectorAll('.lg-item').forEach(x => x.classList.remove('on'));
      select(-1, { fly: false });
      if (on) {
        el.classList.add('on');
        G.focusDomain = i; refreshStates();
        const d = G.domains[i];
        flyTo(d.centroid, d.spread * 3.2, 2400, { dir: d.centroid.clone().setY(0).normalize().add(new THREE.Vector3(0, 0.8, 0)) });
        audio.chime(i);
      } else { G.focusDomain = -1; refreshStates(); }
      if (isMobile) lg.classList.remove('expanded');
    };
  });
}

function wireUI() {
  attachAutocomplete($('search'), $('search-results'), i => { $('search').value = ''; $('search').blur(); select(i); });
  attachAutocomplete($('j-from'), $('j-from-results'), i => { journeyFrom = i; $('j-from').value = G.titles[i]; $('j-to').focus(); });
  attachAutocomplete($('j-to'), $('j-to-results'), i => { journeyTo = i; $('j-to').value = G.titles[i]; });
  $('j-from').addEventListener('input', () => (journeyFrom = -1));
  $('j-to').addEventListener('input', () => (journeyTo = -1));
  const resolveInput = (el, cur) => cur >= 0 ? cur : (G.titleIndex.get(el.value.trim()) ?? searchTitles(el.value, 1)[0] ?? -1);
  $('j-go').onclick = () => {
    const a = resolveInput($('j-from'), journeyFrom), b = resolveInput($('j-to'), journeyTo);
    if (a < 0 || b < 0) { $('j-error').textContent = 'בחר שני נושאים מהרשימה.'; return; }
    if (a === b) { $('j-error').textContent = 'בחר שני נושאים שונים.'; return; }
    startJourney(a, b);
  };
  $('j-surprise').onclick = () => {
    const [a, b] = surprisePair();
    journeyFrom = a; journeyTo = b;
    $('j-from').value = G.titles[a]; $('j-to').value = G.titles[b];
    setTimeout(() => startJourney(a, b), 450);
  };
  $('journey-btn').onclick = openModal;
  $('j-close').onclick = closeModal;
  $('journey-panel').addEventListener('mousedown', e => { if (e.target.id === 'journey-panel') closeModal(); });
  $('jh-stop').onclick = () => { stopJourney(); };
  $('card-close').onclick = () => select(-1, { fly: false });
  $('card-journey').onclick = () => { journeyFrom = G.selected; $('j-from').value = G.titles[G.selected]; $('j-to').value = ''; journeyTo = -1; openModal(); };
  $('card-share').onclick = async () => {
    const url = location.origin + location.pathname + '#' + encodeURIComponent(G.titles[G.selected]);
    try {
      if (navigator.share && isMobile) await navigator.share({ title: G.titles[G.selected] + ' · גלקסיית הידע', url });
      else { await navigator.clipboard.writeText(url); toast('הקישור לכוכב הועתק'); }
    } catch { /* cancelled */ }
  };
  $('home-btn').onclick = () => { if (G.journey) stopJourney(); G.focusDomain = -1; document.querySelectorAll('.lg-item.on').forEach(x => x.classList.remove('on')); home(); };
  $('random-btn').onclick = () => {
    const pool = [];
    for (let i = 0; i < G.N; i++) if (G.size[i] > 0.25) pool.push(i);
    select(pool[Math.floor(Math.random() * pool.length)]);
  };
  $('sound-btn').classList.add('off');
  $('sound-btn').onclick = () => { const on = audio.toggle(); $('sound-btn').classList.toggle('off', !on); toast(on ? 'צליל החלל הופעל 🎧' : 'הצליל כובה', 2000); };

  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === '/') { e.preventDefault(); $('search').focus(); }
    if (e.key === 'Escape') { if ($('journey-panel').classList.contains('open')) closeModal(); else if (G.journey) stopJourney(); else select(-1, { fly: false }); }
  });

  // pointer interaction on the canvas
  let down = null;
  const tip = $('tooltip');
  canvas.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; canvas.classList.add('dragging'); G.lastInteraction = performance.now(); controls.autoRotate = false; });
  addEventListener('pointerup', e => {
    canvas.classList.remove('dragging');
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    if (moved < 6 && e.target === canvas) {
      const i = pick(e.clientX, e.clientY);
      if (i >= 0) select(i);
      else if (G.selected >= 0 && !G.journey) select(-1, { fly: false });
    }
    down = null;
  });
  let pendingMove = null;
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') return;
    pendingMove = e;
  });
  G.processHover = () => {
    if (!pendingMove || down) { if (down) tip.classList.remove('show'); return; }
    const e = pendingMove; pendingMove = null;
    const i = pick(e.clientX, e.clientY);
    if (i !== G.hovered) {
      G.hovered = i;
      refreshStates();
      if (i >= 0) {
        const d = domainOf(i);
        tip.innerHTML = `<span class="tt-dom" style="--c:${d.color}">${d.name}</span>${escapeHtml(G.titles[i])}`;
        audio.chime(Math.max(0, G.domainOf[i]) + 3);
      }
    }
    canvas.classList.toggle('pointing', i >= 0);
    tip.classList.toggle('show', i >= 0 && i !== G.selected);
    if (i >= 0) tip.style.transform = `translate(${e.clientX - tip.offsetWidth - 14}px, ${e.clientY + 14}px)`;
  };
  canvas.addEventListener('wheel', () => { G.lastInteraction = performance.now(); controls.autoRotate = false; }, { passive: true });
}

// =====================================================================
// Intro / big bang
// =====================================================================
function countUp(el, to, ms) {
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    el.textContent = Math.round(to * easeOutCubic(k)).toLocaleString('he-IL');
    if (k < 1) requestAnimationFrame(step);
  };
  step();
}

async function enterGalaxy() {
  $('intro').classList.add('gone');
  controls.target.set(0, 0, 0);
  camera.position.set(0, 2800, 5200);
  const nDomains = G.domains.filter(d => d.count).length;
  const statsEl = $('bigbang-stats');
  statsEl.innerHTML = [[G.N, 'נושאים'], [G.edgeData.length / 3, 'קישורים'], [nDomains, 'עולמות תוכן']]
    .map(([n, l], k) => `<div class="bb-stat" style="animation-delay:${1.2 + k * 0.35}s"><div class="bb-num" data-n="${n}">0</div><div class="bb-lab">${l}</div></div>`).join('');
  setTimeout(() => statsEl.querySelectorAll('.bb-num').forEach(el => countUp(el, Number(el.dataset.n), 2200)), 1200);

  audio.whoosh(4);
  const camStart = camera.position.clone();
  const camEnd = overviewDir.clone().multiplyScalar(isMobile ? 3100 : 2050);
  await tween(6200, k => {
    U.uIntro.value = k;
    const e = easeInOut(k);
    camera.position.lerpVectors(camStart, camEnd, e);
    // rotate around during the approach
    const ang = (1 - e) * 1.2;
    const x = camera.position.x, z = camera.position.z;
    camera.position.x = x * Math.cos(ang) - z * Math.sin(ang);
    camera.position.z = x * Math.sin(ang) + z * Math.cos(ang);
  }, k => k);
  G.introDone = true;
  controls.enabled = true;
  controls.autoRotate = true;
  document.body.classList.add('show-ui');
  setTimeout(() => statsEl.classList.add('out'), 1800);
  setTimeout(() => toast(isMobile ? 'גרור לסיבוב · צבוט להתקרבות · הקש על כוכב' : 'גרור לסיבוב · גלול להתקרבות · לחץ על כוכב · / לחיפוש', 5200), 2600);

  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash && G.titleIndex.has(hash)) setTimeout(() => select(G.titleIndex.get(hash)), 900);
}

// =====================================================================
// Main loop
// =====================================================================
const clock = new THREE.Clock();
function frame() {
  const now = performance.now();
  U.uTime.value = clock.getElapsedTime();
  finalPass.uniforms.uTime.value = U.uTime.value;
  runTweens(now);
  runFlight(now);
  if (G.introDone && !flight && !G.journey && now - G.lastInteraction > 25000 && G.selected < 0) controls.autoRotate = true;
  controls.update();
  if (dust) dust.rotation.y = U.uTime.value * 0.004;
  G.processHover?.();
  updateLabels();
  // tone down bloom when close to a star so the hero star doesn't blow out
  const d = camera.position.distanceTo(controls.target);
  bloom.strength = THREE.MathUtils.clamp(0.55 + d / 4000, 0.6, 1.0);
  composer.render();
  if (!TEST) requestAnimationFrame(frame);
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  applyViewOffset();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  bloom.setSize(innerWidth / 2, innerHeight / 2);
});

// =====================================================================
// Boot
// =====================================================================
(async function boot() {
  try {
    const data = await loadData();
    $('progress-text').textContent = 'בונה את הגלקסיה…';
    await sleep(30);
    prepare(data);
    setProgress(0.93);
    buildBackground();
    buildNebulae();
    buildEdges();
    buildStars();
    buildDomainLabels();
    buildLegend();
    wireUI();
    $('brand-stats').textContent = `${G.N.toLocaleString('he-IL')} נושאים · ${(G.edgeData.length / 3).toLocaleString('he-IL')} קישורים`;
    setProgress(1);
    $('progress-text').textContent = 'הגלקסיה מוכנה';
    const btn = $('enter-btn');
    btn.disabled = false;
    btn.classList.add('ready');
    btn.onclick = () => { audio.init(); enterGalaxy(); };
    frame();
    window.__galaxy = { G, camera, controls, U, select, startJourney, home, frame, flyTo, enterGalaxy, refreshStates, surprisePair, setIntro: v => { U.uIntro.value = v; } };
  } catch (e) {
    console.error(e);
    $('progress-text').textContent = 'הגלקסיה עדיין בבנייה. נסה שוב בעוד כמה דקות.';
  }
})();
