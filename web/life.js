// 随机一生：从华夏舆图导入的人物与事件（web/data/lives/）里抽人、取其一生经历。纯逻辑，不碰页面；网页和 tools 共用。
// 依赖 AT.lives（抽签池，index.js）与 AT.lifeBooks（分卷包，按需载入）。
(function (AT) {
  const L = AT.life = {};
  // 西方人物第二栏是外文原名，不当表字用（正文不夹外文）
  const P = row => ({ name: row[0], zi: row[10] === "west" ? "" : row[1], life: row[2], era: AT.lives.eras[row[3]], books: row[4], n: row[5], first: row[6], last: row[7], blurb: row[8], role: row[10] === "west" && L.WEST[row[0]] || ["臣将文士", "君主", "后妃"][row[9] || 0], ...(row[10] ? { civ: row[10] } : {}) });
  L.person = P;

  // 西方人物：data/lives/west/index.js（AT.lives.west，随页载入），与华夏人物一起抽签（Version 129 起全面上线）。
  // L.WEST 是开局页单列的十二位代表人物（身份各异），值为命签上的身份；其余西方人物按名单里的身份栏。
  L.WEST = {
    "伯利克利": "政治家", "汉尼拔": "统帅", "恺撒": "统帅、独裁官", "西塞罗": "演说家、文人", "但丁": "诗人", "贞德": "农家女、军人",
    "哥伦布": "航海家", "米开朗琪罗": "艺术家", "马丁·路德": "宗教改革者", "伽利略": "科学家", "本杰明·富兰克林": "印刷商、科学家、外交家", "拿破仑·波拿巴": "将军、皇帝",
  };
  L.westRows = () => AT.lives.west || [];
  // 文明：华夏（主池 + 史料稀少）与西方，各行末位标 "west" 的是西方
  L.CIVS = { "": "华夏与西方", hx: "只抽华夏", west: "只抽西方" };
  L.all = (civ = "") => [...(civ === "west" ? [] : [...AT.lives.people, ...(AT.lives.pilot || [])]), ...(civ === "hx" ? [] : L.westRows())];
  const sameCiv = (r, civ) => (r[10] === "west") === (civ === "west");

  // 体量：小人物 5～9 件，大人物 10 件以上
  L.SIZES = { "": "不限", small: "小人物（5～9 件）", big: "大人物（10 件以上）", pilot: "史料稀少（2～4 件）" };
  // 史料稀少的人（data/lives/pilot.js，与 index.js 一同载入）：亲历 2～4 件，编纂时允许演绎细节。
  // 不限大小时也抽，按 THIN_WEIGHT 折算（1520 人是主池两倍多，折算后约三成抽到他们）
  L.THIN = 5;
  // 亲历超过 L.BIG 件的大人物：编纂时事件只摘要点，至多挑 L.KEY 件要事写前提、定节点
  L.BIG = 20; L.KEY = 18;
  // 身份：池里君主约占四成（帝王亲历的大事最多），不限身份时君主按 RULER_WEIGHT 折算，抽中的机会约降到两成
  L.ROLES = { "": "不限身份", minister: "臣将文士", ruler: "君主", consort: "后妃" };
  const ROLE_NO = { minister: 0, ruler: 1, consort: 2 };
  const RULER_WEIGHT = 0.35, THIN_WEIGHT = 0.15;
  L.pool = (f = {}) => L.all(f.civ).filter(r =>
    (f.era == null || f.era === "" || AT.lives.eras[r[3]] === f.era) &&
    (!f.size || (f.size === "pilot" ? r[5] < L.THIN : r[5] >= L.THIN && (f.size === "small" ? r[5] < 10 : r[5] >= 10))) &&
    (!f.role || (r[9] || 0) === ROLE_NO[f.role]));
  L.pick = (f, rand = Math.random, not) => {
    let pool = L.pool(f);
    if (not && pool.length > 1) pool = pool.filter(r => r[0] !== not);
    if (!pool.length) return null;
    const w = r => (!f.role && r[9] === 1 ? RULER_WEIGHT : 1) * (!f.size && r[5] < L.THIN ? THIN_WEIGHT : 1);
    let x = rand() * pool.reduce((n, r) => n + w(r), 0);
    for (const r of pool) { x -= w(r); if (x < 0) return P(r); }
    return P(pool[pool.length - 1]);
  };
  L.find = name => { const r = L.all().find(r => r[0] === name); return r ? P(r) : null; };
  L.book = id => AT.lives.books.find(b => b[0] === id);
  L.missing = p => p.books.filter(id => !AT.lifeBooks[id]);

  // 年份写法：前 206 年、公元 25 年
  L.year = y => y < 0 ? `前 ${-y} 年` : `${y} 年`;
  // 生卒：「678–740」「?–1322」「前 300–前 250」→ [生, 卒]，不详为 null
  L.lifeYears = p => String(p.life || "").split(/[–-]/).slice(0, 2).map(x => { const m = x.replace(/\s/g, "").match(/^(前)?(\d+)/); return m ? (m[1] ? -m[2] : +m[2]) : null; });

  // 此人在世亲历的事件（所在各卷，去掉身后提及；相邻两卷交界处重复的同一件事只留一条），按年月排序
  L.events = p => {
    const seen = new Set(), out = [];
    for (const id of p.books) {
      const B = AT.lifeBooks[id]; if (!B) continue;
      for (const e of B.events) {
        const [y, mo, cal, t, k, pl, m, lon, lat, who, post, refs, d] = e;
        if (!who.includes(p.name) || post.includes(p.name)) continue;
        const key = `${y}|${mo}|${t}`; if (seen.has(key)) continue; seen.add(key);
        out.push({ y, mo, cal, t, k, p: pl, m, ll: [lon, lat], who, refs, d, book: id });
      }
    }
    return out.sort((a, b) => a.y - b.y || a.mo - b.mo);
  };

  // 行迹补点（华夏舆图）：此人没有单独成事件的任职、贬谪、居住地点，按年月排序；相邻两卷重叠的年份两卷各有一条，只留一条
  L.stops = p => {
    const seen = new Set(), out = [];
    for (const id of p.books) {
      const B = AT.lifeBooks[id], c = B && B.people[p.name];
      for (const [y, mo, pl, m, lon, lat, note] of (c && c[4]) || []) {
        const key = `${y}|${pl}`; if (seen.has(key)) continue; seen.add(key);
        out.push({ y, mo, p: pl, m, ll: [lon, lat], note, book: id });
      }
    }
    return out.sort((a, b) => a.y - b.y || a.mo - b.mo);
  };

  // 简介与各卷的势力
  L.bio = p => {
    for (const id of p.books) { const B = AT.lifeBooks[id], c = B && B.people[p.name]; if (c) return c[2]; }
    return p.blurb;
  };
  // 编年生平（导入时放在此人所在的第一卷）：[一句定位, [[年, 月, 地点, 事]…], 家族, 存疑, 史料多寡, [出处…]]，没有为 null
  L.chron = p => { const B = AT.lifeBooks[p.books[0]], c = B && B.bios && B.bios[p.name]; return c ? { line: c[0], years: c[1], kin: c[2], doubt: c[3], depth: c[4], src: c[5] } : null; };
  L.factions = p => p.books.map(id => { const B = AT.lifeBooks[id], c = B && B.people[p.name]; return c ? c[3] : null; });

  // 同场人物：与此人共同经历事件最多的人，[名, 共同件数]
  L.costars = (p, evs = L.events(p), n = 40) => {
    const c = new Map();
    for (const e of evs) for (const w of e.who) if (w !== p.name) c.set(w, (c.get(w) || 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1]).slice(0, n);
  };

  // 换个视角：与此人同历大事、自己也在池里（主池或史料稀少）的人，[{p, shared, events}]，同历多的在前
  L.byLife = life => { const all = L.all().filter(r => sameCiv(r, life.civ)); const r = all.find(r => r[0] === life.name && r[4].join() === life.books.join()) || all.find(r => r[0] === life.name); return r ? P(r) : null; };
  L.related = (p, n = 6) => {
    const evs = L.events(p), all = L.all().filter(r => sameCiv(r, p.civ));
    return L.costars(p, evs, 40).map(([w, k]) => {
      const r = all.find(r => r[0] === w && r[4].some(b => p.books.includes(b)));
      return r && { p: P(r), shared: k, events: evs.filter(e => e.who.includes(w)).map(e => e.t) };
    }).filter(Boolean).slice(0, n);
  };

  // 原文引文 **…** / **书|…** 改成引号
  L.plain = s => String(s || "").replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, "“$2”");
})(globalThis.AT = globalThis.AT || {});

// ───────── 编纂：把此人的史料交给模型，整理成一个人物剧本时代（kind: "persona", basis: "history"） ─────────
(function (AT) {
  const L = AT.life;
  const KN = { war: "战事", pol: "政事", dip: "外交", eco: "民生", cul: "文化" };
  const cut = (s, n) => { s = L.plain(s).replace(/\s+/g, ""); return s.length > n ? s.slice(0, n) + "……" : s; };
  const yr = y => y < 0 ? `前${-y}年` : `公元${y}年`;
  const CN_MO = ["", "正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

  // 一生用到的材料：亲历事件（编号 E1…）、地点、同场人物、同期他人的大事
  L.material = function (p) {
    const evs = L.events(p);
    evs.forEach((e, i) => { e.id = "E" + (i + 1); });
    const co = L.costars(p, evs, 40);
    const who = name => { for (const id of p.books) { const c = AT.lifeBooks[id] && AT.lifeBooks[id].people[name]; if (c) return c; } return null; };
    // 行迹补点：没有单独成事件的任职、贬谪、居住地点，补进地点与编纂材料
    const stops = L.stops(p);
    // 地点：亲历事件与行迹补点的地名，按出现次数取前 14 个，同名取第一处坐标
    const pl = new Map();
    for (const e of [...evs, ...stops].sort((a, b) => a.y - b.y || a.mo - b.mo)) { const k = e.p.split(/[、·]/)[0]; if (!pl.has(k)) pl.set(k, { n: 0, ll: e.ll, m: e.m }); pl.get(k).n++; }
    let places = [...pl].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => ({ name: k, ll: v.ll, m: v.m }));
    // 西方舆图常把一城里的几处（雅典卫城、狄奥尼索斯剧场、凯拉米克斯）各记一点：十五公里内的并进出现最多的那处
    if (p.civ === "west") places = places.filter((x, i) => !places.slice(0, i).some(y => km(x.ll, y.ll) < 15));
    places = places.slice(0, 14);
    // 史料稀少：亲历不足 L.THIN 件，要靠同僚的经历与当时大事撑起一生，编纂时允许演绎细节
    const thin = evs.length < L.THIN;
    // 同期他人的大事：此人在世、所在各卷、不涉及此人的战事与政事，至多 24 条，人多的优先；
    // 史料稀少时窗口放宽到生卒（不详则前后各十年），至多 32 条，同场人物参与的优先
    const life = L.lifeYears(p);
    const y0 = thin ? (life[0] != null ? life[0] + 15 : evs[0].y - 10) : evs[0].y - 3;
    const y1 = thin ? (life[1] != null ? life[1] : evs[evs.length - 1].y + 10) : evs[evs.length - 1].y + 1;
    const seen = new Set(evs.map(e => `${e.y}|${e.t}`)), coSet = new Set(co.map(c => c[0]));
    const bg = [];
    for (const id of p.books) for (const e of (AT.lifeBooks[id] || { events: [] }).events) {
      const [y, mo, cal, t, k, pl2, m, lon, lat, w, , , d] = e;
      if (y < y0 || y > y1 || w.includes(p.name) || seen.has(`${y}|${t}`) || !/war|pol|dip/.test(k)) continue;
      seen.add(`${y}|${t}`); bg.push({ y, mo, cal, t, p: pl2, ll: [lon, lat], who: w, d, book: id, co: w.filter(x => coSet.has(x)).length });
    }
    bg.sort((a, b) => thin ? b.co - a.co || b.who.length - a.who.length : b.who.length - a.who.length);
    const background = bg.slice(0, thin ? 32 : 24).sort((a, b) => a.y - b.y || a.mo - b.mo).map((e, i) => ({ ...e, id: "B" + (i + 1) }));
    // 史料稀少时地点太少，地图撑不起来：补上同场人物所历大事的地点，凑到八处
    // 只取离他行迹不远（八百里内，约 400 公里）的，免得地图拉到半个天下
    const own = places.slice(), near = ll => own.some(x => km(x.ll, ll) < 400);
    if (thin) for (const b of background.filter(b => b.co).concat(background)) {
      if (places.length >= 8) break;
      const k = b.p.split(/[、·]/)[0];
      if (k && !places.some(x => x.name === k) && near(b.ll)) places.push({ name: k, ll: b.ll, m: "" });
    }
    return { p, bio: L.bio(p), evs, stops, thin, chron: L.chron(p), co: co.map(([n, c]) => ({ name: n, n: c, card: who(n) })), places, background };
  };

  L.buildCompilePrompt = function (M) {
    const { p, bio, evs, co, places, background } = M, stops = M.stops || [], ch = M.chron;
    // 亲历事件太多（汉武帝 54 件、朱元璋 92 件）：每件只摘要点，节点只落在最能改命的岔口，canon 只写这些要事，
    // 其余的事照史在节点之间一笔带过（buildEra 给它们默认前提），免得一回塞五六件事、编纂结果逼近输出上限
    const vols = p.books.map(id => L.book(id)).filter(Boolean), many = evs.length > L.BIG;
    return `你在为一个历史反事实推演游戏编纂开局。玩家将扮演历史人物「${p.name}」本人，从他一生的第一件大事之前开始，亲自在场行事；他亲历的史实是这一生的骨架：照史书走就照史书发生，改了选择，此后的一生重新推演，直到他去世。你要把下面的史料整理成推演用的设定。全部用中文，不得夹杂英文字母。（史料若表明此人是女子，下文的“他”一律作“她”。）${M.thin ? `此人史书记载很少，只有下面几件亲历事件；你要像《三国演义》把“过五关斩六将”从几句史文写成一回那样，以这几件史实为锚，借当时的大事、他同僚的经历和当时的制度，演绎出他一生其余的经历（下文要求里写明哪些地方可以演绎、怎样标明）。${ch ? "下面另有一份【生平】，所载经历同样是史实：先用生平排出照史的节点，演绎只填生平没写到的空档。" : ""}史实部分不得改动，演绎不得与史料矛盾，不得让他出现在史书写明他不在场的地方，也不得让他改变史书里大事的结局。` : "只依据下面的史料与公认的史实，不得编造史实；史料没写到的细处可以按当时制度与常理补出，但要合乎情理、不夸张。"}

【此人】${p.name}${p.zi ? `，字${p.zi}` : ""}，${p.life || "生卒不详"}。${p.era}。
${L.plain(bio)}
${ch ? `
【生平】（据${[...new Set(ch.src.map(x => x.split("·")[0]))].join("、")}整理，按年；也是史实，不编号${p.civ === "west" ? "，月份为公历" : ""}）
${ch.line}
${ch.years.map(([y, mo, pl, what]) => `- ${yr(y)}${mo ? (p.civ === "west" ? mo + "月" : CN_MO[mo] + "月") : ""} ${pl}：${what}`).join("\n")}
家族：${ch.kin}${ch.doubt && ch.doubt !== "无" ? `\n存疑：${ch.doubt}` : ""}
` : ""}
【所在各卷（${p.civ === "west" ? "西方舆图" : "华夏舆图"}）】
${vols.map(b => `- 卷${b[5]}《${b[1]}》（${b[3]}）：${b[4]}`).join("\n")}

【亲历事件】（编号固定，按时间先后；人物栏是事件里挂到的人${many ? "；他一生亲历的事多，每件只摘要点" : ""}）
${evs.map(e => `${e.id}. ${yr(e.y)}${e.mo ? CN_MO[e.mo] + "月" : ""}${e.cal ? `（${e.cal.split(" · ")[0]}）` : ""} 「${e.t}」 ${e.p}${e.m ? `（${e.m}）` : ""}；${KN[e.k] || e.k}；人物：${e.who.slice(0, many ? 5 : 99).join("、")}
   ${cut(e.d, many ? 110 : 260)}`).join("\n")}
${stops.length ? `
【行迹】（史书所载、没有单独成事的任职、贬谪、居住之处，按时间先后；也是史实，不编号，用来定他在各节点之间身在何处、任何官职）
${stops.map(s => `- ${yr(s.y)}${s.mo ? CN_MO[s.mo] + "月" : ""} ${s.p}${s.m ? `（${s.m}）` : ""}：${s.note}`).join("\n")}
` : ""}
【常相交集的人】（括号里是与此人共同经历的事件数）
${co.slice(0, 28).map(c => `- ${c.name}（${c.n}）${c.card ? `${c.card[1] ? c.card[1] + "，" : ""}${c.card[3] || ""}：${cut(c.card[2], 70)}` : ""}`).join("\n")}

【同期他人主导的大事】（编号 B…，作为背景大事，多数分支里照常发生）
${background.map(b => `${b.id}. ${yr(b.y)}${b.mo ? CN_MO[b.mo] + "月" : ""} 「${b.t}」 ${b.p}；人物：${b.who.slice(0, 6).join("、")}`).join("\n") || "（无）"}

【地图上的地点】只能用这些地名：${places.map(x => x.name).join("、")}

要求：
1. 先判断每个亲历事件里${p.name}的角色：主导（他自己的决断）、卷入（他人主导、他在场受其影响）、提及（他只是被提到，如诗文、评语、他人的经历里顺带一句）。"提及"的事件不当作他的经历，不进节拍。
${M.thin ? `2. 史料只有寥寥几件，要演绎成一生：定 4 到 7 个"关键节点"，按时间先后。其中史实节点覆盖主导与卷入的事件（fulfills 列入编号，story 照史）；其余为演绎节点：史书没写、但合乎他的身份、时势与同僚经历的时刻（如赴任途中、某场大事里他所处的位置、与上官同僚的交往、家中变故），label 以"演绎·"开头，fulfills 留空，story 写出细节，并在开头注明依据（如"据B3，他时任某职，当在军中"）。${ch ? `生平里有年份的经历也是史实，可以单独成为史实节点：label 不加"演绎·"，fulfills 写 ["生平"]，story 照生平。先用亲历事件与生平排节点，排完仍有大段空档才加演绎节点，演绎节点不多于史实节点的两倍。` : "演绎节点不少于两个、不多于史实节点的两倍。"}节点的 label 写他此刻的做法（二十字以内，像他心里拿定的主意）；to 写推演到此为止的时间（如"公元736年十一月下旬"，公元前写"前206年二月下旬"）；story 一百到二百五十字。最后一个节点的 to 是他去世（史书没写死因与年份的，按生卒或常理定，并在 story 里注明是演绎）。开局可以设在第一个演绎节点之前，让玩家早些上手。` : `2. 把主导与卷入的事件归成 4 到 10 个"关键节点"，每个节点是他一生中一个能拍板的时刻，按时间先后。节点的 label 写史实中他此刻的做法（二十字以内，像他心里拿定的主意，如"上疏力谏，请诛安禄山"）；to 写照史推演到此为止的时间（如"公元736年十一月下旬"，公元前写"前206年二月下旬"）；fulfills 列入这一段发生的事件编号；story 写照史推演时这一段的经过（一百到二百五十字，只写史料里有的事，结果照史）。最后一个节点的 to 是他去世（或史料里他最后一件事之后的结局）。${many ? `他一生大事很多（${evs.length} 件），节点只有十个上下，不必每件都成节点：先挑出至多 ${L.KEY} 件"要事"，即一生中最能改命的岔口（他亲自拍板、换一个做法此后的路就大不相同的时刻，如定策出兵、立废储君、大改国策、生死关头），节点就落在其中最要紧的几件上，一个节点只装一件大决断；其余的事列进时间所在节点的 fulfills，在 story 里用一两句交代。` : ""}`}${stops.length ? `行迹里的任职、贬谪、居住也是史实：照史走的 story 按行迹交代他何时到何处、任何职${M.thin ? "，演绎节点不得与行迹矛盾" : ""}。` : ""}${ch ? `【生平】所载也是史实：照史走的 story 按生平交代他何时在何处、任何职${M.thin ? "，演绎节点不得与生平矛盾" : ""}；生平与亲历事件冲突时以亲历事件为准，存疑之处不当作定论。` : ""}
3. 开局（start）设在第一个节点的决断之前${M.thin ? "（第一个节点可以是演绎节点；此时 label 去掉“演绎·”三字作为第一个选项）" : ""}：写出此刻的局势、他的处境与三个选项，第一个选项就是第一个节点的 label（canon: true），另两项方向不同、各有代价，都合乎他的为人。${p.civ === "west" ? `text 是开篇的一章历史小说（仿西方史传与历史小说的通行中译本，用现代汉语书面语，不用章回体套话与文言虚词，年份写阿拉伯数字（如"1592年"），一律用第三人称写${p.name}，不得用第二人称"你"，四百到六百字，分三到五段，段间空行，重场面与细节、少空泛议论，结尾落到他要拿主意的时刻，不替他做决定），title 是这一章的章名（"第一章　"开头，一个短语）。人物卡里的称呼与头衔用当时当地的（如执政官、元老、陛下、阁下、将军），不用中国的官名、表字与"主公"之类。` : `text 是开篇的一回小说（半文半白，章回体，一律用第三人称写${p.name}，不得用第二人称"你"，四百到六百字，分三到五段，段间空行，重白描、动作与对白、忌堆砌四字成语，结尾落到他要拿主意的时刻，不替他做决定），title 是这一回的回目（"第一回　"开头，对仗两句）。`}
4. 人物卡（cards）：${p.name}本人，以及开局与前两个节点里会出场的七到十四人；每人写此时的身份、旁人对他的称呼、阵营、性格、所求、底线、与${p.name}的关系，${M.thin ? "依据史料；史料没写的可按身份与时势合理补出，但不得虚构史书里没有的重要人物（家仆、随从、无名小吏除外）" : "只依据史料"}。
5. 阵营（factions）：二到五方，键用一到两个字（如"唐""安"），值是全称；places 给每个地点标出开局时归哪一方。
6. 死亡：写明史实中他的死因，kind 为"自然"（病死、老死，偏离后最多推迟数年）或"情节"（被杀、战死、自尽、刑死，前提改变就可以避开）。
7. 评分六项（scoreItems）按他的身份定，如武将可用"功业、名节、寿数、家族、故主、时势"，文臣可用"功业、名节、寿数、家族、君恩、民生"；baseline 写史书里他一生的结局，作为 60 分基准。

只输出一个 JSON 对象，不要任何其他文字，不加代码块标记：
{
  "playerTitle": "旁人此刻对他的通常称呼，如"张相公""将军"",
  "tagline": "一句话写他一生的起点与悬念，四十字以内",
  "intro": "对玩家说的开场白，第二人称"你"，八十到一百二十字",
  "setting": "时代背景与开局时的天下大势，二百到三百字",
  "roles": {"E1":"主导|卷入|提及"},
  "nodes": [{"label":"…","to":"公元…年…月…旬","fulfills":["E1"],"story":"…"}],
  "canon": [{"id":"E1","pre":"此事照史发生的前提，三十字以内","bypass":"若绕开，可能的走向，三十字以内"}],
  "background": [{"id":"B1","pre":"前提，二十字以内","result":"结果，三十字以内"}],
  "factions": {"键":"全称"},
  "places": {"地名":"键"},
  "cards": {"人名":{"title":"此时身份","address":"称呼","faction":"键","personality":"性格，三十字以内","goals":"所求，三十字以内","floor":"底线，三十字以内","relations":["与${p.name}的关系，二十字以内"]}},
  "death": {"year": 740, "where":"地点", "cause":"死因，二十字以内", "kind":"自然|情节"},
  "gauges": {"名望":["名望","说明，三十字以内"],"君恩":["君恩","…"],"安危":["安危","…"]},
  "scoreItems": ["六项"],
  "scoreNote": "六项各看什么，八十字以内",
  "baseline": "史书里他一生的结局，八十字以内",
  "lossLine": "比史实更差的情形，六十字以内",
  "decisive": "可能提前结束一生的结局，如身死、下狱、出奔，四十字以内",
  "rivals": "各方主要人物，三十字以内",
  "plansHint": "推演时每回要替哪几方谋划，二十字以内",
  "start": {
    "label": "起点名，二到六字", "blurb": "开局一句话，四十字以内", "title": "第一回　……　……", "text": "开篇正文",
    "date": "公元…年…月…旬", "setup": "【起点：…】依史书：……（八十字以内）",
    "self": {"where":"地名","wounds":"无","mount":"坐骑或车驾","arms":"随身兵器或无","title":"官爵","pass":"无"},
    "retinue": [{"name":"随行的人","note":"现状，八字以内"}],
    "goods": [{"name":"随身之物","note":"来历与用处，十五字以内"}],
    "bonds": [{"with":"人物","what":"人情或嫌隙，二十字以内","since":"何时因何而起","kind":"亲缘|君臣|情谊|敌对"}],
    "vows": [{"what":"誓约或志向","status":"守着"}],
    "facts": [{"id":"四到八字的名目","what":"真相，三十字以内","where":"地名","date":"何时","knownBy":{"${p.name}":"怎么知道的"}}],
    "figures": [{"name":"人物","where":"地名","note":"现状，八字以内"}],
    "events": [{"date":"某月","who":"人物","where":"地名","what":"开局前刚发生的事，四十字以内","why":"动机","result":"结果","known":true}],
    "intel": ["他此刻知道的事，三至五条"],
    "hidden": ["他还不知道的暗线，二至四条"],
    "foreshadow": [{"line":"伏笔细节","truth":"真相"}],
    "plans": [{"side":"某方","goal":"目标","plan":"打算","status":"筹备","knows":"所知"}],
    "assessment": "他此刻的处境，六十字以内",
    "counsel": [{"who":"身边的人","how":"面陈","says":"说的话，五十字以内"}],
    "choices": [{"label":"…","plan":"具体怎么做，六十字以内","detail":"利弊，四十字以内","by":"","uses":["facts 的 id"],"canon":true}]
  }
}
说明：${many ? `roles 覆盖全部亲历事件；canon 只写挑出的要事（至多 ${L.KEY} 条），其余不写` : "roles、canon 覆盖全部亲历事件"}；background 覆盖全部 B 编号；地名一律取自地点表（细处写在括号里，如"长安（中书省）"）；figures 列八到十二人；整个 JSON 控制在一万二千字以内。`;
  };

  // 地图：经纬度投影到 400×236，留边；驿程按直线距离 ×1.3 估算，三档每日约 200 / 100 / 40 里… 按公里计
  const km = (a, b) => { const R = 6371, r = Math.PI / 180, dl = (b[0] - a[0]) * r, dp = (b[1] - a[1]) * r; const h = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dl / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  const TIERS = ["信使", "轻骑", "随从"], PACE = [180, 90, 35];
  L.map = function (places) {
    const xs = places.map(x => x.ll[0]), ys = places.map(x => x.ll[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // 至少看到方圆两度上下，免得只有一城时整张图只是一块地
    const w = Math.max(x1 - x0, 2.4), h = Math.max(y1 - y0, 1.3), k = Math.min(350 / w, 190 / h);
    const ox = 200 - (x0 + x1) / 2 * k, oy = 118 + (y0 + y1) / 2 * k;
    const pos = {}; for (const x of places) pos[x.name] = [Math.round(ox + x.ll[0] * k), Math.round(oy - x.ll[1] * k)];
    // 最小生成树保证连通，再给每地连上最近的一处
    const n = places.length, d = (i, j) => km(places[i].ll, places[j].ll), edges = new Set();
    const add = (i, j) => edges.add(i < j ? `${i}-${j}` : `${j}-${i}`);
    const inT = new Set([0]);
    while (inT.size < n) { let best = null; for (const i of inT) for (let j = 0; j < n; j++) if (!inT.has(j) && (!best || d(i, j) < best[2])) best = [i, j, d(i, j)]; add(best[0], best[1]); inT.add(best[1]); }
    for (let i = 0; i < n; i++) { let b = -1; for (let j = 0; j < n; j++) if (j !== i && (b < 0 || d(i, j) < d(i, b))) b = j; if (b >= 0) add(i, b); }
    const routes = [...edges].map(e => { const [i, j] = e.split("-").map(Number), dist = d(i, j) * 1.3, days = PACE.map(v => Math.max(1, Math.round(dist / v)));
      return [places[i].name, places[j].name, days, days, `约${Math.round(dist / 0.5)}里`]; });
    return { pos, routes, proj: [+k.toFixed(4), +ox.toFixed(2), +oy.toFixed(2)] };
  };

  const VARS = ["--shu", "--wei", "--wu", "--lu", "--zhang"];
  const arr = x => Array.isArray(x) ? x : [];

  // 把编纂结果拼成时代配置；不合格的地方就地修补，问题记在 notes 里
  L.buildEra = function (M, C) {
    const { p, evs, places, background } = M, notes = [];
    const id = "life-" + p.name;
    const roleOf = Object.assign({}, C.roles || {});
    const canonBy = Object.fromEntries(arr(C.canon).map(c => [c.id, c]));
    const keep = evs.filter(e => roleOf[e.id] !== "提及");
    const canonEvents = keep.map(e => ({ id: e.id, name: e.t, ref: `${L.year(e.y)}${e.cal ? "，" + e.cal.split(" · ")[0] : ""}`, year: e.y, month: e.mo || 6,
      pre: (canonBy[e.id] || {}).pre || "局势大体如史书所载", result: cut(e.d, 90), bypass: (canonBy[e.id] || {}).bypass || "",
      role: roleOf[e.id] || "卷入" }));
    const ids = new Set(canonEvents.map(c => c.id));
    // 演绎节点（史料稀少时）：label 以「演绎·」开头，去掉前缀，story 前标明，好在原著轨上与史实分开
    let nodes = arr(C.nodes).map(n => {
      // 史料稀少时，不挂史实编号的节点也算演绎（模型常漏写前缀）
      const raw = String(n.label || ""), byChron = !!M.chron && arr(n.fulfills).includes("生平"), inv = /^演绎[·・:：]?/.test(raw) || (M.thin && !byChron && !arr(n.fulfills).some(x => ids.has(x)));
      return { label: raw.replace(/^演绎[·・:：]?/, "").slice(0, 30), to: n.to, fulfills: arr(n.fulfills).filter(x => ids.has(x)), story: (inv && !/^【演绎/.test(n.story || "") ? "【演绎，史书未载】" : "") + (n.story || ""), ...(inv ? { invented: true } : {}), ...(byChron && !inv ? { chron: true } : {}) };
    }).filter(n => n.label && n.to);
    if (!nodes.length) throw new Error("编纂结果里没有关键节点");
    const factions = Object.keys(C.factions || {}).length ? C.factions : { [p.era.slice(0, 1)]: p.era };
    const fk = Object.keys(factions);
    const fac = Object.fromEntries(fk.map((k, i) => [k, VARS[i % VARS.length]]));
    fac["民"] = "--muted"; fac["争"] = "--war";
    const factionNames = { ...factions };
    const map = L.map(places);
    const S = C.start || {};
    const own = {}; for (const x of places) own[x.name] = (C.places || {})[x.name] && fac[(C.places || {})[x.name]] ? C.places[x.name] : fk[0];
    // 人物卡：编纂给的，加上同场人物的简介
    const cards = {}, roles = {};
    for (const c of M.co.slice(0, 24)) if (c.card) cards[c.name] = { notes: cut(c.card[2], 120) };
    for (const [n, c] of Object.entries(C.cards || {})) {
      cards[n] = { ...(cards[n] || {}), kin: "", personality: c.personality || "", goals: c.goals || "", floor: c.floor || "", relations: arr(c.relations) };
      roles[n] = [c.title || "", c.address || n, fac[c.faction] ? c.faction : fk[0]];
    }
    if (!roles[p.name]) { roles[p.name] = ["", C.playerTitle || p.name, fk[0]]; notes.push("编纂没写主角的人物卡"); }
    for (const c of M.co.slice(0, 24)) if (!roles[c.name]) roles[c.name] = [cut(c.card ? c.card[2] : "", 16) || "", c.name, fk[0]];
    const cast = [...new Set([p.name, ...Object.keys(roles)])];
    // 主角的人物卡：底线与死因
    if (C.death) cards[p.name] = { ...(cards[p.name] || {}), death: { year: C.death.year, place: C.death.where || "", cause: C.death.kind === "情节" ? "情节" : "自然", note: C.death.cause || "" } };
    const pl = x => { const s = String(x || ""); return places.find(q => s.startsWith(q.name)) ? s : `${places[0].name}${s ? `（${s}）` : ""}`; };
    const choices = arr(S.choices).slice(0, 3).map(c => ({ label: c.label, plan: c.plan || c.label, detail: c.detail || "", by: c.by || "", uses: arr(c.uses), routes: [], ...(c.canon ? { canon: true } : {}) }));
    if (!choices.length || choices[0].label !== nodes[0].label) {
      const i = choices.findIndex(c => c.canon);
      if (i >= 0) { choices[i].label = nodes[0].label; if (i) choices.unshift(choices.splice(i, 1)[0]); }
      else choices.unshift({ label: nodes[0].label, plan: nodes[0].label, detail: "史书中的做法", by: "", uses: [], routes: [], canon: true });
      notes.push("开局 ★ 选项与第一个节点对不上，已改正");
    }
    choices.forEach((c, i) => { if (i) delete c.canon; });
    const facts = {};
    for (const f of arr(S.facts)) if (f && f.id) facts[f.id] = { what: f.what || "", where: f.where || "", date: f.date || S.date, knownBy: f.knownBy || {}, at: Object.fromEntries(Object.keys(f.knownBy || {}).map(k => [k, 1])), chapter: 1 };
    const gauges = Object.keys(C.gauges || {}).length ? C.gauges : { "名望": ["名望", "此人的声望与士论"], "安危": ["安危", "此人的身家性命是否安稳：100 为安如泰山"], "所图": ["所图", "此人一生所求离实现还有多远"] };
    const bgBy = Object.fromEntries(arr(C.background).map(b => [b.id, b]));
    const era = {
      id, kind: "persona", basis: "history", reign: "公元", life: { name: p.name, books: p.books, ...(M.thin ? { thin: true } : {}), ...(p.civ ? { civ: p.civ } : {}) },
      name: `${p.name}的一生`, title: `天命未定·${p.name}`,
      ref: `${p.name}的一生（${p.life || "生卒不详"}，${p.era}）`,
      tagline: C.tagline || L.plain(p.blurb), intro: C.intro || `这一局，你就是${p.name}本人。`,
      player: p.name, playerTitle: C.playerTitle || p.name,
      orderExample: `例：${nodes[0].label}。`,
      seat: pl(S.self && S.self.where).replace(/（.*$/, ""), window: `${L.year(evs[0].y)}至${L.year(evs[evs.length - 1].y)}`,
      maxTurns: Math.max(nodes.length + 3, 8),
      turnSpan: [5, 3650],
      turnRule: "这是一生的推演：两个关键节点之间的平常岁月不逐日推，一回可以跨数月乃至数年，把其间的升迁、家事、交游与天下大事写成几条事件，直接推进到下一个关键时刻的前夕；关键时刻（原著事件池里待核对的事、他人来求来逼、恩义两难、身陷险境、上回所为已有分晓）才逐场推演，这时一回只跨数日到数月",
      endBy: C.death ? L.year(C.death.year) : L.year(evs[evs.length - 1].y),
      decisive: C.decisive || `${p.name}去世、下狱、出奔或失势不起`,
      rivals: C.rivals || M.co.slice(0, 5).map(c => c.name).join("、"),
      baseline: C.baseline || L.plain(L.bio(p)).slice(-80),
      lossLine: C.lossLine || "比史实更早身死、身败名裂、累及家族",
      scoreItems: arr(C.scoreItems).length === 6 ? C.scoreItems : ["功业", "名节", "寿数", "家族", "君恩", "时势"],
      scoreNote: C.scoreNote || "", failText: "未及格：比史书里的一生更差",
      factions: fac, factionNames, mapTitle: `${p.name}行迹`, gauges,
      reportPlaces: places.slice(0, 3).map(x => x.name), delegates: [],
      tiers: TIERS, tierNote: "天数依次为 信使 / 轻骑 / 随从。信使是书信或遣去的人；轻骑是本人带少数从人疾行；随从是连同家眷、僚属、车马一起走",
      cast, cards, places: map.pos, proj: map.proj, capital: places[0].name, rivers: [], mountains: [], routes: map.routes,
      dateExample: S.date || `${yr(evs[0].y)}五月中旬`, plansHint: C.plansHint || "与他利害相关的各方",
      setting: `${C.setting || ""}${M.stops && M.stops.length ? `\n史书所载${p.name}的任职、贬谪、居住去处（没有单独成事，照史走时依此安排他身在何处）：${M.stops.map(s => `${L.year(s.y)}${s.p}，${s.note}`).join("；")}。` : ""}\n地图只画此人一生行迹所到的地方${M.thin ? "（及其同僚经历大事之处）" : ""}，驿程按直线距离估算。${M.thin ? "\n此人史书记载很少：原著轨上标「演绎」的节点是据时势补出的经历，不是史实；照它走与照史走同样算数，改了也不算违背史书。" : ""}`,
      canonEvents,
      background: background.map(b => ({ id: b.id, name: b.t, year: b.y, month: b.mo || 6, when: `${L.year(b.y)}${b.cal ? "，" + b.cal.split(" · ")[0] : ""}`, ref: `${p.civ === "west" ? "西方舆图" : "华夏舆图"}卷${(L.book(b.book) || [])[5] || ""}`,
        pre: (bgBy[b.id] || {}).pre || "天下大势照常推进", result: (bgBy[b.id] || {}).result || cut(b.d, 60) })),
      starts: {
        life: {
          label: S.label || "入局", rails: true, canonPath: nodes, roles,
          setup: S.setup || `【起点】${p.name}一生的第一件大事之前`, tone: "", blurb: S.blurb || C.tagline || "",
          title: S.title || `第一回　${p.name}`, text: S.text || "",
          state: {
            date: S.date || nodes[0].to, places: own,
            figures: arr(S.figures).map(f => ({ name: f.name, where: f.where === "下落不明" || f.where === "已故" ? f.where : pl(f.where), note: f.note || "" })),
            gauges: Object.fromEntries(Object.keys(gauges).map(k => [k, 50])),
            self: { where: pl(S.self && S.self.where), wounds: "无", mount: "", arms: "", title: roles[p.name][0], pass: "无", ...(S.self || {}), ...(S.self ? { where: pl(S.self.where) } : {}) },
            retinue: arr(S.retinue), goods: arr(S.goods), bonds: arr(S.bonds), vows: arr(S.vows), facts,
            events: arr(S.events), intel: arr(S.intel), hidden: arr(S.hidden), foreshadow: arr(S.foreshadow), plans: arr(S.plans),
            canon: {}, orders: [], assessment: S.assessment || "", counsel: arr(S.counsel), choices
          }
        }
      }
    };
    return { era, notes };
  };

  // ---------- 底图：海陆、今地级区拼块按当时疆域上色、河流湖泊（华夏舆图 basemaps/china 与各卷疆域） ----------
  // 需要的数据：geo.js 与此人所在各卷的分卷包（疆域在分卷包的 terr 里）；没载入时返回 null，由页面载入后重画
  // 西方人物的地图：画时重新取景。存档里存的是等比坐标（编纂时把所有地点框进画面），一生大半在一处、
  // 偶尔远行一两次（伯利克利在雅典，远征过埃及）时，近处的几处会挤成一团。这里只框住主要活动的地方，
  // 远处的点贴在画框边上（方向不变）；地名标签逐个找不压字、不压点的位置，圆点不动。旧存档也跟着变好；驿程仍按实际公里数。
  const LAY = new WeakMap();
  const X0 = 14, X1 = 392, Y0 = 16, Y1 = 226;
  L.layout = function (ev) {
    if (!ev || !ev.life || ev.life.civ !== "west") return ev ? ev.places : {};
    if (LAY.has(ev)) return LAY.get(ev);
    const names = Object.keys(ev.places), P0 = names.map(n => ev.places[n]);
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // 中心：各点距离之和最小的那一处
    let c = P0[0], best = Infinity;
    for (const a of P0) { const s = P0.reduce((n, b) => n + dist(a, b), 0); if (s < best) { best = s; c = a; } }
    // 主要活动范围：离中心不超过第七成那一处距离的 1.6 倍
    const ds = P0.map(a => dist(a, c)).sort((a, b) => a - b), cut = Math.max(ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.7))] * 1.6, 1);
    const core = P0.filter(a => dist(a, c) <= cut);
    const pj = ev.proj || [80, 0, 0], minSpan = pj[0] * 2.2;   // 至少看到方圆两度
    let bx0 = Math.min(...core.map(a => a[0])), bx1 = Math.max(...core.map(a => a[0])), by0 = Math.min(...core.map(a => a[1])), by1 = Math.max(...core.map(a => a[1]));
    if (bx1 - bx0 < minSpan) { const m = (bx0 + bx1) / 2; bx0 = m - minSpan / 2; bx1 = m + minSpan / 2; }
    if (by1 - by0 < minSpan * 0.55) { const m = (by0 + by1) / 2; by0 = m - minSpan * 0.28; by1 = m + minSpan * 0.28; }
    // 右边给地名留出约六个字的宽
    const k = Math.min((X1 - X0 - 70) / (bx1 - bx0), (Y1 - Y0 - 16) / (by1 - by0));
    const ox = X0 + (X1 - X0 - 70 - (bx1 - bx0) * k) / 2 - bx0 * k, oy = Y0 + 8 + (Y1 - Y0 - 16 - (by1 - by0) * k) / 2 - by0 * k;
    const toPx = a => [ox + a[0] * k, oy + a[1] * k];
    const cc = toPx(c);
    // 画框外的点沿中心方向拉回框边
    const inside = q => q[0] >= X0 && q[0] <= X1 && q[1] >= Y0 && q[1] <= Y1;
    const pull = q => { if (inside(q)) return q; const dx = q[0] - cc[0], dy = q[1] - cc[1]; let t = 1; if (dx) t = Math.min(t, ((dx > 0 ? X1 - 4 : X0 + 4) - cc[0]) / dx); if (dy) t = Math.min(t, ((dy > 0 ? Y1 - 4 : Y0 + 4) - cc[1]) / dy); return [cc[0] + dx * t, cc[1] + dy * t]; };
    const dots = P0.map(a => pull(toPx(a)).map(v => Math.round(v)));
    const far = names.filter((n, i) => !inside(toPx(P0[i])));
    // 地名：按地点表的先后（出现多的在前）逐个放，候选位置从右、左、上、下往外找，不压已放的字和别的圆点
    const W = names.map(n => 11 * ([...n].length + (far.includes(n) ? 4 : 0)));   // 图外的点标签多"（图外）"四字
    const boxes = [], hit = (b, o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1];
    const dotBox = dots.map(([x, y]) => [x - 5, y - 5, x + 5, y + 5]);
    const lab = {};
    names.forEach((n, i) => {
      const [x, y] = dots[i], w = W[i];
      const cands = [];
      for (const dy of [0, -11, 11, -20, 20, -30, 30, -42, 42]) { cands.push([x + 9, y + 4 + dy, "start"]); cands.push([x - 9, y + 4 + dy, "end"]); }
      cands.push([x, y - 9, "middle"], [x, y + 17, "middle"]);
      const boxOf = ([lx, ly, an]) => an === "start" ? [lx - 1, ly - 10, lx + w, ly + 3] : an === "end" ? [lx - w, ly - 10, lx + 1, ly + 3] : [lx - w / 2, ly - 10, lx + w / 2, ly + 3];
      let pick = null, pickBad = Infinity;
      for (const cd of cands) {
        const b = boxOf(cd);
        let bad = b[0] < 2 || b[2] > 398 || b[1] < 2 || b[3] > 234 ? 100 : 0;
        for (const o of boxes) if (hit(b, o)) bad += 10;
        dotBox.forEach((o, j) => { if (j !== i && hit(b, o)) bad += 5; });
        if (bad < pickBad) { pick = cd; pickBad = bad; if (!bad) break; }
      }
      boxes.push(boxOf(pick));
      lab[n] = pick.map(v => typeof v === "number" ? Math.round(v) : v);
    });
    const out = Object.fromEntries(names.map((n, i) => [n, dots[i]]));
    Object.defineProperty(out, "toPx", { value: toPx });
    Object.defineProperty(out, "lab", { value: lab });
    Object.defineProperty(out, "far", { value: far });
    LAY.set(ev, out);
    return out;
  };

  // 西方底图（data/lives/west/geo.js，AT.lifeGeoWest）：海、陆地与海岸线，按 L.layout 的取景画；经纬度先按存下的投影换成等比坐标
  const WB = new WeakMap();
  L.westBase = function (ev) {
    const G = AT.lifeGeoWest, pj = L.proj(ev);
    if (!G || !pj) return null;
    if (WB.has(ev)) return WB.get(ev);
    const [k, ox, oy] = pj, toPx = L.layout(ev).toPx;
    const arc = G.arcs.map(a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push(toPx([ox + a[i] / 100 * k, oy - a[i + 1] / 100 * k])); return o; });
    // 只画画框附近的环与海岸
    const box = pts => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x0, y0, x1, y1]; };
    const ab = arc.map(box), vis = b => b[2] > -30 && b[0] < 430 && b[3] > -30 && b[1] < 266;
    const str = pts => pts.map(q => q[0].toFixed(1) + "," + q[1].toFixed(1));
    const land = G.rings.filter(r => vis(r.reduce((b, a) => { const c = ab[a < 0 ? ~a : a]; return [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[2]), Math.max(b[3], c[3])]; }, [1e9, 1e9, -1e9, -1e9])))
      .map(r => "M" + r.flatMap((a, j) => { const s2 = str(a < 0 ? arc[~a].slice().reverse() : arc[a]); return j ? s2.slice(1) : s2; }).join("L") + "Z").join("");
    const coast = G.coast.filter(i => vis(ab[i])).map(i => "M" + str(arc[i]).join("L")).join("");
    const svg = `<rect x="-20" y="-20" width="440" height="276" class="bm-sea"/><path d="${land}" class="bm-land" style="stroke:none"/><path d="${coast}" class="bm-coast"/>`;
    WB.set(ev, svg);
    return svg;
  };

  // 西方人物的底图另有一份（west/geo.js），见 L.westBase
  L.geoNeeds = ev => ev && ev.life && ev.life.civ === "west" ? (AT.lifeGeoWest ? [] : ["west/geo"]) : ev && ev.life ? ["geo", ...ev.life.books].filter(id => id === "geo" ? !AT.lifeGeo : !AT.lifeBooks[id]) : [];
  const G = {};   // 按时代缓存：投影后的拼块路径、弧的两侧
  // 投影：编纂时存的 [k, ox, oy]；早先的存档没有，按此人的行迹重算
  L.proj = function (ev) {
    if (ev.proj) return ev.proj;
    const p = (L.all().filter(r => r[0] === ev.life.name && sameCiv(r, ev.life.civ)).map(P).find(q => q.books.join() === ev.life.books.join())) || L.find(ev.life.name);
    if (!p) return null;
    // 按存下的地点坐标反推（编纂时的取景可能与现在的规则不同）
    const pl = L.material(p).places.filter(x => ev.places[x.name]);
    if (!pl.length) return null;
    const ext = f => Math.max(...pl.map(f)) - Math.min(...pl.map(f));
    const k = ext(x => x.ll[0]) > 0.05 ? ext(x => ev.places[x.name][0]) / ext(x => x.ll[0]) : ext(x => x.ll[1]) > 0.05 ? ext(x => ev.places[x.name][1]) / ext(x => x.ll[1]) : L.map(pl).proj[0];
    const avg = f => pl.reduce((n, x) => n + f(x), 0) / pl.length;
    return (ev.proj = [k, avg(x => ev.places[x.name][0] - x.ll[0] * k), avg(x => ev.places[x.name][1] + x.ll[1] * k)]);
  };
  function prep(ev) {
    if (G[ev.id]) return G[ev.id];
    const geo = AT.lifeGeo, [k, ox, oy] = L.proj(ev);
    const X = v => +(ox + v / 100 * k).toFixed(1), Y = v => +(oy - v / 100 * k).toFixed(1);
    const inView = (x0, y0, x1, y1) => x1 > -20 && x0 < 420 && y1 > -20 && y0 < 256;
    const arc = geo.arcs.map(a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([X(a[i]), Y(a[i + 1])]); return o; });
    const box = pts => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x0, y0, x1, y1]; };
    const side = geo.arcs.map(() => []);
    const cells = geo.cells.map(([n, pv, nb, cx, cy, rings], i) => {
      const R = rings.map(r => r.flatMap((a, j) => { side[a < 0 ? ~a : a].push(i); const s = a < 0 ? arc[~a].slice().reverse() : arc[a]; return j ? s.slice(1) : s; }));
      const b = box(R[0]);
      return { i, nb, b, vis: inView(...b), d: R.map(r => "M" + r.map(q => q.join(",")).join("L") + "Z").join(""), c: [X(cx * 100), Y(cy * 100)], area: Math.max(1, (b[2] - b[0]) * (b[3] - b[1])) };
    });
    const arcD = i => "M" + arc[i].map(q => q.join(",")).join("L");
    const arcVis = arc.map(a => inView(...box(a)));
    const line = l => { const o = []; for (let i = 0; i < l.length; i += 2) o.push([X(l[i]), Y(l[i + 1])]); return o; };
    const rivers = geo.rivers.map(([n, m, ls]) => { const L2 = ls.map(line).filter(l => inView(...box(l))); return { n, m, L: L2 }; }).filter(r => r.L.length);
    const lakes = geo.lakes.map(([n, y0, y1, ps]) => ({ n, y0, y1, d: ps.map(line).filter(l => inView(...box(l))).map(l => "M" + l.map(q => q.join(",")).join("L") + "Z").join("") })).filter(l => l.d);
    return (G[ev.id] = { cells, side, arcD, arcVis, rivers, lakes, k });
  }
  const at = (v, t) => Array.isArray(v) ? v.reduce((o, [t0, x]) => t0 <= t + 1e-9 ? x : o, v[0][1]) : v;
  // 某一年的疆域：选此人所在各卷里涵盖该年的一卷（没有就取最近的），种子点逐条快照推到该年
  L.terrAt = function (ev, t) {
    const ts = ev.life.books.map(id => AT.lifeBooks[id] && AT.lifeBooks[id].terr).filter(Boolean);
    if (!ts.length) return null;
    const T = ts.find(x => t >= x.range[0] && t <= x.range[1]) || ts.slice().sort((a, b) => Math.min(Math.abs(t - a.range[0]), Math.abs(t - a.range[1])) - Math.min(Math.abs(t - b.range[0]), Math.abs(t - b.range[1])))[0];
    const tt = Math.max(T.range[0], Math.min(T.range[1], t));
    const seed = [];
    T.snaps.forEach(([t0, set], i) => { if (i && t0 > tt + 1e-9) return; for (const [f, idx] of Object.entries(set)) for (const j of idx) seed[j] = f; });
    return { T, t: tt, of: i => { const j = T.cell[i]; return j < 0 ? null : seed[j] || null; } };
  };
  // 底图 SVG 片段（画在地点之下）；t 为公历年（可带小数）。数据未齐返回 null
  L.basemap = function (ev, t) {
    if (ev.life && ev.life.civ === "west") return L.geoNeeds(ev).length ? null : L.westBase(ev);
    if (!ev.life || L.geoNeeds(ev).length || !L.proj(ev)) return null;
    const g = prep(ev), tr = L.terrAt(ev, t);
    const fOf = i => tr && !g.cells[i].nb ? tr.of(i) : null;
    const facs = {};
    for (const c of g.cells) if (c.vis) { const f = fOf(c.i); if (f && f !== "x") (facs[f] = facs[f] || []).push(c); }
    const land = g.cells.filter(c => c.vis).map(c => c.d).join("");
    const color = f => at(tr.T.fac[f] ? tr.T.fac[f][1] : "#999", tr.t) || "#999";
    const fname = f => { const n = tr.T.fac[f] ? at(tr.T.fac[f][0], tr.t) : f; return String(n || f).split(/[ ·（(]/)[0]; };
    const fills = Object.entries(facs).map(([f, cs]) => `<path d="${cs.map(c => c.d).join("")}" fill="${color(f)}" class="bm-fac"/>`).join("");
    // 弧：只有一侧拼块的是海岸（或底图外缘），两侧势力不同的是疆界
    let coast = "", border = "";
    g.side.forEach((s, i) => {
      if (!g.arcVis[i]) return;
      if (s.length < 2) coast += g.arcD(i);
      else { const a = fOf(s[0]), b = fOf(s[1]); if (a !== b && (a || b)) border += g.arcD(i); }
    });
    const lakes = g.lakes.filter(l => (l.y0 == null || t >= l.y0) && (l.y1 == null || t < l.y1)).map(l => l.d).join("");
    const rivers = g.rivers.map(r => `<path d="${r.L.map(l => "M" + l.map(q => q.join(",")).join("L")).join("")}" class="bm-rv${r.m ? " m" : ""}"/>`).join("");
    // 河名：干流取画面内最长一段的中点
    const rlab = g.rivers.filter(r => r.m && r.n).map(r => {
      let best = null; for (const l of r.L) { const v = l.filter(([x, y]) => x > 10 && x < 390 && y > 10 && y < 226); if (v.length > 2 && (!best || v.length > best.length)) best = v; }
      if (!best) return ""; const [x, y] = best[Math.floor(best.length / 2)];
      return `<text x="${x}" y="${y - 3}" class="bm-rl">${esc(r.n)}</text>`;
    }).join("");
    // 势力名：画面内面积较大的，标在其拼块质心的加权平均处
    const tot = Object.values(facs).flat().reduce((n, c) => n + c.area, 0) || 1;
    const flab = Object.entries(facs).map(([f, cs]) => {
      const vs = cs.filter(c => c.c[0] > 0 && c.c[0] < 400 && c.c[1] > 0 && c.c[1] < 236), a = vs.reduce((n, c) => n + c.area, 0);
      if (!vs.length || a / tot < 0.06) return "";
      const x = vs.reduce((n, c) => n + c.c[0] * c.area, 0) / a, y = vs.reduce((n, c) => n + c.c[1] * c.area, 0) / a;
      let lx = Math.max(24, Math.min(376, x)), ly = Math.max(14, Math.min(226, y));
      // 避开地点的圆点与名字
      for (let n = 0; n < 6 && Object.values(ev.places).some(([px, py]) => Math.abs(px + 18 - lx) < 40 && Math.abs(py - ly) < 14); n++) ly += ly > 200 ? -16 : 16;
      return `<text x="${lx.toFixed(0)}" y="${ly.toFixed(0)}" class="bm-fl" fill="${color(f)}">${esc(fname(f))}</text>`;
    }).join("");
    return `<rect x="-20" y="-20" width="440" height="276" class="bm-sea"/><path d="${land}" class="bm-land"/>${fills}<path d="${lakes}" class="bm-lake"/>${rivers}<path d="${border}" class="bm-border"/><path d="${coast}" class="bm-coast"/>${flab}${rlab}`;
  };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // 注册：时代放进 AT.eras，没有人物卡的人补一张最简的（身份以开局的 roles 为准）
  L.register = function (era) {
    (AT.eras = AT.eras || {})[era.id] = era;
    const st = era.starts.life;
    for (const n of era.cast) if (!AT.characters[n]) {
      const r = st.roles[n] || ["", n, Object.keys(era.factionNames)[0]];
      AT.characters[n] = { faction: r[2], titles: [[-3000, r[0] || "（见史书）", r[1] || n]], life: true };
    }
    return era.id;
  };
})(globalThis.AT = globalThis.AT || {});
