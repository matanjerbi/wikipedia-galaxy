// Builds public/data/galaxy.json from the Hebrew Wikipedia API.
// Runs in GitHub Actions (monthly + on demand). Usage: node scripts/build-graph.mjs [targetNodes]
import { writeFileSync, mkdirSync } from 'node:fs';
import { DOMAINS } from './seeds.mjs';
import { assignDomains, layoutGalaxy, exportGalaxy } from './process.mjs';

const API = 'https://he.wikipedia.org/w/api.php';
const UA = 'KnowledgeGalaxy/1.0 (https://github.com/matanjerbi/wikipedia-galaxy; educational visualisation)';
const TARGET = Number(process.argv[2] || process.env.GALAXY_NODES || 4000);
const STAGE2 = Math.round(TARGET * 0.7);
const CONCURRENCY = 4;
const report = { started: new Date().toISOString(), requests: 0, errors: [], missingSeeds: [], stages: {} };

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const BAD = [
  /\d{3,4}/, /^\d/, /^רשימ(ת|ות) /, /^המאה ה/, /^שנות ה/, /^האלף ה/, /פירושונים/, /^מאה /,
  new RegExp(`^(${MONTHS.join('|')})$`), /^(יום ראשון|יום שני|יום שלישי|יום רביעי|יום חמישי|יום שישי|שבת)$/,
  /^(ויקיפדיה|תבנית|קטגוריה|פורטל|עזרה):/
];
const isGood = t => !BAD.some(r => r.test(t));

async function api(params, attempt = 0) {
  const url = API + '?' + new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params });
  report.requests++;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' } });
    if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.error) {
      if (json.error.code === 'maxlag') { await sleep(5000); return api(params, attempt); }
      throw new Error(json.error.code + ': ' + json.error.info);
    }
    return json;
  } catch (e) {
    if (attempt < 5) { await sleep(1000 * 2 ** attempt); return api(params, attempt + 1); }
    report.errors.push(String(e.message || e));
    return null;
  }
}

async function pool(items, worker, label) {
  let i = 0, done = 0;
  const total = items.length;
  async function run() {
    while (i < total) {
      const idx = i++;
      await worker(items[idx], idx);
      done++;
      if (done % 25 === 0 || done === total) log(`  ${label}: ${done}/${total}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, run));
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// ---- Title resolution (redirects, missing pages, disambiguation pages) ----
const canon = new Map(); // literal title -> canonical title | null
async function resolve(titles) {
  const todo = [...new Set(titles)].filter(t => !canon.has(t));
  await pool(chunk(todo, 50), async batch => {
    const j = await api({ action: 'query', titles: batch.join('|'), redirects: '1', prop: 'pageprops', ppprop: 'disambiguation' });
    if (!j) return;
    const q = j.query || {};
    const norm = new Map((q.normalized || []).map(r => [r.from, r.to]));
    const redir = new Map((q.redirects || []).map(r => [r.from, r.to]));
    const pages = new Map((q.pages || []).map(p => [p.title, p]));
    for (const t of batch) {
      let x = norm.get(t) || t;
      x = redir.get(x) || x;
      const p = pages.get(x);
      const ok = p && !p.missing && !p.invalid && p.ns === 0 && !(p.pageprops && 'disambiguation' in p.pageprops) && isGood(x);
      canon.set(t, ok ? x : null);
    }
  }, 'resolve');
}

// ---- Outgoing links ----
const outLinks = new Map(); // canonical title -> literal targets[]
async function fetchLinks(titles) {
  const todo = titles.filter(t => !outLinks.has(t));
  for (const t of todo) outLinks.set(t, []);
  await pool(chunk(todo, 50), async batch => {
    let cont = {};
    for (let guard = 0; guard < 200; guard++) {
      const j = await api({ action: 'query', titles: batch.join('|'), prop: 'links', plnamespace: '0', pllimit: 'max', ...cont });
      if (!j) return;
      for (const p of j.query?.pages || []) {
        if (!p.links || !outLinks.has(p.title)) continue;
        const arr = outLinks.get(p.title);
        for (const l of p.links) if (isGood(l.title)) arr.push(l.title);
      }
      if (!j.continue) return;
      cont = j.continue;
    }
  }, 'links');
}

// ---- Page views (last 60 days) ----
async function fetchViews(titles) {
  const views = new Map();
  await pool(chunk(titles, 50), async batch => {
    let cont = {};
    for (let guard = 0; guard < 20; guard++) {
      const j = await api({ action: 'query', titles: batch.join('|'), prop: 'pageviews', pvipdays: '60', ...cont });
      if (!j) return;
      for (const p of j.query?.pages || []) {
        if (!p.pageviews) continue;
        const s = Object.values(p.pageviews).reduce((a, v) => a + (v || 0), 0);
        views.set(p.title, (views.get(p.title) || 0) + s);
      }
      if (!j.continue) return;
      cont = j.continue;
    }
  }, 'views');
  return views;
}

function topCounts(counter, k, exclude = new Set()) {
  return [...counter.entries()].filter(([t]) => !exclude.has(t)).sort((a, b) => b[1] - a[1]).slice(0, k);
}

async function main() {
  log(`Building galaxy with ~${TARGET} nodes`);

  // Stage 0: seeds
  const seedLiteral = DOMAINS.flatMap((d, di) => d.seeds.map(s => [s, di]));
  await resolve(seedLiteral.map(s => s[0]));
  const seedDomainByTitle = new Map();
  for (const [s, di] of seedLiteral) {
    const c = canon.get(s);
    if (!c) { report.missingSeeds.push(s); continue; }
    if (!seedDomainByTitle.has(c)) seedDomainByTitle.set(c, di);
  }
  const seeds = [...seedDomainByTitle.keys()];
  log(`Seeds resolved: ${seeds.length}, missing: ${report.missingSeeds.length}`, report.missingSeeds.join(', '));

  // Stage 1: links of seeds -> candidates
  await fetchLinks(seeds);
  const c1 = new Map();
  for (const s of seeds) for (const t of new Set(outLinks.get(s))) c1.set(t, (c1.get(t) || 0) + 1);
  const lit1 = topCounts(c1, STAGE2 * 2).map(e => e[0]);
  await resolve(lit1);
  const agg1 = new Map();
  for (const t of lit1) { const c = canon.get(t); if (c) agg1.set(c, (agg1.get(c) || 0) + c1.get(t)); }
  const stage2 = topCounts(agg1, STAGE2, new Set(seeds)).map(e => e[0]);
  report.stages.stage1 = { candidates: c1.size, picked: stage2.length };
  log(`Stage 1: ${c1.size} candidates, crawling ${stage2.length}`);

  // Stage 2: links of candidates -> in-degree over the crawled set
  await fetchLinks(stage2);
  const crawled = [...outLinks.keys()];
  const inLit = new Map();
  for (const s of crawled) for (const t of new Set(outLinks.get(s))) inLit.set(t, (inLit.get(t) || 0) + 1);
  const lit2 = [...inLit.entries()].filter(e => e[1] >= 3).sort((a, b) => b[1] - a[1]).slice(0, TARGET * 4).map(e => e[0]);
  log(`Stage 2: resolving ${lit2.length} link targets`);
  await resolve(lit2);
  const inCanon = new Map();
  for (const t of lit2) { const c = canon.get(t); if (c) inCanon.set(c, (inCanon.get(c) || 0) + inLit.get(t)); }

  // Final set: seeds + most linked-to articles
  const finalSet = new Set(seeds);
  for (const [t] of topCounts(inCanon, TARGET * 2)) { if (finalSet.size >= TARGET) break; finalSet.add(t); }
  const titles = [...finalSet];
  log(`Final set: ${titles.length}`);

  // Stage 3: links of the final nodes we have not crawled yet
  await fetchLinks(titles.filter(t => !outLinks.has(t)));
  // Resolve the literal targets of final nodes that are still unknown (likely redirects)
  const extra = new Set();
  for (const t of titles) for (const l of outLinks.get(t) || []) if (!canon.has(l)) extra.add(l);
  log(`Stage 3: resolving ${extra.size} extra targets`);
  await resolve([...extra]);

  // Edges
  const index = new Map(titles.map((t, i) => [t, i]));
  const dir = new Set();
  for (const t of titles) {
    const a = index.get(t);
    for (const l of outLinks.get(t) || []) {
      const c = canon.get(l);
      const b = c != null ? index.get(c) : undefined;
      if (b === undefined || b === a) continue;
      dir.add(a * 100000 + b);
    }
  }
  const und = new Map();
  for (const key of dir) {
    const a = Math.floor(key / 100000), b = key % 100000;
    const k = a < b ? a * 100000 + b : b * 100000 + a;
    und.set(k, (und.get(k) || 0) + 1);
  }
  let edges = [...und.entries()].map(([k, w]) => [Math.floor(k / 100000), k % 100000, w]);
  const inDeg = new Int32Array(titles.length);
  for (const key of dir) inDeg[key % 100000]++;

  // Drop isolated nodes
  const deg = new Int32Array(titles.length);
  for (const [a, b] of edges) { deg[a]++; deg[b]++; }
  const keep = titles.map((_, i) => deg[i] > 0);
  const remap = new Int32Array(titles.length).fill(-1);
  const kTitles = [];
  titles.forEach((t, i) => { if (keep[i]) { remap[i] = kTitles.length; kTitles.push(t); } });
  edges = edges.map(([a, b, w]) => [remap[a], remap[b], w]);
  const kIn = kTitles.map(t => inDeg[index.get(t)]);
  log(`Graph: ${kTitles.length} nodes, ${edges.length} edges`);

  // Views
  const viewsMap = await fetchViews(kTitles);
  const views = kTitles.map(t => viewsMap.get(t) || 0);

  // Domains + layout
  const seedIdx = new Map();
  kTitles.forEach((t, i) => { if (seedDomainByTitle.has(t)) seedIdx.set(i, seedDomainByTitle.get(t)); });
  const { domain, conf } = assignDomains(kTitles, edges, seedIdx, DOMAINS.length);
  log('Layout…');
  const positions = layoutGalaxy(kTitles.length, edges, domain, conf, DOMAINS.length);

  const out = exportGalaxy({
    titles: kTitles, edges, domain, positions, inDeg: kIn, views, domains: DOMAINS,
    stats: { requests: report.requests }
  });
  mkdirSync('public/data', { recursive: true });
  writeFileSync('public/data/galaxy.json', JSON.stringify(out));

  const perDomain = DOMAINS.map((d, i) => ({ name: d.name, count: Array.from(domain).filter(x => x === i).length }));
  Object.assign(report, { finished: new Date().toISOString(), nodes: kTitles.length, edges: edges.length, perDomain, errors: report.errors.slice(0, 50), errorCount: report.errors.length });
  writeFileSync('public/data/report.json', JSON.stringify(report, null, 2));
  log('Done', JSON.stringify(perDomain));
}

main().catch(e => { console.error(e); process.exit(1); });
