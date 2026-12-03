// 从华夏舆图（khe004/huaxia_map）导入人物与事件，供「随机一生」抽签与推演用。
// 先在 huaxia_map 里跑 `node build-series.mjs`，它会写出 dist/series/data/{events,people}.json；
// 再跑：node tools/import-huaxia.mjs [huaxia_map 目录，默认 ../huaxia_map]
// 产出（入库）：
//   web/data/lives/index.js      抽签池：每人一行，开局页一次载入
//   web/data/lives/<卷>.js       分卷包：该卷全部事件与人物，抽中谁才载入谁所在的卷
// 数据出处：华夏舆图，CC BY-SA 4.0。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HX = process.argv[2] || join(ROOT, '..', 'huaxia_map');
const DATA = join(HX, 'dist', 'series', 'data');
const OUT = join(ROOT, 'web', 'data', 'lives');

// 抽签池的门槛
const MIN_EVENTS = 5;          // 在世亲历的事件至少几件
const SKIP_BOOKS = ['shanggu']; // 上古传说
const LAST_YEAR = 1911;        // 辛亥以后的事件不算在内：最后一件亲历之事晚于此年的人不入池

const read = f => JSON.parse(readFileSync(join(DATA, f), 'utf8'));
const events = read('events.json');
const people = read('people.json');
const series = JSON.parse(readFileSync(join(HX, 'series.json'), 'utf8'));

// 卷目：id → [卷名, 时代, 年份, 概要]；时代按 series.json 的 era（每卷都写了）
const bookTitle = {};
for (const e of events) bookTitle[e.book] = e.bookTitle;
const books = series.books.map((b, i) => [b.id, bookTitle[b.id] || b.id, b.era || '', b.years || '', b.blurb || '', i + 1]);
const eras = [...new Set(books.map(b => b[2]).filter(Boolean))];

// 同一事件在相邻两卷交界处各收一条：按 年+月+标题 去重，留前一卷的
const key = e => `${e.year}|${e.month}|${e.title}`;

// 每人在世亲历的事件：名字在 people 里、不是身后提及、且事件在此人所在的卷（同名异人按卷区分）
const lifeOf = p => {
  const vols = new Set(p.volumes.map(v => v.book));
  const seen = new Set(), out = [];
  for (const e of events) {
    if (!vols.has(e.book) || !e.people.includes(p.name) || e.posthumous.includes(p.name)) continue;
    const k = key(e); if (seen.has(k)) continue; seen.add(k); out.push(e);
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month);
};

const pool = [];
const needBooks = new Set();
for (const p of people) {
  const vols = p.volumes.map(v => v.book).filter(b => !SKIP_BOOKS.includes(b));
  if (!vols.length) continue;
  const life = lifeOf(p);
  if (life.length < MIN_EVENTS) continue;
  const first = life[0].year, last = life[life.length - 1].year;
  if (last > LAST_YEAR) continue;
  const era = books.find(b => b[0] === p.volumes[0].book)[2];
  const blurb = p.bio.replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, '“$2”').slice(0, 70);
  pool.push([p.name, p.zi, p.life, eras.indexOf(era), p.volumes.map(v => v.book), life.length, first, last, blurb]);
  p.volumes.forEach(v => needBooks.add(v.book));
}
pool.sort((a, b) => a[6] - b[6] || a[0].localeCompare(b[0], 'zh'));

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.js')) unlinkSync(join(OUT, f));

const head = '// 由 tools/import-huaxia.mjs 从华夏舆图（khe004/huaxia_map，CC BY-SA 4.0）生成，不要手改。\n';
writeFileSync(join(OUT, 'index.js'), head +
  '(function (AT) {\n  AT.lives = ' + JSON.stringify({
    source: '华夏舆图', license: 'CC BY-SA 4.0', url: 'https://khe004.github.io/huaxia_map/',
    rule: { minEvents: MIN_EVENTS, lastYear: LAST_YEAR, skip: SKIP_BOOKS },
    eras,
    // 卷：[id, 卷名, 时代, 年份, 概要, 卷次]
    books: books.filter(b => needBooks.has(b[0])),
    // 人：[名, 字, 生卒, 时代序号, 所在各卷, 亲历事件数, 首事年, 末事年, 简介开头]
    people: pool
  }) + ';\n  AT.lifeBooks = AT.lifeBooks || {};\n})(globalThis.AT = globalThis.AT || {});\n');

// 分卷包。事件：[年, 月, 原书纪年, 标题, 类别, 地名, 今地, 经度, 纬度, 人物, 身后, 出处, 正文]；人物：{名: [字, 生卒, 简介, 势力]}
const bio = new Map(people.map(p => [p.name + '\u0001' + p.volumes.map(v => v.book).join(','), p]));
let bytes = 0;
for (const id of needBooks) {
  const evs = events.filter(e => e.book === id).map(e => [e.year, e.month, e.cal, e.title, e.kind, e.place, e.modern, e.lon, e.lat, e.people, e.posthumous, e.refs, e.text]);
  const ps = {};
  for (const p of bio.values()) {
    const v = p.volumes.find(v => v.book === id);
    if (v) ps[p.name] = [p.zi, p.life, p.bio, v.faction];
  }
  const s = head + `(function (AT) { (AT.lifeBooks = AT.lifeBooks || {})[${JSON.stringify(id)}] = ` + JSON.stringify({ events: evs, people: ps }) + '; })(globalThis.AT = globalThis.AT || {});\n';
  bytes += Buffer.byteLength(s);
  writeFileSync(join(OUT, id + '.js'), s);
}
const idx = Buffer.byteLength(readFileSync(join(OUT, 'index.js')));
console.log(`抽签池 ${pool.length} 人（亲历≥${MIN_EVENTS}，止于 ${LAST_YEAR} 年）· index.js ${(idx / 1024).toFixed(0)} KB · 分卷 ${needBooks.size} 个共 ${(bytes / 1048576).toFixed(1)} MB`);
const byEra = eras.map((e, i) => `${e} ${pool.filter(p => p[3] === i).length}`).join('、');
console.log(byEra);
