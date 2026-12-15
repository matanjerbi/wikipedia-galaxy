// Synthetic galaxy for local development (same format as the real build).
import { writeFileSync, mkdirSync } from 'node:fs';
import { DOMAINS } from './seeds.mjs';
import { assignDomains, layoutGalaxy, exportGalaxy } from './process.mjs';
const N = Number(process.argv[2] || 4000);
const titles = [], dom = [];
DOMAINS.forEach((d, di) => d.seeds.forEach(s => { titles.push(s); dom.push(di); }));
const words = ['תורת', 'עקרון', 'מלחמת', 'ממלכת', 'אסכולת', 'תופעת', 'מערכת', 'נהר', 'הר', 'ספר', 'מסדר', 'שושלת', 'משפט', 'אפקט'];
const names = ['האור', 'הצפון', 'הזהב', 'אלכסנדריה', 'הזמן', 'הים', 'הכוכבים', 'הירח', 'המים', 'האש', 'החלומות', 'הנמר', 'הסלע', 'השקט'];
while (titles.length < N) { const di = Math.floor(Math.random() * DOMAINS.length); titles.push(`${words[Math.floor(Math.random()*words.length)]} ${names[Math.floor(Math.random()*names.length)]} ${titles.length}`); dom.push(di); }
const byD = DOMAINS.map((_, d) => titles.map((_, i) => i).filter(i => dom[i] === d));
const E = new Map();
const add = (a, b) => { if (a === b) return; const k = a < b ? a * 1e5 + b : b * 1e5 + a; E.set(k, (E.get(k) || 0) + 1); };
for (let i = 0; i < N; i++) {
  const m = 3 + Math.floor(Math.random() ** 3 * 30);
  for (let j = 0; j < m; j++) {
    const same = Math.random() < 0.82;
    const pool = same ? byD[dom[i]] : byD[Math.floor(Math.random() * DOMAINS.length)];
    const pick = pool[Math.floor(Math.random() ** 2.2 * pool.length)];
    add(i, pick);
  }
}
const edges = [...E.entries()].map(([k, w]) => [Math.floor(k / 1e5), k % 1e5, Math.min(w, 2)]);
const seedIdx = new Map(); let i = 0; DOMAINS.forEach((d, di) => d.seeds.forEach(() => seedIdx.set(i++, di)));
const { domain, conf } = assignDomains(titles, edges, seedIdx, DOMAINS.length);
const positions = layoutGalaxy(N, edges, domain, conf, DOMAINS.length);
const inDeg = new Int32Array(N); for (const [a, b] of edges) { inDeg[a]++; inDeg[b]++; }
const out = exportGalaxy({ titles, edges, domain, positions, inDeg, views: null, domains: DOMAINS, stats: { fake: true } });
mkdirSync('public/data', { recursive: true });
writeFileSync('public/data/galaxy.json', JSON.stringify(out));
console.log('fake galaxy', N, 'nodes', edges.length, 'edges', (JSON.stringify(out).length / 1e6).toFixed(2), 'MB');
