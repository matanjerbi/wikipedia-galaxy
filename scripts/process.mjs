// Shared graph processing: domain assignment (seeded label propagation), 3D galaxy layout, export.
import { forceSimulation, forceLink, forceManyBody } from 'd3-force-3d';

/**
 * @param {string[]} titles
 * @param {Array<[number, number, number]>} edges  undirected [a, b, weight] (weight 2 = mutual link)
 * @param {Map<number, number>} seedDomain node index -> domain index
 * @param {number} domainCount
 */
// Articles that are linked from almost every page only through reference / authority-control boxes
const JUNK = [
  /ספרי(י)?ה|ספריית|קובץ בקרה|ארכיון|תיעוד|מזהי|מזהה|מסת"ב|אנציקלופדי|ויקי|קרן ויקימדיה|קטלוג/,
  /^(עמוד ראשי|הזמן הזה|הידען|גלילאו (כתב עת)|VIAF|WorldCat|ISNI|MusicBrainz|IMDb|Discogs|Ynet|YouTube|יוטיוב|גוגל|Google|הארץ|ידיעות אחרונות|מעריב|ישראל היום|וואלה!|nrg|ניו יורק טיימס|הגרדיאן|הוושינגטון פוסט|דבר \(עיתון\)|כלכליסט|גלובס|שיטת ספריית הקונגרס)$/
];
const isLatinOnly = t => /^[A-Za-z0-9 .,'&:()\-]+$/.test(t);

/**
 * Removes reference-box hubs and thins the edges: mutual links (A→B and B→A) are kept,
 * one-way links are kept only to stitch in stars that have few mutual links.
 * @returns {{ keep: number[], edges: Array<[number, number, number]> }} indices into the old arrays + remapped edges
 */
export function cleanGraph(titles, edges, seedSet = new Set()) {
  const n = titles.length;
  const bad = titles.map(t => !seedSet.has(t) && (JUNK.some(r => r.test(t)) || isLatinOnly(t)));
  const ok = edges.filter(([a, b]) => !bad[a] && !bad[b]);
  const mdeg = new Int32Array(n), sdeg = new Int32Array(n);
  for (const [a, b, w] of ok) { if (w > 1) { mdeg[a]++; mdeg[b]++; } sdeg[a]++; sdeg[b]++; }
  const used = new Int32Array(n);
  const kept = [];
  // prefer one-way links toward more specific (lower degree) stars
  const singles = ok.filter(e => e[2] === 1).sort((x, y) => Math.min(sdeg[x[0]], sdeg[x[1]]) - Math.min(sdeg[y[0]], sdeg[y[1]]));
  for (const e of ok) if (e[2] > 1) kept.push(e);
  for (const e of singles) {
    const [a, b] = e;
    const needA = mdeg[a] < 6 && used[a] < 6, needB = mdeg[b] < 6 && used[b] < 6;
    if (needA || needB) { kept.push(e); used[a]++; used[b]++; }
  }
  const deg = new Int32Array(n);
  for (const [a, b] of kept) { deg[a]++; deg[b]++; }
  const keep = [];
  const remap = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (!bad[i] && deg[i] > 0) { remap[i] = keep.length; keep.push(i); }
  return { keep, edges: kept.map(([a, b, w]) => [remap[a], remap[b], w]) };
}

export function assignDomains(titles, edges, seedDomain, domainCount) {
  const n = titles.length;
  const adj = buildAdj(n, edges);
  const deg = adj.map(a => a.length);
  let score = Array.from({ length: n }, () => new Float32Array(domainCount));
  for (const [i, d] of seedDomain) score[i][d] = 1;

  for (let iter = 0; iter < 30; iter++) {
    const next = Array.from({ length: n }, () => new Float32Array(domainCount));
    for (let v = 0; v < n; v++) {
      if (seedDomain.has(v)) { next[v][seedDomain.get(v)] = 1; continue; }
      const acc = next[v];
      for (const [u, w] of adj[v]) {
        // Damp the influence of huge hubs (e.g. "ארצות הברית") so they don't swallow everything
        const k = w / Math.log2(2 + deg[u]);
        const su = score[u];
        for (let d = 0; d < domainCount; d++) acc[d] += su[d] * k;
      }
      let sum = 0;
      for (let d = 0; d < domainCount; d++) sum += acc[d];
      if (sum > 0) for (let d = 0; d < domainCount; d++) acc[d] /= sum;
    }
    score = next;
  }

  // Class mass normalisation: big domains (e.g. Israel on the Hebrew Wikipedia) must not swallow small ones
  const mass = new Float64Array(domainCount);
  for (let v = 0; v < n; v++) for (let d = 0; d < domainCount; d++) mass[d] += score[v][d];
  const domain = new Int16Array(n);
  const conf = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    let best = -1, bv = 0, sum = 0;
    for (let d = 0; d < domainCount; d++) {
      const x = score[v][d] / Math.pow(mass[d] + 1, 0.85);
      sum += x;
      if (x > bv) { bv = x; best = d; }
    }
    bv = sum > 0 ? bv / sum : 0;
    domain[v] = best;
    conf[v] = bv;
  }
  return { domain, conf };
}

function buildAdj(n, edges) {
  const adj = Array.from({ length: n }, () => []);
  for (const [a, b, w] of edges) { adj[a].push([b, w]); adj[b].push([a, w]); }
  return adj;
}

/** Galaxy layout: force-directed graph whose domains are pulled to positions on a ring, then twisted into a spiral. */
const PULL = Number(process.env.PULL || 0.035), CHARGE = Number(process.env.CHARGE || -70), LDIST = Number(process.env.LDIST || 40);
export function layoutGalaxy(n, edges, domain, conf, domainCount, { ticks = 420 } = {}) {
  const RING = 520;
  const centers = [];
  for (let d = 0; d < domainCount; d++) {
    const a = (d / domainCount) * Math.PI * 2;
    centers.push([Math.cos(a) * RING, (d % 2 ? 1 : -1) * 40, Math.sin(a) * RING]);
  }
  const nodes = Array.from({ length: n }, (_, i) => {
    const d = domain[i];
    const c = d >= 0 ? centers[d] : [0, 0, 0];
    return {
      i,
      x: c[0] + (Math.random() - 0.5) * 200,
      y: c[1] + (Math.random() - 0.5) * 200,
      z: c[2] + (Math.random() - 0.5) * 200
    };
  });
  const links = edges.map(([a, b, w]) => ({ source: a, target: b, w }));

  const pull = alpha => {
    for (const nd of nodes) {
      const d = domain[nd.i];
      const c = d >= 0 ? centers[d] : [0, 0, 0];
      const k = PULL * alpha * (0.35 + conf[nd.i]);
      nd.vx += (c[0] - nd.x) * k;
      nd.vy += (c[1] - nd.y) * k * 1.6; // flatter disk
      nd.vz += (c[2] - nd.z) * k;
    }
  };

  const count = new Int32Array(n);
  for (const [a, b] of edges) { count[a]++; count[b]++; }
  for (let i = 0; i < n; i++) if (!count[i]) count[i] = 1;

  const sim = forceSimulation(nodes, 3)
    .force('link', forceLink(links).distance(l => (domain[l.source.i] === domain[l.target.i] ? LDIST : LDIST * 2.2)).strength(l => {
      // d3 default (1 / min degree) scaled; cross-domain links are softer so domains stay separate
      const same = domain[l.source.i] === domain[l.target.i];
      return (same ? 0.5 : 0.12) * l.w / Math.min(count[l.source.i], count[l.target.i]);
    }))
    .force('charge', forceManyBody().strength(CHARGE).theta(0.9).distanceMax(500))
    .force('pull', pull)
    .stop();


  for (let t = 0; t < ticks; t++) {
    sim.tick();
    if (t % 60 === 0) process.stdout.write(`  layout tick ${t}/${ticks}\n`);
  }

  // Spiral twist + normalise radius to ~1000 units
  let maxR = 1;
  for (const nd of nodes) maxR = Math.max(maxR, Math.hypot(nd.x, nd.z));
  const out = new Float32Array(n * 3);
  for (const nd of nodes) {
    const r = Math.hypot(nd.x, nd.z);
    const a = Math.atan2(nd.z, nd.x) + (r / maxR) * 1.15;
    const s = 1000 / maxR;
    out[nd.i * 3] = Math.cos(a) * r * s;
    out[nd.i * 3 + 1] = nd.y * s * 0.45;
    out[nd.i * 3 + 2] = Math.sin(a) * r * s;
  }
  return out;
}

/** Final JSON (compact, columnar). */
export function exportGalaxy({ titles, edges, domain, positions, inDeg, views, domains, stats }) {
  const n = titles.length;
  const deg = new Int32Array(n);
  for (const [a, b] of edges) { deg[a]++; deg[b]++; }
  // Importance: mix of in-links inside the galaxy and page views
  const imp = new Float32Array(n);
  let maxImp = 0;
  for (let i = 0; i < n; i++) {
    imp[i] = Math.log1p(inDeg[i]) * 0.65 + Math.log1p(views?.[i] || 0) * 0.35;
    maxImp = Math.max(maxImp, imp[i]);
  }
  const round = v => Math.round(v * 10) / 10;
  return {
    version: 1,
    built: new Date().toISOString(),
    stats: { nodes: n, edges: edges.length, ...stats },
    domains: domains.map(d => ({ id: d.id, name: d.name, color: d.color })),
    titles,
    pos: Array.from(positions, round),
    domain: Array.from(domain),
    size: Array.from(imp, v => Math.round((v / maxImp) * 100) / 100),
    edges: edges.flatMap(([a, b, w]) => [a, b, w])
  };
}
