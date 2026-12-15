// 从华夏舆图（khe004/huaxia_map）导入人物与事件，供「随机一生」抽签与推演用。
// 先在 huaxia_map 里跑 `node build-series.mjs`，它会写出 dist/series/data/{events,people}.json；
// 再跑：node tools/import-huaxia.mjs [huaxia_map 目录，默认 ../huaxia_map]
// 产出（入库）：
//   web/data/lives/index.js      抽签池：每人一行，开局页一次载入
//   web/data/lives/<卷>.js       分卷包：该卷全部事件与人物，以及该卷的疆域（各拼块归哪个种子点、种子点随时间归哪方）
//   web/data/lives/geo.js        底图：今地级区拼块（华夏舆图 basemaps/china，按拓扑简化）、河流、湖泊
// 数据出处：华夏舆图，CC BY-SA 4.0。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { biosOf } from './bios/pack.mjs';
import { join, dirname } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HX = process.argv[2] || join(ROOT, '..', 'huaxia_map');
const DATA = join(HX, 'dist', 'series', 'data');
const OUT = join(ROOT, 'web', 'data', 'lives');

// 抽签池的门槛
const MIN_EVENTS = 5;          // 在世亲历的事件至少几件
const PILOT_MIN = 2;           // 试点池：史料稀少的人，亲历 2～4 件，编纂时允许演绎细节（单独成池，成熟后再并入）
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


// ---------- 底图与疆域 ----------
// 拼块：华夏舆图的今地级区（units，及周边陆地 nb）。多块的地级区拆开，各自归入最近的种子点（与华夏舆图引擎相同）
const TOPO = JSON.parse(readFileSync(join(HX, 'basemaps', 'china', 'units.topo.json'), 'utf8'));
const GEO = JSON.parse(readFileSync(join(HX, 'basemaps', 'china', 'geo.json'), 'utf8'));
const TERR = JSON.parse(readFileSync(join(DATA, 'territory.json'), 'utf8')).books;
const [sx, sy] = TOPO.transform.scale, [tx, ty] = TOPO.transform.translate;
const rawArcs = TOPO.arcs.map(a => { let x = 0, y = 0; return a.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; }); });
// 道格拉斯-普克简化，端点不动，拓扑因而不破
const TOL = 0.025;
function dp(pts) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], L = Math.hypot(x2 - x1, y2 - y1) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((x2 - x1) * (y1 - pts[i][1]) - (x1 - pts[i][0]) * (y2 - y1)) / L; if (d > md) { md = d; mi = i; } }
    if (md > TOL) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// 闭合的弧（岛屿一圈）首尾同点，直接简化会塌成一点：从离起点最远处劈成两半各自简化
const dpRing = pts => {
  const [x0, y0] = pts[0], [xn, yn] = pts[pts.length - 1];
  if (pts.length < 4 || x0 !== xn || y0 !== yn) return dp(pts);
  let m = 1, md = 0; pts.forEach(([x, y], i) => { const d = Math.hypot(x - x0, y - y0); if (d > md) { md = d; m = i; } });
  return [...dp(pts.slice(0, m + 1)), ...dp(pts.slice(m)).slice(1)];
};
const q = v => Math.round(v * 100);
const arcsAll = rawArcs.map(a => dpRing(a).flatMap(([x, y]) => [q(x), q(y)]));
const ringPts = ring => ring.flatMap((i, n) => { const a = i < 0 ? rawArcs[~i].slice().reverse() : rawArcs[i]; return n ? a.slice(1) : a; });
const cellsOf = (obj, nb) => obj.geometries.flatMap(g => {
  if (!g.arcs) return [];
  const polys = g.type === 'Polygon' ? [g.arcs] : g.properties.w ? [g.arcs.flat()] : g.arcs;
  return polys.map(rings => ({ n: g.properties.n, p: g.properties.p || '', nb, rings }));
});
const cells0 = [...cellsOf(TOPO.objects.units, 0), ...cellsOf(TOPO.objects.nb, 1)];
// 质心（经度乘 cos 纬度，平面近似）
for (const c of cells0) {
  let A = 0, X = 0, Y = 0;
  for (const r of c.rings.slice(0, 1)) { const P = ringPts(r); for (let i = 0; i < P.length - 1; i++) { const [x1, y1] = P[i], [x2, y2] = P[i + 1], f = x1 * y2 - x2 * y1; A += f; X += (x1 + x2) * f; Y += (y1 + y2) * f; } }
  c.c = A ? [X / 3 / A, Y / 3 / A] : ringPts(c.rings[0])[0];
  c.area = Math.abs(A / 2);
}
// 远处的周边陆地（非洲、澳洲等）用不上：只留质心在东亚一带的；弧随之重编号
const cells = cells0.filter(c => !c.nb || (c.c[0] > 60 && c.c[0] < 150 && c.c[1] > 0 && c.c[1] < 62));
const used = [...new Set(cells.flatMap(c => c.rings.flat().map(i => i < 0 ? ~i : i)))].sort((a, b) => a - b);
const reArc = new Map(used.map((a, k) => [a, k]));
for (const c of cells) c.rings = c.rings.map(r => r.map(i => i < 0 ? ~reArc.get(~i) : reArc.get(i)));
const arcs = used.map(i => arcsAll[i]);
const BOOKSRC = id => vm.runInNewContext(readFileSync(join(HX, 'books', id, 'book.js'), 'utf8') + ';({ B: BOOK, O: typeof UNIT_OVERRIDES !== "undefined" ? UNIT_OVERRIDES : {} })', { console });
// 一卷的疆域：cell[i] 为拼块 i 归属的种子点（-1 不上色），fac 为势力 {键: [名称, 颜色]}（名称、颜色可随时间变：[[年, 值]…]），
// snaps 为 [[年(带小数), {势力键: [种子点…]}]…]，首条为全量
function terrOf(id) {
  const T = TERR.find(b => b.id === id); if (!T) return null;
  const { B, O } = BOOKSRC(id), SC = B.scope || {};
  const byName = new Map(T.seeds.map((s, i) => [s[1], i]));
  const inScope = c => {
    if (c.nb) return false;
    if ((SC.provinces || []).includes(c.p)) return true;
    if ((SC.partial || {})[c.p]) return SC.partial[c.p].includes(c.n);
    if ((SC.minLat || {})[c.p] != null) return c.c[1] >= SC.minLat[c.p];
    return false;
  };
  const cell = cells.map(c => {
    if (!inScope(c)) return -1;
    if (O[c.n] != null && byName.has(O[c.n])) return byName.get(O[c.n]);
    let j = -1, bd = Infinity;
    T.seeds.forEach((s, i) => { const dx = (s[2] - c.c[0]) * Math.cos(c.c[1] * Math.PI / 180), dy = s[3] - c.c[1], d = dx * dx + dy * dy; if (d < bd) { bd = d; j = i; } });
    return T.seeds[j][0] === 'x' ? -1 : j;
  });
  const fac = Object.fromEntries(Object.entries(T.factions).map(([k, f]) => [k, [f.name, f.color]]));
  return { range: T.range, cell, fac, snaps: T.snapshots.map(s => [+(s.y + (s.mo - 1) / 12).toFixed(3), s.set]) };
}
const rivers = GEO.rv.features.map(f => [f.properties.n || '', f.properties.m ? 1 : 0,
  (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates).map(l => dp(l).flatMap(([x, y]) => [q(x), q(y)])).filter(l => l.length >= 4)]);
const lakes = GEO.lk.features.filter(f => f.geometry).map(f => [f.properties.n || '', f.properties.y0 ?? null, f.properties.y1 ?? null,
  (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map(p => dpRing(p[0]).flatMap(([x, y]) => [q(x), q(y)])).filter(l => l.length >= 8)]);

// 身份：1 君主（在位的帝王、国君、可汗单于，及称帝称王的割据者），2 后妃（含临朝的太后），其余 0 臣将文士。
// 按人名逐个判定（华夏舆图的简介没有身份字段）；同名异人用「名@时代」
const RULERS = new Set(`郑庄公 齐桓公 晋献公 楚成王 秦穆公 晋文公 周襄王 晋惠公 楚庄王 晋景公 楚平王 阖闾 楚昭王 夫差 勾践
  魏文侯 魏武侯 秦献公 魏惠王 秦孝公 齐威王 秦惠文王 楚怀王 秦昭襄王 赵武灵王 赵惠文王 齐湣王 嬴政 赵佗 秦二世
  陈胜 刘邦 项羽 冒顿 汉文帝 汉景帝 汉武帝 汉昭帝 汉宣帝 呼韩邪单于 郅支单于 汉元帝 汉成帝 王莽
  刘秀 刘玄 公孙述 刘盆子 汉明帝 汉章帝 汉和帝 汉安帝 汉顺帝 汉桓帝 汉灵帝 汉献帝 袁术
  刘备 孙权 曹丕 刘禅 孙亮 司马炎 孙皓 司马衷 司马炽 司马伦 李雄 刘渊 慕容廆
  石勒 司马睿 刘聪 刘曜 石虎 慕容皝 慕容儁 慕容垂 冉闵 苻坚 慕容暐 姚苌 拓跋珪 苻丕 慕容宝 苻登 赫连勃勃 姚兴 沮渠蒙逊 桓玄 刘裕
  拓跋焘 刘义隆 刘骏 拓跋弘 刘彧 元宏 萧道成 萧衍 萧鸾 萧宝卷 元诩 元子攸 侯景 萧绎 陈霸先 宇文邕 高纬 陈顼 杨坚 杨广
  李世民 李渊 王世充 李治 武则天 李显 李旦 默啜 李隆基 李亨 安禄山 安庆绪 史思明 李豫 李适 朱泚 李希烈 李纯 李恒@唐 李昂 李炎 李忱 李漼
  李克用 李儇 黄巢 朱温 王建 李晔 李茂贞 钱镠 耶律阿保机
  李存勖 李嗣源 李从珂 耶律倍 耶律德光 石敬瑭 孟昶 刘知远 郭威 李璟 刘承祐 刘承钧 刘崇 柴荣 赵匡胤
  赵光义 李煜 李继迁 耶律隆绪 赵恒 赵祯 元昊 李谅祚 耶律洪基 赵曙 赵顼 耶律延禧 赵煦 李乾顺 赵佶 完颜阿骨打 完颜吴乞买 耶律淳 耶律大石 张邦昌 赵构 赵桓
  刘豫 完颜亶 李仁孝 完颜雍 完颜亮 赵昚 铁木真 完颜璟 赵惇 札木合 赵扩 王罕 屈出律 完颜永济 完颜珣 窝阔台 完颜守绪 赵昀 忽必烈 蒙哥 拔都 阿里不哥 赵禥 海都 赵昺 赵昰
  陈日烜 铁穆耳 海山 爱育黎拔力八达 和世㻋 硕德八剌 图帖睦尔 妥懽帖睦尔 韩林儿 徐寿辉 朱元璋 张士诚 陈友谅 明玉珍 爱猷识理达腊
  朱棣 朱允炆 朱高炽 朱瞻基 黎利 朱祁镇 脱脱不花 也先 朱见深 朱祁钰 朱祐樘 朱厚照 朱厚熜 俺答 朱载坖 朱翊钧 努尔哈赤 朱常洛 皇太极 朱由检 李自成 张献忠 福临
  朱由榔 玄烨 郑经 噶尔丹 策妄阿拉布坦 吴世璠 胤禛 弘历 颙琰 旻宁 奕詝 洪秀全 载湉 阿古柏
  周幽王 郑武公 周平王 秦文公 郑厉公 鲁桓公 齐僖公 晋武公 周桓王 郑昭公 楚武王 秦武公 齐襄公 楚文王 鲁庄公 卫文公 晋怀公 齐孝公 宋襄公 曹共公 郑文公
  晋襄公 晋灵公 齐顷公 寿梦 楚共王 晋厉公 晋悼公 齐灵公 齐庄公 楚灵王 鲁昭公 王子朝 夫概 鲁定公 齐景公 鲁哀公 楚惠王
  赵敬侯 韩哀侯 赵成侯 齐宣王 燕昭王 秦武王 楚顷襄王 赵孝成王 子楚 燕王喜 赵王迁 昌平君 武臣 田荣 田广 田横 楚怀王心 子婴 魏豹
  汉惠帝 老上单于 军臣单于 猎骄靡 伊稚斜单于 余善 毋寡 且鞮侯单于 汉哀帝 汉平帝 孺子婴 乌珠留若鞮单于 王郎 刘永 彭宠 张步 卢芳
  征侧 醢落尸逐鞮单于 檀石槐 汉少帝 於夫罗 蹋顿 轲比能 曹叡 曹芳 孙休 曹髦 曹奂 齐万年
  刘粲 拓跋猗卢 司马邺 司马保 靳准 陈安 司马绍 司马衍 李寿 石弘 李期 李势 司马岳 司马聃 石遵 苻健 段龛 司马丕 司马奕 司马昱 司马曜
  吕光 慕容冲 慕容泓 慕容永 司马德宗 段业 慕容德 秃发傉檀 谯纵 冯跋 拓跋嗣 乞伏炽磐 姚泓 司马德文
  刘义符 赫连昌 赫连定 乞伏暮末 冯弘 沮渠牧犍 沮渠无讳 盖吴 拓跋濬 拓跋余 刘劭 刘子业 刘子勋 刘昱 刘准 萧赜 萧昭业 萧昭文 元恪 萧宝融
  破六韩拔陵 万俟丑奴 杜洛周 葛荣 阿那瓌 萧宝夤 元颢 元恭 元修 元善见 元宝炬 萧渊明 萧正德 高洋 萧纲 元钦 萧詧 萧纪 拓跋廓 萧方智
  宇文觉 宇文毓 陈蒨 高殷 高演 高湛 陈伯宗 宇文赟 宇文阐 陈叔宝
  高元 启民可汗 伏允 始毕可汗 杨侗 窦建德 李轨 梁师都 林士弘 刘武周 萧铣 薛举 杨侑 沈法兴 宇文化及 李密
  薛仁杲 辅公祏 李子通 刘黑闼 颉利可汗 突利可汗 麴文泰 松赞干布 阿史那贺鲁 大祚荣 娑葛 赤德祖赞 大武艺 阁罗凤 史朝义 赤松德赞 异牟寻
  李纳 田悦 朱滔 王武俊 李诵 李湛 乌介可汗 酋龙 秦宗权 杨行密 李柷 杨渥 高季昌 刘隐 马殷 王审知
  刘守光 杨隆演 王镕 朱友珪 朱友贞 刘岩 徐知诰 杨溥 孟知祥 李从厚 王延钧 王继鹏 王延羲 朱文进 石重贵 王延政 耶律阮 李守贞 钱弘俶
  刘晟 马希萼 耶律璟 刘鋹 柴宗训
  刘继元 耶律贤 李顺 王均 李德明 耶律宗真 唃厮啰 王则 侬智高 董毡 李秉常 李乾德 方腊 萧干
  杨么 耶律夷列 移剌窝斡 直鲁古 李纯祐 吴曦 李安全 巴而术阿而忒的斤 李遵顼 摩诃末 耶律留哥 察合台 蒲鲜万奴 李德旺 李睍 贵由 王倎 王愖 赵㬎
  孛由补剌者吾 都哇 察八儿 也孙铁木儿 阿剌吉八 彭大 赵均用 明昇 陈理
  脱古思帖木儿 李成桂 黎季犛 黎苍 鬼力赤 本雅失里 阿黑麻 满速儿 莫登庸 卜失兔 奢崇明 朱由校 李倧 林丹汗 朱由崧 吴三桂
  朱以海 朱聿键 郑成功 郑克塽 察珲多尔济 拉藏汗 朱一贵 噶尔丹策零 达瓦齐 黎维祁 阮光平 阮福映 载淳 妥明 李熙`.split(/\s+/));
const CONSORTS = new Set(`吕后 窦太后 王政君 窦皇后 邓绥 窦妙 贾南风 冯太后 胡太后 韦皇后 杨贵妃 述律平 萧绰 刘娥 曹皇后 高太后 孟皇后 乃马真后 谢太后 答己 郑贵妃 慈禧太后
  褒姒 息妫 骊姬 怀嬴 宣太后 赵姬 戚夫人 王太后 卫子夫 霍成君 赵飞燕 郭圣通 马皇后 阎姬 梁妠 何皇后 冯小怜 独孤伽罗 萧皇后 义成公主 文成公主 上官婉儿 金城公主 张皇后
  梁太后 小梁太后 向太后 萧德妃 韦贤妃 塔不烟 普速完 吴太后 杨皇后 海迷失后 全太后 杨淑妃 卜鲁罕 卜答失里 答纳失里 奇皇后 张太后 孙太后 万贵妃`.split(/\s+/));
const roleOf = (name, era) => RULERS.has(name) || RULERS.has(`${name}@${era}`) ? 1 : CONSORTS.has(name) ? 2 : 0;

const pool = [], pilot = [];
const needBooks = new Set();
for (const p of people) {
  const vols = p.volumes.map(v => v.book).filter(b => !SKIP_BOOKS.includes(b));
  if (!vols.length) continue;
  const life = lifeOf(p);
  if (life.length < PILOT_MIN) continue;
  const first = life[0].year, last = life[life.length - 1].year;
  if (last > LAST_YEAR) continue;
  const era = books.find(b => b[0] === p.volumes[0].book)[2];
  const blurb = p.bio.replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, '“$2”').slice(0, 70);
  (life.length < MIN_EVENTS ? pilot : pool).push([p.name, p.zi, p.life, eras.indexOf(era), p.volumes.map(v => v.book), life.length, first, last, blurb, roleOf(p.name, era)]);
  p.volumes.forEach(v => needBooks.add(v.book));
}
pool.sort((a, b) => a[6] - b[6] || a[0].localeCompare(b[0], 'zh'));
pilot.sort((a, b) => a[6] - b[6] || a[0].localeCompare(b[0], 'zh'));

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.js')) unlinkSync(join(OUT, f));

const head = '// 由 tools/import-huaxia.mjs 从华夏舆图（khe004/huaxia_map，CC BY-SA 4.0）生成，不要手改。\n';
writeFileSync(join(OUT, 'index.js'), head +
  '(function (AT) {\n  AT.lives = ' + JSON.stringify({
    source: '华夏舆图', license: 'CC BY-SA 4.0', url: 'https://khe004.github.io/huaxia_map/',
    rule: { minEvents: MIN_EVENTS, pilotMin: PILOT_MIN, lastYear: LAST_YEAR, skip: SKIP_BOOKS },
    eras,
    // 卷：[id, 卷名, 时代, 年份, 概要, 卷次]
    books: books.filter(b => needBooks.has(b[0])),
    // 人：[名, 字, 生卒, 时代序号, 所在各卷, 亲历事件数, 首事年, 末事年, 简介开头, 身份（0 臣将文士 1 君主 2 后妃）]
    people: pool
  }) + ';\n  AT.lifeBooks = AT.lifeBooks || {};\n})(globalThis.AT = globalThis.AT || {});\n');
// 试点池（史料稀少）：同样的行格式，选「史料稀少」时才载入
writeFileSync(join(OUT, 'pilot.js'), head + '(function (AT) { (AT.lives = AT.lives || {}).pilot = ' + JSON.stringify(pilot) + '; })(globalThis.AT = globalThis.AT || {});\n');
console.log(`试点池 ${pilot.length} 人（亲历 ${PILOT_MIN}～${MIN_EVENTS - 1} 件）· pilot.js ${(Buffer.byteLength(readFileSync(join(OUT, 'pilot.js'))) / 1024).toFixed(0)} KB`);

// 分卷包。事件：[年, 月, 原书纪年, 标题, 类别, 地名, 今地, 经度, 纬度, 人物, 身后, 出处, 正文]；人物：{名: [字, 生卒, 简介, 势力, 行迹补点?]}
// 行迹补点（华夏舆图 books/_stops.js）：此人没有单独成事件的任职、贬谪、居住地点，[年, 月, 地名, 今地, 经度, 纬度, 说明]，只在有时才带
const bio = new Map(people.map(p => [p.name + '\u0001' + p.volumes.map(v => v.book).join(','), p]));
// 编年生平（tools/bios/huaxia.json，据维基百科与舆图整理，见 tools/bios/README.md）：只放进此人所在的第一卷，校验不过的不放
const BIOS = existsSync(join(ROOT, 'tools', 'bios', 'huaxia.json')) ? JSON.parse(readFileSync(join(ROOT, 'tools', 'bios', 'huaxia.json'), 'utf8')) : {};
let bytes = 0;
for (const id of needBooks) {
  const evs = events.filter(e => e.book === id).map(e => [e.year, e.month, e.cal, e.title, e.kind, e.place, e.modern, e.lon, e.lat, e.people, e.posthumous, e.refs, e.text]);
  const ps = {};
  for (const p of bio.values()) {
    const v = p.volumes.find(v => v.book === id);
    if (!v) continue;
    ps[p.name] = [p.zi, p.life, p.bio, v.faction];
    const st = (p.stops || []).filter(s => s.book === id).map(s => [s.year, s.month, s.place, s.modern, s.lon, s.lat, s.note]);
    if (st.length) ps[p.name].push(st);
  }
  const bs = biosOf(id, BIOS, bio.values());
  const s = head + `(function (AT) { (AT.lifeBooks = AT.lifeBooks || {})[${JSON.stringify(id)}] = ` + JSON.stringify({ events: evs, people: ps, terr: terrOf(id), ...(bs ? { bios: bs } : {}) }) + '; })(globalThis.AT = globalThis.AT || {});\n';
  bytes += Buffer.byteLength(s);
  writeFileSync(join(OUT, id + '.js'), s);
}
// 底图：arcs 为简化后的弧（经纬度 ×100 取整，[x0,y0,x1,y1…]）；cells 为 [名, 省, 周边陆地?, 质心经, 质心纬, [[弧序号…]…]]（负数 ~i 为反向）
const geoS = head + '(function (AT) {\n  AT.lifeGeo = ' + JSON.stringify({
  source: '华夏舆图 basemaps/china（DataV、geoBoundaries、Natural Earth、OpenStreetMap）',
  arcs, cells: cells.map(c => [c.n, c.p, c.nb, +c.c[0].toFixed(2), +c.c[1].toFixed(2), c.rings]), rivers, lakes
}) + ';\n})(globalThis.AT = globalThis.AT || {});\n';
writeFileSync(join(OUT, 'geo.js'), geoS);
console.log(`底图 geo.js ${(Buffer.byteLength(geoS) / 1024).toFixed(0)} KB（${cells.length} 拼块、${arcs.reduce((n, a) => n + a.length / 2, 0)} 点）`);
const idx = Buffer.byteLength(readFileSync(join(OUT, 'index.js')));
console.log(`抽签池 ${pool.length} 人（亲历≥${MIN_EVENTS}，止于 ${LAST_YEAR} 年）· index.js ${(idx / 1024).toFixed(0)} KB · 分卷 ${needBooks.size} 个共 ${(bytes / 1048576).toFixed(1)} MB`);
const byEra = eras.map((e, i) => `${e} ${pool.filter(p => p[3] === i).length}`).join('、');
console.log(byEra);
const nm = new Set([...pool, ...pilot].map(p => p[0]));
const stray = [...RULERS, ...CONSORTS].map(n => n.split('@')[0]).filter(n => !nm.has(n));
console.log(`身份：君主 ${pool.filter(p => p[9] === 1).length}、后妃 ${pool.filter(p => p[9] === 2).length}、臣将文士 ${pool.filter(p => !p[9]).length}；试点池君主 ${pilot.filter(p => p[9] === 1).length}、后妃 ${pilot.filter(p => p[9] === 2).length}${stray.length ? `；名单里两池都没有的：${stray.join('、')}` : ''}`);
