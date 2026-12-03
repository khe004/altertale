// 随机一生：从华夏舆图导入的人物与事件（web/data/lives/）里抽人、取其一生经历。纯逻辑，不碰页面；网页和 tools 共用。
// 依赖 AT.lives（抽签池，index.js）与 AT.lifeBooks（分卷包，按需载入）。
(function (AT) {
  const L = AT.life = {};
  const P = row => ({ name: row[0], zi: row[1], life: row[2], era: AT.lives.eras[row[3]], books: row[4], n: row[5], first: row[6], last: row[7], blurb: row[8] });
  L.person = P;

  // 体量：小人物 5～9 件，大人物 10 件以上
  L.SIZES = { "": "不限", small: "小人物（5～9 件）", big: "大人物（10 件以上）" };
  L.pool = (f = {}) => AT.lives.people.filter(r =>
    (f.era == null || f.era === "" || AT.lives.eras[r[3]] === f.era) &&
    (!f.size || (f.size === "small" ? r[5] < 10 : r[5] >= 10)));
  L.pick = (f, rand = Math.random, not) => {
    let pool = L.pool(f);
    if (not && pool.length > 1) pool = pool.filter(r => r[0] !== not);
    return pool.length ? P(pool[Math.floor(rand() * pool.length)]) : null;
  };
  L.find = name => { const r = AT.lives.people.find(r => r[0] === name); return r ? P(r) : null; };
  L.book = id => AT.lives.books.find(b => b[0] === id);
  L.missing = p => p.books.filter(id => !AT.lifeBooks[id]);

  // 年份写法：前 206 年、公元 25 年
  L.year = y => y < 0 ? `前 ${-y} 年` : `${y} 年`;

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

  // 简介与各卷的势力
  L.bio = p => {
    for (const id of p.books) { const B = AT.lifeBooks[id], c = B && B.people[p.name]; if (c) return c[2]; }
    return p.blurb;
  };
  L.factions = p => p.books.map(id => { const B = AT.lifeBooks[id], c = B && B.people[p.name]; return c ? c[3] : null; });

  // 同场人物：与此人共同经历事件最多的人，[名, 共同件数]
  L.costars = (p, evs = L.events(p), n = 40) => {
    const c = new Map();
    for (const e of evs) for (const w of e.who) if (w !== p.name) c.set(w, (c.get(w) || 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1]).slice(0, n);
  };

  // 原文引文 **…** / **书|…** 改成引号
  L.plain = s => String(s || "").replace(/\*\*([^*|]*\|)?([^*]*)\*\*/g, "“$2”");
})(globalThis.AT = globalThis.AT || {});
