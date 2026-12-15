// 第二步：给名单上每人认出维基条目，抓正文，存到 tools/bios/work/fetch/<编号>.json。
// 认人：维基数据按名字（西方用原名）取候选，再加维基百科「名字 + 朝代」全文搜索的前几条；
// 逐个比生卒年、是否为人、条目说明里有没有所在朝代，分数最高且领先的才算；对不上就记「无条目」，绝不挪用同名者。
// 正文：华夏取中文维基，短于两千字再补英文；西方取英文维基。去掉参考文献、流行文化、小说戏曲等节，截到一万二千字。
// 用法：node tools/bios/fetch.mjs [--pilot | --ids h0001,w0002 | --names 田丰,杨业 | --all] [--force]
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { WORK, loadRoster, lifeYears, readJSON, writeJSON, PILOT } from './lib.mjs';

const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1]; };
const force = args.includes('--force');
const R = loadRoster();
const pick = args.includes('--all') ? R
  : args.includes('--pilot') ? R.filter(p => PILOT.includes(p.key))
  : opt('--ids') ? R.filter(p => opt('--ids').split(',').includes(p.id))
  : opt('--names') ? R.filter(p => opt('--names').split(',').includes(p.name))
  : null;
if (!pick) { console.log('要指定 --pilot、--ids、--names 或 --all'); process.exit(1); }

const UA = 'bio-batch/0.1 (non-commercial historical summaries)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 5) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
      if (r.ok) { await sleep(150); return await r.json(); }
      if (i >= tries - 1 || ![429, 500, 502, 503, 504].includes(r.status)) throw new Error(`${r.status} ${url}`);
    } catch (e) { if (i >= tries - 1) throw e; }
    await sleep(1000 * 2 ** i);
  }
}
const q = o => new URLSearchParams({ format: 'json', formatversion: '2', ...o }).toString();
const WD = 'https://www.wikidata.org/w/api.php?';
const WP = lang => `https://${lang}.wikipedia.org/w/api.php?`;

// 维基数据的年份：'+0986-00-00T…' → 986，'-0084-…' → -84
const wdYear = (ent, prop) => {
  const c = ent.claims && ent.claims[prop]; if (!c) return null;
  for (const x of c) { const t = x.mainsnak && x.mainsnak.datavalue && x.mainsnak.datavalue.value && x.mainsnak.datavalue.value.time; if (t) return parseInt(t.slice(0, t.indexOf('-', 1)), 10); }
  return null;
};
const isHuman = ent => (ent.claims && ent.claims.P31 || []).some(x => x.mainsnak && x.mainsnak.datavalue && ['Q5', 'Q15632617', 'Q20643955'].includes(x.mainsnak.datavalue.value.id));

async function candidates(p) {
  const ids = new Set();
  const names = p.civ === 'west' ? [[p.zi, 'en'], [p.name, 'zh']] : [[p.name, 'zh'], ...p.alias.map(a => [a, 'zh'])];
  for (const [n, lang] of names) {
    if (!n) continue;
    const r = await get(WD + q({ action: 'wbsearchentities', search: n, language: lang, uselang: lang, type: 'item', limit: '10' }));
    for (const x of r.search || []) ids.add(x.id);
  }
  // 全文搜索：名字加朝代（华夏）或原名（西方），取前五条的维基数据编号
  const lang = p.civ === 'west' ? 'en' : 'zh', term = p.civ === 'west' ? (p.zi || p.name) : `${p.name} ${p.era.join(' ')}`;
  const s = await get(WP(lang) + q({ action: 'query', list: 'search', srsearch: term, srlimit: '5', srprop: '' }));
  const titles = (s.query && s.query.search || []).map(x => x.title);
  if (titles.length) {
    const pp = await get(WP(lang) + q({ action: 'query', prop: 'pageprops', ppprop: 'wikibase_item', titles: titles.join('|'), redirects: '1' }));
    for (const pg of pp.query && pp.query.pages || []) if (pg.pageprops && pg.pageprops.wikibase_item) ids.add(pg.pageprops.wikibase_item);
  }
  if (!ids.size) return [];
  const out = [];
  const list = [...ids];
  for (let i = 0; i < list.length; i += 40) {
    const r = await get(WD + q({ action: 'wbgetentities', ids: list.slice(i, i + 40).join('|'), props: 'claims|sitelinks|descriptions|labels', languages: 'zh|zh-cn|en', sitefilter: 'zhwiki|enwiki' }));
    out.push(...Object.values(r.entities || {}));
  }
  return out;
}

// 打分：生卒相符各 +3，只知在世期间相符 +1，标签与名字相同 +1，说明里有朝代 +1；明显矛盾的剔除
function score(p, ent) {
  const [hb, hd] = lifeYears(p.life), ev0 = p.events[0][0], ev1 = p.events[p.events.length - 1][0];
  const by = wdYear(ent, 'P569'), dy = wdYear(ent, 'P570');
  const why = [];
  if (!isHuman(ent)) return { s: -1, why: ['不是人物'] };
  const site = p.civ === 'west' ? (ent.sitelinks.enwiki || ent.sitelinks.zhwiki) : ent.sitelinks.zhwiki;
  if (!site) return { s: -1, why: ['没有对应语种的维基条目'] };
  if (hb != null && by != null && Math.abs(hb - by) > 3) return { s: -1, why: [`生年 ${by} 对不上 ${hb}`] };
  if (hd != null && dy != null && Math.abs(hd - dy) > 3) return { s: -1, why: [`卒年 ${dy} 对不上 ${hd}`] };
  if (by != null && by > ev0) return { s: -1, why: [`生于 ${by}，晚于他的第一件事 ${ev0}`] };
  if (dy != null && dy < ev1 - 1) return { s: -1, why: [`卒于 ${dy}，早于他的最后一件事 ${ev1}`] };
  let s = 0;
  if (hb != null && by != null) { s += 3; why.push('生年相符'); }
  if (hd != null && dy != null) { s += 3; why.push('卒年相符'); }
  if (!why.length && (by != null || dy != null)) { s += 1; why.push('在世期间相符'); }
  const label = ent.labels && (ent.labels.zh || ent.labels['zh-cn']), en = ent.labels && ent.labels.en;
  if ((label && label.value === p.name) || (p.zi && en && en.value === p.zi)) { s += 1; why.push('名字相同'); }
  const desc = Object.values(ent.descriptions || {}).map(d => d.value).join(' ');
  if (p.era.some(e => desc.includes(e))) { s += 1; why.push('说明里有朝代'); }
  return { s, why, by, dy };
}

const DROP = /参考|注释|脚注|註釋|參考|外部链接|外部連結|相关条目|相關條目|延伸阅读|延伸閱讀|参见|參見|影视|影視|流行文化|文学形象|文學形象|艺术形象|藝術形象|演义|演義|小说|小說|戏曲|戲曲|游戏|遊戲|^References|^Notes|^External links|^See also|^Further reading|^Bibliography|^Sources|popular culture|^Citations|in fiction|^Footnotes/i;
async function text(lang, title) {
  const r = await get(WP(lang) + q({ action: 'query', prop: 'extracts', explaintext: '1', exsectionformat: 'wiki', titles: title, redirects: '1', ...(lang === 'zh' ? { variant: 'zh-cn' } : {}) }));
  const pg = r.query && r.query.pages && r.query.pages[0];
  let t = pg && pg.extract || '', out = [], keep = true;
  for (const line of t.split('\n')) {
    const m = /^(=+)\s*(.*?)\s*=+$/.exec(line);
    if (m) { if (m[1].length === 2) keep = !DROP.test(m[2]); else if (keep) keep = !DROP.test(m[2]); }
    if (keep) out.push(line);
  }
  t = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 12000 ? t.slice(0, 12000) + '……（以下从略）' : t;
}

let ok = 0, none = 0, i = 0;
for (const p of pick) {
  i++;
  const f = join(WORK, 'fetch', p.id + '.json');
  if (!force && existsSync(f)) { const c = readJSON(f); c.src.length ? ok++ : none++; continue; }
  try {
    const ents = await candidates(p);
    const scored = ents.map(e => ({ e, ...score(p, e) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s);
    const top = scored[0], second = scored[1];
    const tried = scored.slice(0, 6).map(x => ({ qid: x.e.id, s: x.s, why: x.why, title: (x.e.sitelinks.zhwiki || x.e.sitelinks.enwiki || {}).title }));
    let pickd = null, reason;
    if (!top) reason = '没有相符的候选';
    else if (second && second.s === top.s) reason = `前两名同分（${top.e.id}、${second.e.id}），不取`;
    else if (top.s >= 3 || (top.s >= 2 && scored.length === 1)) pickd = top;
    else reason = `分数太低（${top.s}）`;
    const src = [];
    if (pickd) {
      const sl = pickd.e.sitelinks;
      const order = p.civ === 'west' ? [['en', sl.enwiki], ['zh', sl.zhwiki]] : [['zh', sl.zhwiki], ['en', sl.enwiki]];
      for (const [lang, link] of order) {
        if (!link) continue;
        if (src.length && (p.civ === 'west' || src[0].text.length >= 2000)) break;
        const t = await text(lang, link.title);
        if (t) src.push({ lang, title: link.title, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(link.title.replace(/ /g, '_'))}`, text: t });
      }
      reason = pickd.why.join('、');
    }
    writeJSON(f, { id: p.id, key: p.key, qid: pickd ? pickd.e.id : null, reason, tried, src });
    src.length ? ok++ : none++;
    console.log(`${i}/${pick.length} ${p.id} ${p.name}：${src.length ? src.map(s => `${s.lang}:${s.title}（${s.text.length}字）`).join('、') : '无条目'}　${reason}`);
  } catch (e) { console.log(`${i}/${pick.length} ${p.id} ${p.name}：出错 ${e.message}`); }
}
console.log(`有条目 ${ok}，无条目 ${none}`);
