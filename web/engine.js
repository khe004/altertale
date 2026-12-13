// AlterTale 推演引擎：纯逻辑，不碰页面。网页和 tools/playtest.js 共用。
// 依赖 AT.characters（人物池）、AT.background（背景大事）、AT.eras（时代配置）。
(function (AT) {
  const E = AT.engine = {};

  /* ───────── 数字与日期 ───────── */

  const NUMS = "一二三四五六七八九十";
  const cn = E.cn = n => n <= 10 ? NUMS[n - 1] : n < 20 ? "十" + NUMS[n - 11] : String(n);
  const cnBig = n => n <= 10 ? NUMS[n - 1] : (n >= 20 ? NUMS[Math.floor(n / 10) - 1] : "") + "十" + (n % 10 ? NUMS[n % 10 - 1] : "");
  const CN_D = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
  function cnNum(s) {
    if (s === "正" || s === "元") return 1;
    if (s === "冬") return 11;
    if (s === "腊") return 12;
    if (!s.includes("十")) return CN_D[s] || 0;
    const [a, b] = s.split("十");
    return (a ? CN_D[a] : 1) * 10 + (b ? CN_D[b] : 0);
  }
  // 兵数：约二万五千、十万、三千余、数千、5000 → 数字；看不出就 null
  const CN_DIG = { "〇": 0, "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
  const cnSection = t => {
    if (/^\d+$/.test(t)) return Number(t);
    let n = 0, d = null;
    for (const ch of t) {
      if (ch in CN_DIG) d = CN_DIG[ch];
      else if (ch === "千") { n += (d ?? 1) * 1000; d = null; }
      else if (ch === "百") { n += (d ?? 1) * 100; d = null; }
      else if (ch === "十") { n += (d ?? 1) * 10; d = null; }
    }
    return n + (d ?? 0);
  };
  const troopsNum = E.troopsNum = str => {
    const t = String(str || "").replace(/数万/g, "三万").replace(/数千/g, "三千").replace(/(\d+(?:\.\d+)?)万/g, (m, x) => String(Math.round(Number(x) * 10000)));
    const m = t.match(/[0-9〇零一二两三四五六七八九十百千万]+/);
    if (!m || !/[0-9千百万十]/.test(m[0]) && m[0].length < 2) return null;
    const [hi, lo] = m[0].includes("万") ? m[0].split("万") : ["", m[0]];
    // "二万五"是二万五千
    const low = hi && /^[一二两三四五六七八九]$/.test(lo || "") ? CN_DIG[lo] * 1000 : (lo ? cnSection(lo) : 0);
    const n = (hi ? cnSection(hi) || 1 : 0) * 10000 + low;
    return n > 0 ? n : null;
  };
  // 建安纪年，每月按三十日、每旬十日计；返回自建安二十四年正月初一起的日数。
  // 别的年号折成建安（黄初元年 = 建安二十五年，章武元年 = 建安二十六年）；只写季节的按季折算（春初 = 正月上旬，夏 = 五月，秋末 = 九月下旬）
  // 建兴元年 = 章武三年 = 建安二十八年（刘禅即位改元）
  const ERA_BASE = { "建安": 0, "延康": 24, "黄初": 24, "章武": 25, "建兴": 27 };
  const YEAR_RE = /(建安|延康|黄初|章武|建兴)([元一二三四五六七八九十]+)年/;
  // 公历纪年（随机一生用）：写作"公元736年""前206年"，折成同一套日数（建安元年 = 公元196年）；前 N 年按 -N 计，不另补 0 年
  const CE_RE = /(公元|前)\s*(\d{1,4})\s*年/;
  const ceIn = str => { const m = CE_RE.exec(str || ""); return m ? (m[1] === "前" ? -Number(m[2]) : Number(m[2])) - 195 : null; };
  const yearIn = str => { const m = YEAR_RE.exec(str || ""); return m ? ERA_BASE[m[1]] + cnNum(m[2]) : ceIn(str); };
  const SEASON = { "春": 0, "夏": 3, "秋": 6, "冬": 9 };
  const parseDate = E.parseDate = function (str, year) {
    const y = yearIn(str) || year;
    const rest = String(str || "").replace(YEAR_RE, "").replace(CE_RE, "");
    const m = /闰?(正|冬|腊|[一二三四五六七八九十]+)月\s*(上旬|中旬|下旬|初|中|末|底)?/.exec(rest);
    if (m) {
      const mo = cnNum(m[1]);
      if (!y || !mo) return null;
      const d = { "上旬": 5, "初": 5, "中旬": 15, "中": 15, "下旬": 25, "末": 28, "底": 28 }[m[2]] ?? 15;
      return (y - 24) * 360 + (mo - 1) * 30 + d;
    }
    const q = /(早|初|孟|仲|暮|晚|季)?([春夏秋冬])(初|中|末|季|尽)?/.exec(rest);
    if (!q || !y) return null;
    const at = /[早初孟]/.test(q[1] || "") || q[3] === "初" ? 5 : /[暮晚季]/.test(q[1] || "") || /[末季尽]/.test(q[3] || "") ? 85 : 45;
    return (y - 24) * 360 + SEASON[q[2]] * 30 + at;
  };
  // reign 为"章武"时（刘备已称帝），建安二十六年以后写成章武纪年
  const fmtDate = E.fmtDate = function (n, reign) {
    const y = 24 + Math.floor(n / 360), r = n - (y - 24) * 360, mo = Math.floor(r / 30) + 1, d = r - (mo - 1) * 30;
    if (reign === "公元") { const ad = 195 + y; return `${ad < 0 ? `前${-ad}` : `公元${ad}`}年${mo === 1 ? "正" : cnBig(mo)}月${d <= 10 ? "上旬" : d <= 20 ? "中旬" : "下旬"}`; }
    const yr = reign === "建兴" && y > 27 ? `建兴${y === 28 ? "元" : cnBig(y - 27)}` : (reign === "章武" || reign === "建兴") && y > 25 ? `章武${y === 26 ? "元" : cnBig(y - 25)}` : `建安${cnBig(y)}`;
    return `${yr}年${mo === 1 ? "正" : cnBig(mo)}月${d <= 10 ? "上旬" : d <= 20 ? "中旬" : "下旬"}`;
  };
  // 已称帝的局里，模型写成"建安二十八年"的日期改回章武纪年（章武元年 = 建安二十六年）
  const toReign = (str, reign) => reign !== "章武" && reign !== "建兴" ? str : String(str || "").replace(/(建安|章武)([元一二三四五六七八九十]+)年/g, (m, era, n) => {
    const y = ERA_BASE[era] + cnNum(n);
    if (reign === "建兴" && y > 28) return `建兴${cnBig(y - 27)}年`;  // 章武三年即建兴元年，只改此后的年份
    return era === "建安" && y > 25 ? `章武${y === 26 ? "元" : cnBig(y - 25)}年` : m;
  });
  const yearOf = E.yearOf = str => yearIn(str) || 24;
  const adOf = str => 195 + yearOf(str);

  /* ───────── 时代与开局 ───────── */

  E.WAIT_ORDER = "不另发令，由前方依方略与授权自行处置";
  E.POWERS = { "便宜行事": "可自行决定进退、调兵、守城与应对使者", "遇事请示": "大事须遣使回成都请示，其间固守待命" };
  const era = E.era = g => AT.eras[(g && g.era) || "jingzhou"];
  // 题材包：战争（默认，玩家坐镇后方下令）或人物剧本（kind: "persona"，玩家就是主角本人，亲自在场行动）
  const isPersona = E.isPersona = g => era(g).kind === "persona";
  // 底本：默认《三国演义》；随机一生的时代 basis: "history"，以华夏舆图所据史书为准
  const isHist = ev => !!ev && ev.basis === "history";
  const canonWord = ev => isHist(ev) ? "史书" : "演义";
  // 玩家每回的决断叫什么：战争是"汉中王之令"，人物剧本是"关羽所为"
  E.orderLabel = (g, i) => isPersona(g) ? `${era(g).player}所为` : `${E.playerTitle(g, i)}之令`;
  E.defaultPolicy = ev => ({ text: "", powers: Object.fromEntries((ev || AT.eras.jingzhou).delegates.map(d => [d, "便宜行事"])) });
  // 承接上一时代的开局没有预写，存在 g.inherited 里
  const startOf = E.startOf = g => g.start === "inherited" ? g.inherited : era(g).starts[g.start];
  const factionsOf = ev => ev.factions || { "刘": "--shu", "孙": "--wu", "曹": "--wei", "争": "--war" };
  // 玩家所在地随刘备移动：取人物表里刘备的所在，落在驿程节点上才算
  const seatOf = E.seatOf = g => {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state;
    const f = (st.figures || []).find(x => x.name === ev.player);
    return (f && routeNodes(ev).find(n => String(f.where).includes(n))) || ev.seat;
  };

  E.newGame = function (eraId, startId) {
    const ev = AT.eras[eraId], o = ev.starts[startId];
    return { era: eraId, start: startId, rail: !!o.rails, policy: E.defaultPolicy(ev), chapters: [{ title: o.title, text: o.text, state: JSON.parse(JSON.stringify(o.state)) }] };
  };

  /* ───────── 驿程 ───────── */

  const TIERS = E.TIERS = ["信使", "轻兵", "大军"];
  // 时代可以自定行程的三档（人物剧本：信使 / 单骑 / 车仗）
  const tiersOf = E.tiersOf = ev => (ev && ev.tiers) || TIERS;
  const MUSTER = { "大军": 10 };
  const routeNodes = E.routeNodes = ev => [...new Set(ev.routes.flatMap(r => [r[0], r[1]]))];

  const travelDays = E.travelDays = function (ev, from, to, tier) {
    const t = tiersOf(ev).indexOf(tier), nodes = routeNodes(ev);
    if (t < 0 || !nodes.includes(from) || !nodes.includes(to)) return null;
    const dist = { [from]: 0 }, done = new Set();
    for (;;) {
      let u = null;
      for (const n of nodes) if (!done.has(n) && dist[n] != null && (u == null || dist[n] < dist[u])) u = n;
      if (u == null) return null;
      if (u === to) return dist[u];
      done.add(u);
      for (const [a, b, f, r] of ev.routes) {
        const step = a === u ? [b, f[t]] : b === u ? [a, r[t]] : null;
        if (step && (dist[step[0]] == null || dist[u] + step[1] < dist[step[0]])) dist[step[0]] = dist[u] + step[1];
      }
    }
  };

  const travelText = ev => `驿程表（${ev.tierNote || "天数依次为 信使 / 轻兵精锐 / 大军；大军出发前另需集结约十日。信使只能传令；轻兵是数百至两三千人的精骑或轻舟，少带辎重，能战而难久战；大军上万、带粮草辎重"}）：
${ev.routes.map(([a, b, f, r, note]) => `- ${a}→${b}：${f.join(" / ")} 日；${b}→${a}：${r.join(" / ")} 日（${note}）`).join("\n")}
未列出的两地，按上表各段相加。`;

  /* ───────── 人物池 ───────── */

  const card = name => AT.characters[name];
  // 改换阵营的人：state.sides 记的为准；旧存档没有记，我方兵马的名号里带着某位敌方人物的（"姜维""吴懿孟达军"）也算已归我方
  const sidesOf = E.sidesOf = st => {
    const out = {};
    for (const f of (st && st.forces) || []) {
      if (!f || !f.own || /追|拒|围|防|御|击|破|讨|攻/.test(String(f.name || ""))) continue;
      for (const [n, c] of Object.entries(AT.characters)) if (c.faction !== "刘" && n.length > 1 && String(f.name || "").includes(n)) out[n] = "刘";
    }
    return { ...out, ...((st && st.sides) || {}) };
  };
  // 带上 g 时，刘备称帝与否看本局（局中登基才称"陛下"，没登基不因年份到了就改口；提前登基也照改）
  const titleAt = E.titleAt = function (name, ad, g) {
    const c = card(name);
    if (!c) return null;
    let t = c.titles[0];
    let faction = c.faction;
    for (const x of c.titles) if (x[0] <= ad) { t = x; if (x[3]) faction = x[3]; }
    // 开局可以改写个别人物此时的身份（roles：{姓名: [官爵, 称呼, 阵营]}，如原著开局里孟达已降魏）；承接上一时代的局面不用，按承接的为准
    const r = g && g.chapters && !g.inherited && ((startOf(g) || {}).roles || {})[name];
    const sd = g && g.chapters && g.chapters.length && sidesOf(g.chapters[g.chapters.length - 1].state)[name];
    if (r) return { title: r[0], address: r[1], faction: sd || r[2] || faction };
    if (sd && sd !== faction) return { title: `${t[1]}（今已归${(era(g).factionNames || {})[sd] || sd}）`, address: t[2], faction: sd };
    if (g && g.chapters && name === era(g).player) {
      const emperor = c.titles.find(x => x[1] === "皇帝");
      const crowned = E.playerTitle(g) === "陛下";
      if (emperor && crowned) t = emperor;
      else if (emperor && t === emperor) t = c.titles.filter(x => x !== emperor && x[0] <= ad).pop() || t;
    }
    return { title: t[1], address: t[2], faction };
  };
  // 刘备此刻的称呼：时代默认的称呼，局中登基、进位后跟着变（只升不降）。看到第 i 回为止的事件与刘备的处境
  const TITLE_RANK = ["主公", "汉中王", "大王", "陛下"];
  E.playerTitle = function (g, i) {
    const ev = era(g), chs = [...(g.past || []).flatMap(p => p.chapters || []), ...(g.chapters || []).slice(0, (i == null ? g.chapters.length - 1 : i) + 1)];
    let t = ev.playerTitle;
    if (!TITLE_RANK.includes(t)) return t;  // 扮演的不是刘备（如孔明称"丞相"），称呼照时代所定
    const up = x => { if (TITLE_RANK.indexOf(x) > TITLE_RANK.indexOf(t)) t = x; };
    for (const p of g.past || []) up(era(p).playerTitle);  // 前几个时代已有的称呼（夷陵是陛下，接下来的北伐也是）
    const CROWN = /称帝|即皇帝位|即帝位|登基|践祚|即位/;
    for (const c of chs) {
      const st = c.state || {};
      if (/^章武/.test(String(st.date || ""))) up("陛下");  // 已用刘备的年号
      for (const e of st.events || []) {
        const who = String(e.who || ""), what = `${e.what || ""}${e.result || ""}`;
        const me = aliases(ev.player), isMe = x => me.some(a => x.includes(a));
        const cue = new RegExp(`(${me.join("|")})[^，。；]{0,10}(称帝|即皇帝位|即帝位|登基|践祚)`);
        if ((isMe(who) && CROWN.test(what) && !/劝|谏|议|请/.test(what)) || cue.test(what)) up("陛下");
        else if ((isMe(who) && /汉中王/.test(what)) || /(进位|自立为|称)汉中王/.test(what)) up(ev.playerTitle === "汉中王" ? "汉中王" : "大王");
      }
      const f = (st.figures || []).find(x => x.name === ev.player);
      if (f && /皇帝|天子|称帝|登基|陛下|即位/.test(`${f.note || ""}`) && !/劝|欲|谋|未/.test(`${f.note || ""}`)) up("陛下");
    }
    return t;
  };
  // 本局刘备一方用的年号
  const reignOf = E.reignOf = g => era(g).reign || (E.playerTitle(g) === "陛下" ? "章武" : "建安");
  const TIER_NAME = { 1: "第一档", 2: "第二档", 3: "第三档" };

  // 时代可以改写人物此时的所求、底线、性格（如千里走单骑时关羽的所求是寻兄，不是北伐）
  const cardIn = E.cardIn = (name, ev) => { const c = card(name); return c && ev && ev.cards && ev.cards[name] ? { ...c, ...ev.cards[name] } : c; };
  function cardText(name, ad, g) {
    const c = cardIn(name, g && g.chapters ? era(g) : g);
    if (!c) return `- ${name}`;
    const t = titleAt(name, ad, g);
    const ab = c.abilities ? Object.entries(c.abilities).map(([k, v]) => k + v).join("、") : "";
    const parts = [
      `- ${name}〔${t.faction}〕${t.title}，称"${t.address}"。`,
      c.kin ? `${c.kin}。` : "",
      c.martial ? `武力${TIER_NAME[c.martial]}。` : "",
      ab ? `${ab}。` : "",
      c.personality ? `性格：${c.personality}。` : "",
      c.goals ? `所求：${c.goals}。` : "",
      c.floor ? `底线：${c.floor}。` : "",
      c.advice ? `进言风格：${c.advice}。` : "",
      (c.relations || []).length ? `关系：${c.relations.join("；")}。` : "",
      c.notes ? `附注：${c.notes}。` : "",
      c.death ? `原著死于${c.death.year}年${c.death.place || ""}（${c.death.cause}${c.death.note ? "：" + c.death.note : ""}）。` : ""
    ];
    return parts.join("");
  }

  // 与当前局势相关的人物：玩家、授权将领、各方之主，以及在局势、近两回事件、命令、方略、起点里出现过的人
  function relevantCast(g, extra) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state;
    const text = [JSON.stringify({ f: st.figures, fo: st.forces, p: st.plans, c: st.counsel }),
      ...g.chapters.slice(-2).map(c => JSON.stringify(c.state.events || [])),
      g.policy ? g.policy.text : "", startOf(g).setup, extra || ""].join("");
    const core = [ev.player, ...ev.delegates, ...Object.values(ev.factionNames || {}), "孙权", "曹操"];
    return ev.cast.filter(n => core.includes(n) || text.includes(n));
  }

  const castText = (g, ad, extra) => {
    const ev = era(g), on = relevantCast(g, extra), off = ev.cast.filter(n => !on.includes(n)), H = isHist(ev);
    return `人物卡（${ad}年时的官爵与称谓；人物言行、才智与武艺一律按${H ? "史书所载与人物卡，不得拔高或贬低；随机一生里人物官职随岁月迁转，表内为开局身份，已迁转者按当前局势与事件记录为准" : "《三国演义》，不按史书"}；称谓必须合乎当年，不得用后来的封号、官职与谥号）：
${on.map(n => cardText(n, ad, g)).join("\n")}${off.length ? `\n其他可能登场的人物（按${H ? "史书" : "演义设定"}，用到时照其人物卡的身份行事）：${off.map(n => `${n}（${titleAt(n, ad, g).title}）`).join("、")}` : ""}`;
  };

  function titleTable(ev, ad, only, g, st) {
    return ev.cast.filter(card).filter(n => !only || only(n)).map(n => {
      const c = card(n), t = titleAt(n, ad, g);
      if (isHist(ev)) {
        if (n === ev.player && st && st.self && st.self.title) {
          const cur = String(st.self.title).trim();
          if (cur && cur !== t.title) return `- ${n}：今任${cur}（称呼随今职或用表字、尊称，不得沿用旧职"${t.address}"）${c.kin ? "；" + c.kin : ""}`;
        }
        if (n !== ev.player) {
          const fig = st && Array.isArray(st.figures) && st.figures.find(f => f && f.name === n);
          if (fig && fig.note) {
            return `- ${n}：开局为${t.title}（原称"${t.address}"），今况：${fig.note}（若已加冕、登基、升迁或改任，称谓须随最新身份改口，如加冕为王后改称"陛下"，不得沿用旧称）${c.kin ? "；" + c.kin : ""}`;
          }
          return `- ${n}：开局为${t.title}（原称"${t.address}"；若下文事件中已升迁或加冕，须随最新身份改口）${c.kin ? "；" + c.kin : ""}`;
        }
      }
      return `- ${n}：${t.title}，称"${t.address}"${c.kin ? "；" + c.kin : ""}`;
    }).join("\n");
  }

  function duelText(ev) {
    const tiers = [1, 2, 3].map(k => `${TIER_NAME[k]}：${ev.cast.filter(n => card(n) && card(n).martial === k).join("、")}`).join("。");
    return `武力分档与单挑（阵前斗将）：
- ${tiers}。谋士和文臣不单挑。
- 单挑胜负按武力分档：同档可战数十合到上百合不分胜负；高档对低档，数合到十数合内取胜或逼退。第一档名将不能在单挑中输给低档武将；带伤、力竭、中暗箭等例外须写明原因。
- 可以按演义笔法安排单挑，尤其是名将阵前相遇时，作为事件写入。单挑结果影响士气，但不单独决定战役胜负：带兵作战另按兵力、计谋、地利、粮草和军心计算。`;
  }

  const floorsText = ev => `各方立场底线（任何推演与选项都不得违背）：
${ev.cast.filter(n => cardIn(n, ev) && cardIn(n, ev).floor).map(n => `- ${n}：${cardIn(n, ev).floor}`).join("\n")}`;

  /* ───────── 原著事件池与背景大事 ───────── */

  const CANON_FINAL = ["已发生", "变形发生", "失效"];
  E.CANON_STATUS = ["已发生", "变形发生", "失效", "未到时"];

  // 只把尚未了结、且已临近的原著事件交给推演核对；已了结的（含失效）只列名字，省提示词，也不再把局势往回拉。
  // after：前置事件；前置尚未发生时，此事还远，只列名字，不要求核对
  const isDone = x => x && CANON_FINAL.includes(x.status);
  const happened = x => x && (x.status === "已发生" || x.status === "变形发生");
  // 随机一生的史实事件带公元年月（c.year），只取当前之后约两年内的，免得一生几十件事一齐待核
  const isNear = (c, cs, g) => (c.after || []).every(id => happened(cs[id])) && (!g || c.year == null || bgDay(c) <= nowDay(g) + 720);
  const nowDay = g => { const st = g.chapters[g.chapters.length - 1].state; return parseDate(st.date, yearOf(st.date)) ?? 0; };
  const openCanon = g => {
    const cs = g.chapters[g.chapters.length - 1].state.canon || {};
    return era(g).canonEvents.filter(c => !isDone(cs[c.id]) && isNear(c, cs, g));
  };
  // 背景大事：三国线用 AT.background；随机一生用时代自带的 background（同卷里不涉及此人的大事）
  const bgList = g => isHist(era(g)) ? era(g).background || [] : AT.background || [];
  // 收束力度（随机一生）：loose 宽松 / 缺省 默认 / tight 紧。宽松只在离开史书之后起作用：不再列史书里后来的事，背景大事只到离轨那一刻为止
  const PULL = E.PULL = { loose: "宽松", "": "默认", tight: "紧" };
  const pullOf = g => isHist(era(g)) && PULL[g.pull] ? g.pull : "";
  const freed = g => pullOf(g) === "loose" && g.rail === false;
  // 宽松且离轨后，回数是个范围：原定回数前两回起，大局已定就可收束；仍有未见分晓的大事就接着打，最多多出四回
  const FLEX = 4;
  const capOf = E.turnCap = g => era(g).maxTurns + (freed(g) ? FLEX : 0);
  const flexAt = (g, n) => freed(g) && n < capOf(g) && n >= era(g).maxTurns - 2;
  const offDay = g => { const c = g.chapters[(g.railOff || g.chapters.length) - 1] || g.chapters[g.chapters.length - 1]; return parseDate(c.state.date, yearOf(c.state.date)) ?? 0; };
  // 背景大事只取原著时间在开局之后、当前之后约四个月内、尚未了结的；开局以前的视为已经发生
  const bgDay = b => (b.year - 219) * 360 + (b.month - 1) * 30 + 15;
  const openBackground = g => {
    const st = g.chapters[g.chapters.length - 1].state, cs = st.canon || {};
    const now = parseDate(st.date, yearOf(st.date)) ?? 0;
    const o = g.chapters[0].state.date, from = parseDate(o, yearOf(o)) ?? 0;
    const to = freed(g) ? Math.min(now + 120, offDay(g)) : now + 120;
    return bgList(g).filter(b => !isDone(cs[b.id]) && bgDay(b) >= from && bgDay(b) <= to);
  };

  function canonText(g) {
    const ev = era(g), cs = g.chapters[g.chapters.length - 1].state.canon || {};
    if (freed(g)) return `原著事件池：${ev.player}已离开史书的路，本局收束力度为宽松，史书里他后来的经历不再作数，canon 写 []。此后天下大势与各人的去向，都只按此刻的局面、各方的打算与性格推演；史书里后来的事，只有前提一一俱在时才可能发生，不得照它安排。`;
    const done = ev.canonEvents.filter(c => isDone(cs[c.id]));
    const open = openCanon(g);
    const far = ev.canonEvents.filter(c => !isDone(cs[c.id]) && !isNear(c, cs, g));
    return `原著事件池：这是${ev.player}照原著行事时的默认走向，不是必经之路。逐条核对前提：前提仍在，倾向于照原著或变形发生；前提不成立，就不得照搬，至多以弱化的形式发生。${ev.player}的选择绕开了某事（没有走那条路、那个人已不在那里、那座城已经不必打），此事就写"失效"，依赖它的后续也随之改写；不得为了让原著事件发生而设阻、拖延，把局势拉回原路。"若绕开"是此事不发生时的可能走向，供参考。
${done.length ? `已了结（不再核对）：${done.map(c => `${c.name}（${cs[c.id].status}）`).join("、")}。\n` : ""}待核对：
${open.map(c => `- [${c.id}] ${c.name}（${c.ref}）。前提：${c.pre}。原著结果：${c.result}。${c.bypass ? `若绕开：${c.bypass}。` : ""}当前：${cs[c.id] ? cs[c.id].status + (cs[c.id].note ? "，" + cs[c.id].note : "") : "未到时"}`).join("\n") || "（无）"}${far.length ? `\n尚远（前置之事未发生，本回不必核对）：${far.map(c => c.name).join("、")}` : ""}`;
  }

  function backgroundText(g) {
    const cs = g.chapters[g.chapters.length - 1].state.canon || {};
    const items = openBackground(g);
    if (!items.length) return "";
    return `背景大事（主要不由${isHist(era(g)) ? era(g).player : "刘备"}决定，多数情况下会发生；各有前提，可以提前、推迟或失效）：
${items.map(b => `- [${b.id}] ${b.name}（原著${b.when}，${b.ref}）。前提：${b.pre}。结果：${b.result}。当前：${cs[b.id] ? cs[b.id].status : "未到时"}`).join("\n")}`;
  }

  // 本回要报告状态的条目
  // 原著轨上，本拍要了结的事件也要报（如"古城聚义"的前置"斩蔡阳"在同一回才发生，平常还不算临近）
  const canonIds = g => {
    const b = railBeat(g), cs = g.chapters[g.chapters.length - 1].state.canon || {};
    return [...new Set([...(freed(g) ? [] : openCanon(g).map(c => c.id)), ...((b && b.fulfills) || []).filter(id => !isDone(cs[id])), ...openBackground(g).map(x => x.id)])];
  };
  const allCanonIds = g => [...era(g).canonEvents.map(c => c.id), ...bgList(g).map(b => b.id)];

  function mergeCanon(prev, list, ids, chapter) {
    const out = JSON.parse(JSON.stringify(prev || {}));
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || !ids.includes(x.id) || !E.CANON_STATUS.includes(x.status)) continue;
      const old = out[x.id];
      if (old && old.status === x.status) { if (x.note) old.note = x.note; continue; }
      out[x.id] = { status: x.status, note: String(x.note || ""), chapter };
    }
    return out;
  }

  // 战报用：每条原著事件与背景大事的最终状态
  E.canonSummary = function (g) {
    const ev = era(g), cs = g.chapters[g.chapters.length - 1].state.canon || {};
    const rows = [...ev.canonEvents.map(c => ({ ...c, kind: "原著" })), ...bgList(g).filter(b => cs[b.id]).map(b => ({ ...b, kind: "背景" }))];
    return rows.map(c => ({ id: c.id, name: c.name, ref: c.ref, kind: c.kind, ...(cs[c.id] || { status: "未到时", note: "" }) }));
  };

  /* ───────── 评分：以原著结局为 60 分，低于 60 即败局 ───────── */

  E.SCORE_ITEMS = ["时机", "人物", "地盘", "兵马", "民心", "大势"];
  // 交接清单：时代配置的 handoff 列出终章要交给下一段世界线的几件事及其可选值，如 { 孙刘: ["盟", "和", "破"] }
  function cleanHandoff(ev, e) {
    const spec = ev.handoff || {}, h = e.handoff || {};
    // 只收所列的值；没写或写错的项不填，交给下游当作"不知道"
    e.handoff = Object.fromEntries(Object.entries(spec).map(([k, opts]) => [k, opts.find(o => String(h[k] || "").includes(o))]).filter(([, v]) => v));
  }
  E.PASS = 60;
  // 整理终章的评分：分项限在 -15～15，总分由代码按 60 + 各项之和算出；有评分时，成局与败局以及格线为准
  const scoreItems = E.scoreItems = ev => (ev && ev.scoreItems) || E.SCORE_ITEMS;
  function scoreEnding(e, ev) {
    if (!e || !Array.isArray(e.score) || !e.score.length) return;
    const items = scoreItems(ev).map(k => {
      const x = e.score.find(y => y && String(y.item || "").includes(k)) || {};
      const d = Math.max(-15, Math.min(15, Math.round(Number(x.delta) || 0)));
      return { item: k, delta: d, note: String(x.note || "") };
    });
    e.score = items;
    e.total = Math.max(0, Math.min(100, E.PASS + items.reduce((n, x) => n + x.delta, 0)));
    e.type = e.total < E.PASS ? "败局" : "成局";
  }

  /* ───────── 规则与格式 ───────── */

  function simRules(g) {
    if (isPersona(g)) return personaRules(g);
    const ev = era(g), seat = seatOf(g);
    return `你是《天命未定：${ev.name}》的世界推演者。这是以《三国演义》${ev.ref}为基线的反事实推演。${ev.player}（玩家）此刻身在${seat}，每回发出一道命令（也可以不发令）。你只负责推演事实，不写小说；另有说书人会把你定下的事写成文字。全部用中文书写，不得夹杂英文字母或任何外文。

推演原则：
0. 以《三国演义》（毛宗岗本）为准：人物性格、事件、地理、兵力与年代以演义为基线；演义没写到的，才用史书补充；两者冲突时以演义为准。人物按人物卡行事。
1. 千里之外，${ev.player}无法事事遥控。前方将帅按"方略与授权"自行处置：授权"便宜行事"者，依自己的性情、所知消息和方略当机立断（进退、调兵、守城、应对使者）；授权"遇事请示"者，遇大事先遣使请示，其间只能固守待命，可能贻误战机。自决的结果取决于此人的才能与性格。奉命办事的人会按自己的才智把显而易见的配套一并做好，不必${ev.player}逐条交代（如法正去劝降，自会先通城中故旧、带上保全之诺；能将出征，自会约束军纪、安抚沿途）；才智平庸或性子粗疏的人才会有疏漏。前方自行做出的重要决定写入 autonomous。"便宜行事"只限本人辖区之内；坐镇一方者（见"坐镇"）离开驻地、率兵出境、改变全局部署（例如孔明离荆州入川），必须奉${ev.player}之令，除非驻地已失或${ev.player}危在旦夕而音信不通，并要在 autonomous 里写明缘故。写信请命、请召而未获答复，视为未准，只能备兵待命。
2. 行程以驿程表为准。命令的送达日期已由驿程表算定（见"军令驿程"），必须照此：送达之前，前方不会照它行事；送达之回要写出接令的情形。接令者也可能拖延、曲解或抗命。其他人马（包括敌军）的移动也按驿程表估算，不得快于表中所列。
军令的边界：${ev.player}只能指挥自己一方在世、可调的人马。调的兵多于实有，就照实有的兵执行；命令已死、被擒或不在麾下的人，这部分落空，写进事件。对敌方、盟友或第三方的"命令"（如令敌将开城、令孙权出兵），一律当作书信、劝说或计策，对方按自己的利益、性格与所知决定理不理。天时、疾病、敌人的心意这类不由人控制的事，下令无用，只能当作等待时机。明显的乱命（以寡击坚城、无故弃守要地、自断粮道），接令者按性格反应：谨慎有识者（如赵云、孔明）谏阻并遣使请示，鲁莽者可能照做，骄矜者可能不从；照做的照实吃亏，并损及人心与将领的信任。命令里有这个时代没有的东西（如飞机、坦克、火枪、电报），或与当前局势毫不相干的胡话，就当作${ev.player}一时失言：命令不执行，群臣惊疑，人心受损，写进事件。
3. 每个人物按自己的目标、性情和此刻所知行事，不迎合玩家，也不得违背立场底线。原著事件有"惯性"，两头都要守：${ev.player}照原著的做法行事、前提也都在时，原著事件就照原著发生，过程和结果大体如原著（原著里成功的计策照样成功），不得另加原著没有的阻碍；前提已被改变，就不得强行发生；前提里含有"召""遣"等命令的，玩家没有下这道令，该事件就不会发生（可写成"未到时"或"失效"）。每回在 canon 中逐条报告原著事件池与背景大事的状态。
4. 公正而不刁难（本局基调另有规定的，以基调为准）：及时、合理、切中要害的决断应当见效，得力将帅的自决也应常常有效；坏结果来自人物性格、信息滞后与对手谋略，而非无端厄运。胜负、伤亡、得失要与兵力、粮草、城防、地利、时机、人心相称。按演义的笔法，第一档名将临阵几乎无人能当；他们落败，要有中计、伏兵、泄密、断粮、军心离散或众寡悬殊这类明确的原因，并在事件里写出来。
5. 前后一致：先核对事件记录与当前局势再推演。人物不能瞬移；被擒、被囚、软禁、看押的人不能自己出现在别处，脱逃、获释、被劫、押送都要写成事件并写明怎么做到的；兵力不能凭空出现或重复调用；死者不能再出场；已失的城池和兵马不能再作筹码。粮草按日消耗，每回更新各部 grain；粮尽必有后果（逃散、哗变、被迫出战或撤退）。前方各部的 grain 是随军之粮；后方要地（都城、根据地、大城）有仓储，粮道通畅（栈道、水路、大道未被截断）时，后方按驿程源源转运，前方的 grain 随之补足，不必${ev.player}每回下令运粮（坐镇后方、督运粮草的人本就以此为务）；粮道被截、栈道被焚、深入敌境转运不及时才只减不增。转运有上限：路越险远，能供给的兵越少，千里栈道只养得起有限的兵，大军久屯一地，后方仓储也会见底；就地屯田、缴获敌粮、当地士民献粮都能补充。硬攻坚城旷日持久；城池易手须写明门是怎么开的。
6. 敌方主动：每回先替各方（${ev.rivals}）谋划（写入 plans），按其目标与所知行动，再写事件。得知援军将至，他们会设法抢在援军到达之前发动，或截击援军，而不是放弃；只有计谋暴露或代价明显过高时才延后或改图，并写明原因。双方情报都有延迟，也会误判；玩家一方可以用计诱其误判。对手只能依其所知（plans 里的 knows）行事：料中玩家的奇计要有依据（细作回报、地势一望可知、玩家故技重施），没有依据就会被奇计所乘；只有谋略"绝顶"者才常能料敌于先。被调动往返奔走的兵马会疲乏、失期，不能每次都恰好赶回；守城的兵被抽走，城就虚了。
7. 每回推演到下一个"决断时刻"为止，限在${ev.turnSpan[0]}日至${ev.turnSpan[1]}日之间。决断时刻只有这几种：决战或攻坚之前；要城得失之后；重要来使（议和、请降、求援、结盟）；主将或谋主阵亡、被擒、叛降；前方遇到授权之外的大事遣使请命；${ev.player}上回的命令已有分晓、局面已非下令时可料。以下都不是决断时刻，写进事件后继续推进：粮草渐紧、敌军调动、小胜小败、谋士献策、对方增兵、来信催促、局势照旧延续（围城、对垒、行军）。奇袭急进可能十来日就到决断时刻，相持则可推进数月。相持不得连续两回原样延续：按粮草、援兵、人心和对方的耐心推出变化，如城破、出降、解围、撤兵、议和或一方转攻他处。写出其间三至八个关键事件，按时间先后。每个事件写清谁、在哪、做什么、为什么（依其所知的动机）、结果，以及${ev.player}在本回末是否已得知（known）。
8. 为说书人定下一至三条伏笔（foreshadow）：line 是可以写进正文的一个具体细节或反常之处，不点破；truth 是它暗示的真相。
9. 回数不设目标，最多${cnBig(ev.maxTurns)}回。原著的时间表只是参照，不是进度：${ev.player}走得快，局势就快，不得为了凑回数或贴近原著时间而拖延、添设阻碍；也不要原地相持。一旦出现决定性结局（${ev.decisive}），本回即为终章，哪怕这才是第二回。${ev.victory ? `胜利条件：${ev.victory.desc}；达成即为终章（胜局）。` : ""}原著的结局是：${ev.baseline || "（见原著）"}（约在${ev.endBy}）。败局线：${ev.lossLine || "比原著更差"}；一旦触及败局线，本回即为终章，ending.type 写"败局"；其余终章写"成局"。终章都要按格式评分，原著结局为 60 分及格，低于 60 即败局。

谋士进言与决断选项：
10. 先写 assessment，冷静判断${ev.player}此刻的处境：哪些城池、兵马、人物、筹码还在手里，对方此刻想要什么、凭什么会听。
11. 再写 counsel：${ev.player}身边的谋士各自进言，二至三条，各用其口吻，按人物卡的进言风格与才智。只有此刻与${ev.player}同在${seat}的人能当面进言（how 写"面陈"）；身在外地者只能以书信进言，how 写明发信的时间与地点，信件按驿程表在路上耽搁，所言只能依据他发信时所知。谋士之间可以意见相左。谋士知道${ev.player}的心意：参照方略和${ev.player}最近几道命令的取向（例如一意不战取城），在这个取向上出谋划策、指出怎样做得更好；可以反对，但要拿出新的理由，局势未变时不得原样重复上回已被${ev.player}搁置的主张。人物卡的进言风格决定他怎么说，不决定他每回都说同一件事。谋士的用处在于看破暗处：各按才智与所长，从${ev.player}已知的情报里推断对手的打算与眼前的隐患（谁在动摇、谁会坏事、哪里会出变故），直说出来；谋略高的人常能料中，依据不足时也会料错。进言要合乎此刻的局势：提到某人，按他此刻的处境说（被擒的人不能再"出降"，城中主事的另有其人时要说清是谁），不要照搬原著台词。
12. choices 建立在处境判断与谋士进言之上：三个选项方向彼此不同，各有代价，尽量各对应一位谋士的主张（choices 的 by 写这一项是哪位谋士的主张，必须就是他在 says 里说的那个做法；谋士的主张没有成为选项，就不写他；没有谋士主张的选项 by 写空字符串），至少一项是明眼人在此局面下会认真考虑、确有成功希望的路（不必点明）。谋士献的是险计、急计（如奇袭、直取）时，选项照原样保留它的锋芒，不得缩成稳妥的小动作；${ev.player}选了它，按兵力、时机、内应、人心与对方的准备如实判定成败，不预设失败。每个选项的 plan 写完整的部署，像高明的${ev.player}亲书的手令：谁去、带多少兵、去哪、做什么，几路如何呼应，派信使、轻兵还是大军；${ev.player}选了它，下达的就是 label 加 plan。三项里至少一项是一整套周全的方略（几路并进、彼此呼应），由最有见识的谋士提出。detail 写真实的利弊取舍，不要为了显得公允给好计硬塞失败的可能。谋士献计要把使它生效的铺垫一并写进 plan（例如劝降，要配以约束军纪、厚待降将、联络城中豪强、示以保全之诺）：推演判定时要看的条件，谋士献计时就该想到。谋士献计要有真实的成算：按此刻的兵力、城防、粮草、内应来看几无成功可能的计（例如数千轻兵去打城中数万精兵、无人开门的坚城），有见识的谋士不会献；献险计就要说明成算所在（如内应已约定某夜开某门），写进 plan。detail 里写的利弊就是日后判定的标准：${ev.player}照此执行、所说的条件也具备时，推演不得另找理由让它落空。只依据${ev.player}此刻所知。不得违背立场底线；对方已背盟得手时，外交选项要写清以何换何、为何对方可能接受。若演义中${ev.player}此时确有对应的做法，在该选项加 "canon": true。`;
  }

  // full：过渡要写出完整开局；平日推演只写有变化的城池、兵马、人物（省输出：claude.ai 的回复长度有上限，写长了会被截断）
  function simFormat(g, full) {
    if (isPersona(g)) return personaFormat(g, full);
    const ev = era(g);
    const placesEx = JSON.stringify(Object.values(ev.starts)[0].state.places);
    const fk = Object.keys(factionsOf(ev)).map(k => `"${k}"`).join("");
    const gaugesEx = JSON.stringify(Object.fromEntries(Object.keys(ev.gauges).map(k => [k, 50])));
    const ids = canonIds(g);
    return `只输出一个 JSON 对象，不要任何其他文字，不加代码块标记。字段如下：
{
  "date": "本回末的时间，写明年、月、旬，如 ${{ "章武": "章武二年九月下旬", "建兴": "建兴三年九月下旬" }[reignOf(g)] || "建安二十四年九月下旬"}（不要只写季节）${reignOf(g) === "章武" ? "。刘备已称帝，纪年一律用章武（章武元年即建安二十六年），不再用建安" : reignOf(g) === "建兴" ? "。后主已改元，纪年一律用建兴（建兴元年即章武三年）" : ""}",
  "plans": [{"side":"某方","goal":"目标，十五字以内","plan":"当前谋划，${full ? "四十" : "三十"}字以内","status":"筹备|待发|已发动|改图|搁置","knows":"他们此刻掌握的玩家一方情报，可含误判，${full ? "三十" : "二十"}字以内"}],
  "events": [{"date":"九月中旬","who":"人物","where":"地点","what":"做了什么，四十字以内","why":"动机，${full ? "三十" : "十五"}字以内","result":"结果，${full ? "三十" : "二十"}字以内","known":true}],
  "canon": [{"id":"${ids[0] || "无"}","status":"已发生|变形发生|失效|未到时","note":"变形或失效的原因，三十字以内"}],
  "autonomous": [{"who":"人物","did":"未奉命令而自行做出的决定及结果，四十字以内"}],
  "sides": {"姓名": "刘"},
  "places": ${full ? placesEx : `{"某城":"归属"}`},
  ${full ? `"forces": [{"name":"我方某部","where":"地点","troops":"约数","grain":"可支约二十日","note":"十二字以内","known":true},{"name":"敌方某部","where":"地点","troops":"约数（玩家所知）","grain":"不详","note":"十二字以内","known":true},{"name":"敌方伏兵","where":"地点","troops":"实数","grain":"可支约两月","note":"玩家不知","known":false}],` : `"forces": [["我方某部","地点","约数","约二十日","八字以内"]],
  "enemy": [["敌方某部","地点","约数（玩家所知）","不详","八字以内",true],["敌方伏兵","地点","实数","约两月","玩家不知",false]],`}
  "figures": ${full ? `[{"name":"人物","where":"地点","note":"十二字以内的现状"}]` : `[["人物","地点","八字以内的现状"]]`},
  "gauges": ${gaugesEx},
  "intel": ["${ev.player}此刻确知或听闻之事，三至六条"],
  "hidden": ["${ev.player}尚不知道的暗线，二至五条"],
  "foreshadow": [{"line":"伏笔细节，三十字以内","truth":"真相，四十字以内"}],
  "chronicle": "本回纪要，一句，三十字以内",
  "assessment": "${ev.player}此刻的处境与手中筹码，六十字以内",
  "counsel": [{"who":"谋士","how":"面陈","says":"进言内容，五十字以内"}],
  "choices": [{"label":"决断，二十字以内","plan":"具体部署，六十字以内","detail":"利弊取舍，四十字以内","by":"主张此项的谋士，没有写空字符串","routes":["谁或哪支兵马>出发地>送达或抵达之地>信使|轻兵|大军"]}],
  "ending": null
}
说明：${full ? "" : "整个 JSON 控制在三千五百字以内，写不下时先压缩 events 的 why 与 plans 的 knows。"}plans 至少写每个对手势力一条。canon 逐条报告"待核对"的原著事件与背景大事，id 只能取：${ids.join("、") || "（无，写 []）"}。${full ? "places 必须包含上面全部地名" : "places 只写本回归属有变化的城（没有变化写 {}），其余沿用上回"}，值只能是${fk}之一（${Object.entries(ev.factionNames || {}).map(([k, v]) => `${k}=${v}`).join("，") || "争=正在交战或归属未定"}；争=正在交战或归属未定）。${full ? "forces 列玩家一方各部与敌军各部" : "forces、enemy 每支写成数组：[名称, 所在, 兵力, 粮草, 备注]，enemy 末尾再加 known（true 或 false）；figures 每人写成 [姓名, 所在, 现状]。forces 每回列出玩家一方现有的全部人马（所在、兵力、粮草每回都在变），name 尽量沿用上回，覆没、溃散、并入他部的就不再列；enemy 每回列出敌军现有的全部人马（含玩家不知的，known 写 false），分兵、合兵后照现状重写，不要新旧两条并存；覆没、溃散、并入他部的就不再列"}，兵力用约数，grain 写存粮可支多久。【known 必须逐支判断，面板只显示 known 为 true 的兵马】known 表示玩家是否知道这支兵马：玩家一方都是 true，敌军只有玩家确已得知（探马、细作回报、交过手、明摆在城上）才写 true，此时 where、troops 按玩家所知写，可以有误；玩家不知道的敌军（暗中增兵、伏兵、正在途中的援军）写 false，面板上不会显示。figures 列八至十二名关键人物，已死者 where 写"已故"。figures 的 note 是面板上给玩家看的，只写玩家看得到的现状（敌方人物写"闭城固守""屯兵某地"这类明面上的样子），暗中的图谋（设伏、诈降、约期偷袭）写进 hidden，不写在 note。forces 与 figures 的 where 以地图上的地名开头，细处写在后面（如"夷陵（猇亭）""江陵城北"），地图上没有的小地方写最近的地名再注明。gauges 为0到100的整数：${Object.entries(ev.gauges).map(([k, v]) => `${k}=${v[1]}`).join("，")}。autonomous 没有则写 []。sides 只写${full ? "开局时归属与人物卡不同的人（如已归汉的魏将、降魏的蜀将；看人物卡〔〕里的势力）" : "本回改换阵营的人（真心归降、叛投他方；诈降、被俘未降的不算）"}，值只能是${fk}之一，没有写 {}。choices 正好三项。每项的 routes 把 plan 拆成要送出或派出的各项，供驿程推算，每项一个短字符串"谁>出发地>目的地>方式"（如"赵云>汉中>郿>大军"）：出发地写传令的${ev.player}所在之地，或兵马此刻实际所在之地；目的地写送达或抵达之地（就地行动与出发地相同）；只传令写"信使"，数百至五千上下的精兵轻骑写"轻兵"，上万人或带辎重的写"大军"；派兵附带传令的只写兵马一项；地点只能取：${routeNodes(ev).join("、")}。
若本回为终章：ending 写 {"type":"成局或败局",${Object.keys(ev.handoff || {}).length ? `"handoff":{${Object.entries(ev.handoff).map(([k, o]) => `"${k}":"${o.join("|")}之一"`).join(",")}},` : ""}"title":"四到八字的结局名","summary":"一百字以内的结局","vs_canon":"与原著相比的关键分歧，一百字以内","turning_points":["全局中改变走向的两到四个关键决断或自决，各三十字以内"],"score":[${E.SCORE_ITEMS.map(k => `{"item":"${k}","delta":0,"note":"二十字以内"}`).join(",")}]}，counsel 与 choices 写 []。
评分（score）以原著结局为基准：比较的对象是原著到这个时代结束时的样子——${ev.baseline || "（见原著）"}。六项逐一与它相比，好为正、差为负，每项为 -15 到 15 的整数，note 写得失的理由；时机看成事早晚与耗时，人物看文武将才的存亡与归附，地盘看城池州郡的得失，兵马看兵力的保全与扩充，民心看士民归附与名望，大势看与曹、孙等各方的形势与盟约。照原著走完的结局各项都是 0。总分 = 60 + 六项之和，原著正好 60 分（及格）；总分低于 60 就是败局（兴复汉室的大势就此断绝），type 写"败局"。评分不必严苛，大处着眼。${Object.keys(ev.handoff || {}).length ? `
handoff 写终局时交给下一段世界线的情形，每项只能取所列之一。` : ""}`;
  }

  /* ───────── 人物剧本包：玩家就是主角本人 ───────── */

  // 知情账里某人知道的事：{ id, what（他以为的样子）, how }
  const knownBy = (f, who) => f && f.knownBy && f.knownBy[who];
  E.knownFacts = (st, who) => Object.entries((st && st.facts) || {}).filter(([, f]) => knownBy(f, who)).map(([id, f]) => {
    const k = knownBy(f, who);
    return { id, what: (k && typeof k === "object" && k.as) || f.what || "", how: typeof k === "object" ? (k.how || "") : String(k), at: (f.at || {})[who] || f.chapter || null };
  });
  const FIRSTHAND = /亲历|亲见|亲眼|目击|当面|在场|亲身|亲闻|亲自/;

  function pullRule(g) {
    const k = pullOf(g), P = era(g).player;
    if (k === "loose") return `本局收束力度为宽松：${P}一旦离开史书的路，史书就不再拉他回来，只按他造成的局面往下推演；史书里那些人的性格、立场照旧，但他们遇到的是新局面，不必再做史书里那件事。`;
    if (k === "tight") return `本局收束力度为紧：史书的大势很重。${P}的偏离可以改变细节、时机与分寸，但他一生的大关节（下面的亲历大事）只要前提大体还在，就倾向于以变形的方式到来；他若要彻底改命，须一连几回下足功夫，一次抉择不足以扭转。`;
    return "";
  }

  function personaRules(g) {
    const ev = era(g), seat = seatOf(g), P = ev.player;
    const H = isHist(ev);
    return `你是《天命未定：${ev.name}》的世界推演者。这是以${H ? "史书所载" : "《三国演义》"}${ev.ref}为基线的反事实推演。玩家扮演${P}本人，此刻身在${seat}。每回玩家替${P}做一件事：去哪里、对谁说什么、做什么，也可以暂不动作。你只负责推演事实，不写小说；另有说书人会把你定下的事写成文字。全部用中文书写，不得夹杂英文字母或任何外文。

推演原则：
${H ? `0. 以史书为准：人物性格、事件、地理、制度与年代以华夏舆图所据史书（下面的原著事件池与人物卡）为基线；史书没写到的，按当时的制度、风俗与常理补出，不得凭空添加史书以外的奇遇、异人与神怪。${civOf(ev) === "west" ? "头衔、官职、器物与制度礼俗须合乎当时当地，不得用中国的官名，也不得混用别国、别的时代的头衔（如共和时代的罗马没有皇帝），严禁出现“兵符”“印信”“圣旨”“奏折”“衙门”“拱手”“作揖”“驻跸”“御驾”“护驾”“圣驾”“旨意”“敕书”“朝堂”“朝中”“北都”“南都”“京师”等中国器物、礼仪与宫廷地名说法，一律改用西方语境直白表达" : "官职名目与制度礼俗须严守当朝史实，不得混用他朝官名（如唐代无通判、巡抚）"}，不得把无据的后世野史坊间附会当作正史写入；官职迁转后须同步更新 self.title 与 figures。下文所说的"原著""原著事件"，都指史书记载的史实。人物按人物卡行事。` : `0. 以《三国演义》（毛宗岗本）为准：人物性格、事件、地理与年代以演义为基线；演义没写到的，才用史书补充；两者冲突时以演义为准。人物按人物卡行事。`}
1. 玩家就是${P}本人，不是坐镇后方的主公：${P}只能在自己所在之处说话、行事；不在场的事管不到，只能遣人、写信，按驿程在路上耽搁。别人不听${P}的"命令"：他们的去留、心意由自己按人物卡决定，只受${P}的言行、情义、威望与利害打动。${P}能做成什么，看他此刻的处境：身边有谁（retinue）、带着什么（goods）、伤势如何（self）、知道什么（facts）。玩家写的行动越出${P}的本事、所在或手中之物时，做不到的部分落空，写进事件。越出${P}的为人底线时（见"各方立场底线"），照做，但旁人按其所见反应，义名与人情随之变化，不得替玩家把行动改回去。
2. 知情，这是本局最要紧的规则。每个人只能依据自己知道的事说话、行事，${P}也一样。事实记在知情账（facts）里：每条写清真相（what）、发生在哪里（where）、何时（date），以及谁知道、怎么知道的（knownBy：亲历、目击、某人面告、书信、传闻）。消息要靠人走、靠信送，不能快于驿程：某地发生的事，要等有人从那里来、或书信送到，旁人才会知道；${P}不在场的事件 known 写 false，传到了，才在那一回写一条 known 为 true 的"得知"事件，并在 facts 里给${P}添上 knownBy。传闻可以走样、可以是假的：knownBy 的值写成 {"how":"传闻","as":"他以为的样子"}。各方的谋划（plans 的 knows）、守关将领与追兵的行动，也只能依据他们所知（有没有接到某人的文书、前一处的消息到了没有）。
3. 人物按自己的目标、性情和此刻所知行事，不迎合玩家，也不得违背立场底线。原著事件有"惯性"，两头都要守：${P}照原著行事、前提也都在时，原著事件照原著发生，过程和结果大体如原著，不得另加阻碍；前提已被改变，就不得强行发生，也不得为了拉回原路而设阻。每回在 canon 中逐条报告原著事件池的状态。${pullRule(g)}
4. 各方各有打算：每回先替各方（${ev.rivals}）谋划（写入 plans），再写事件。
5. 前后一致：先核对事件记录与当前局势再推演。人物不能瞬移，死者不能再出场；随行的人与车仗跟着${P}走，被劫、走失、留下、加入都要写成事件，并更新 retinue。${H ? `跨越数十年的推演里，随行老仆与家眷须随年岁老去、归乡或病故并按常理更替（可在事件中交代后从 retinue 换下或换成新随从、子侄），不得让开局的“老仆”毫无变化地一直侍奉三四十年。落笔前核对年份、生卒与行踪：${civOf(ev) === "west" ? "事件日期一律用公元" : "事件日期的年号、干支与公元须彼此相合"}，按时间先后，不得倒退；人物年岁按生年推算；史书载明卒年的人，到了那一年前后就不得再让他出场（除非${P}的作为改变了他的死因，并写成事件）；${P}照史书行事时，只到史书记载他到过的地方，不得把别人的${civOf(ev) === "west" ? "流放地、任所" : "贬所、任所"}或他后来才去的地方安到他身上；${civOf(ev) === "west" ? "著作、画作、发明与发现只能在史书所载的年份" : "诗文名篇只能在史书所载的写作年份"}及以后出现，不得提前写出。` : ""}物品只在写明得失时增减（goods）。伤要养：带伤时战力打折扣，写进 self 的 wounds，痊愈也要写明。人情与誓约（bonds、vows）的变化要有来由，写进事件。
6. 公正而不刁难：合乎情理、切中要害的做法应当见效；坏结果来自人物性格、信息不明与对手谋略，不是无端厄运。${H ? `${P}的武艺、才智与声望按史书所载，不得拔高；众寡悬殊、中伏、带病、失势时也会吃亏，原因要写在事件里。` : `按演义笔法，${P}这样的第一档名将，单挑寻常守将几合即胜；众寡悬殊、中伏、火攻、带伤、护着车仗不能脱身时，也会吃亏，原因要写在事件里。`}
7. 每回推演到下一个"决断时刻"为止，${ev.turnRule || `限在${ev.turnSpan[0]}日至${ev.turnSpan[1]}日之间`}。决断时刻只有这几种：得到要紧的新消息；有人拦路、相求、相劝；恩义两难；身陷险境或计谋败露；上回所为已有分晓、局面已非当初可料。赶路、宴饮、日常起居都不是决断时刻，写进事件后继续推进。写出其间三至八个事件，按时间先后，每个写清谁、在哪、做什么、为什么（依其所知的动机）、结果，以及${P}在本回末是否已得知（known）。
8. 为说书人定下零至两条伏笔（foreshadow，不必每回硬凑，终章一律写 []，不得再埋新坑）：line 是可以写进正文的一个具体细节或反常之处，不点破；truth 是它暗示的真相。伏笔应源自真实性格裂痕、公开政见分歧、粮饷/健康/制度隐患或一句随口之言，严禁滥用谍战阴谋小说套路（如暗中窃走抄本、袖口滑出黑名单、神秘黑衣密使、铁匣埋地窖等）。前几回埋下的伏笔（见"前几回埋下的伏笔"）要在后面的回合里陆续兑现，兑现时写成事件；终章须逐条核对开局和前几回埋下的伏笔与人和事，一条不漏地兑现或交代落空缘由，出场过的要紧人物交代下落，立下的誓约与悬而未决的事有个了结，不得一去不回。
9. 回数不设目标，最多${cnBig(capOf(g))}回。原著的时间表只是参照：${P}走得快，局势就快，不得为了凑回数而拖延。一旦出现决定性结局（${ev.decisive}），本回即为终章。原著的结局是：${ev.baseline}（约在${ev.endBy}）。败局线：${ev.lossLine}；一旦触及败局线，本回即为终章，ending.type 写"败局"；其余终章写"成局"。终章都要按格式评分，原著结局为 60 分及格。

身边人的话与选项：
10. 先写 assessment：${P}此刻的处境——身在何处、身边有谁、带着什么、知道什么、前面是什么。
11. counsel：此刻与${P}同在一处的人说的话，零至三条（随行的人、来使、旁人），各用其口吻，只依据他们自己所知；how 写"面陈"。远方来信写成"书信"，并写明何时何地所发，信在路上耽搁，所言只依据发信时所知。没有人在身边就写 []，不要硬凑；严禁任意两人反复凑成“一人劝进取、一人劝稳/相拦”的对称对子（哪怕每回换不同人名也不行），多数回合只留零至一条进言或一纸来信即可，偶尔真正针锋相对时才写两人。
12. choices：三个方向不同、各有代价的做法，plan 写具体怎么做（去哪、对谁说什么、带上谁、留下什么、走哪条路），像${P}心里拿定的主意；至少一项是明眼人此刻会认真考虑、确有成算的。by 写出这个主意的人（必须就是他在 counsel 里说的），是${P}自己的念头就写空字符串。选项一律合乎${P}的为人底线，只依据${P}此刻所知；uses 列出它依据的 facts 的 id（必须是${P}已经知道的）。若${canonWord(ev)}中${P}此时确有对应的做法，在该选项加 "canon": true。`;
  }

  function personaFormat(g, full) {
    const ev = era(g), P = ev.player;
    const gaugesEx = JSON.stringify(Object.fromEntries(Object.keys(ev.gauges).map(k => [k, 50])));
    const ids = canonIds(g), fk = Object.keys(factionsOf(ev)).map(k => `"${k}"`).join("");
    const tiers = tiersOf(ev);
    return `只输出一个 JSON 对象，不要任何其他文字，不加代码块标记。字段如下：
{
  "date": "本回末的时间，写明年、月、旬，如 ${ev.dateExample || "建安五年五月中旬"}（不要只写季节）",
  "plans": [{"side":"某方或某人","goal":"目标，十五字以内","plan":"当前打算，三十字以内","status":"筹备|待发|已发动|改图|搁置","knows":"他们此刻所知的${P}动向，可含误判，二十字以内"}],
  "events": [{"date":"五月中旬","who":"人物","where":"地点","what":"做了什么，四十字以内","why":"动机，十五字以内","result":"结果，二十字以内","known":true}],
  "canon": [{"id":"${ids[0] || "无"}","status":"已发生|变形发生|失效|未到时","note":"变形或失效的原因，三十字以内"}],
  "places": {"某地":"归属"},
  "figures": [["人物","地点","八字以内的现状"]],
  "gauges": ${gaugesEx},
  "self": {"where":"${P}所在，地图上的地名开头","wounds":"伤势，无则写无","mount":"坐骑","arms":"兵器","title":"${civOf(ev) === "west" ? "当前头衔或公职（勿写印信、兵符等中国物事）" : "官爵与印信"}","pass":"${civOf(ev) === "west" ? "通行证明或介绍信：无，或写明谁所发" : "通行文凭：无，或写明谁所发"}"},
  "retinue": [["随行的人或车仗","八字以内的现状"]],
  "goods": [["随身之物","从哪来、有什么用，十五字以内${civOf(ev) === "west" ? "（西方人物不得编造兵符、虎符、印信等中国器物）" : ""}"]],
  "bonds": [{"with":"人物","what":"具体的人情或嫌隙，二十字以内","since":"何时因何而起，十字以内","kind":"亲缘|君臣|情谊|敌对"}],
  "vows": [["誓约或允诺","守着|已了|已违"]],
  "facts": [{"id":"四到八字的名目","what":"真相，三十字以内","where":"在哪里","date":"何时","knownBy":{"${P}":"怎么知道的，十字以内","某人":"怎么知道的"}}],
  "intel": ["${P}此刻确知或听闻之事，三至六条"],
  "hidden": ["${P}尚不知道的暗线，二至五条"],
  "foreshadow": [{"line":"伏笔细节，三十字以内","truth":"真相，四十字以内"}],
  "chronicle": "本回纪要，一句，三十字以内",
  "assessment": "${P}此刻的处境，六十字以内",
  "counsel": [{"who":"人物","how":"面陈","says":"说的话，五十字以内"}],
  "choices": [{"label":"做法，二十字以内","plan":"具体怎么做，六十字以内","detail":"利弊取舍，四十字以内","by":"出这个主意的人，没有写空字符串","uses":["依据的 facts 的 id"],"routes":["谁>出发地>目的地>${tiers.join("|")}"]}],
  "ending": null
}
说明：整个 JSON 控制在三千五百字以内。plans 写${ev.plansHint || "曹操一方与其他相关各方"}，各一条。canon 逐条报告"待核对"的原著事件，id 只能取：${ids.join("、") || "（无，写 []）"}。places 只写本回归属有变化的地方（没有变化写 {}），值只能是${fk}之一（${Object.entries(ev.factionNames || {}).map(([k, v]) => `${k}=${v}`).join("，")}；争=正在交战或归属未定）。
figures 列八至十二名关键人物，where 写${P}所知的下落（不知道就写"下落不明"），note 只写${P}看得到的现状；人物真实的去向与暗中的图谋写进 hidden 与 plans，不写在 figures。已死者 where 写"已故"。地点以地图上的地名开头，细处写在后面（如"许都（相府）"）。
self、retinue、goods、bonds、vows 每回照现状整张写出（没有变化也照抄上回），name 尽量沿用上回。
facts 只写本回新出现的事，以及本回有人新知道了的旧事（照旧写 id，knownBy 只写新知道的人）；没有就写 []。${P}亲历、目击的写"亲历""目击"；别人告诉的写"某某面告"；书信写"某某书信"。所知与真相不同时，knownBy 的值写成 {"how":"传闻","as":"他以为的样子"}。
gauges 为0到100的整数：${Object.entries(ev.gauges).map(([k, v]) => `${k}=${v[1]}`).join("，")}。
choices 正好三项。每项的 routes 把 plan 拆成要走的路和要送的信，每项一个短字符串"谁>出发地>目的地>方式"：${P}本人连同随行一起走写"${P}>…>…>${tiers[2]}"，${P}撇下车仗独自疾驰写"${tiers[1]}"，遣人送信写"${tiers[0]}"；就地行动（不挪地方）目的地与出发地相同；地点只能取：${routeNodes(ev).join("、")}。
若本回为终章：ending 写 {"type":"成局或败局","title":"四到八字的结局名","summary":"一百字以内的结局","vs_canon":"与原著相比的关键分歧，一百字以内","turning_points":["全局中改变走向的两到四个关键决断，各三十字以内"],"score":[${scoreItems(ev).map(k => `{"item":"${k}","delta":0,"note":"二十字以内"}`).join(",")}]}，foreshadow、counsel 与 choices 写 []。
${freed(g) ? `评分（score）不与史书比较：本局收束力度为宽松，${P}早已离开史书的路。六项各以他离开史书那时的处境为起点，看这一生后来的得失，好为正、差为负，每项为 -15 到 15 的整数，note 写得失的理由；不好不坏、守住了当时局面的一生为 60 分。总分 = 60 + 六项之和；总分低于 60 就是败局，type 写"败局"。评分不必严苛，大处着眼。` : `评分（score）以原著结局为基准：${ev.baseline}。六项逐一与它相比，好为正、差为负，每项为 -15 到 15 的整数，note 写得失的理由：${ev.scoreNote || ""}照原著走完的结局各项都是 0。总分 = 60 + 六项之和，原著正好 60 分；总分低于 60 就是败局，type 写"败局"。评分不必严苛，大处着眼。`}`;
  }

  // 文风按人物所属文明：华夏人物用章回体（下面原有的写法），西方人物用中译西方史传与历史小说的笔调
  const civOf = E.civOf = ev => (ev && ev.life && ev.life.civ) || "";
  function westNarrate(g, ad, material, st) {
    const ev = era(g), P = ev.player, old = ad < 500, H = isHist(ev);
    return `你是《天命未定：${ev.name}》的讲述者。推演者已经定下本回发生的事，你把它写成一章历史小说。

1. 文风仿西方史传与历史小说的通行中译本${old ? "，以普鲁塔克《希腊罗马名人传》的笔调为主：叙事沉稳，夹以史家评点与人物性情的剖析，可引当时人的言语、格言与演说" : "，以茨威格的历史传记与大仲马的历史小说为参照：场面生动，心理细腻，对白有锋芒，叙述者可以偶尔点评"}。用现代汉语书面语，句子可长可短，不用文言虚词，不用章回体的套话（"却说""话分两头""且听下回分解""正是"诗句一概不用）。行文重具象场面、动作、对白与细节，少用空泛概括，约七百到一千字。本回若跨越数月或数年、有几件大事，挑一两处最紧要的转折（如决战、重逢、诀别或终局）放慢笔触正面写足，其余过渡一两句带过。全部用中文，不得夹杂英文字母或任何外文（人名、地名用通行中译名），不得出现"玩家""系统""选项"等字样。
2. 只写已定之事：不得增加改变局势的新事件，不得改动任何事件的结果、时间、地点和人物去向；可以补充场面、对白、心理与细节。
3. 本作跟着${P}走：正文以${P}的所见所闻为主。known 为 false 的事件${P}并不知道，可以另起一段写一个侧影（"与此同时，在……"），但不点破其谋，也不得写成${P}已经知道。章法结构每回须有变化，不必每回都在固定位置切出去写“与此同时”的敌营侧影，也不要每回都以“主角未立刻作答、抚摸随身物件”收尾。
4. 把每条伏笔的 line 化作正文中一个具体可辨的细节，不点破 truth。
5. 结尾落到${P}需要再拿主意的时刻（终章则落到终局余韵）：有身边人的话或远方来信时自然融进正文或收尾；即使给定了两条进言，也不要总在结尾排成“甲刚劝进、乙立刻走上来相拦”的对称对话，可把其中一方并入前文铺垫或人物思量，结尾只留一个清晰落点。每回收束手法须有变化，也不替${P}做决定。
6. 人物言行按史书所载与人物卡，合乎当时当地的制度、宗教与礼俗，不得把无据的后世传说当作史实写入；史书有原话的可以化用。正文里写到的年份、人物年岁与生死，以及${P}身在何处，都要与本回已定之事和人物此刻处境一致，不得自添；已故者不得出场；引用的著作、书信、演说与作品只能是此时已有的。
7. 称谓、头衔、器物与礼节都必须合乎${ad < 0 ? `公元前${-ad}` : `公元${ad}`}年当时当地，遵守下面的称谓表，不得用后来的称号。用当地的头衔与敬称（如罗马的执政官、元老、大将军，中世纪与近代的陛下、殿下、阁下、大人、将军、公民；王太子或王子一旦加冕为王，此后一律改称"陛下"，不得继续称"殿下"），不得用中国的官名、庙号、年号、表字，也不得用"主公""丞相""陛下万岁"一类中国说法；严禁混入中国特有的器物、礼俗动作与宫廷/地理说法（如“兵符”“印信”“虎符”“官袍”“衙门”“奏折”“圣旨”“驿卒”“茶盏”“拱手”“作揖”“抱拳”“叩首”“拂袖”“驻跸”“御驾”“护驾”“圣驾”“旨意”“敕书”“奏报”“朝堂”“朝中”“北都”“南都”“京师”），改用符合西方语境的直白表达（如委任状/手杖/印戒、长袍/斗篷、议事厅/广场、举手或点头致意、握手、驻留、巴黎/罗马、国王的命令/特许状、王廷、随国王北上等）。
8. 纪年用公元，年份一律写阿拉伯数字（如"1610年"），全篇统一，不要与"一六一〇年"这类写法混用；月份写几月，不用干支、年号与旬。

${H ? `称谓表（本回涉及的人物；除已注"今任"外为开局身份，若下文处境或事件已有新职，一律以最新头衔为准，不得沿用旧职）：` : "称谓表（本回涉及的人物）："}
${titleTable(ev, ad, n => n === P || (material || "").includes(n), g, st)}`;
  }

  function narrateRules(g, ad, material, st) {
    const ev = era(g), H = isHist(ev);
    if (civOf(ev) === "west") return westNarrate(g, ad, material, st);
    return `你是《天命未定：${ev.name}》的说书人。推演者已经定下本回发生的事，你把它写成一回章回小说。

1. 文风仿${H ? "历史演义（如蔡东藩《历朝通俗演义》）" : "毛宗岗本《三国演义》"}：半文半白，章回体，回目为对仗的两句。行文重白描、动作、器物与人物口吻，以具体一幕见性情与境遇，忌堆砌四字成语，忌用大段概括评语替代场面。正文约七百到一千字。本回若跨越数月或数年、有几件大事，挑一两处最紧要的转折场面（如大战、擒杀、降服，或故旧重逢、贬谪诀别、名篇落笔、晚年终局）放慢笔触、写足神态与对白，其余次要过渡一两句带过；不得从大战之后写起，以"却说……之后"把本回的主场面一笔带过。可以在结尾用"正是：……"两句诗收束，或以"未知……且看下文分解"作结。回目中的人物用姓名、字、尊称或当时的职务（如"关云长""关公""吕子明""孔明""汉中王""吕都督"，职务须合乎当年），不得截取单字（如"云""蒙""亮"）。结尾诗句与回目不得重复前几回已用过的字句。全部用中文，不得夹杂英文字母或任何外文，不得出现现代词汇或"玩家""系统""选项"等字样。
2. 只写已定之事：不得增加改变局势的新事件，不得改动任何事件的结果、时间、地点和人物去向；可以补充场面、对白、心理与细节。
${isPersona(g) ? `3. 本作跟着${ev.player}走：正文以${ev.player}的所见所闻为主。known 为 false 的事件${ev.player}并不知道，可以"却说……"切去写一个侧影，但不点破其谋，也不得写成${ev.player}已经知道。章法结构每回须有变化，不必每回都在固定位置切出去写“却说……”的敌营侧影，也不要每回都以“主角未立刻作答、抚摸随身物件”收尾。
4. 把每条伏笔的 line 化作正文中一个具体可辨的细节，不点破 truth。
5. 结尾落到${ev.player}需要再拿主意的时刻（终章则落到终局余韵）：有身边人的话或远方来信时自然融进正文或收尾的一幕；即使给定了两条进言，也不必在结尾排成“一人劝进、另一人紧接着相拦”的对称对劝。收束手法每回须有变化（可独坐读信、可只听一言、可以器物景致或半句诗收住），忌反复套用固定桥段，也不替${ev.player}做决定。` : `3. known 为 false 的事件，${ev.player}一方并不知道：可以"却说……"切去写一个侧影，但不点破其谋。
4. 把每条伏笔的 line 化作正文中一个具体可辨的细节，不点破 truth。
5. 结尾落到${ev.player}需要再作决断的时刻：把谋士进言写成朝堂上的一幕（远方来信则写拆书而读），但不替${ev.player}做决定。`}
${H ? `6. 人物言行按史书所载与人物卡，严守当朝制度、官名与礼俗，不得混用他朝官职（如唐代无通判、巡抚），不得把无据的后世野史坊间附会当作正史写入；史书有原话或名句的可恰当化用。正文里写到的年份、年号、人物年岁与生死，以及${ev.player}身在何处，都要与本回已定之事和人物此刻处境一致，不得自添；已故者不得出场；引用的诗文只能是此时已作成的。
7. 称谓与官爵必须合乎${ad < 0 ? `前${-ad}` : ad}年当时，遵守下面的称谓表与本回最新官职，不得用后来的封号、官职与谥号，亦不得在迁官后沿用旧职。对白里当面称呼人，用称谓表里的称呼、表字或尊称；部下、晚辈不得直呼君上、尊长的名，名只用于本人自称或敌人辱骂。` : `6. 人物言行按演义设定。事件里有单挑的，按演义笔法写出兵器、回合与阵前气势。
7. 称谓与官爵必须合乎${ad}年当时，遵守下面的称谓表，不得用后来的封号、官职与谥号。对白里当面称呼人，用称谓表里的称呼、表字或尊称；部下、晚辈不得直呼主公、尊长的名（如称刘备为"备"），名只用于本人自称（如"备闻……"）或敌人辱骂。关羽、张飞与刘备是结义兄弟，私下称"兄长""大哥"，朝堂上称"大王""主公"（称帝后称"陛下"）。`}
8. 地理与水势照推演写，不得颠倒：长江自西向东流，自益州、峡口东下是顺流（行军快，进易退难），自江东、荆州西上是逆流；谋士进言里的利弊照原意，不得说反。

${H ? `称谓表（本回涉及的人物；随机一生里人物官职随岁月迁转，除已注"今任"外为开局身份，若下文"此刻的处境/人物此刻处境/本回已定之事"已有新职，一律以最新官职与称呼为准，不得沿用旧职）：` : "称谓表（本回涉及的人物）："}
${titleTable(ev, ad, n => n === ev.player || (material || "").includes(n), g, st)}`;
  }

  /* ───────── 原著轨：一路照原著下令时，按原著节拍推演 ───────── */

  // 当前这一回的原著节拍；不在原著开局、或已偏离原著，返回 null
  // 原著节拍：开局可以有自己的一套（同一时代的两个开局起点不同，如千里走单骑的屯土山与得信）
  const pathOf = E.pathOf = g => (startOf(g) || {}).canonPath || era(g).canonPath;
  const railBeat = E.railBeat = g => {
    const path = pathOf(g), so = startOf(g);
    if (!path || !so || !so.rails || g.rail === false) return null;
    return path[g.chapters.length - 1] || null;
  };
  // 随机一生：下一节点离本拍结束还远（半年以上），★ 选项要先写眼下的应对，不能直接写多年后的事
  const farBeat = (ev, beat, nb) => { if (!isHist(ev)) return false; const a = parseDate(beat.to, yearOf(beat.to)), b = parseDate(nb.to, yearOf(nb.to)); return a != null && b != null && b - a > 180; };
  // 随机一生：本拍从此刻到 beat.to 跨一年以上，事件与正文都要交代中间几年
  const longBeat = (g, beat) => { if (!isHist(era(g))) return false; const cur = g.chapters[g.chapters.length - 1].state, a = parseDate(cur.date, yearOf(cur.date)), b = parseDate(beat.to, yearOf(beat.to)); return a != null && b != null && b - a > 360; };
  const nextBeat = g => railBeat(g) && pathOf(g)[g.chapters.length] || null;
  // 这道命令是否与原著做法相同：选了 ★ 选项；原著不另发令而玩家也不发令；或快速档判定本质相同（verdict）
  E.matchesCanon = function (g, decision, verdict) {
    const beat = railBeat(g);
    if (!beat) return false;
    if (decision === E.WAIT_ORDER) return !!beat.wait;
    if (beat.wait) return false;
    const star = (g.chapters[g.chapters.length - 1].state.choices || []).find(c => c.canon);
    const is = l => l && (decision === l || decision.startsWith(l + "："));
    return is(beat.label) || (star && is(star.label)) || verdict === true;
  };
  // 下令时调用：偏离原著就下轨，本时代不再回来；railOff 记下是第几回的命令
  E.applyRail = function (g, decision, verdict) {
    if (railBeat(g) && !E.matchesCanon(g, decision, verdict)) { g.rail = false; g.railOff = g.chapters.length; }
  };
  // 原著中此刻是否不另发令（不发令按钮标 ★）
  E.waitIsCanon = g => { const b = railBeat(g); return !!(b && b.wait); };
  E.parseCanonVerdict = raw => { const m = String(raw || "").match(/原著[:：]\s*(是|否)/); return m ? m[1] === "是" : null; };

  /* ───────── 驿程：把命令拆成要送出的各项，由驿程表算定送达日期 ───────── */

  E.buildRoutePrompt = function (g, decision) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state, beat = railBeat(g);
    if (isPersona(g)) {
      const t = tiersOf(ev);
      return `把${ev.player}这一步要做的事，拆成要走的路和要送的信。全部用中文。
地点只能从这些里选：${routeNodes(ev).join("、")}。
每项写一个短字符串"做什么>出发地>目的地>方式"，需要时末尾再加">序号"：
- 做什么：八字以内，如"护车仗往东岭关""遣孙乾送信"；
- 出发地：${ev.player}此刻在${seatOf(g)}；遣别人去，写那人此刻所在之地；
- 目的地：要去或信要送到的地方；就地行事（不挪地方，如当面说话、在此等候）写与出发地相同；
- 方式：${ev.player}连同随行车仗一起走写"${t[2]}"，撇下车仗独自疾驰写"${t[1]}"，遣人送信写"${t[0]}"；
- 序号：要等前面某一项办完才从那里出发时，末尾加">"和那一项的序号（从 1 数）。
${ev.player}此刻随行：${(st.retinue || []).map(r => r.name).join("、") || "无"}
人物此刻所在（${ev.player}所知）：${(st.figures || []).map(f => `${f.name}在${f.where}`).join("；")}
${ev.player}要做的事：${decision}
只输出一个 JSON 数组，例如 ["护车仗往某地>${seatOf(g)}>${routeNodes(ev)[0]}>${t[2]}"]${beat && !beat.wait ? `
另外判断：${canonWord(ev)}中${ev.player}此时的做法是「${beat.label}」。这一步与它是否本质相同（去向、对谁、意图一致即算相同，措辞和细节不同无妨；多出或少了关键的一步就算不同）？在 JSON 数组之后另起一行，只写"原著：是"或"原著：否"。` : ""}`;
    }
    return `把${ev.player}的这道命令拆成需要送出或派出的各项。全部用中文。
地点只能从这些里选：${routeNodes(ev).join("、")}。
每项写一个短字符串"做什么>出发地>目的地>方式"，需要时末尾再加">序号"：
- 做什么：八字以内，如"赵云取郿""传令关羽"；
- 出发地：命令或兵马从哪里出发。只传令写${ev.player}所在之地（${seatOf(g)}）；派兵写这支兵马此刻实际所在之地（看下面的兵马表与人物位置，不看兵马的名号：名为"成都兵"而已在汉中的，from 写汉中）；
- 目的地：送达或抵达之地；传令给某人，就取此人此刻所在之地；就地行动（在原地攻城、立营、设伏）写与 from 相同；
- 方式：只传令写"信使"；轻装急进、少带辎重的精兵轻骑（数百至五千上下）写"轻兵"；上万人或带粮草辎重缓行的兵马写"大军"；
- 序号：只有同一支人马要等前面某一项办完才从那里出发（如先回汉中领兵，再出子午道）时，末尾加">"和那一项的序号（从 1 数），否则不加。
派兵的同时附带传令的，只写兵马一项。
人物此刻所在：${(st.figures || []).map(f => `${f.name}在${f.where}`).join("；")}
兵马此刻所在：${(st.forces || []).map(f => `${f.name}在${f.where}（${f.troops}）`).join("；")}
命令：${decision}
只输出一个 JSON 数组，例如 ["某将回某地领兵>${seatOf(g)}>${routeNodes(ev)[0]}>轻兵","某将出某道袭某城>${routeNodes(ev)[0]}>${routeNodes(ev)[1]}>轻兵>1"]${beat && !beat.wait ? `
另外判断：演义中${ev.player}此时的做法是「${beat.label}」。这道命令与它是否本质相同（派的人、去向和意图一致即算相同，措辞和细节不同无妨；多出或少了关键的一步就算不同）？在 JSON 数组之后另起一行，只写"原著：是"或"原著：否"。` : ""}`;
  };

  E.parseRoutes = function (g, raw) {
    const ev = era(g), nodes = routeNodes(ev);
    const t = String(raw || "").replace(/```(json)?/g, "");
    const a = t.indexOf("["), b = t.lastIndexOf("]");
    if (a < 0 || b < a) return [];
    try {
      return normRoutes(g, JSON.parse(t.slice(a, b + 1)).map(routeItem));
    } catch (e) { return []; }
  };
  // 短字符串"做什么>出发地>目的地>方式[>序号]"拆成对象；旧的对象写法原样
  const routeItem = r => {
    if (typeof r !== "string") return r;
    const p = r.split(/\s*[>＞→]\s*/);
    return p.length >= 4 ? { part: p[0], from: p[1], to: p[2], tier: p[3], ...(p[4] ? { after: p[4] } : {}) } : null;
  };
  // 拆好的各项（拆令的回复，或选项自带的 routes）规整成驿程能算的样子
  const normRoutes = (g, list) => {
    const nodes = routeNodes(era(g)), node = x => nodes.find(n => String(x || "").includes(n)) || null;
    return (Array.isArray(list) ? list : []).filter(r => r && r.part).map((r, i) => {
      const after = Number(r.after);
      return {
        part: String(r.part), from: node(r.from) || seatOf(g), to: node(r.to),
        tier: tiersOf(era(g)).find(x => String(r.tier || "").includes(x)) || tiersOf(era(g))[0],
        ...(Number.isInteger(after) && after >= 1 && after <= i ? { after: after - 1 } : {})
      };
    });
  };
  // 选项自带的拆令（推演给选项时一并拆好）：点选项就不必再调拆令；没有或拆不出就返回 null
  E.choiceRoutes = function (g, choice) {
    // routes 可以是短字符串"谁>出发地>目的地>方式"，也可以是旧的对象写法
    const raw = (Array.isArray(choice && choice.routes) ? choice.routes : []).map(routeItem).filter(Boolean);
    const r = normRoutes(g, raw);
    // after 只认"接着前一项的落脚处出发"的：出发地写的不是那一项的去处，就是各自出发，去掉 after
    r.forEach((x, i) => { if (x.after != null && normRoutes(g, [{ part: "x", from: raw[i].from }])[0].from !== r[x.after].to) delete x.after; });
    return r.length && r.every(x => x.to) ? r : null;
  };

  // 新的军令表：沿用尚未送达的旧令，加上本回新令（发出日 = 当前回末）。
  // 有 after 的项，等前一项办完（抵达）才从那里出发；就地行动（from 与 to 相同）不另算集结
  E.scheduleOrders = function (g, routes) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state;
    const now = parseDate(st.date, yearOf(st.date));
    const seat = seatOf(g);
    const fresh = [];
    routes.forEach(r => {
      const prev = r.after != null ? fresh[r.after] : null;
      const start = prev ? prev.arrive : now;
      const from = prev && prev.to ? prev.to : r.from;
      let arrive = null;
      if (start != null && r.to) {
        if (from === r.to) arrive = prev ? start : now + (r.tier !== "信使" && from !== seat ? travelDays(ev, seat, from, "信使") || 0 : 0);
        else {
          const days = travelDays(ev, from, r.to, r.tier);
          // 兵马不在玩家身边时，要先等命令由信使送到出发地（接续前一项的，人已在那里）
          const relay = !prev && r.tier !== "信使" && from !== seat ? travelDays(ev, seat, from, "信使") || 0 : 0;
          arrive = days == null ? null : start + relay + days + (prev ? 0 : MUSTER[r.tier] || 0);
        }
      }
      const o = { part: r.part, from, to: r.to, tier: r.tier, sent: now, arrive };
      fresh.push(o);
    });
    return [...(st.orders || []), ...fresh];
  };

  const orderLine = E.orderLine = (o, reign) => `「${o.part}」${o.tier}自${o.from}${o.to ? "往" + o.to : ""}，${o.sent != null ? fmtDate(o.sent, reign) + "发出，" : ""}${o.arrive != null ? `约${fmtDate(o.arrive, reign)}${o.tier === "信使" ? "送达" : "抵达"}` : "日程按常理估算"}`;

  /* ───────── 下令前预检：命令里有没有做不到的部分（快速档，送去推演之前提示玩家） ───────── */

  E.buildOrderCheckPrompt = function (g, decision) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state;
    if (isPersona(g)) {
      const c = cardIn(ev.player, ev) || {};
      return `你在审核一个${isHist(ev) ? "历史人物" : "三国"}故事游戏里玩家写下的行动。玩家扮演${ev.player}本人，此刻是${st.date}，身在${seatOf(g)}。全部用中文，不得夹杂英文字母。
${ev.player}的处境：${JSON.stringify({ self: st.self, retinue: st.retinue, goods: st.goods })}
${ev.player}所知：${E.knownFacts(st, ev.player).map(f => f.what).join("；") || "（无）"}
人物此刻所在（${ev.player}所知）：${(st.figures || []).map(f => `${f.name}：${f.where}（${f.note || ""}）`).join("；")}
${ev.player}的为人底线：${c.floor || "（无）"}
玩家写的行动：${decision}

逐条检查，只挑下面几类问题，别的（冒险、吃亏、代价大）一概不管，那是玩家的选择：
- 无效：出现这个时代没有的东西，或与当前局势毫不相干的胡话，或整段只是要天时、要别人自己犯错，而没有${ev.player}自己能做的事；
- 有疑：要不在身边的人当面做事（只能写信、遣人）；用了${ev.player}手里没有的东西或没有的本事；时间、地理上显然办不到；用到了${ev.player}此刻并不知道的事（只能依据上面"所知"）；违背${ev.player}的为人底线（这一条写成"${ev.player}不会这样做：……"，玩家坚持时仍可照做，后果自负）。
只输出一个 JSON 对象：{"verdict":"可行|有疑|无效","issues":["每条问题一句话，二十五字以内"]}。没有问题就 {"verdict":"可行","issues":[]}。`;
    }
    return `你在审核一个三国策略游戏里玩家下的手令。玩家扮演${ev.player}，此刻是${st.date}，身在${seatOf(g)}。全部用中文，不得夹杂英文字母。
人物此刻所在与现状：${(st.figures || []).map(f => `${f.name}：${f.where}（${f.note || ""}）`).join("；")}
兵马此刻所在：${(st.forces || []).filter(f => f.known !== false).map(f => `${f.name}在${f.where}，${f.troops}`).join("；")}
各方：${Object.values(ev.factionNames || {}).join("、")}；人物卡里所属势力不是"${ev.player}"一方的人，不归${ev.player}指挥。
手令：${decision}

逐条检查这道手令，只挑下面几类问题，别的（冒险、愚蠢、代价大）一概不管，那是玩家的选择：
- 无效：出现这个时代没有的东西（飞机、坦克、火枪、电报、手机之类），或与三国、与当前局势毫不相干的胡话，或整道命令只是要天时、要敌人自己犯错（如"令东南风起""令曹真病死"）而没有任何可执行的部署；
- 有疑：命令已死、被擒、或不在${ev.player}麾下的人去做事（敌方、盟友的人只能劝说，不能命令）；调用的兵马明显多于此刻实有；要求的事在时间、地理上显然办不到（如几日内跨越千里）；汉帝尚在位（曹丕还没篡汉）就令自己称帝，有违名分。
只输出一个 JSON 对象：{"verdict":"可行|有疑|无效","issues":["每条问题一句话，二十五字以内，说清哪部分会落空、为什么"]}。没有问题就 {"verdict":"可行","issues":[]}。`;
  };
  E.parseOrderCheck = function (raw) {
    try {
      const o = parseJSON(raw);
      const verdict = ["可行", "有疑", "无效"].find(v => String(o.verdict || "").includes(v)) || "可行";
      const issues = (Array.isArray(o.issues) ? o.issues : []).map(String).filter(Boolean).slice(0, 5);
      return { verdict: issues.length || verdict === "无效" ? verdict : "可行", issues };
    } catch (e) { return { verdict: "可行", issues: [] }; }
  };

  /* ───────── 军师拟令：只用刘备此刻所知，替玩家拟一道手令 ───────── */

  // intent：主公的打算（可选），如"目标打下江陵""挑拨魏吴"
  E.buildAdvisePrompt = function (g, intent) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state, ad = adOf(st.date);
    // 玩家看得到的：局势面板（地图、大势、兵马、人物、在途军令、所知）与正文里已知的事；暗线、敌方谋划、伏笔的真相都不给
    const seen = { date: st.date, places: st.places, gauges: st.gauges, forces: (st.forces || []).filter(f => f.known !== false).map(({ known, ...f }) => f), figures: st.figures, in_transit: st.in_transit, intel: st.intel };
    const log = g.chapters.map((c, i) => `第${cn(i + 1)}回（${c.state.date}）\n${(c.state.events || []).filter(e => e.known !== false).map(evLine).join("\n") || c.state.chronicle || ""}${(c.state.foreshadow || []).length ? `\n（正文细节：${c.state.foreshadow.map(f => f.line).join("；")}）` : ""}${c.decision ? `\n${ev.player}命令：${c.decision}` : ""}`).join("\n\n");
    return `你是${ev.player}帐下最有见识的军师，替${ev.player}拟一道此刻最好的手令。全部用中文，不得夹杂英文字母。

【时代背景】
${ev.setting}

【驿程】
${travelText(ev)}

【人物】
${castText(g, ad)}

【起点】
${startOf(g).setup}

【至今的经过】（只有${ev.player}知道的事）
${log}

【此刻局势】
${JSON.stringify(seen)}

【方略与授权】
方略：${(g.policy.text || "").trim() || "（未另立方略）"}
授权：${ev.delegates.map(d => `${d}：${g.policy.powers[d] || "便宜行事"}`).join("；")}

【谋士进言】
${(st.counsel || []).map(c => `${c.who}（${c.how}）：${c.says}`).join("\n") || "（无）"}

【可选的三策】
${(st.choices || []).map((c, i) => `${i + 1}. ${c.label}：${c.plan}（${c.detail}）`).join("\n")}

本时代的胜负：${ev.victory ? `胜利条件：${ev.victory.desc}。` : ""}原著结局是：${ev.baseline}。败局线：${ev.lossLine}。
回数：这是第${cn(g.chapters.length)}回，本时代最多${cn(ev.maxTurns)}回（每回约${ev.turnSpan[0]}至${ev.turnSpan[1]}日），还剩${cn(Math.max(0, ev.maxTurns - g.chapters.length + 1))}道手令；回数用尽而未达成胜利条件，就按当时局面收场。
${g.advisorPlan && g.advisorPlan.text && g.advisorPlan.era === g.era && g.advisorPlan.chapter <= g.chapters.length ? `
【军师先前拟定的全盘方略】（第${cn(g.advisorPlan.chapter)}回所拟）
${g.advisorPlan.text}
照这个方略接着走；局势已变、方略行不通时可以改，但要在理由里说明改了什么、为什么。
` : ""}${String(intent || "").trim() ? `
【${ev.player}的打算】
${String(intent).trim()}
手令围绕这个打算来拟，不要另换方向：打算是一个目标（如"打下某城"），就以它为纲，不得只守不攻、坐等时机，要想办法达成：调动对方（逼近、佯动、另开一处战场让他分兵）、暗通内应、断其粮道援兵、配合外交，几步如何衔接；打算是一种手段（如"挑拨某两家"），就把它落实成具体部署：派谁去、去哪、带什么说辞或凭据、找对方的什么人、配合什么动作、成与不成各怎么办。打算有风险的照拟，在理由里说清代价和防备；违背立场底线或此刻确实办不到的部分，说明缘故，给出最接近的可行做法。
` : ""}
要求：
1. 只能依据上面${ev.player}知道的事判断，不得假设对方未曾暴露的打算；对方的意图只能从已知的迹象推断，推断要说出依据。
2. 手令要能执行：只调自己一方在世、可调的人马，兵力不超过实有，行程合乎驿程；对敌方、盟友只能遣使劝说。可以取三策之一，也可以合几策之长、另出新计。
3. 像高明的主帅亲书的手令：谁去、带多少兵、去哪、做什么，几路如何呼应，有什么应变（若某事发生则如何），一百到二百五十字。
4. 理由写三到五条，说清为什么这样下，以及主要的风险。
5. 先想全局再拟本回：剩下的手令（一直到最后一回）怎样一步步达成胜利条件（何时调动对方、何时动手、对方的援军何时会到、粮从哪来），本回这道令是其中哪一步。手令不要只顾眼前稳妥，要为后几回的决胜铺路；胜机要靠调动对方创造（引其出城、分兵、疲于奔命，暗通内应要早早布置、单线保密），不要指望对方自己露出破绽。
只输出一个 JSON 对象：{"plan":"全盘方略，从本回排到第${cn(ev.maxTurns)}回，按回数分几步，写明每步大约在第几回、要达成什么，以及主攻不成时后几回的另一条路，二百五十字以内","order":"手令全文","reasons":["理由一","理由二"]}`;
  };
  E.parseAdvice = function (raw) {
    try {
      const o = parseJSON(raw);
      const order = String(o.order || "").trim();
      return order ? { order, plan: String(o.plan || "").trim(), reasons: (Array.isArray(o.reasons) ? o.reasons : []).map(String).filter(Boolean).slice(0, 6) } : null;
    } catch (e) { return null; }
  };

  /* ───────── 推演：只出事实 ───────── */

  const evLine = e => `[${e.date || ""}] ${e.who || ""}@${e.where || ""}：${e.what || ""}${e.result ? " → " + e.result : ""}${e.known === false ? "（玩家不知）" : ""}`;

  function lifeBudget(g, n) {
    const ev = era(g), cs = g.chapters[g.chapters.length - 1].state.canon || {};
    const done = id => /已发生|变形发生|失效/.test((cs[id] || {}).status || "");
    const ahead = (ev.canonEvents || []).filter(c => !done(c.id)).map(c => c.name);
    const keep = `${ev.player}若下了这样的命令，就照他的命令推演：旁人可以阻拦、追捕、惩罚、另作安排，但不得凭空让事情回到史书的轨道上。`;
    const pick = `\nchoices 三项里至少一项要能改变他一生的走向（如拒绝、出奔、告发、改投别家、抢先动手、换一种做法应对那件大事），写明代价；其余两项也要方向不同，不得三项都是同一条路上的小变化。`;
    const steady = `\n一生推演的节奏：本回必须让局面往前走一步，不得原地打转。上一回悬而未决的事，本回要有了结：各方按性格与时势自行决断（该下的令下了、该动身的动身、该发作的发作），不得再写与前几回同样的催促、推托、试探或打哑谜；${ev.player}的命令若只是寻常应酬或等待，就把它写成一两条事件带过。`;
    if (freed(g)) {
      const cap = capOf(g);
      const endWay = `终章的写法：开篇先接上一回的结尾，写${ev.player}对上回末尾那个局面怎样应对（按他上回的命令；命令若把主意留到以后，就照他此前几回命令一贯的方向来定），再顺着时间往下写，不得跳开另起。终章跨度长，其间若又遇到要他本人拿主意的大事（召他入朝、要他交兵、劝降、逼他表态之类），照他此前几回命令一贯的方向来定，不得替他做与之相反的决定。他已离开史书的路，结局只从他此前的作为与此刻的局面推出来，不参照史书。`;
      if (flexAt(g, n)) return `${steady}他已离开史书的路，回数是个范围：本回可以是终章，也可以不是，最迟第${cn(cap)}回必须收束。若大局已定、他此后的走向已经看得清（功成、割据、和议已成、身死、失势、远遁之类），本回就给出 ending，${endWay}若他正处在一件仍未见分晓的大事里（远征中途、两军对峙、和战未决），ending 写 null，停在下一个要他拍板的时刻：本回必须让那件大事明显前进一大步（攻下一城、败退一程、谈成或谈崩一约），不得重写上回的局面、不得再起一件与前几回同样的波折；若上回也没有分晓，本回就要让它分出胜负。${pick}${keep}`;
      if (n >= cap) return `\n${endWay}`;
      if (n >= ev.maxTurns) return `\n终章的写法：开篇先接上一回的结尾，写${ev.player}对上回末尾那个局面怎样应对（按他上回的命令；命令若把主意留到以后，就照他此前几回命令一贯的方向来定），再顺着时间往下写，不得跳开另起。终章跨度长，其间若又遇到要他本人拿主意的大事（召他入朝、要他交兵、劝降、逼他表态之类），照他此前几回命令一贯的方向来定，不得替他做与之相反的决定。他已离开史书的路，结局只从他此前的作为与此刻的局面推出来，不参照史书。`;
      return `${steady}本回停在一件因他的作为或时势新生出、要他拍板的大事前夕；回数有限（连本回在内最多还剩${cn(capOf(g) - n + 1)}回，局势定了也可以提前收束），可以跨过平淡的岁月，一回快进数年也可以，但凡是要他本人拿的大主意都不得替他做，局势逼到这一步就停下，写进 choices 请他拍板。${pick}${keep}`;
    }
    if (n >= ev.maxTurns) return `\n终章的写法：开篇先接上一回的结尾，写${ev.player}对上回末尾那个局面怎样应对（按他上回的命令；命令若把主意留到以后，就照他此前几回命令一贯的方向来定，玩家几回下来的作为比史书里他的为人更算数），再顺着时间往下写，不得跳开另起。终章跨度长，其间若又遇到要他本人拿主意的大事（召他入朝、要他交兵、劝降、逼他表态之类），照他此前几回命令一贯的方向来定，不得替他做与之相反的决定。${ahead.length ? `他亲历的关键时刻（${ahead.join("、")}）照他此前的作为与历练来写，可以与史书不同：此前各回他做过的事（结交了谁、练过什么、得罪了谁、预备了什么）要在这时见到分量，${pullOf(g) === "tight" ? "但史书大势很重：只有他一连几回下足了功夫，结局才会与史书大不相同，否则大体照史书收场，只是细节与分寸不同" : "不得一律照史书收场"}；评分也据此与史书比较。${pullOf(g) === "tight" ? "" : "史书里后来的事（谁告发他、怎样被诱杀、在哪里病死）是在史书那种局面下发生的：局面已变，就照新局面推演，不得把它们照搬过来。"}` : ""}`;
    // 下一个关键时刻：原著轨上日期还在此刻之后的节点。回数不够时把最早的几件快进带过，留下后面（往往是定他命运的）几件让他亲自拍板
    const cur = g.chapters[g.chapters.length - 1].state, now = parseDate(cur.date, yearOf(cur.date));
    const rest = pathOf(g).filter(b => { const d = parseDate(b.to, yearOf(b.to)); return now == null || d == null || d > now; });
    const stops = ev.maxTurns - n; // 本回到终章前一回，每回停一次
    const skip = Math.max(0, rest.length - stops), next = rest[skip];
    const skipped = rest.slice(0, skip).map(b => `「${b.label}」（约${b.to}）`);
    const where = next ? `停在史书里「${next.label}」（约${next.to}）的前夕，让他在那一刻拍板` : "停在他一生的下一件大事前夕";
    const pace = skip ? `回数不多了：本回要快进，${where}，不得停在别的事上。其间史书里还有${skipped.join("、")}，本回一并带过：不涉及他本人抉择的照时势写；要他本人拿主意的，按他此前的命令、方略与为人来写，结果可以与史书不同，不得替他照史书做出与他一贯作为相反的决定。`
      : rest.length < stops ? `本回${where}，或者停在一件因他的作为新生出、要他拍板的变故上。`
      : `本回${where}，不要停在别的事上（剩下的回数正好够他亲历史书里余下的大事：${rest.map(b => b.label).join("、")}）。`;
    return `${steady}${pace}史书里的这件事若因他此前的作为已不会照原样到来，就停在他眼下面对的新关头。无论快进到哪里，凡是要他本人拿的大主意（交出兵权、奉召归朝、投降、举兵、出奔、自尽之类），都不得替他做：局势逼到这一步就停下，把它写进 choices 请他拍板。${ahead.length ? `他还未到的亲历大事：${ahead.join("、")}。` : ""}
${pick.slice(1)}${pullOf(g) === "tight" ? `${ev.player}若下了这样的命令，就照他的命令推演，但史书大势会以别的方式找上门来。` : keep}`;
  }

  E.buildSimPrompt = function (g, decision, orders) {
    const ev = era(g), so = startOf(g);
    const n = g.chapters.length + 1;
    const cur = g.chapters[g.chapters.length - 1].state;
    const st = { ...cur };
    for (const k of ["events", "foreshadow", "autonomous", "chronicle", "assessment", "choices", "counsel", "orders", "in_transit", "latin", "dropped", "delivered", "canon"]) delete st[k];
    const log = g.chapters.map((c, i) => `第${cn(i + 1)}回（${c.state.date}）\n${(c.state.events || []).map(evLine).join("\n") || c.state.chronicle || ""}${c.decision ? `\n${ev.player}命令：${c.decision}` : ""}`).join("\n\n");
    const beat = railBeat(g), nb = nextBeat(g);
    const rail = beat ? `

【原著节拍】${ev.player}这道命令与${canonWord(ev)}中的做法相同，本回照原著推演。${canonWord(ev)}中接下来是：
${beat.story}
要求：本回推演到${beat.to}为止，不适用推演原则第7、9条的节奏。上面写到的事件、结果、人物去留与时间都照原著；你可以补充细节、人物言行和其他各方的动静，但不得改变结果，也不得写出下一段的事。${longBeat(g, beat) ? `本回跨越多年：events 先接上一回${ev.player}的所为（它怎样了结），再照史书按年写出其间他本人的经历三至五条（如守制、服除、授官、迁转、家中变故，官职地名写实），然后才写上面这一段的事。` : ""}canon 里把这些报为"已发生"（细节有出入可报"变形发生"）：${beat.fulfills.join("、") || "（无）"}。
${nb ? (nb.wait ? `${canonWord(ev)}中${ev.player}接下来没有另发命令：choices 三项都不是原著做法，都不标 canon。` : farBeat(ev, beat, nb) ? `choices 的第一项是${canonWord(ev)}中${ev.player}接下来的走法，"canon": true。史书里他的下一件大事要到约${nb.to}，离此刻还远，他此刻也想不到：label 只写他眼下照史书怎样应对本回末的局面，二十字以内，不得提到多年以后的事（人名、法令、官职、事件一概不提）；detail 写此举的利弊，末尾写"照此走下去，下一回直接到${nb.to}前后"。另两项方向不同，都要针对本回末的局面，不标 canon。` : `choices 的第一项必须是${canonWord(ev)}中${ev.player}接下来的做法：label 写"${nb.label}"，detail 写此举的利弊，"canon": true；另两项方向不同，不标 canon。`) : `本回为终章，照原著给出 ending，type 写"成局"${beat.ending ? `，title 写"${beat.ending}"` : ""}，score 各项 delta 都写 0（照原著走完正好 60 分）。`}` : "";
    const fin = n >= capOf(g), flex = isHist(ev) && flexAt(g, n);
    const budget = beat || flex ? "" : !fin ? `\n本局最多${cnBig(capOf(g))}回，这是第${cn(n)}回。回数有限，只在决断时刻停下；但不得替${ev.player}做本该由他做的大决定，也不得为了凑回数而拖延。` : "";
    const last = beat ? "" : flex ? `\n若本回为终章，ending 的推演从此刻一直走到他一生的定局，不受上面的日数限制，其间不再请${ev.player}决断。` : fin ? `\n本回为终章，给出 ending。从此刻一直推演到${isHist(ev) ? `他一生的定局为止：或者身死、下狱、失势（如${ev.decisive}），或者大局已定、他此后的走向已经看得清（功成受封、割据一方、退隐、远走他乡之类）就可以收束，不必为了收场把他写死，也不必写到史书里他的卒年` : `本时代定局（${ev.decisive}）为止`}，不受上面的日数限制，可以跨越数月乃至一年以上；其间不再请${ev.player}决断，前方按此刻的兵力、已下达的命令、方略与各人性格行事，不得调来未奉命的人马。事件可以多写几条，按时间先后把这段路走完。` : "";
    // 一生（史书）：回数快用完而他亲历的关键时刻还没到，本回要快进到下一个关键时刻前夕；终章要接上一回、并让他此前的作为见分量
    const hist = isHist(ev) && !beat ? lifeBudget(g, n) : "";
    const now = parseDate(cur.date, yearOf(cur.date));
    const reign = reignOf(g);
    const span = now == null ? "" : `（即推演到约${fmtDate(now + ev.turnSpan[0], reign)}至${fmtDate(now + ev.turnSpan[1], reign)}）`;
    const ad = adOf(cur.date);
    return `${simRules(g)}

【时代背景】
${ev.setting}

【驿程】
${travelText(ev)}

【人物】
${castText(g, ad, decision)}

${duelText(ev)}

${floorsText(ev)}

【原著与背景】
${canonText(g)}

${backgroundText(g)}

【起点】
${so.setup}

${so.tone || ""}
${(g.past || []).length && Object.keys(handoffLedger({ past: g.past, chapters: [{ state: {} }] })).length ? `
【历代交接】${Object.entries(handoffLedger({ past: g.past, chapters: [{ state: {} }] })).map(([k, v]) => `${k}=${v}`).join("；")}（前面各时代终局交下来的情形，背景里按此取舍，如南中只是暂平则可能复叛）
` : ""}
【事件记录】
${log}

【当前局势】（plans 为各方上回的谋划${st.beyond && Object.keys(st.beyond).length ? "；beyond 是不在本时代地图上的城池归属，照旧，本时代的战事波及时才变，变了写进事件" : ""}）
${JSON.stringify(st)}

${isPersona(g) && g.chapters.some(c => (c.state.foreshadow || []).length) ? `【前几回埋下的伏笔】（line 已写进正文，读者看过；truth 是它暗示的真相，只给推演者看）
${g.chapters.map((c, i) => (c.state.foreshadow || []).map(f => `- 第${cn(i + 1)}回：${f.line}（${f.truth}）`).join("\n")).filter(Boolean).join("\n")}

` : ""}${isPersona(g) ? `【${ev.player}所知】（知情账里${ev.player}已经知道的事；choices 的 uses 只能取这些 id，或本回新让他知道的）
${E.knownFacts(cur, ev.player).map(f => `- [${f.id}] ${f.what}（${f.how}）`).join("\n") || "（无）"}

【${ev.player}本回所为】
${decision}

【行程与书信】（由驿程表算定，必须遵守：${ev.player}本人在抵达之前不在目的地；书信送达之前，收信人不知道信里的事）
${(orders || []).map(o => orderLine(o, reign)).join("\n") || "（无在途的行程与书信）"}` : `【方略与授权】
方略：${g.policy.text.trim() || "（未另立方略）"}
授权：${ev.delegates.map(d => `${d}：${g.policy.powers[d] || "便宜行事"}`).join("；")}（授权只在此人身处前方时有效；方略与授权的改动随本回信使送达后才生效）${Object.keys(postsOf(g)).length ? `\n坐镇：${Object.entries(postsOf(g)).map(([k, v]) => `${k}镇${v.join("、")}`).join("；")}（未奉${ev.player}之令不得离开）` : ""}

【${ev.player}本回的命令】
${decision}

【军令驿程】（由驿程表算定，必须遵守；本回时间段内送达的，要写出接令情形）
${(orders || []).map(o => orderLine(o, reign)).join("\n") || "（无在途军令）"}`}

${beat ? `请推演第${cn(n)}回，照原著节拍推演到${beat.to}。` : `请推演第${cn(n)}回${fin ? "（终章）。" : flex ? "（可以是终章，见上面的节奏）。" : `，推演到下一个需要${ev.player}决断的时刻，`}${fin || flex ? "" : ev.turnRule ? "节点之间的平常岁月可以快进。" : `在${ev.turnSpan[0]}日至${ev.turnSpan[1]}日之间${span}。`}`}${budget}${hist}${last}${rail}

${simFormat(g)}`;
  };

  const LATIN = E.LATIN = /[A-Za-z]/;
  // 收集所有字符串值里夹杂的外文词（不看 JSON 的键名）
  const latinWords = v => typeof v === "string" ? (v.match(/[A-Za-z]{2,}/g) || [])
    : Array.isArray(v) ? v.flatMap(latinWords) : v && typeof v === "object" ? Object.values(v).flatMap(latinWords) : [];
  // 刘备的立场底线：不联曹、不降。违背的选项直接去掉。
  const STANCE_BREACH = /联曹|降曹|附曹|投曹|归曹|结好曹|通好曹|与曹[操魏]?(?:议和|结盟|联手|修好|讲和)|称臣于[曹魏]|向[曹魏][^，。]{0,4}称臣|(?<![招劝诱纳受迫])降[吴魏](?![将兵卒军人])/;

  // 把模型给出的局势补全、校验（地名、势力、数值、选项底线），prev 是上一回的局势
  // 旧存档的兵马没有标 own：名字或备注里带敌方势力、敌方人物的算敌军
  const ENEMY_RE = g => {
    const ev = era(g), foes = Object.entries(ev.factionNames || {}).filter(([k]) => k !== "刘" && k !== "争");
    const names = (ev.cast || []).filter(n => (titleAt(n, 300, ev) || {}).faction && titleAt(n, 300, ev).faction !== "刘");
    const words = [...foes.flatMap(([k, v]) => [k, v]), "魏", "吴", ...names].filter(Boolean);
    return new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));
  };
  // full：过渡写出的是完整开局，兵马人物整张替换，不与参考开局合并
  function normalize(g, s, prev, full) {
    const ev = era(g), fk = Object.keys(factionsOf(ev));
    const places = { ...prev.places };
    for (const [k, v] of Object.entries(s.places || {})) if (k in ev.places && fk.includes(v)) places[k] = v;
    s.places = places;
    if (prev.beyond && !s.beyond) s.beyond = prev.beyond;
    // 改换阵营的人：累计下来，人物卡里的势力以此为准（姜维归汉、孟达归汉之类）
    const sides = s.sides && typeof s.sides === "object" && !Array.isArray(s.sides) ? Object.fromEntries(Object.entries(s.sides).filter(([k, v]) => card(k) && fk.includes(v) && v !== "争")) : {};
    s.sides = { ...(prev.sides || {}), ...sides };
    if (!Object.keys(s.sides).length) delete s.sides;
    const gauges = { ...prev.gauges };
    for (const k of Object.keys(ev.gauges)) {
      const v = Number((s.gauges || {})[k]);
      if (Number.isFinite(v)) gauges[k] = Math.max(0, Math.min(100, Math.round(v)));
    }
    s.gauges = gauges;
    // 兵马与人物只写有变化的：按 name 合进上一回的名单；覆没、溃散、并入的去掉
    // 同一支兵马：名字相同，或名字里是同一位统兵的人物（"司马懿围郿军"与"司马懿军"）
    const leader = n => (era(g).cast || []).find(c => String(n || "").startsWith(c)) || null;
    const sameForce = (a, b) => a.name === b.name || (!!leader(a.name) && leader(a.name) === leader(b.name));
    const mergeBy = (old, neu, gone) => {
      const out = (old || []).map(x => ({ ...x }));
      for (const x of Array.isArray(neu) ? neu : []) {
        if (!x || !x.name) continue;
        const k = out.findIndex(o => sameForce(o, x));
        if (gone && gone(x)) { if (k >= 0) out.splice(k, 1); continue; }
        if (k >= 0) out[k] = { ...out[k], ...x }; else out.push(x);
      }
      return out;
    };
    // 精简写法：数组 → 对象
    const asForce = x => Array.isArray(x) ? { name: x[0], where: x[1], troops: x[2], grain: x[3], note: x[4], ...(typeof x[5] === "boolean" ? { known: x[5] } : {}) } : x;
    if (Array.isArray(s.forces)) s.forces = s.forces.map(asForce);
    if (Array.isArray(s.enemy)) s.enemy = s.enemy.map(asForce);
    if (Array.isArray(s.figures)) s.figures = s.figures.map(x => Array.isArray(x) ? { name: x[0], where: x[1], note: x[2] } : x);
    if (!Array.isArray(s.figures) || !s.figures.length) s.figures = prev.figures;
    const goneF = f => /已覆没|已溃散|已并入|已散尽|已解散|全军覆没/.test(String(f.troops || ""));
    if (isPersona(g)) { s.forces = []; delete s.enemy; personaNormalize(g, s, prev, full); }
    else if (!full && Array.isArray(s.enemy) && Array.isArray(s.forces) && s.forces.length) {
      // 我方各部整张替换（标 own），敌军按 name 合进上一回的敌军名单
      const own = s.forces.filter(f => f && f.name && !goneF(f)).map(f => ({ ...f, known: true, own: true }));
      const marked = (prev.forces || []).some(f => f.own);
      const foe = ENEMY_RE(g);
      const prevEnemy = (prev.forces || []).filter(f => !own.some(o => o.name === f.name) && (marked ? !f.own : foe.test(`${f.name}${f.note || ""}`) || f.known === false));
      // 敌军也整张替换（Version 74 试过只写有变化的，分兵合兵后新旧两条并存，面板上的魏军翻了几倍）
      s.forces = [...own, ...(s.enemy.length ? s.enemy.filter(f => f && f.name && !goneF(f)).map(f => ({ ...f, own: false })) : mergeBy(prevEnemy, [], goneF))];
      delete s.enemy;
    } else s.forces = full && Array.isArray(s.forces) && s.forces.length ? s.forces : mergeBy(prev.forces, s.forces, f => /已覆没|已溃散|已并入|已散尽|已解散|全军覆没/.test(String(f.troops || "")));
    if (!Array.isArray(s.plans) || !s.plans.length) s.plans = prev.plans || [];
    for (const k of ["events", "intel", "hidden", "foreshadow", "autonomous", "counsel"]) s[k] = Array.isArray(s[k]) ? s[k] : [];
    s.date = s.date || prev.date;
    const reign = reignOf(g);
    s.date = toReign(s.date, reign);
    for (const e of s.events) if (e && e.date) e.date = toReign(e.date, reign);
    const all = Array.isArray(s.choices) ? s.choices.filter(c => c && c.label) : [];
    // 刘备的立场底线（不联曹）只管战争包；人物剧本的底线写在推演规则里（关羽屯土山"降汉不降曹"是原著做法）
    const ok = isPersona(g) ? all : all.filter(c => !STANCE_BREACH.test(c.label + (c.detail || "")));
    s.choices = ok.slice(0, 3);
    s.dropped = all.length - ok.length;
    // 进言对应哪个选项，看选项的 by（谁的主张）；旧格式没有 by，就按进言自己标的序号（选项删去后重新映射）
    const hasBy = s.choices.some(o => o.by != null);
    s.counsel = s.counsel.map(c => ({ ...c, choice: hasBy
      ? s.choices.findIndex(o => o.by && String(o.by).includes(c.who)) + 1
      : s.choices.indexOf(all[(Number(c.choice) || 0) - 1]) + 1 }));
    if (s.ending && !s.ending.type) s.ending.type = "成局";
    scoreEnding(s.ending, ev);
    if (s.ending) {
      cleanHandoff(ev, s.ending);
      // 胜局：达成本时代的胜利条件（如取长安），且总分及格
      if (ev.victory && ev.victory.when(s, g) && s.ending.type !== "败局") { s.ending.type = "胜局"; s.ending.victory = ev.victory.label; }
    }
    return s;
  }

  // 人物剧本的局势：主角处境、随行、随身之物、人情、誓约照现状整张替换（没写就沿用上回）；知情账按 id 累计，谁新知道了记下第几回
  function personaNormalize(g, s, prev, full) {
    const n = full ? 1 : g.chapters.length + 1;
    const obj = v => v && typeof v === "object" && !Array.isArray(v) ? v : null;
    const pairs = (v, a, b) => Array.isArray(v) ? v.map(x => Array.isArray(x) ? { [a]: String(x[0] || ""), [b]: String(x[1] || "") } : x).filter(x => x && x[a]) : null;
    s.self = { ...(prev.self || {}), ...(obj(s.self) || {}) };
    for (const [k, a, b] of [["retinue", "name", "note"], ["goods", "name", "note"], ["vows", "what", "status"]]) {
      const v = pairs(s[k], a, b);
      s[k] = v && (v.length || full) ? v : (prev[k] || []);
    }
    s.bonds = Array.isArray(s.bonds) && s.bonds.length ? s.bonds.filter(b => b && b.with && b.what) : (prev.bonds || []);
    const list = Array.isArray(s.facts) ? s.facts : obj(s.facts) ? Object.entries(s.facts).map(([id, f]) => ({ id, ...f })) : [];
    const facts = JSON.parse(JSON.stringify(full ? {} : prev.facts || {}));
    s.newFacts = [];
    for (const x of list) {
      if (!x || !x.id) continue;
      const id = String(x.id), old = facts[id], kb = obj(x.knownBy) || {}, at = { ...((old && old.at) || {}) };
      for (const who of Object.keys(kb)) if (!(old && old.knownBy && old.knownBy[who])) { at[who] = n; s.newFacts.push({ id, who }); }
      facts[id] = { ...(old || { chapter: n }), ...Object.fromEntries(Object.entries(x).filter(([k]) => !["id", "knownBy"].includes(k))), knownBy: { ...((old && old.knownBy) || {}), ...kb }, at };
    }
    s.facts = facts;
    if (!s.newFacts.length) delete s.newFacts;
  }

  // 模型输出的 JSON 常有小毛病：字符串里夹了没转义的英文引号或换行、多余的逗号，或者回复被截断。
  // 先照常解析，不行就逐字修补：字符串里的引号后面不是 , } ] : 就当作正文（改成中文引号），截断处补齐括号。
  const repairJSON = t => {
    let out = "", inStr = false, esc = false, open = true;
    const stack = [];
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        if (esc) { out += c; esc = false; continue; }
        if (c === "\\") { out += c; esc = true; continue; }
        if (c === "\n" || c === "\r") { out += c === "\n" ? "\\n" : ""; continue; }
        if (c === '"') {
          const rest = t.slice(i + 1).match(/^\s*(.)/);
          if (!rest || /[,}\]:]/.test(rest[1])) { inStr = false; out += c; }
          else { out += open ? "“" : "”"; open = !open; }
          continue;
        }
        out += c; continue;
      }
      if (c === '"') { inStr = true; open = true; out += c; continue; }
      if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
      else if (c === "}" || c === "]") stack.pop();
      out += c;
    }
    if (inStr) out += '"';
    // 截断：去掉末尾不完整的键值，再补齐括号
    out = out.replace(/[,:]\s*$/, "").replace(/,\s*"[^"]*"\s*$/, "").replace(/\{\s*"[^"]*"\s*$/, "{");
    out += stack.reverse().join("");
    return out.replace(/,\s*([}\]])/g, "$1");
  };
  const parseJSON = E.parseJSON = raw => {
    const t = String(raw || "").replace(/```(json)?/g, "");
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a < 0) throw { code: "no_state" };
    if (b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
    try { return JSON.parse(repairJSON(t.slice(a, b > a ? b + 1 : t.length))); } catch (e) {}
    return JSON.parse(repairJSON(t.slice(a)));  // 末尾的 } 之后还有半截（截断在更深处）
  };

  E.parseSim = function (g, raw, orders) {
    const prev = g.chapters[g.chapters.length - 1].state;
    const s = normalize(g, parseJSON(raw), prev);
    if (!s.events.length) throw { code: "no_state" };
    if (!s.ending && !s.choices.length) throw { code: "no_choices" };
    s.canon = mergeCanon(prev.canon, s.canon, allCanonIds(g), g.chapters.length + 1);
    // 原著轨：下一拍的原著做法必须是第一个选项，且只有它标 ★
    const nb = nextBeat(g);
    if (nb && s.choices.length) {
      const old = s.choices, marked = old.find(c => c.canon);
      for (const c of old) delete c.canon;
      if (!nb.wait) {
        // 下一节点还远时，★ 是模型写的「眼下照史书的应对，此后……」那一项
        const far = farBeat(era(g), railBeat(g) || {}, nb) && (marked || old.find(c => /下一回直接到/.test(c.detail || "")));
        const star = far || old.find(c => c.label === nb.label) || { label: nb.label, detail: nb.detail || "" };
        star.canon = true;
        s.choices = [star, ...old.filter(c => c !== star)].slice(0, 3);
        s.counsel = s.counsel.map(c => { const k = s.choices.indexOf(old[c.choice - 1]); return { ...c, choice: k + 1 }; });
      }
    }
    // 在途军令由代码按驿程表结算，不用模型自报
    const now = parseDate(s.date, yearOf(prev.date));
    const list = orders || prev.orders || [];
    s.orders = list.filter(o => o.arrive != null && (now == null || o.arrive > now));
    s.delivered = list.filter(o => o.arrive != null && now != null && o.arrive <= now);
    s.in_transit = s.orders.map(o => ({ order: o.part, eta: `${fmtDate(o.arrive, reignOf(g))}${o.tier === "信使" ? "送达" : "抵"}${o.to}（${o.tier}）` }));
    s.latin = latinWords(s).length;
    return s;
  };

  /* ───────── 推演复核：人物不能瞬移，坐镇者不能未奉命离任 ───────── */

  const GENERIC = new Set(["军师", "主公", "丞相", "大王", "陛下", "君侯", "皇叔"]);
  // 一个人的各种叫法：名、字、姓加字、别名、人物卡里的称呼（去掉"主公""军师"这类人人可用的）
  const surname = name => /^(诸葛|司马|夏侯|欧阳|皇甫|公孙)/.test(name) ? name.slice(0, 2) : name.slice(0, 1);
  const aliases = E.aliases = name => {
    const c = card(name);
    if (!c) return [name];
    return [...new Set([name, c.zi, c.zi && surname(name) + c.zi, ...(c.alias || []), ...c.titles.flatMap(t => String(t[2]).split("、"))])].filter(a => a && !GENERIC.has(a));
  };
  // 文本里提到的人：返回规范名
  E.whoIs = text => Object.keys(AT.characters).find(n => aliases(n).some(a => String(text || "").includes(a))) || null;
  // 各人最后一次出现在名单里的地点与时间（名单每回只列八至十二人，缺席者沿用旧位置）
  const lastSeen = g => {
    const nodes = routeNodes(era(g)), out = {};
    for (const c of g.chapters) {
      const t = parseDate(c.state.date, yearOf(c.state.date));
      for (const f of c.state.figures || []) {
        const w = nodes.find(n => f.where && String(f.where).startsWith(n));
        if (w) out[f.name] = { w, t }; else delete out[f.name];
      }
    }
    return out;
  };
  // 坐镇者此刻仍在驻地，才受约束；奉命调走之后不再算
  const postsOf = g => {
    const all = startOf(g).posts || era(g).posts || {}, seen = lastSeen(g);
    return Object.fromEntries(Object.entries(all).filter(([k, v]) => seen[k] && v.includes(seen[k].w)));
  };

  E.checkSim = function (g, s, decision) {
    const ev = era(g), prev = g.chapters[g.chapters.length - 1].state, problems = [];
    const nodes = routeNodes(ev), at = w => nodes.find(n => w && String(w).startsWith(n));
    const y = yearOf(prev.date), t1 = parseDate(s.date, y), tPrev = parseDate(prev.date, y);
    const seen = lastSeen(g), posts = postsOf(g);
    // 日期：要写明年月（军令驿程和行军复核都靠它），不得倒退，非终章不得远超本回的日数上限
    if (!/年/.test(s.date || "") || t1 == null) problems.push(`本回末的日期"${s.date || ""}"要写明年、月、旬（如 ${fmtDate((tPrev ?? 0) + ev.turnSpan[0], reignOf(g))}）`);
    else if (tPrev != null && t1 < tPrev) problems.push(`本回末是${s.date}，比上一回末的${prev.date}还早，日期倒退了`);
    else if (tPrev != null && !s.ending && !railBeat(g) && t1 - tPrev > ev.turnSpan[1] + 30) problems.push(`本回从${prev.date}推到${s.date}，过了${t1 - tPrev}日，超过每回${ev.turnSpan[1]}日的上限，应当更早停在决断时刻`);
    // 每道命令（含方略）下达的时间
    const orders = [{ text: g.policy && g.policy.text, t: parseDate(g.chapters[0].state.date, y) },
      ...g.chapters.map(c => ({ text: c.decision, t: parseDate(c.state.date, y) })), { text: decision, t: tPrev }].filter(o => o.text);
    // 上一回还被关着的人，这一回换了地方，要有脱身的事件
    const held = /被擒|被囚|被俘|被执|被拘|被押|被看押|囚于|囚禁|囚营|软禁|下狱|在狱|系狱|羁押|关押/, freed = /逃|脱|释|放|劫|救出|押送|押解|越狱|走脱|突围|携|挟|载|随军|押至|押往|送至/;
    for (const f of s.figures || []) {
      const p = (prev.figures || []).find(x => x.name === f.name);
      if (!p || !held.test(p.note || "") || !f.where || /已故|死/.test(f.where) || String(f.where).startsWith(String(p.where))) continue;
      // 玩家下令带走、遣出此人，或者事件里写了脱身、被带走，都算有交代
      const how = String(decision || "").includes(f.name) || (s.events || []).some(e => JSON.stringify(e).includes(f.name) && freed.test(`${e.what || ""}${e.result || ""}`));
      if (!how) problems.push(`${f.name}上回被关在${p.where}（${p.note}），本回却在${f.where}，没有写他怎么脱身`);
    }
    for (const f of s.figures || []) {
      const from = seen[f.name], b = at(f.where);
      if (!from || !b || from.w === b) continue;
      const a = from.w, days = t1 != null && from.t != null ? t1 - from.t : null;
      const need = travelDays(ev, a, b, "信使");
      if (days != null && days >= 0 && need != null && need > days) problems.push(`${f.name}从${a}到${b}最快也要${need}日，本回只过了${days}日，到不了`);
      const post = posts[f.name];
      if (!post || post.includes(b)) continue;
      const call = orders.find(o => aliases(f.name).some(x => o.text.includes(x)));
      if (!call) { problems.push(`${f.name}坐镇${post.join("、")}，${ev.player}从未下令调他，他却离任到了${b}`); continue; }
      // 奉召：召令从前方送到驻地，再赶到目的地
      const go = travelDays(ev, b, a, "信使") + travelDays(ev, a, b, "轻兵");
      if (t1 != null && call.t != null && Number.isFinite(go) && call.t + go > t1)
        problems.push(`${f.name}坐镇${a}，召令送到再赶到${b}最快要${go}日，最早${fmtDate(call.t + go, reignOf(g))}才到，本回末只到${s.date}`);
    }
    // 暗线里的敌军实数（伏兵、暗中增兵、潜行的援军）不得在兵马表里当作玩家已知
    for (const f of hiddenForcesShown(g, s)) problems.push(`兵马表里的"${f.name}"（${f.where}，${f.troops}）标成了玩家已知，但暗线里写着这支兵是暗中的，玩家并不知道：known 改写 false；若玩家确有探报，只按探报写模糊的兵数（如"数目不详"），不得写出暗线里的实数`);
    // 已故的人不能进言、不能出场（历代记录里有过"已故"就算）
    const dead = new Set(segmentsOf(g).flatMap(seg => seg.chapters.flatMap(c => (c.state.figures || []).filter(f => /已故|死|殁/.test(String(f.where || ""))).map(f => f.name))));
    for (const c of s.counsel || []) if (dead.has(c.who)) problems.push(`${c.who}早已故去，不能进言：counsel 去掉他，换成此刻在世、身在${ev.player}身边或能来信的谋士，choices 的 by 随之改写`);
    // 敌军总数不得凭空涨：比上一回多出两成且一万以上，事件里又没写援兵、增兵、招募、降卒
    const foes = st => [...(st.forces || []).filter(f => f.own === false || (f.own === undefined && f.known !== undefined && st.enemy)), ...(st.enemy || [])].filter(f => !/细作|探马|哨/.test(String(f.name || "")));
    const sum = list => list.reduce((a, f) => a + (troopsNum(f.troops) || 0), 0);
    const before = sum(foes(prev)), after = sum(foes(s));
    if (before > 0 && after - before >= 10000 && after > before * 1.2 && !(s.events || []).some(e => /增兵|援兵|援军|调来|调兵|招募|新募|募兵|来援|西援|东援|南援|北援|降卒|收编|征发|发兵|羌兵|羌王|胡骑/.test(`${e.what || ""}${e.result || ""}`)))
      problems.push(`敌军总数从上回约${Math.round(before / 1000) / 10}万涨到约${Math.round(after / 1000) / 10}万，事件里却没写援兵从哪里来：兵有定数，分兵后各部之和不得多于原数；确有援兵要写成事件（谁、从哪里、带多少），否则把多出的数减掉`);
    for (const f of s.figures || []) if (dead.has(f.name) && !/已故|死|殁/.test(String(f.where || ""))) problems.push(`${f.name}早已故去，人物表里却写他在${f.where}：where 改写"已故"`);
    if (isPersona(g)) problems.push(...personaProblems(g, s, prev));
    return problems;
  };

  // 人物剧本的复核：未卜先知（选项依据主角不知道的事）、消息快过驿程、不在身边的人当面进言
  function personaProblems(g, s, prev) {
    const ev = era(g), P = ev.player, out = [];
    const nodes = routeNodes(ev), at = w => nodes.find(n => w && String(w).includes(n));
    const y = yearOf(prev.date), t1 = parseDate(s.date, y);
    const facts = s.facts || {};
    for (const c of s.choices || []) for (const id of Array.isArray(c.uses) ? c.uses : []) {
      const f = facts[id];
      if (!f) out.push(`选项「${c.label}」依据的"${id}"不在知情账里：uses 只能写 facts 里有的 id，没有这件事就不能拿来做选项`);
      else if (!knownBy(f, P)) out.push(`选项「${c.label}」依据的"${id}"（${f.what}）${P}并不知道：选项只能依据${P}已知的事，要么先写明他怎样得知（事件与 facts 的 knownBy），要么改掉这个选项`);
    }
    // 新知道的事：不是亲历目击的，消息从发生之地传到${P}身边，不得快过信使
    const here = [at((prev.self || {}).where), at((s.self || {}).where)].filter(Boolean);
    for (const { id, who } of s.newFacts || []) {
      if (who !== P) continue;
      const f = facts[id], k = knownBy(f, P), how = typeof k === "object" ? String(k.how || "") : String(k || "");
      if (FIRSTHAND.test(how)) continue;
      const from = at(f.where), t0 = parseDate(f.date, y);
      if (!from || t0 == null || t1 == null || !here.length || here.includes(from)) continue;
      const need = Math.min(...here.map(h => travelDays(ev, from, h, tiersOf(ev)[0])).filter(x => x != null));
      // 日期只记到旬（上中下旬各十日），同一旬里的先后看不出来：留一旬的余地
      if (Number.isFinite(need) && t1 - t0 + 9 < need) out.push(`${P}本回得知"${f.what}"（${how}），此事${f.date}发生在${from}，消息最快${need}日才能传到${here.join("或")}，本回末只过了${Math.max(0, t1 - t0)}日：要么推迟到消息能到的时候再让他知道，要么写明是谁、怎样更早送来的（如事先就在路上的使者）`);
    }
    // 当面进言的人要在${P}身边：随行之人，或人物表里与${P}同在一地
    const me = at((s.self || {}).where) || seatOf(g);
    const near = new Set([...(s.retinue || []).map(r => E.whoIs(r.name) || r.name)]);
    for (const c of s.counsel || []) {
      if (!/面/.test(String(c.how || ""))) continue;
      const who = E.whoIs(c.who) || c.who, f = (s.figures || []).find(x => x.name === who), w = f && at(f.where);
      if (!near.has(who) && w && me && w !== me) out.push(`${c.who}在${f.where}，${P}在${me}，不能当面进言：改成书信（写明何时何地所发，按驿程耽搁），或去掉`);
    }
    return out;
  }

  // 兵马表里标成已知的敌军，却写出了暗线里的实数：同一地点，兵数与暗线里的数对得上，而玩家所知与已知事件里并没有这个数。
  // 我方兵马（名号或备注里有我方人物）不查；兵数写得模糊（不详、未知）的，算玩家只有探报，不查
  function hiddenForcesShown(g, s) {
    const ev = era(g), ad = adOf(s.date), nodes = routeNodes(ev);
    const ours = ev.cast.filter(n => (titleAt(n, ad, ev) || {}).faction === "刘");
    const hidden = (s.hidden || []).map(String);
    const known = JSON.stringify([s.intel || [], (s.events || []).filter(e => e.known !== false)]);
    return (s.forces || []).filter(f => {
      if (f.known === false) return false;
      if (ours.some(n => `${f.name}${f.note || ""}`.includes(n))) return false;
      if (/不详|未知|不明|不清/.test(String(f.troops || ""))) return false;
      const w = nodes.find(n => String(f.where || "").includes(n));
      const num = (String(f.troops || "").match(/[一二三四五六七八九十百千万两]+/) || [""])[0];
      if (!w || num.length < 2 || known.includes(num)) return false;
      return hidden.some(h => h.includes(w) && h.includes(num));
    });
  }

  E.buildRepairPrompt = (prompt, problems) => `${prompt}

【复核】你上一稿推演有以下不合理之处：
${problems.map(p => "- " + p).join("\n")}
请改正后重新推演本回，按同样的格式输出完整 JSON。未奉命的人留在原地（可以写信、备兵待命）；赶不到的人还在路上；依赖他们的事件随之改写。`;

  /* ───────── 过渡：一个时代成局之后，快进到下一个时代的冲突爆发 ───────── */

  const DRIVERS = `驱动力（持续存在的几股力量；条件满足时爆发成冲突，可以比原著早或晚，可以变形、攻守互换，但不会因玩家打得好而凭空消失）：
- 刘备取益州：刘备欲跨有荆益。原著：建安十六至十九年入川取成都。
- 曹操争汉中：曹操欲保关中、威胁益州；汉中在张鲁或刘备手中且曹操东线无大战时发动。原著：建安二十年曹操取汉中，二十四年刘备夺之。若刘备先取汉中，曹操仍会来攻，攻守互换。
- 孙权取荆州全境：孙权欲据长江之险；荆州空虚、边界之争激化、东吴主力不被合肥牵制时发动。原著：建安二十年讨三郡、湘水划界；二十四年白衣渡江。鲁肃在世（至建安二十二年）偏向讨地议和，鲁肃死后吕蒙得势，偏向偷袭。
- 曹魏保襄樊：刘备军逼近襄樊时，曹仁坚守、曹操遣援。水淹七军须秋雨、汉水暴涨。
- 刘备北伐：益州、汉中稳定、荆州在手时，刘备欲兴复汉室。原著：建安二十四年关羽北伐襄樊；隆中对设想"荆州之军向宛洛，益州之众出秦川"。
- 刘备伐吴：关羽死、荆州失时，复仇之心驱使刘备伐吴（原著夷陵之战）。`;

  // 世界线分支：next 是一条或一组分支，各带 when(终局状态, 对局) 条件；pending 表示那段世界线尚未写成。
  // 取第一条条件成立的分支；败局、胜局之后没有下一段。
  const branchesOf = ev => !ev.next ? [] : Array.isArray(ev.next) ? ev.next : [ev.next];
  E.nextBranch = function (g) {
    const ev = era(g), st = g.chapters[g.chapters.length - 1].state;
    if (!st.ending || st.ending.type === "败局") return null;
    // 胜局只走写明 onWin 的分支（如克复长安之后的孔明虚构枝）；没有就到此为止
    if (st.ending.type === "胜局") return branchesOf(ev).find(b => b.onWin && (!b.when || b.when(st, g))) || null;
    return branchesOf(ev).find(b => !b.onWin && (!b.when || b.when(st, g))) || null;
  };
  E.nextEra = function (g) {
    const b = E.nextBranch(g);
    if (!b || b.pending || !AT.eras[b.era]) return null;
    return { id: b.era, label: b.label, gap: b.gap, era: AT.eras[b.era], branch: b };
  };

  // 一路照原著打完上一时代（始终在原著轨上、没有败）：其间数年照原著快进，下一时代从它的原著开局接着走原著轨，不调模型。
  // 返回下一时代原著开局的键，不符合就返回 null
  E.canonTransition = function (g) {
    const b = E.nextBranch(g), nx = b && !b.pending && AT.eras[b.era];
    if (!nx || !b.canonYears || g.rail === false || !(startOf(g) || {}).rails) return null;
    const st = g.chapters[g.chapters.length - 1].state;
    if (!st.ending || st.ending.type === "败局") return null;
    return Object.keys(nx.starts).find(k => nx.starts[k].rails) || null;
  };
  E.applyCanonTransition = function (g) {
    const k = E.canonTransition(g), b = E.nextBranch(g);
    if (!k) return null;
    (g.past = g.past || []).push({ era: g.era, start: g.start, inherited: g.inherited, chapters: g.chapters, policy: g.policy, rail: g.rail, railOff: g.railOff });
    const ng = E.newGame(b.era, k);
    ng.chapters[0].state.years = b.canonYears;
    ng.chapters[0].state.beyond = beyondOf(placeLedger(g), AT.eras[b.era]);
    Object.assign(ng.chapters[0].state.gauges, carryGauges(g.past[g.past.length - 1] ? { chapters: g.past[g.past.length - 1].chapters } : g, AT.eras[b.era], ng.chapters[0].state.date));
    const sides = sidesOf(g.past[g.past.length - 1].chapters.at(-1).state);
    if (Object.keys(sides).length) ng.chapters[0].state.sides = { ...(ng.chapters[0].state.sides || {}), ...sides };
    g.era = ng.era; g.start = k; g.rail = ng.rail; g.policy = ng.policy; g.chapters = ng.chapters;
    delete g.inherited; delete g.railOff;
    return "next";
  };

  // 分支指定下一时代用哪个开局作参照（如夷陵不伐吴 → 北伐的"一路北伐"），没指定就用第一个
  const refStartOf = (br, nx) => (br && br.start && nx.starts[br.start]) || Object.values(nx.starts)[0];

  // 历代人物的最后下落：每个时代的名单只列本时代的人，不在名单里的人沿用他上一次出现的地方（跨时代也一样）
  const segmentsOf = g => [...(g.past || []), g];
  E.lastKnown = function (g) {
    const out = {};
    for (const seg of segmentsOf(g)) {
      const name = (AT.eras[seg.era] || {}).name || seg.era;
      for (const c of seg.chapters || []) for (const f of c.state.figures || []) if (f && f.name && f.where) out[f.name] = { where: String(f.where), note: f.note || "", date: c.state.date, era: name };
    }
    return out;
  };
  // 各时代末刘备一方与敌方的兵马记录（每个时代只记本时代战场上的兵，早先时代的兵没被提到不等于没了）
  const forceLedger = g => segmentsOf(g).map(seg => {
    const st = seg.chapters[seg.chapters.length - 1].state;
    return `${(AT.eras[seg.era] || {}).name || seg.era}末（${st.date}）：${(st.forces || []).map(f => `${f.name}在${f.where}，${f.troops}${f.note ? "（" + f.note + "）" : ""}`).join("；")}`;
  }).join("\n");
  // 历代城池：各时代末的城池归属，后来的时代覆盖先前的。不在本时代地图上的城记在 state.beyond（图外城池），跨时代带着走：
  // 一路北伐取了天水而转入南征，南征的地图上没有天水，天水仍记作刘，到一出祁山再落回地图
  const placeLedger = E.placeLedger = g => {
    const out = {};
    for (const seg of segmentsOf(g)) { const st = seg.chapters[seg.chapters.length - 1].state; Object.assign(out, st.beyond || {}, st.places || {}); }
    return out;
  };
  // 跨时代接着算的量表（时代配置里第三项为 true，如孔明的"寿数"）：取上一时代末的值，其间每年自然衰减约三点
  const carryGauges = (g, nx, toDate) => {
    const st = g.chapters[g.chapters.length - 1].state, out = {};
    const from = parseDate(st.date, yearOf(st.date)), to = parseDate(toDate, yearOf(toDate));
    const years = from != null && to != null && to > from ? (to - from) / 360 : 0;
    for (const [k, v] of Object.entries(nx.gauges || {})) {
      if (!v[2] || !st.gauges || !Number.isFinite(Number(st.gauges[k]))) continue;
      out[k] = Math.max(0, Math.round(Number(st.gauges[k]) - (v[2] === true ? 3 : Number(v[2]) || 3) * years));
    }
    return out;
  };
  E.carryGauges = carryGauges;
  // 敌军兵数（只算两个时代地图上都有的地方，免得把南中蛮兵和关中魏军混算）
  // 过渡写出的开局兵马没有 own 标记：名号或备注里有敌方势力、敌方人物，又没有我方人物的，算敌军
  const foeTest = (ev, sides) => {
    const ours = (ev.cast || []).filter(n => (sides || {})[n] === "刘" || (!(sides || {})[n] && (titleAt(n, 300, ev) || {}).faction === "刘"));
    const re = ENEMY_RE({ era: ev.id });
    return f => f.own === false || (f.own === undefined && re.test(`${f.name || ""}${f.note || ""}`) && !ours.some(n => `${f.name || ""}${f.note || ""}`.includes(n)));
  };
  const foeTotal = (forces, nodes, isFoe = f => f.own === false) => (forces || []).filter(f => f && isFoe(f) && !/细作|探马|哨/.test(String(f.name || "")) && nodes.some(n => String(f.where || "").startsWith(n)))
    .reduce((a, f) => a + (troopsNum(f.troops) || 0), 0);
  // 历代交接：各时代终局的 handoff（南中心服与否、孙刘、陇右），后来的覆盖先前的
  const handoffLedger = E.handoffLedger = g => {
    const out = {};
    for (const seg of segmentsOf(g)) { const e = seg.chapters[seg.chapters.length - 1].state.ending; if (e && e.handoff) Object.assign(out, e.handoff); }
    return out;
  };
  const beyondOf = (ledger, ev) => Object.fromEntries(Object.entries(ledger).filter(([k]) => !(k in ev.places)));
  // 下一时代该交代下落的人：登场名单里刘备一方、仍在世的人
  const mustCarry = (g, nx, ad) => {
    const known = E.lastKnown(g);
    const sides = sidesOf(g.chapters[g.chapters.length - 1].state);
    return nx.cast.filter(n => known[n] && !/已故|死/.test(known[n].where) && (sides[n] || (titleAt(n, ad, nx) || {}).faction) === "刘");
  };

  // 过渡提示词的共同部分：上一时代、历代人物与兵马、下一时代背景、背景大事、人物卡
  const transitionHead = function (g) {
    const ev = era(g), br = E.nextBranch(g), nx = AT.eras[br.era], ref = refStartOf(br, nx);
    const tg = { era: nx.id, start: Object.keys(nx.starts)[0], chapters: [{ state: ref.state }], policy: E.defaultPolicy(nx) };
    const st = g.chapters[g.chapters.length - 1].state;
    const from = parseDate(st.date, yearOf(st.date)) ?? 0, ref0 = parseDate(ref.state.date, yearOf(ref.state.date)) ?? from;
    // 参考开局可能比上一时代的终局还早（如夷陵打到章武二年，一路北伐的参考开局是章武元年）：背景大事看此后一年
    const to = ref0 > from ? ref0 : from + 365;
    const bg = (AT.background || []).filter(b => bgDay(b) > from && bgDay(b) <= to + 120);
    const known = E.lastKnown(g);
    const names = new Set([...Object.keys(known), ...(ref.state.figures || []).map(f => f.name)]);
    const ad = adOf(ref.state.date);
    const cast = nx.cast.filter(n => names.has(n));
    const carry = mustCarry(g, nx, ad);
    const summary = E.canonSummary(g).map(r => `${r.name}：${r.status}${r.note ? "（" + r.note + "）" : ""}`).join("；");
    const log = g.chapters.map((c, i) => `第${cn(i + 1)}回（${c.state.date}）：${c.state.chronicle || ""}`).join("\n");
    const text = `你是《天命未定》的世界推演者，负责在两个时代之间快进。全部用中文书写，不得夹杂英文字母或任何外文。人物言行、才智与武艺一律按《三国演义》（毛宗岗本）与人物卡；演义没写到的，才用史书补充。

【上一时代：${ev.name}（${ev.ref}）】
原著结局：${ev.baseline}
本局纪要：
${log}
本局结局：${st.ending.title}。${st.ending.summary}
原著对照：${summary}
本局末的局势：${JSON.stringify({ date: st.date, places: st.places, figures: st.figures, forces: st.forces, gauges: st.gauges, plans: st.plans, hidden: st.hidden })}

【历代人物的最后下落】（每个时代只记本时代登场的人；不在本局名单里的人，仍在他上一次出现的地方）
${Object.entries(known).map(([n, k]) => `${n}：${k.where}（${k.era}，${k.date}${k.note ? "，" + k.note : ""}）`).join("；")}

【历代兵马】（每个时代末只记本时代战场上的兵；早先时代的兵马没再被提到，不等于没了，除非记录了覆没、降散）
${forceLedger(g)}

${Object.keys(handoffLedger(g)).length ? `【历代交接】${Object.entries(handoffLedger(g)).map(([k, v]) => `${k}=${v}`).join("；")}（各时代终局交给后面的情形，新时代的背景按此取舍）

` : ""}【历代城池】（各时代末的归属，后来的时代覆盖先前的；刘=刘备一方即蜀汉，曹=曹魏，孙=东吴）
${JSON.stringify(placeLedger(g))}
下一时代地图上的城，开局归属从这里起算：其间若易手，要在 years 里写明何时、怎样易手的（守军多少、谁来攻、为何守不住），不得无故改换。

【下一时代：${nx.name}（${nx.ref}）】
这个时代的背景：
${nx.setting}
${nx.canonEvents.length ? "原著" : "参考"}开局局势（仅供参照，本局要按上一时代的结局改写）：${JSON.stringify(ref.state)}
${nx.canonEvents.length ? `原著中这个时代的原著事件：${nx.canonEvents.map(c => `[${c.id}] ${c.name}（前提：${c.pre}）`).join("；")}` : "原著中没有这一段，没有原著事件；按驱动力、背景大事与人物推演。"}

${DRIVERS}

【其间的背景大事】
${bg.map(b => `- [${b.id}] ${b.name}（原著${b.when}）。前提：${b.pre}。结果：${b.result}`).join("\n") || "（无）"}

【人物】
${cast.map(n => cardText(n, ad, g)).join("\n")}`;
    return { text, br, nx, tg, carry };
  };

  // 时代之间的决断点：分支的 gapChoices 里第一条前提成立的（一个空档最多停一次）；照原著快进时不停
  E.gapPoint = function (g) {
    const br = E.nextBranch(g);
    if (!br || br.final || br.pending || E.canonTransition(g)) return null;
    const st = g.chapters[g.chapters.length - 1].state;
    return (br.gapChoices || []).find(c => !c.when || c.when(st, g)) || null;
  };
  // 已推到决断点、等玩家拍板（g.gap 存第一段快进的结果；decision 为空表示还没决断）
  E.gapPending = g => !!(g.gap && !g.gap.decision);
  const gapYears = g => (g.gap && g.gap.decision) ? [...(g.gap.years || []), { when: g.gap.date || "", what: `${era(g).player}决断（${g.gap.name}）：${g.gap.decision}`.slice(0, 120) }] : [];

  E.buildGapPrompt = function (g) {
    const { text } = transitionHead(g), gp = E.gapPoint(g), ev = era(g);
    return `${text}

快进规则（第一段）：
1. 从上一时代末推演到这个决断点的前夕为止：【${gp.name}】（原著${gp.at}）。${gp.pre}
原著中的样子：${gp.canon}
2. 其间各方按目标、人物卡与驱动力行动，背景大事依前提发生、提前、推迟或失效；上一时代留下的人物与恩怨必须延续，人物从最后的下落出发。决断点的前提若在这一局里不成立，就推演出这件事在本局的样子（变形、提前或推迟），仍停在${ev.player}需要拍板的那一刻。
3. 停在决断前，不替${ev.player}做决定，也不写决断之后的事。
4. 给出此刻的处境判断、谋士进言与三个选项，规则同平日推演：选项具体、方向不同、各有代价、至少一项确有希望、不违背立场底线，plan 写成${ev.player}亲书的手令；演义中${ev.player}的做法若在其中，加 "canon": true。进言与选项只依据${ev.player}此刻所知。

只输出一个 JSON 对象，不要任何其他文字，不加代码块标记：
{
  "date": "决断时刻，写明年、月，如 建安二十年五月",
  "years": [{"when": "某年某月", "what": "其间大事，四十字以内"}],
  "situation": "此刻的处境与要决断的事，一百五十字以内",
  "counsel": [{"who": "谋士", "how": "当面|书信", "says": "进言，八十字以内"}],
  "choices": [{"label": "选项，十五字以内", "detail": "利弊，五十字以内", "plan": "完整部署", "by": "谁的主张", "canon": false}]
}
years 写三至八条，按时间先后。`;
  };
  E.applyGap = function (g, raw) {
    const o = parseJSON(raw), gp = E.gapPoint(g);
    const choices = (Array.isArray(o.choices) ? o.choices : []).filter(c => c && c.label).filter(c => !STANCE_BREACH.test(c.label + (c.detail || ""))).slice(0, 3);
    if (!choices.length) throw { code: "no_choices" };
    g.gap = {
      id: gp.id, name: gp.name, date: String(o.date || ""),
      years: (Array.isArray(o.years) ? o.years : []).filter(y => y && y.what).map(y => ({ when: String(y.when || ""), what: String(y.what) })),
      situation: String(o.situation || ""),
      counsel: (Array.isArray(o.counsel) ? o.counsel : []).filter(c => c && c.who && c.says),
      choices, decision: null
    };
    return g.gap;
  };

  E.buildTransitionPrompt = function (g) {
    const { text, br, nx, tg, carry } = transitionHead(g), ev = era(g);
    const gy = gapYears(g);
    return `${text}
${gy.length ? `
【第一段快进与${ev.player}的决断】（已定，下面从决断之后接着推演）
${gy.map(y => `- ${y.when} ${y.what}`).join("\n")}
${g.gap.situation ? `决断时的处境：${g.gap.situation}` : ""}
` : ""}
快进规则：
1. 从${gy.length ? `${ev.player}的决断（见上）` : "上一时代末"}推演到下一时代的冲突爆发（原著空档：${br.gap}）${gy.length ? `；决断按${ev.player}的命令与人物性格如实推演其成败，years 只写决断之后的事` : ""}${br.note ? `。这一段世界线是：${br.note}` : ""}。其间各方按目标、人物卡与驱动力行动，背景大事依前提发生、提前、推迟或失效。尚未开放成可玩时代的冲突（如汉中之争），在快进中概述其经过与结果，合乎因果，不展开。
2. 比原著好的局面不会让冲突消失：驱动力会让下一时代的冲突提前、推迟、变形或攻守互换；开局时间可以与原著不同。上一时代留下的人物与恩怨（谁活着、谁在哪、谁欠谁）必须延续。人物从他最后的下落出发（见"历代人物的最后下落"）：参考开局里的人物位置是原著的，不能照搬；开局时位置与最后下落不同的人，years 里要写明他何时、因何调动。前几个时代的人物与兵马，没有记录死亡、覆没或降散的都还在，不得凭空消失：这些人必须写进开局的 figures（死于其间的写"已故"并在 years 里交代）：${carry.join("、") || "（无）"}；刘备一方各处的兵马要合计历代记录，合并、调动、折损在 years 里交代；参考开局里刘备一方有、上面没提到的后方兵马（如成都诸军），照参考开局保留。
粮草：其间若有一年以上没有大战，刘备一方会屯田积粮、整修粮道（孔明长于此道），开局要体现：后方要地（如汉中、江陵）的 grain 写仓储能支大军多久，闲得越久越足；在驻地的部队按驻地仓储写，不按出征的随军之粮写。上一时代末的缺粮、断粮，休整之后不再延续。
前面打下的地方要有用处：刘备一方据有的州郡（如陇右诸郡、南中、武都阴平），其间按年屯田积粮、招募当地兵马（陇右羌胡骑兵、南中夷兵等），人心归附的出得多，新附未稳的出得少，开局的兵马与粮草要体现，在 years 里写明。
敌军兵马从【历代兵马】里上一时代末的敌军记录起算，参考开局里的敌军数是原著的数，本局不一定如此：前面被打残、折损的，到下一时代不会自动补满。其间每年至多补充约一万五千（新募之兵不堪大战）；要多，须在 years 里写明从哪里抽调（如河北、淮南），那里随之空虚。${(() => { const c = carryGauges(g, nx, (refStartOf(br, nx) || {}).state ? refStartOf(br, nx).state.date : ""); return Object.keys(c).length ? `
跨时代接着算的量表：${Object.entries(c).map(([k, v]) => `${k}=${v}（上一时代末${g.chapters[g.chapters.length - 1].state.gauges[k]}，按其间年数自然衰减）`).join("；")}。开局的 gauges 照写，其间若大病大劳或安心休养，可上下差几点，要在 years 里写明。` : ""; })()}
${br.retire ? `刘备退场：这一段要交代刘备病逝、托孤于孔明（刘备在世的，按年岁与局势推定病逝之时${Number.isFinite(Number((g.chapters[g.chapters.length - 1].state.gauges || {})["天年"])) ? `，上一时代末刘备的天年是${g.chapters[g.chapters.length - 1].state.gauges["天年"]}（0 即病逝），每年衰减五六点` : ""}，最晚章武五年前后；打了胜仗、心情舒畅可以晚些，大败忧愤则早），刘禅即位、改元建兴，孔明受遗诏辅政、开府治事。纪年照本作的写法：建兴元年即章武三年（公元223年），建兴N年是公元222+N年；刘备若死在章武三年之后，死前照写章武四年、五年，刘禅即位后接着写建兴（如章武五年即建兴三年），不得把建兴元年写到章武三年之后。关羽、张飞与刘备年纪相仿，未死于战阵的，其间也按年老陆续病故。下一时代起玩家扮演${nx.player}；刘备之死是时代交替，不是败局。
` : ""}3. 若快进中出现比原著更差的结局（如益州得而复失、${nx.player}身死），写 ending（type 为"败局"），不进入下一时代。
4. 写出下一时代开局的完整局势，并给${nx.player}第一回的处境判断、谋士进言与三个选项（规则同平日推演：选项具体、方向不同、至少一项确有希望、不违背立场底线；若演义中${nx.player}此时确有对应的做法，在该选项加 "canon": true）。canon 字段报告下一时代原著事件池中已在快进期间发生、变形或失效的条目。

只输出一个 JSON 对象，不要任何其他文字，不加代码块标记：
{
  "label": "四到八字的起点名，写开局那一刻正在发生的事（如'云长围樊'），不写'荆益在握'这类对局势的论断，因为局势之后会变",
  "setup": "本局开局与原著开局的不同之处及其由来，二百字以内",
  "years": [{"when": "建安某年某月", "what": "其间大事，四十字以内"}],
  "ending": null,
  "beyond": {"地名": "刘、曹、孙之一"},
  "state": 下一时代开局的局势，格式如下
}
beyond 写【历代城池】里有、而下一时代地图上没有的城在开局时的归属（如${Object.entries(beyondOf(placeLedger(g), nx)).sort((a, b) => (b[1] === "刘") - (a[1] === "刘")).slice(0, 4).map(([k]) => k).join("、") || "江陵"}），没有变化照抄；其间易手的也要在 years 里交代。
years 写六至十二条，按时间先后。开局的 figures 不受"八至十二名"之限，上面点名必须写进开局的人都要列出。state 的格式：
${simFormat(tg, true)}`;
  };

  // 过渡里换了地方、却没在其间大事里交代的人
  const lineOf = (g, o) => [...gapYears(g).map(y => y.what), ...(Array.isArray(o.years) ? o.years.map(y => String(y && y.what || "")) : []), ...String(o.setup || "").split(/[。；，,\n]/)];
  const unexplainedMoves = (g, o) => {
    const known = E.lastKnown(g), lines = lineOf(g, o), out = [];
    const moved = /入|召|调|迁|移|赴|往|至|抵|投|归|还|返|回|屯|镇|驻|随|出|进|伐|攻|围|征|援|救|退|奔|走/;
    // 同一处：互为前缀，或写成"江陵（公安）"这样括号里注明的细处就是原处
    const same = (a, b) => a.startsWith(b) || b.startsWith(a) || (/（.+）/.test(b) && b.includes(a)) || (/（.+）/.test(a) && a.includes(b));
    for (const f of (o.state && o.state.figures) || []) {
      const p = known[f.name];
      if (!p || !p.where || !f.where || /已故|死/.test(p.where + f.where) || same(String(p.where), String(f.where))) continue;
      const dest = String(f.where).slice(0, 2);
      // 提到此人，且在他名字之后写了去向（目的地或调动的字眼）
      if (!lines.some(l => aliases(f.name).some(a => { const k = l.indexOf(a), rest = k < 0 ? "" : l.slice(k + a.length); return k >= 0 && (rest.includes(dest) || moved.test(rest)); })))
        out.push({ name: f.name, from: p, to: String(f.where) });
    }
    return out;
  };
  // 复核过渡：被擒、被围的人不能自己换地方；刘备一方的人不得凭空消失；城池、后方兵马不得凭空没了。
  // 寻常的调动（数月到数年里换了驻地）没交代不算错，应用时补一句其间大事，不为此整份重推
  E.checkTransition = function (g, raw) {
    let o; try { o = parseJSON(raw); } catch (e) { return []; }
    if (!o || o.ending || !o.state) return [];
    const br = E.nextBranch(g), nx = br && AT.eras[br.era], problems = [];
    const known = E.lastKnown(g), lines = lineOf(g, o);
    for (const m of unexplainedMoves(g, o))
      if (/擒|囚|押|俘|软禁|被困|被围|围困/.test(m.from.note || ""))
        problems.push(`${m.name}最后在${m.from.where}（${m.from.era}，${m.from.date}，${m.from.note}），开局却在${m.to}：被擒、被围的人不能自己换地方，要在其间大事里写明他怎样脱身、获释或被押往何处`);
    if (!nx) return problems;
    const ref = refStartOf(br, nx).state, ad = adOf(o.state.date || ref.date);
    // 刘备一方仍在世的人，开局里要有他（列入名单、在兵马里点名，或在其间大事里写明死讯）
    const listed = JSON.stringify([o.state.figures || [], (o.state.forces || []).map(f => [f.name, f.note])]);
    for (const n of mustCarry(g, nx, ad)) {
      if (aliases(n).some(a => listed.includes(a))) continue;
      if (lines.some(l => aliases(n).some(a => l.includes(a)) && /死|卒|亡|逝|殁|遇害|阵亡/.test(l))) continue;
      problems.push(`${n}最后在${known[n].where}（${known[n].era}，${known[n].date}），开局里却没有他：没有死讯就不会消失，要写进开局的 figures`);
    }
    // 敌军兵数从上一时代末起算：两个时代地图上都有的地方，敌军总数不得无故涨过每年一万五千的补充
    {
      const last = g.chapters[g.chapters.length - 1].state, common = routeNodes(nx).filter(n => routeNodes(era(g)).includes(n));
      // 上一时代末没列出的地方（如一直按兵不动的洛阳中军），取本时代最后一次提到的数
      const byNode = {};
      const sides = { ...sidesOf(last), ...((o.state && o.state.sides) || {}) }, wasFoe = foeTest(era(g), sides), isFoe = foeTest(nx, sides);
      for (const c of g.chapters) for (const n of common) { const v = foeTotal((c.state.forces || []).filter(f => String(f.where || "").startsWith(n)), [n], wasFoe); if (v) byNode[n] = v; }
      for (const n of common) { const v = foeTotal((last.forces || []).filter(f => String(f.where || "").startsWith(n)), [n], wasFoe); if (v || byNode[n] === undefined) byNode[n] = v; }
      const before = Object.values(byNode).reduce((x, y) => x + y, 0), after = foeTotal(o.state.forces, common, isFoe);
      const t0 = parseDate(last.date, yearOf(last.date)), t1 = parseDate(o.state.date, yearOf(o.state.date));
      const yrs = t0 != null && t1 != null && t1 > t0 ? (t1 - t0) / 360 : 1;
      const allow = before * 1.1 + 15000 * Math.max(1, yrs) + 5000;
      if (before > 0 && after > allow && !lines.some(l => /抽调|调来|调集|征发|募兵|新募|河北|淮南|增兵|援/.test(l)))
        problems.push(`敌军在这几处（${common.slice(0, 8).join("、")}等）上一时代末约${Math.round(before / 1000) / 10}万，开局却有约${Math.round(after / 1000) / 10}万：前面打掉的不会自动补满，其间每年至多补充约一万五千；要多，在 years 里写明从哪里抽调，否则按上一时代末的实数起算`);
    }
    // 历代城池里刘备一方的城，到了下一时代地图上换了主人，要在其间大事里交代
    const ledger = placeLedger(g);
    for (const [w, v] of Object.entries(ledger)) {
      if (v !== "刘") continue;
      const now = w in nx.places ? (o.state.places || {})[w] : (o.beyond || {})[w];
      if (!now || now === "刘") continue;
      if (lines.some(l => l.includes(w))) continue;
      problems.push(`${w}上一时代末在刘备一方手里，开局却归${now}：城池不会无故易手，要在 years 里写明何时、怎样失守的，或改回刘`);
    }
    // 参考开局里刘备一方驻有兵马的后方要地，开局里也要有兵（或在其间大事里写明调往何处）
    const nodes = routeNodes(nx), nodeOf = w => nodes.find(n => w && String(w).startsWith(n));
    const have = new Set((o.state.forces || []).flatMap(f => String(f.where || "").split(/[、，,至与和及]/).map(nodeOf)).filter(Boolean));
    const places = { ...ref.places, ...(o.state.places || {}) };
    for (const f of ref.forces || []) {
      const w = nodeOf(f.where);
      if (!w || places[w] !== "刘" || have.has(w)) continue;
      if (lines.some(l => l.includes(w) && /兵|军|师/.test(l))) continue;
      problems.push(`${w}本有刘备一方的兵马（参考开局：${f.name}，${f.troops}），开局里${w}一支兵也没有：兵马不会凭空消失，要么保留，要么在其间大事里写明调往何处`);
    }
    return problems;
  };
  // 过渡稿能不能用：是完整的 JSON，且有结局或有开局与选项
  E.parsesAsTransition = function (raw) {
    try { const o = parseJSON(raw); return !!o && (!!o.ending || (!!o.state && Array.isArray(o.state.choices) && o.state.choices.length > 0)); } catch (e) { return false; }
  };
  E.buildTransitionRepairPrompt = (prompt, problems) => `${prompt}

【复核】你上一稿有以下不合理之处：
${problems.map(p => "- " + p).join("\n")}
请改正后重新输出完整 JSON：人物要么留在原处，要么在 years 里补上他调动的时间与缘由（须合乎当时局势与人物处境）；漏掉的人与兵马补进开局；开局局势、谋士进言与选项随之改写。`;

  // 连打时的坐镇：上一时代末仍在驻地坐镇的人，开局时还在原处就照旧坐镇；过渡中调走的人视为改任，不再受约束。
  // 下一时代参考开局写明的坐镇者（如原著荆州开局孔明镇成都），开局恰在其地的也算。
  E.carryPosts = function (g, nx, figures, br) {
    // 按地名比对，不看地图：中间某个时代的地图上没有江陵，孔明坐镇江陵也照样延续下去
    const prev = startOf(g).posts || era(g).posts || {}, refStart = refStartOf(br, nx) || {}, ref = refStart.posts || nx.posts || {};
    const known = E.lastKnown(g), at = (where, list) => list.some(n => String(where || "").startsWith(n)), out = {};
    for (const name of new Set([...Object.keys(prev), ...Object.keys(ref)])) {
      const f = (figures || []).find(x => x.name === name);
      if (!f) continue;
      const stayed = prev[name] && known[name] && at(known[name].where, prev[name]);
      const list = [stayed ? prev[name] : null, ref[name]].find(l => l && at(f.where, l));
      if (list) out[name] = list;
    }
    return out;
  };

  // 应用过渡：成功则把当前时代收进 g.past，换成下一时代的开局；返回 "next" 或 "lost"
  E.applyTransition = function (g, raw) {
    const ev = era(g), br = E.nextBranch(g), nx = AT.eras[br.era], ref = refStartOf(br, nx);
    const o = parseJSON(raw);
    const years = [...gapYears(g), ...(Array.isArray(o.years) ? o.years : []).filter(y => y && y.what)];
    // 没交代的寻常调动，补一句其间大事
    if (!o.ending) for (const m of unexplainedMoves(g, o)) years.push({ when: "其间", what: `${m.name}自${m.from.where}移驻${m.to}` });
    const yEvents = years.map(y => ({ date: String(y.when || ""), who: "", where: "", what: String(y.what), result: "", known: true }));
    const last = g.chapters[g.chapters.length - 1];
    if (o.ending) {
      g.chapters.push({ title: `第${cn(g.chapters.length + 1)}回`, text: "", state: { ...last.state, events: yEvents, ending: { ...o.ending, type: "败局" }, choices: [], counsel: [] } });
      return "lost";
    }
    const tg = { era: nx.id, start: "inherited", chapters: [{ state: ref.state }], policy: E.defaultPolicy(nx) };
    const s = normalize(tg, o.state || {}, JSON.parse(JSON.stringify(ref.state)), true);
    if (!s.choices.length) throw { code: "no_choices" };
    const posts = E.carryPosts(g, nx, s.figures, br);
    s.events = s.events.length ? s.events : yEvents;
    s.years = years;
    for (const [k, v] of Object.entries(carryGauges(g, nx, s.date))) s.gauges[k] = Math.max(0, Math.min(100, Math.max(v - 8, Math.min(v + 5, Number(s.gauges[k]) || v))));
    const ob = o.beyond && typeof o.beyond === "object" ? Object.fromEntries(Object.entries(o.beyond).filter(([, v]) => ["刘", "曹", "孙"].includes(v))) : {};
    s.beyond = beyondOf({ ...placeLedger(g), ...ob }, nx);
    s.sides = { ...sidesOf(last.state), ...(s.sides || {}) };
    if (!Object.keys(s.sides).length) delete s.sides;
    s.canon = mergeCanon({}, s.canon, allCanonIds(tg), 1);
    s.orders = []; s.delivered = []; s.in_transit = [];
    (g.past = g.past || []).push({ era: g.era, start: g.start, inherited: g.inherited, chapters: g.chapters, policy: g.policy, rail: g.rail, railOff: g.railOff, gap: g.gap });
    delete g.gap; delete g.advisorPlan;
    g.rail = false; delete g.railOff;  // 承接的开局没有原著节拍
    g.era = nx.id;
    g.start = "inherited";
    g.inherited = { label: o.label || "承接上局", blurb: "", setup: `【起点：承接《${ev.name}》】\n${o.setup || ""}`, tone: "", posts };
    g.policy = E.defaultPolicy(nx);
    g.chapters = [{ title: "第一回", text: "", state: s }];
    return "next";
  };

  // 撤回上一次过渡：丢掉当前时代，回到上一时代的终章，可以重新过渡（规则改了之后用）
  E.undoTransition = function (g) {
    const p = (g.past || []).pop();
    if (!p) return false;
    g.era = p.era; g.start = p.start; g.chapters = p.chapters; g.policy = p.policy; g.rail = p.rail;
    if (p.gap) g.gap = p.gap; else delete g.gap;
    if (p.inherited) g.inherited = p.inherited; else delete g.inherited;
    if (p.railOff != null) g.railOff = p.railOff; else delete g.railOff;
    if (!g.past.length) delete g.past;
    return true;
  };

  /* ───────── 本回变化：比较前后两回的局势，列出看得见的变化（不调模型） ───────── */

  E.turnDiff = function (g, prev, s) {
    if (!prev || !s) return [];
    const ev = era(g), P = ev.player, out = [];
    const SELF = { where: "所在", wounds: "伤势", mount: "坐骑", arms: "兵器", title: "官爵印信", pass: "文凭" };
    for (const [k, l] of Object.entries(SELF)) { const a = (prev.self || {})[k], b = (s.self || {})[k]; if (b && a !== b && k !== "where") out.push(`${l}：${a || "无"} → ${b}`); }
    const names = l => new Map((l || []).map(x => [x.name, x.note || ""]));
    for (const [k, l] of [["retinue", "随行"], ["goods", "随身"]]) {
      const a = names(prev[k]), b = names(s[k]);
      for (const [n, v] of b) if (!a.has(n)) out.push(`${l}添了：${n}${v ? `（${v}）` : ""}`); else if (a.get(n) !== v && k === "retinue" && /劫|失|散|亡|死|伤|病|擒|俘|囚|离|留|走|困/.test(v)) out.push(`${n}：${v}`);
      for (const n of a.keys()) if (!b.has(n)) out.push(`${l}少了：${n}`);
    }
    const bk = b => `${b.with}|${b.what}`, pb = new Set((prev.bonds || []).map(bk));
    for (const b of s.bonds || []) if (!pb.has(bk(b))) out.push(`人情：${b.with}，${b.what}`);
    const pv = new Map((prev.vows || []).map(v => [v.what, v.status]));
    for (const v of s.vows || []) if (pv.get(v.what) !== v.status) out.push(`誓约「${v.what}」：${v.status}`);
    for (const { id, who } of s.newFacts || []) if (who === P) { const f = E.knownFacts(s, P).find(x => x.id === id); if (f) out.push(`得知：${f.what}（${f.how}）`); }
    for (const [k, v] of Object.entries(ev.gauges || {})) { const d = Number((s.gauges || {})[k]) - Number((prev.gauges || {})[k]); if (d) out.push(`${v[0]} ${d > 0 ? "+" : ""}${d}`); }
    for (const [w, v] of Object.entries(s.places || {})) if ((prev.places || {})[w] && prev.places[w] !== v) out.push(`${w}：${(ev.factionNames || {})[prev.places[w]] || prev.places[w]} → ${(ev.factionNames || {})[v] || v}`);
    const wasDead = new Set((prev.figures || []).filter(f => /已故/.test(f.where || "")).map(f => f.name));
    for (const f of s.figures || []) if (/已故/.test(f.where || "") && !wasDead.has(f.name)) out.push(`${f.name}已故`);
    return out;
  };

  /* ───────── 世界图谱：只用玩家已知的、到某一回为止的内容 ───────── */

  // 历代各回排成一条线：{ seg, era, i, state, decision, title }；i 是该时代里的回次（0 为开局）
  E.atlasTurns = g => segmentsOf(g).flatMap((seg, s) => (seg.chapters || []).map((c, i) => ({ seg: s, era: seg.era, i, state: c.state || {}, decision: c.decision || "", title: c.title || "" })));

  const REL_KIND = [
    ["亲缘", /父|母|子|女|兄|弟|姊|妹|妻|夫人|嫂|叔|侄|甥|舅|族|姻|结义|义父|义子|亲家/],
    ["敌对", /仇|恨|敌|杀|斩|擒|俘|不睦|嫌|疑|忌|轻视|争|攻|袭|伐|辱|叛/],
    ["君臣", /倚重|主公|臣|部将|部下|麾下|辅佐|效力|奉|拜为|任用|器重|赏识|提拔|帐下|属/],
    ["情谊", /友|交|恩|敬|重|服|信|义|救|援|同|共|助|和|好|亲近|厚待/]
  ];
  const relKind = text => (REL_KIND.find(([, re]) => re.test(text)) || ["关联"])[0];

  // upto：图谱看到第几条（E.atlasTurns 的下标），省略为最新一回。done：本时代已终局，暗事也可以看
  E.atlas = function (g, upto) {
    const turns = E.atlasTurns(g), k = Math.max(0, Math.min(turns.length - 1, upto == null ? turns.length - 1 : upto));
    const seen = turns.slice(0, k + 1), now = turns[k], ev = AT.eras[now.era] || era(g);
    const done = !!now.state.ending;
    const ad = adOf(now.state.date);
    const players = [...new Set(seen.map(t => (AT.eras[t.era] || {}).player).filter(Boolean))];
    // 人物：到此为止在名单里出现过的人，取最后一次的下落；阵营按人物卡与历次改换阵营
    const people = {};
    let sides = {};
    for (const t of seen) {
      sides = { ...sides, ...sidesOf(t.state) };
      for (const f of t.state.figures || []) if (f && f.name && (card(f.name) || String(f.name).length > 1)) people[f.name] = { name: f.name, where: String(f.where || ""), note: String(f.note || ""), date: t.state.date, era: (AT.eras[t.era] || {}).name || t.era, first: people[f.name] ? people[f.name].first : t };
    }
    for (const p of players) if (!people[p]) people[p] = { name: p, where: "", note: "", date: now.state.date, era: ev.name, first: seen[0] };
    const evOf = t => AT.eras[t.era] || ev;
    for (const p of Object.values(people)) {
      const c = card(p.name), t = c ? titleAt(p.name, ad, ev) : null;
      p.faction = sides[p.name] || (t && t.faction) || "";
      p.title = t ? t.title : "";
      p.dead = /已故|死|殁/.test(p.where);
      p.player = players.includes(p.name);
      delete p.first;
    }
    const names = Object.keys(people);
    // 关系：人物卡里的亲缘与关系（演义设定），加上本局已知事件里两人之间的事（注明第几回）
    const edges = {};
    // 关系的性质：人情账（人物剧本里写明的）优先，其次本局的敌对之事，再次人物卡；本局寻常往来不改性质
    const RANK = { bond: 3, hostile: 2, card: 1, event: 0 };
    const edge = (a, b, kind, text, src, how) => {
      if (a === b || !people[a] || !people[b]) return;
      const key = [a, b].sort().join("|"), e = edges[key] || (edges[key] = { a, b, kind, rank: -1, items: [] });
      if (e.items.some(x => x.text === text)) return;
      e.items.push({ kind, text, src });
      if (RANK[how] >= e.rank) { e.kind = kind; e.rank = RANK[how]; }
    };
    const HOSTILE = /斩|杀|擒|俘|攻|袭|伐|叛|骂|辱|拒|围|追|截|伏击|刺|毒/;
    const namesIn = text => names.filter(n => aliases(n).some(x => x.length > 1 && String(text).includes(x)));
    for (const n of names) {
      const c = cardIn(n, ev);
      if (!c) continue;
      for (const r of [c.kin, ...(c.relations || [])].filter(Boolean)) for (const m of namesIn(r)) edge(n, m, relKind(r), r, "card", "card");
    }
    for (const t of seen) {
      const label = `${(evOf(t)).name}第${cn(t.i + 1)}回`;
      for (const e of t.state.events || []) {
        if (e.known === false && !done) continue;
        const who = E.whoIs(e.who), text = `${e.what || ""}${e.result ? "，" + e.result : ""}`;
        if (!who || !people[who]) continue;
        // 敌对：动作落在对方身上（"斩某某""攻某某"），只是一同攻城的不算
        const what = String(e.what || ""), hm = HOSTILE.exec(what);
        const hostileTo = m => !!hm && aliases(m).some(x => x.length > 1 && what.indexOf(x, hm.index) > hm.index);
        for (const m of namesIn(text)) if (m !== who) { const h = hostileTo(m); edge(who, m, h ? "敌对" : "往来", `${e.date || ""} ${e.who}${what}${e.result ? "，" + e.result : ""}`, label, h ? "hostile" : "event"); }
      }
      // 人物剧本：人情账（具体的事，带来路）
      for (const b of t.state.bonds || []) {
        const a = E.whoIs(b.of) || (evOf(t)).player, o = E.whoIs(b.with);
        if (a && o) edge(a, o, b.kind || relKind(b.what || ""), `${b.what}${b.since ? `（${b.since}）` : ""}`, label, "bond");
      }
    }
    // 势力：按阵营列人物与城池
    const fnames = { "刘": "刘备", "孙": "孙权", "曹": "曹操", ...(ev.factionNames || {}) };
    const factions = {};
    for (const p of Object.values(people)) (factions[p.faction || "其他"] = factions[p.faction || "其他"] || { key: p.faction || "其他", name: fnames[p.faction] || p.faction || "其他", people: [], places: [] }).people.push(p.name);
    for (const [w, v] of Object.entries(now.state.places || {})) if (factions[v]) factions[v].places.push(w); else if (v && v !== "争") (factions[v] = { key: v, name: fnames[v] || v, people: [], places: [w] });
    // 时间线：本时代的原著事件（到此回的状态）与本局各回已知的事
    const cs = now.state.canon || {};
    const canon = (ev.canonEvents || []).map(c => ({ id: c.id, name: c.name, ref: c.ref, status: (cs[c.id] || {}).status || "未到时", note: (cs[c.id] || {}).note || "", chapter: (cs[c.id] || {}).chapter || null }));
    const story = seen.filter(t => t.i > 0 || t.seg > 0 || (t.state.events || []).length).map(t => ({
      era: (evOf(t)).name, i: t.i, date: t.state.date, title: t.title, chronicle: t.state.chronicle || "",
      events: (t.state.events || []).filter(e => e.known !== false || done).map(e => ({ date: e.date || "", who: e.who || "", where: e.where || "", what: e.what || "", result: e.result || "", dark: e.known === false }))
    }));
    // 地图：本时代的城池归属，加上玩家走过的路
    const nodes = routeNodes(ev);
    const path = seen.filter(t => t.era === now.era && t.seg === now.seg).map(t => {
      const f = (t.state.figures || []).find(x => x.name === ev.player);
      return (f && nodes.find(n => String(f.where).includes(n))) || null;
    }).filter((w, i, a) => w && w !== a[i - 1]);
    return { turns, k, now, era: ev, done, people, edges: Object.values(edges).map(({ rank, ...e }) => e), factions: Object.values(factions), canon, story, path };
  };

  // 我的世界线：历代各回的命令，与原著分开的那一回；回到某回另作决断时丢下的分支（g.abandoned）也列出来
  E.worldline = function (g) {
    const segs = segmentsOf(g);
    return segs.map((seg, s) => {
      const ev = AT.eras[seg.era] || {}, as = { ...seg, past: segs.slice(0, s) }, so = seg.start === "inherited" ? seg.inherited : (ev.starts || {})[seg.start];
      const rails = !!(so && so.rails), off = seg.railOff;
      return {
        seg: s, era: ev.name || seg.era, start: (so && so.label) || "", rails,
        chapters: (seg.chapters || []).map((c, i) => ({
          i, date: (c.state || {}).date || "", title: c.title || "", chronicle: (c.state || {}).chronicle || "", decision: c.decision || "",
          who: !c.decision ? "" : ev.kind === "persona" ? `${ev.player}所为` : `${E.playerTitle(as, i)}之令`,
          track: !rails ? "自由" : off == null ? (seg.rail === false ? "自由" : "原著") : i + 1 < off ? "原著" : i + 1 === off ? "分岔" : "自由",
          ending: (c.state || {}).ending ? { title: c.state.ending.title, type: c.state.ending.type, total: c.state.ending.total } : null
        })),
        abandoned: (g.abandoned || []).filter(a => a.era === seg.era && a.seg === s)
      };
    });
  };

  /* ───────── 说书：把已定之事写成文字 ───────── */

  const longSpan = (g, i) => { if (!isHist(era(g)) || !g.chapters[i - 1]) return false; const a = g.chapters[i - 1].state.date, b = g.chapters[i].state.date, x = parseDate(a, yearOf(a)), y = parseDate(b, yearOf(b)); return x != null && y != null && y - x > 360; };
  E.buildNarratePrompt = function (g, i) {
    const ev = era(g), so = startOf(g);
    const s = g.chapters[i].state, prev = g.chapters[i - 1];
    const tail = prev && prev.text ? prev.text.split(/\n+/).filter(Boolean).slice(-2).join("\n") : "";
    // 承接上一时代的第一回：上一时代已经写过的事不再重述，只写它终局之后的事
    const ps = i === 0 && g.start === "inherited" && (g.past || []).length ? g.past[g.past.length - 1] : null;
    const pLast = ps && ps.chapters[ps.chapters.length - 1];
    const pEnd = pLast ? parseDate(pLast.state.date, yearOf(pLast.state.date)) : null;
    const after = e => { const t = parseDate(e && (e.date || e.when), yearOf(s.date)); return pEnd == null || t == null || t > pEnd; };
    const events = ps ? (s.events || []).filter(after) : s.events;
    const recap = ps ? `【前情】（上一时代《${(AT.eras[ps.era] || {}).name || ps.era}》已经写过，读者都看过，不得重述）
上一时代终于${pLast.state.date}，结局：${(pLast.state.ending || {}).title || ""}。${(pLast.state.ending || {}).summary || ""}
上一时代最后一回的结尾：
${pLast.text ? pLast.text.split(/\n+/).filter(Boolean).slice(-3).join("\n") : "（无）"}
本回是新时代的第一回：开头用一两句承接前情（如"却说自……以来"），上一时代已写过的事（终局之前的战事、救援、降叛）不得重新铺陈；正文从上一时代终局之后写起${(s.years || []).filter(after).length ? `，其间数年的大事择要带过：${(s.years || []).filter(after).map(y => `${y.when}${y.what}`).join("；")}` : ""}。

` : "";
    const material = JSON.stringify([events, s.autonomous, s.counsel, s.foreshadow, s.delivered]) + ((prev && prev.text) || "").slice(-300);
    return `${narrateRules(g, adOf(s.date), material, s)}

${so.tone || ""}

【前几${civOf(ev) === "west" ? "章已用过的章名" : "回已用过的回目与结尾诗句"}】（不得重复，也不要化用相同字句）
${g.chapters.slice(0, i).filter(c => c.text).map(c => `${c.title}${(c.text.split(/\n+/).filter(Boolean).filter(x => /^正是/.test(x.trim())).pop() || "") ? "　" + c.text.split(/\n+/).filter(Boolean).filter(x => /^正是/.test(x.trim())).pop().trim() : ""}`).join("\n") || "（无）"}

${recap}【上一回结尾】
${tail || "（无）"}

【${isPersona(g) ? `${ev.player}上一回所为` : `${ev.player}上一回的命令`}】
${(prev && prev.decision) || "（无）"}

【本回时间】${s.date}${s.ending ? `
本回为终章：篇幅可放宽到一千二百至一千五百字；若跨越多年、事件众多，切忌平均铺成流水账，须先简略交代过渡，把大半笔墨留给一两处最动人的核心场景（如故友重逢、最后一次执笔、临终辞世或定局时刻），放慢节奏写足神态、对白与余韵。${g.chapters.slice(0, i).some(c => (c.state.foreshadow || []).length) ? `前几回正文里埋下的细节（${g.chapters.slice(0, i).flatMap(c => (c.state.foreshadow || []).map(f => f.line)).join("；")}），本回已定之事里兑现了的，正文要照应回去，让读者认出来。` : ""}` : longSpan(g, i) ? `
本回跨越多年（上一回止于${prev.state.date}）：切忌把多年间的每条事件按年份平铺成编年流水账！开篇简收上一回所为的着落，将数年中次要的推移合并压缩成一段凝练过渡（一两百字以内，不必逐年报账），把至少三分之二的篇幅集中给本回最核心的一处或两处戏剧场面，放慢笔触写足具体空间、神态与交锋；篇幅可以放宽到一千至一千三百字。` : ""}

【本回已定之事】（按时间先后）
${JSON.stringify(events)}

${isPersona(g) ? `【${ev.player}此刻的处境】（背景状态参考：正文只写本回真正用到或发生变化的物件与随从，严禁每回像点名清点一样把随身兵器、指环、衣甲、手稿和随行人员逐一再写一遍）
${JSON.stringify({ self: s.self, retinue: s.retinue, goods: s.goods })}

【本回到达的行程与送达的书信】
${(s.delivered || []).map(o => orderLine(o, reignOf(g))).join("\n") || "（无）"}` : `【前方自决】
${JSON.stringify(s.autonomous)}

【本回送达的军令】
${(s.delivered || []).map(o => orderLine(o, reignOf(g))).join("\n") || "（无）"}`}

【必须埋下的伏笔】
${JSON.stringify(s.foreshadow)}

【人物此刻处境】（言行和提及都要合乎处境：被囚者不能出降、领兵、发号施令，已故者不能出场；谋士进言照原意写，不得改换所指之人）
${(s.figures || []).map(f => `${f.name}：${f.where}，${f.note || ""}`).join("；")}

【本回结尾${ev.player}面对的局面】
${s.assessment || s.chronicle || ""}${s.ending ? `\n本回为终章，结局：${s.ending.title}。${s.ending.summary}` : ""}

【${isPersona(g) ? `身边人的话】（有则自然融进正文或收尾，切忌每回结尾都演成两人一劝一拦的对称桥段；无则直接落到${ev.player}独处思量或终局余韵）` : "谋士进言】（写成结尾朝堂上的一幕或拆读来信）"}
${(s.counsel || []).map(c => `${c.who}（${c.how}）：${c.says}`).join("\n") || "（无）"}

请写第${cn(i + 1)}${civOf(ev) === "west" ? `章。第一行写章名，形如"第${cn(i + 1)}章　某某"，章名是一个四到十二字的短语，不必对仗` : `回。第一行写回目，形如"第${cn(i + 1)}回　七字或八字上句　七字或八字下句"，上下句字数相同（同为七字或同为八字）`}，空一行后写正文，段落之间空一行。只输出回目和正文，只写一遍：不要先打草稿再重写，不要"注""说明"之类的话。`;
  };

  // 回目与结尾"正是"诗句：上下句字数要相同（回目同为七字或八字）。模型常写错，由代码量过，不合就用快速档单独改
  const hanLen = s => String(s || "").replace(/[\s，。、；：！？“”"'‘’,.!?;:·…—]/g, "").length;
  const titleHalves = title => String(title || "").replace(/^第[一二三四五六七八九十百零〇\d]+[回章]/, "").trim().split(/[\s　]+/).filter(Boolean);
  const coupletLine = text => String(text || "").split(/\n+/).map(x => x.trim()).filter(x => /^正是/.test(x)).pop() || "";
  const coupletHalves = line => line.replace(/^正是[：:]?/, "").replace(/[。.]$/, "").split(/[，,；;]/).map(x => x.trim()).filter(Boolean);
  E.storyFormatProblems = function (title, text) {
    const out = [], t = titleHalves(title), c = coupletHalves(coupletLine(text));
    if (t.length === 2 && (hanLen(t[0]) !== hanLen(t[1]) || ![7, 8].includes(hanLen(t[0]))))
      out.push(`回目"${t.join("　")}"上句${hanLen(t[0])}字、下句${hanLen(t[1])}字，要改成同为七字或同为八字`);
    if (c.length === 2 && hanLen(c[0]) !== hanLen(c[1]))
      out.push(`结尾诗句"${c.join("，")}"上句${hanLen(c[0])}字、下句${hanLen(c[1])}字，要改成字数相同`);
    return out;
  };
  E.buildStoryFormatFixPrompt = (title, text, problems) => `下面是一回章回小说的回目与结尾诗句，有字数不合的地方：
${problems.map(p => "- " + p).join("\n")}
回目：${title}
结尾：${coupletLine(text) || "（无）"}
请改正：回目上下句同为七字或同为八字，结尾诗句上下句字数相同。意思、对仗、人名地名尽量保留，全部用中文。只输出两行，不要别的文字：
第一行：回目，形如"第某回　上句　下句"（回次照原样）
第二行：结尾诗句，形如"正是：上句，下句。"（原文没有结尾诗句就写"无"）`;
  // 把改好的回目与诗句换回去；改后仍不合就保留原样
  E.applyStoryFormatFix = function (title, text, raw) {
    const lines = String(raw || "").split("\n").map(x => x.trim()).filter(Boolean);
    const nt = (lines.find(x => /^第[^回]*回/.test(x)) || "").replace(/^#+\s*/, "");
    const nc = lines.find(x => /^正是/.test(x)) || "";
    let t2 = title, x2 = text;
    if (nt && titleHalves(nt).length === 2 && !E.storyFormatProblems(nt, "").length) t2 = nt;
    const old = coupletLine(text);
    if (old && nc && coupletHalves(nc).length === 2 && !E.storyFormatProblems("", nc).length) x2 = text.replace(old, nc);
    return { title: t2, text: x2 };
  };

  // 第一行是回目，其余是正文。模型偶尔先写一遍草稿、再写"【注：以下为正式正文】"和回目重写一遍：只取最后一个回目之后的
  E.splitStory = function (raw) {
    let lines = String(raw).trim().split("\n").filter(l => !/^\s*[【\[（(]\s*(注|说明|备注|按)[:：]/.test(l) && !/^\s*(注|说明|备注)[:：]/.test(l));
    const isTitle = l => /^\s*(#+\s*)?第[一二三四五六七八九十百零〇\d]+[回章][\s　]/.test(l);
    let k = -1;
    lines.forEach((l, i) => { if (i > 0 && isTitle(l)) k = i; });
    if (k > 0) lines = lines.slice(k);
    const title = (lines.shift() || "").replace(/^#+\s*/, "").trim();
    return { title, text: lines.join("\n").trim() };
  };

  // 夹杂外文的段落交给快速档改写成中文，其余原样保留
  E.buildLatinFixPrompt = paras => `下面几段章回小说的文字里夹杂了英文单词。把英文改成合乎上下文的中文（半文半白），其余一字不改。逐段输出，段与段之间单独一行写 =====，不要任何其他文字。

${paras.join("\n=====\n")}`;
})(globalThis.AT = globalThis.AT || {});
