// 试点：从华夏舆图的姊妹篇「西方舆图」（huaxia_map/series/west）导入人物与事件，供「随机一生」试西方人物与西方文风。
// 先在 huaxia_map 里跑 `YUTU_SERIES=series/west node build-series.mjs`，它写出 dist/series/west/data/{events,people}.json；
// 再跑：node tools/import-west.mjs [huaxia_map 目录，默认 ../huaxia_map]
// 产出 web/data/lives/west/：index.js（名单，AT.lives.west；不进随机抽签）与各卷包（卷 id 写作 "west/<卷>"）。暂无底图与疆域。
// 数据出处：华夏舆图·西方舆图，CC BY-SA 4.0。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { biosOf } from './bios/pack.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HX = process.argv[2] || join(ROOT, '..', 'huaxia_map');
const DATA = join(HX, 'dist', 'series', 'west', 'data');
const OUT = join(ROOT, 'web', 'data', 'lives', 'west');
const MIN_EVENTS = 5, LAST_YEAR = 1911;

const read = f => JSON.parse(readFileSync(join(DATA, f), 'utf8'));
const events = read('events.json'), people = read('people.json');
const series = JSON.parse(readFileSync(join(HX, 'series', 'west', 'series.json'), 'utf8'));
const bookTitle = {}; for (const e of events) bookTitle[e.book] = e.bookTitle;
const books = series.books.map((b, i) => ['west/' + b.id, bookTitle[b.id] || b.id, b.era || '', b.years || '', b.blurb || '', i + 1]);
const eras = [...new Set(books.map(b => b[2]).filter(Boolean))];
const key = e => `${e.year}|${e.month}|${e.title}`;
const lifeOf = p => {
  const vols = new Set(p.volumes.map(v => v.book)), seen = new Set(), out = [];
  for (const e of events) {
    if (!vols.has(e.book) || !e.people.includes(p.name) || e.posthumous.includes(p.name)) continue;
    const k = key(e); if (seen.has(k)) continue; seen.add(k); out.push(e);
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month);
};
const pool = [], need = new Set();
for (const p of people) {
  const life = lifeOf(p);
  if (life.length < MIN_EVENTS || life[life.length - 1].year > LAST_YEAR) continue;
  const era = books.find(b => b[0] === 'west/' + p.volumes[0].book)[2];
  const blurb = p.bio.replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, '“$2”').slice(0, 70);
  // 行格式同 index.js，末位多一个文明标记；时代序号在载入时接到 AT.lives.eras 后面
  pool.push([p.name, p.zi || '', p.life, eras.indexOf(era), p.volumes.map(v => 'west/' + v.book), life.length, life[0].year, life[life.length - 1].year, blurb, 0, 'west']);
  p.volumes.forEach(v => need.add(v.book));
}
pool.sort((a, b) => a[6] - b[6]);
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.js')) unlinkSync(join(OUT, f));
const head = '// 由 tools/import-west.mjs 从西方舆图（khe004/huaxia_map series/west，CC BY-SA 4.0）生成，不要手改。\n';
writeFileSync(join(OUT, 'index.js'), head + `(function (AT) {
  const L = AT.lives, base = L.eras.length, W = ${JSON.stringify({ eras, books: books.filter(b => need.has(b[0].slice(5))), people: pool })};
  L.eras.push(...W.eras); L.books.push(...W.books);
  L.west = W.people.map(r => (r[3] += base, r));
})(globalThis.AT = globalThis.AT || {});\n`);
const bio = people;
// 编年生平（tools/bios/west.json），只放进此人所在的第一卷
const BIOS = existsSync(join(ROOT, 'tools', 'bios', 'west.json')) ? JSON.parse(readFileSync(join(ROOT, 'tools', 'bios', 'west.json'), 'utf8')) : {};
for (const id of need) {
  const evs = events.filter(e => e.book === id).map(e => [e.year, e.month, e.cal, e.title, e.kind, e.place, e.modern, e.lon, e.lat, e.people, e.posthumous, e.refs, e.text]);
  const ps = {};
  for (const p of bio) { const v = p.volumes.find(v => v.book === id); if (v) ps[p.name] = [p.zi || '', p.life, p.bio, v.faction]; }
  const bs = biosOf('west/' + id, BIOS, bio.map(p => ({ ...p, volumes: p.volumes.map(v => ({ ...v, book: 'west/' + v.book })) })));
  writeFileSync(join(OUT, id + '.js'), head + `(function (AT) { (AT.lifeBooks = AT.lifeBooks || {})[${JSON.stringify('west/' + id)}] = ` + JSON.stringify({ events: evs, people: ps, ...(bs ? { bios: bs } : {}) }) + '; })(globalThis.AT = globalThis.AT || {});\n');
}
console.log(`西方试点 ${pool.length} 人，${need.size} 卷`);
