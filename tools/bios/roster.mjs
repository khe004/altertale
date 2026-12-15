// 第一步：从华夏舆图与西方舆图取名单，写到 tools/bios/work/roster.json。
// 先在 huaxia_map 里跑 `node build-series.mjs` 与 `YUTU_SERIES=series/west node build-series.mjs`。
// 用法：node tools/bios/roster.mjs [huaxia_map 目录，默认 ../huaxia_map]
import { join } from 'node:path';
import { ROOT, WORK, roster, writeJSON } from './lib.mjs';

const HX = process.argv[2] || join(ROOT, '..', 'huaxia_map');
const all = [...roster(HX, 'huaxia'), ...roster(HX, 'west')];
writeJSON(join(WORK, 'roster.json'), all);
const n = (c, t) => all.filter(p => p.civ === c && p.thin === t).length;
const dup = {}; for (const p of all) (dup[p.civ + p.name] = dup[p.civ + p.name] || []).push(p.key);
const same = Object.values(dup).filter(v => v.length > 1);
console.log(`名单 ${all.length} 人：华夏主池 ${n('huaxia', false)}、史料稀少 ${n('huaxia', true)}；西方主池 ${n('west', false)}、史料稀少 ${n('west', true)}`);
console.log(`同名异人 ${same.length} 组：${same.slice(0, 8).map(v => v.join(' / ')).join('；')}${same.length > 8 ? '……' : ''}`);
