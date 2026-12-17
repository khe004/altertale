#!/usr/bin/env node
// 离线检查（不调模型，零成本）：改完代码先跑这个，再决定要不要花钱跑 playtest。
//
//   node tools/check.js            检查时代配置 + 重放 tools/fixtures 与 playtest-out 里的全部对局
//   node tools/check.js 存档.json  另外重放指定的存档（网页导出的也可以）
//
// 1. 时代配置：地名与驿程一致、人物卡齐全、原著节拍与事件池对得上、节拍数不超过回数上限。
// 2. 重放对局：每一回都重新生成推演、说书、驿程提示词（不应报错），重新解析当回的推演结果，
//    并用当前的复核规则检查（人物瞬移、坐镇离任、俘虏脱身），列出命中处，供人工判断是真问题还是误报。
// 3. 时代衔接：照原著打完的样本应当照原著快进，自由推演打完的样本应当走推演过渡。
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
globalThis.AT = {};
for (const f of ["data/characters.js", "data/background.js", "data/eras/ruchuan.js", "data/eras/hanzhong.js", "data/eras/jingzhou.js", "data/eras/fujingzhou.js", "data/eras/beifa.js", "data/eras/yiling.js", "data/eras/dongxi.js", "data/eras/kongming.js", "data/eras/nanzheng.js", "data/eras/qishan.js", "data/eras/zaichu.js", "data/eras/wuzhang.js", "data/eras/guanzhong.js", "data/eras/qianli.js", "engine.js"]) require(path.join(ROOT, "web", f));
const E = AT.engine;

let errors = 0;
const fail = msg => { errors++; console.log("  ✗ " + msg); };

console.log("== 时代配置 ==");
for (const [id, ev] of Object.entries(AT.eras)) {
  const nodes = E.routeNodes(ev), ids = new Set(ev.canonEvents.map(c => c.id));
  for (const p of Object.keys(ev.places)) if (!nodes.includes(p)) fail(`${id}：地名 ${p} 不在驿程表里`);
  for (const n of nodes) if (!(n in ev.places)) fail(`${id}：驿程表的 ${n} 不在地图上`);
  for (const n of ev.cast) if (!AT.characters[n]) fail(`${id}：${n} 没有人物卡`);
  for (const [k, st] of Object.entries(ev.starts)) for (const p of Object.keys(ev.places)) if (!(p in (st.state.places || {}))) fail(`${id}：开局 ${k} 没写 ${p} 归谁（地图上会显示成交战）`);
  const paths = [ev.canonPath, ...Object.values(ev.starts).map(s => s.canonPath)].filter(Boolean);
  for (const path of paths) for (const b of path) for (const x of b.fulfills) if (!ids.has(x)) fail(`${id}：节拍里的事件 ${x} 不在事件池`);
  for (const c of ev.canonEvents) for (const x of c.after || []) if (!ids.has(x)) fail(`${id}：${c.id} 的前置 ${x} 不在事件池`);
  for (const path of paths) if (path.length > ev.maxTurns) fail(`${id}：节拍 ${path.length} 个，多于回数上限 ${ev.maxTurns}`);
  for (const b of !ev.next ? [] : Array.isArray(ev.next) ? ev.next : [ev.next]) if (!b.pending && !b.final && !AT.eras[b.era]) fail(`${id}：分支 ${b.label} 指向的时代 ${b.era} 不存在`);
  for (const [k, s] of Object.entries(ev.starts)) {
    for (const f of s.state.figures) if (f.where && !nodes.some(n => String(f.where).startsWith(n)) && /^[^\s]+$/.test(f.where) && !/已故/.test(f.where)) { /* 地图外的地点（如江陵、邺城）允许 */ }
    const sp = s.canonPath || ev.canonPath;
    if (s.rails && sp && !s.state.choices.some(c => c.canon && c.label === sp[0].label) && !sp[0].wait)
      fail(`${id}/${k}：开局的 ★ 选项与第一拍的原著做法不一致`);
  }
  // 人物剧本：开局的选项依据的事要在知情账里、主角知道；推演提示词能生成
  if (ev.kind === "persona") for (const [k, s] of Object.entries(ev.starts)) {
    for (const c of s.state.choices) for (const u of c.uses || []) { const f = (s.state.facts || {})[u]; if (!f || !(f.knownBy || {})[ev.player]) fail(`${id}/${k}：选项「${c.label}」依据的 ${u} 不是${ev.player}已知的事`); }
    const g = E.newGame(id, k);
    try { E.buildSimPrompt(g, s.state.choices[0].label, []); E.buildRoutePrompt(g, s.state.choices[0].label); E.buildOrderCheckPrompt(g, "试"); E.atlas(g); }
    catch (e) { fail(`${id}/${k}：提示词生成出错 ${e.message || e}`); }
    for (const p of E.checkSim(g, JSON.parse(JSON.stringify(s.state)), s.state.choices[0].label)) fail(`${id}/${k}：开局局势复核不过：${p}`);
  }
  console.log(`  ${id}：${Object.keys(ev.places).length} 地，${ev.canonEvents.length} 条原著事件，${paths.map(p => p.length).join("/") || 0} 拍`);
}

// 收集要重放的对局：样本、测试输出（含连打的前几个时代）、命令行指定的存档
const files = [
  ...fs.readdirSync(path.join(__dirname, "fixtures")).filter(f => f.endsWith(".json")).map(f => path.join(__dirname, "fixtures", f)),
  ...(fs.existsSync(path.join(ROOT, "playtest-out")) ? fs.readdirSync(path.join(ROOT, "playtest-out")).filter(f => /^(ruchuan|hanzhong|jingzhou).*\.json$/.test(f)).map(f => path.join(ROOT, "playtest-out", f)) : []),
  ...process.argv.slice(2)
].filter(f => f.endsWith(".json"));

console.log(`\n== 重放 ${files.length} 个对局 ==`);
let turns = 0, hits = 0;
for (const file of files) {
  let game;
  try { game = JSON.parse(fs.readFileSync(file, "utf8")).game; } catch (e) { fail(`${path.basename(file)}：读不出来`); continue; }
  if (!game || !game.chapters) continue;
  for (const seg of [...(game.past || []), game]) {
    if (!AT.eras[seg.era]) continue;
    for (let i = 1; i < seg.chapters.length; i++) {
      turns++;
      const h = { ...seg, rail: seg.rail !== false || (seg.railOff != null && i < seg.railOff), chapters: seg.chapters.slice(0, i) }, st = seg.chapters[i].state, dec = seg.chapters[i - 1].decision || E.WAIT_ORDER;
      try {
        E.buildSimPrompt(h, dec, []);
        E.buildRoutePrompt(h, dec);
        E.buildNarratePrompt({ ...seg, chapters: seg.chapters.slice(0, i + 1) }, i);
        if (st.choices && st.choices.length) E.parseSim(h, JSON.stringify(st), []);
      } catch (e) { fail(`${path.basename(file)} ${E.era(seg).name}第${E.cn(i + 1)}回：${e.message || JSON.stringify(e)}`); continue; }
      const p = E.checkSim(h, st, dec);
      if (p.length) { hits++; console.log(`  · ${path.basename(file)} ${E.era(seg).name}第${E.cn(i + 1)}回：${p.join("；")}`); }
    }
  }
}
console.log(`  共 ${turns} 回，复核命中 ${hits} 回（逐条看是真问题还是误报）`);

// 世界图谱与我的世界线：每个对局的每一回都要能生成
for (const file of files) {
  let game; try { game = JSON.parse(fs.readFileSync(file, "utf8")).game; } catch (e) { continue; }
  if (!game || !game.chapters) continue;
  try {
    const n = E.atlasTurns(game).length;
    for (let k = 0; k < n; k++) E.atlas(game, k);
    E.worldline(game);
  } catch (e) { fail(`${path.basename(file)}：世界图谱生成出错：${e.message || e}`); }
}

// 回目与结尾诗句字数（只看写成了文字的回）
for (const file of files) {
  let game; try { game = JSON.parse(fs.readFileSync(file, "utf8")).game; } catch (e) { continue; }
  if (!game || !game.chapters) continue;
  for (const seg of [...(game.past || []), game]) for (const c of seg.chapters || []) {
    if (!c.text) continue;
    const p = E.storyFormatProblems(c.title, c.text);
    if (p.length) console.log(`  · ${path.basename(file)} ${c.title}：${p.join("；")}`);
  }
}

// 承接开局：上一时代末的人物位置要延续，换了地方的要在其间大事里交代
for (const file of files) {
  let game; try { game = JSON.parse(fs.readFileSync(file, "utf8")).game; } catch (e) { continue; }
  if (!game || !game.past || !game.past.length) continue;
  const segs = [...game.past, game];
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].start !== "inherited" || !AT.eras[segs[i - 1].era]) continue;
    const s0 = segs[i].chapters[0].state;
    const p = E.checkTransition(segs[i - 1], JSON.stringify({ setup: segs[i].inherited && segs[i].inherited.setup, years: s0.years, state: s0 }));
    if (p.length) console.log(`  · ${path.basename(file)} ${AT.eras[segs[i].era].name}承接开局：${p.join("；")}`);
  }
}

console.log("\n== 时代衔接 ==");
for (const f of fs.readdirSync(path.join(__dirname, "fixtures")).filter(f => f.endsWith(".json"))) {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", f), "utf8")).game;
  const want = /canon-end/.test(f), got = !!E.canonTransition(g);
  if (!E.nextEra(g)) { const b = E.nextBranch(g); console.log(`  ${f}：${b ? (b.final ? `终局「${b.label}」` : `下一段「${b.label}」尚未写成`) : "没有下一时代"}`); continue; }
  if (want !== got) fail(`${f}：应当${want ? "照原著快进" : "走推演过渡"}，实际${got ? "照原著快进" : "走推演过渡"}`);
  else {
    const gp = E.gapPoint(g);
    if (gp) E.buildGapPrompt(g);  // 决断点提示词能生成
    console.log(`  ${f}：${got ? "照原著快进" : "推演过渡"} → ${E.nextEra(g).label}${gp ? `（其间决断：${gp.name}）` : ""}`);
  }
  if (got) {
    const c = JSON.parse(JSON.stringify(g));
    E.applyCanonTransition(c);
    if (!c.chapters[0].text || !E.railBeat(c)) fail(`${f}：快进后没有接上下一时代的原著开局`);
  } else {
    const p = E.buildTransitionPrompt(JSON.parse(JSON.stringify(g)));
    if (!p.includes(E.nextEra(g).era.name)) fail(`${f}：过渡提示词里没有下一时代`);
  }
}

// 4. 随机一生：抽签池里每人都能从所在各卷取出足够的亲历事件，事件人物都在卷的人物表里
console.log("\n== 随机一生（华夏舆图） ==");
{
  require(path.join(ROOT, "web", "data", "lives", "index.js"));
  require(path.join(ROOT, "web", "data", "lives", "pilot.js"));
  require(path.join(ROOT, "web", "data", "lives", "west", "index.js"));
  require(path.join(ROOT, "web", "life.js"));
  const L = AT.life, R = AT.lives.rule;
  for (const b of AT.lives.books) {
    const f = path.join(ROOT, "web", "data", "lives", b[0] + ".js");
    if (!fs.existsSync(f)) { fail(`缺分卷包 ${b[0]}.js`); continue; }
    require(f);
  }
  let n = 0;
  for (const r of AT.lives.people) {
    const p = L.person(r), evs = L.events(p);
    if (evs.length !== p.n) fail(`${p.name}：亲历事件 ${evs.length} 件，与抽签池记的 ${p.n} 不符`);
    if (evs.length < R.minEvents) fail(`${p.name}：亲历事件不足 ${R.minEvents} 件`);
    if (evs.some(e => e.y > R.lastYear)) fail(`${p.name}：有 ${R.lastYear} 年以后的事件`);
    if (!L.bio(p)) fail(`${p.name}：没有简介`);
    n++;
  }
  let m = 0;
  for (const r of AT.lives.pilot) {
    const p = L.person(r), evs = L.events(p);
    if (evs.length !== p.n || evs.length < R.pilotMin || evs.length >= R.minEvents) fail(`试点池 ${p.name}：亲历事件 ${evs.length} 件，应在 ${R.pilotMin}～${R.minEvents - 1} 件且与名单所记 ${p.n} 相符`);
    if (evs.some(e => e.y > R.lastYear)) fail(`试点池 ${p.name}：有 ${R.lastYear} 年以后的事件`);
    m++;
  }
  console.log(`  试点池 ${m} 人`);
  // 西方人物（西方舆图）：亲历 2 件以上、1911 年以前，身份只能是 0/1/2，十二位代表人物都在
  let w = 0;
  for (const r of AT.lives.west) {
    const p = L.person(r), evs = L.events(p);
    if (r[10] !== "west") fail(`西方 ${p.name}：没有文明标记`);
    if (evs.length !== p.n || evs.length < R.pilotMin) fail(`西方 ${p.name}：亲历事件 ${evs.length} 件，与名单所记 ${p.n} 不符或不足 ${R.pilotMin} 件`);
    if (evs.some(e => e.y > R.lastYear)) fail(`西方 ${p.name}：有 ${R.lastYear} 年以后的事件`);
    if (![0, 1, 2].includes(r[9])) fail(`西方 ${p.name}：身份 ${r[9]}`);
    w++;
  }
  for (const n of Object.keys(L.WEST)) if (!L.find(n) || L.find(n).civ !== "west") fail(`西方代表人物 ${n} 不在名单里`);
  console.log(`  西方 ${w} 人（史料稀少 ${AT.lives.west.filter(r => r[5] < L.THIN).length}，君主 ${AT.lives.west.filter(r => r[9] === 1).length}），不限时抽中西方约 ${Math.round(100 * Array.from({ length: 4000 }, (_, i) => L.pick({}, () => ((i * 9301 + 49297) % 233280) / 233280)).filter(p => p.civ === "west").length / 4000)}%`);
  for (const [id, B] of Object.entries(AT.lifeBooks)) for (const e of B.events) for (const w of e[9]) if (!e[10].includes(w) && !B.people[w]) fail(`${id}：事件「${e[3]}」的人物 ${w} 不在本卷人物表`);
  console.log(`  抽签池 ${n} 人，分卷 ${Object.keys(AT.lifeBooks).length} 个`);
  // 编纂样本：用存下的真实编纂结果重新拼时代，跑一遍提示词生成与配置检查
  for (const f of fs.readdirSync(path.join(ROOT, "tools", "fixtures", "lives")).filter(f => /^life-.*-compile\.json$/.test(f))) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "fixtures", "lives", f), "utf8"));
    const p = L.find(d.name), M = L.material(p), { era, notes } = L.buildEra(M, d.compiled);
    L.register(era);
    const nodes = E.routeNodes(era), ids = new Set(era.canonEvents.map(c => c.id)), st = era.starts.life;
    for (const q of Object.keys(era.places)) if (!nodes.includes(q)) fail(`${f}：地名 ${q} 不在驿程表里`);
    for (const b of st.canonPath) for (const x of b.fulfills) if (!ids.has(x)) fail(`${f}：节拍里的事件 ${x} 不在事件池`);
    if (!st.state.choices[0].canon || st.state.choices[0].label !== st.canonPath[0].label) fail(`${f}：开局 ★ 选项与第一拍不一致`);
    if (E.parseDate(st.state.date, E.yearOf(st.state.date)) == null) fail(`${f}：开局日期读不出 ${st.state.date}`);
    const g = E.newGame(era.id, "life");
    E.buildSimPrompt(g, st.state.choices[0].label, []); E.buildOrderCheckPrompt(g, "试");
    if (era.life.thin && !st.canonPath.some(b => b.invented)) fail(`${f}：史料稀少却没有演绎节点`);
    console.log(`  ${f}：${era.canonEvents.length} 件史实、${st.canonPath.length} 个节点${era.life.thin ? `（演绎 ${st.canonPath.filter(b => b.invented).length} 个）` : ""}、${nodes.length} 处地点${notes.length ? "；修补：" + notes.join("、") : ""}`);
  }
}

// 5. 书架：每个样本都能整理成文章，写成的每一回都在，分段存储不超过 db 单个文档的上限
console.log("\n== 书架 ==");
{
  require(path.join(ROOT, "web", "shelf.js"));
  let n = 0;
  for (const f of fs.readdirSync(path.join(__dirname, "fixtures")).filter(f => f.endsWith(".json"))) {
    const g = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", f), "utf8")).game;
    const a = AT.shelf.build(g), all = [...(g.past || []), g].flatMap(s => s.chapters || []);
    if (!a.chapters) fail(`${f}：整理不出文章`);
    const texts = new Set(a.blocks.filter(b => b.k === "ch").map(b => b.text).filter(Boolean));
    for (const c of all) if (c.text && !texts.has(c.text)) fail(`${f}：「${c.title}」没进文章`);
    for (const part of AT.shelf.split(a.blocks)) if (Buffer.byteLength(JSON.stringify({ blocks: part })) > 250 * 1024) fail(`${f}：一段超过 250 KiB`);
    if (AT.shelf.ended(g) && !/-/.test(a.title)) fail(`${f}：完本书名没带判词（${a.title}）`);
    AT.shelf.toText(a);
    n++;
  }
  console.log(`  ${n} 个样本都能整理成文章`);
}

console.log(errors ? `\n${errors} 处错误` : "\n全部通过");
process.exit(errors ? 1 : 0);
