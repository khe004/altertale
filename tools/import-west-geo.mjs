// 西方人物的底图：从华夏舆图的欧洲底图（huaxia_map/basemaps/europe/units.topo.json，含周边国家 nb）取陆地与海岸线，
// 化简后写成 web/data/lives/west/geo.js（AT.lifeGeoWest），供随机一生画西方人物的地图。
//   node tools/import-west-geo.mjs [huaxia_map 目录，默认 ../huaxia_map]
// 格式：arcs 每条为 [lon*100, lat*100, …] 的整数串；rings 为环（弧编号，负数 ~i 表示反向）；coast 为只属于一个环的弧（海岸）。
// 数据出处：华夏舆图（geoBoundaries 等），CC BY-SA 4.0。
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HX = process.argv[2] || join(ROOT, '..', 'huaxia_map');
const T = JSON.parse(readFileSync(join(HX, 'basemaps', 'europe', 'units.topo.json'), 'utf8'));
const [sx, sy] = T.transform.scale, [tx, ty] = T.transform.translate;
const BOX = [-100, -5, 80, 72];   // 美洲东岸到中亚、北非到北欧，够这些人走的地方
const TOL = 0.025;                // 化简容差（度）

const arcs = T.arcs.map(a => { let x = 0, y = 0; return a.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; }); });
// Douglas-Peucker
function simp(pts) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [i, j] = st.pop(), [ax, ay] = pts[i], [bx, by] = pts[j], L = Math.hypot(bx - ax, by - ay) || 1e-9;
    let m = -1, md = 0;
    for (let k = i + 1; k < j; k++) { const d = Math.abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / L; if (d > md) { md = d; m = k; } }
    if (md > TOL) { keep[m] = 1; st.push([i, m], [m, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}
const geoms = [...T.objects.units.geometries, ...T.objects.nb.geometries];
const ringsRaw = [];
for (const g of geoms) {
  const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
  for (const p of polys) for (const r of p) ringsRaw.push(r);
}
const use = new Map(); for (const r of ringsRaw) for (const a of r) { const i = a < 0 ? ~a : a; use.set(i, (use.get(i) || 0) + 1); }
const inBox = ([x, y]) => x >= BOX[0] && x <= BOX[2] && y >= BOX[1] && y <= BOX[3];
const keepRing = r => r.some(a => arcs[a < 0 ? ~a : a].some(inBox));
const rings = ringsRaw.filter(keepRing);
const idx = new Map(), out = [];
const id = i => { if (!idx.has(i)) { idx.set(i, out.length); out.push(simp(arcs[i])); } return idx.get(i); };
const R = rings.map(r => r.map(a => a < 0 ? ~id(~a) : id(a)));
// 化简后太小的环（小岛）去掉：环的外接框不到 0.08 度
const bbox = r => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const a of r) for (const [x, y] of out[a < 0 ? ~a : a]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return Math.max(x1 - x0, y1 - y0); };
const R2 = R.filter(r => bbox(r) >= 0.08);
const coast = []; for (const [i, j] of idx) if (use.get(i) === 1 && R2.some(r => r.some(a => (a < 0 ? ~a : a) === j))) coast.push(j);
const enc = a => a.flatMap(([x, y]) => [Math.round(x * 100), Math.round(y * 100)]);
const data = { arcs: out.map(enc), rings: R2, coast };
const head = '// 由 tools/import-west-geo.mjs 从华夏舆图欧洲底图（khe004/huaxia_map basemaps/europe，CC BY-SA 4.0）生成，不要手改。\n';
writeFileSync(join(ROOT, 'web', 'data', 'lives', 'west', 'geo.js'), head + `(function (AT) { AT.lifeGeoWest = ${JSON.stringify(data)}; })(globalThis.AT = globalThis.AT || {});\n`);
console.log(`西方底图：${R2.length} 环、${out.length} 弧、${out.reduce((n, a) => n + a.length, 0)} 点、海岸 ${coast.length} 弧`);
