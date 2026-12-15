// 人物生平批量整理的公用部分：名单、生卒解析、存取、校验。
// 名单与导入脚本的门槛一致：在世亲历 ≥2 件、最后一件不晚于 1911 年、不只在上古卷。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HERE = join(ROOT, 'tools', 'bios');
export const WORK = join(HERE, 'work');          // 抓取缓存、批处理记录：只在本机，不提交
export const OUT = { huaxia: join(HERE, 'huaxia.json'), west: join(HERE, 'west.json') };
export const MIN = 2, LAST_YEAR = 1911, SKIP = ['shanggu'];

export const readJSON = (f, d) => existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d;
export const writeJSON = (f, v) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1) + '\n'); };

// 「?–986」「约前84–前49」「前62–前47」「895–954」「1503–1566?」→ [生, 卒]，不详为 null；公元前为负数
export function lifeYears(s) {
  const parts = String(s || '').split(/[–—\-~～至]/);
  const one = t => { const m = /(前)?\s*(\d{1,4})/.exec(t || ''); return m ? (m[1] ? -+m[2] : +m[2]) : null; };
  return [one(parts[0]), one(parts[1])];
}

// 华夏或西方舆图的名单：每人 {id, civ, key, name, zi, life, books, bookTitles, bio, events:[[年,月,标题]]}
// key = 名|卷,卷（西方的卷带 west/ 前缀，与 altertale 分卷包一致），用来区分同名异人
export function roster(HX, civ) {
  const DATA = civ === 'west' ? join(HX, 'dist', 'series', 'west', 'data') : join(HX, 'dist', 'series', 'data');
  const events = JSON.parse(readFileSync(join(DATA, 'events.json'), 'utf8'));
  const people = JSON.parse(readFileSync(join(DATA, 'people.json'), 'utf8'));
  const series = JSON.parse(readFileSync(join(HX, ...(civ === 'west' ? ['series', 'west'] : []), 'series.json'), 'utf8'));
  const meta = {}; for (const b of series.books) meta[b.id] = b;
  const title = {}; for (const e of events) title[e.book] = e.bookTitle;
  const k = e => `${e.year}|${e.month}|${e.title}`;
  const out = [];
  for (const p of people) {
    const vols = p.volumes.map(v => v.book);
    if (!vols.some(b => !SKIP.includes(b))) continue;
    const vs = new Set(vols), seen = new Set(), life = [];
    for (const e of events) {
      if (!vs.has(e.book) || !e.people.includes(p.name) || e.posthumous.includes(p.name) || seen.has(k(e))) continue;
      seen.add(k(e)); life.push(e);
    }
    life.sort((a, b) => a.year - b.year || a.month - b.month);
    if (life.length < MIN || life[life.length - 1].year > LAST_YEAR) continue;
    const books = vols.map(b => civ === 'west' ? 'west/' + b : b);
    out.push({
      civ, key: `${p.name}|${books.join(',')}`, name: p.name, zi: p.zi || '', alias: p.alias || [], life: p.life || '',
      era: [...new Set(vols.map(b => meta[b] && meta[b].era).filter(Boolean))],
      books, bookTitles: vols.map(b => `${title[b] || b}（${meta[b] && meta[b].era || ''}，${meta[b] && meta[b].years || ''}）`),
      bio: String(p.bio || '').replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, '“$2”'),
      events: life.map(e => [e.year, e.month || 0, e.title]),
      thin: life.length < 5
    });
  }
  out.sort((a, b) => a.events[0][0] - b.events[0][0] || a.key.localeCompare(b.key));
  out.forEach((p, i) => { p.id = (civ === 'west' ? 'w' : 'h') + String(i).padStart(4, '0'); });
  return out;
}

export const loadRoster = () => readJSON(join(WORK, 'roster.json'), null) || (() => { throw new Error('先跑 node tools/bios/roster.mjs'); })();

// 一份生平是否合格：返回问题列表（空 = 合格）
export function problems(p, b) {
  const out = [];
  if (!b || typeof b !== 'object') return ['不是对象'];
  const [y0, y1] = lifeYears(p.life), ev0 = p.events[0][0], ev1 = p.events[p.events.length - 1][0];
  const lo = (y0 ?? ev0 - 80) - 2, hi = (y1 ?? ev1 + 60) + 2;
  if (!b.line || b.line.length > 60) out.push('line 缺或过长');
  if (!Array.isArray(b.years) || b.years.length < 2) out.push('years 少于两条');
  let last = -1e9;
  for (const [i, r] of (b.years || []).entries()) {
    if (!Array.isArray(r) || r.length !== 4) { out.push(`第${i + 1}条格式不对`); continue; }
    const [y, m, pl, what] = r;
    if (!Number.isInteger(y) || y < lo || y > hi) out.push(`第${i + 1}条年份 ${y} 不在生卒 ${p.life || '（不详）'} 之内`);
    if (!Number.isInteger(m) || m < 0 || m > 12) out.push(`第${i + 1}条月份 ${m} 不对`);
    if (y < last) out.push(`第${i + 1}条年份倒退`);
    last = Math.max(last, y);
    if (!what || what.length > 50) out.push(`第${i + 1}条事缺或过长`);
    if (/[A-Za-z]/.test(`${pl}${what}`)) out.push(`第${i + 1}条夹了外文字母`);
  }
  if ((b.years || []).length > 24) out.push('years 超过二十四条');
  if (!['多', '中', '少'].includes(b.depth)) out.push('depth 不对');
  if (/[A-Za-z]/.test(`${b.line}${b.kin || ''}${b.doubt || ''}`)) out.push('line/kin/doubt 夹了外文字母');
  return out;
}

// 试点二十人：华夏、西方各十，含同名异人（田丰、马皇后、李贤、腓力二世）、史料稀少与主池
export const PILOT = ['郑武公|qihuan', '马皇后|mingzhang', '马皇后|hongjin,poyang,buyuer', '田丰|qunxiong', '田丰|hongjin,poyang', '李贤|wuzhou', '李贤|duomen', '鲁肃|chibi', '杨业|xiannan', '芝麻李|hongjin',
  '腓力二世|west/makedun', '腓力二世|west/salading,west/jiaohuang', '安条克二世|west/xilahua', '贝勒尼基·叙拉|west/xilahua', '维钦托利|west/kaisa', '库里奥|west/kaisa', '尤巴一世|west/kaisa', '托勒密十三世|west/kaisa', '但丁|west/aka', '伽利略|west/feili,west/sanshi'];
