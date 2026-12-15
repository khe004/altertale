// 书架：把一局的正文整理成一篇可以回头再读的文章，存在页面里。
// claude.ai 上存进 db（每人私有的 data/users/<id>/…，换设备、清浏览器都还在）；本地运行时存 localStorage。
// 只收完本：打到结局才上架，书名是「主角-终局判词」。同一局走到不同结局（另作决断、接着打下一时代）各成一本；同一条路重存不重复。正文按块分段存，单个文档不超过 db 的 256 KiB 上限。
(function () {
  "use strict";
  const G = typeof window !== "undefined" ? window : globalThis;
  const AT = G.AT = G.AT || {};
  const E = AT.engine;
  const LOCAL = "altertale-shelf";
  const PART = 150000;   // 每段正文约 15 万字节以内

  const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const strip = t => String(t || "").replace(/^第[一二三四五六七八九十百零〇\d]+[回章][\s　]*/, "").trim();

  // 一局 → 文章：各时代成卷，每回一章，章末附当时的命令，卷末是结局；时代之间的几年单列
  function build(g) {
    const segs = [...(g.past || []), g];
    const blocks = [];
    let chapters = 0, chars = 0, end = null;
    segs.forEach((s, si) => {
      const ev = E.era(s), chs = s.chapters || [];
      if (!chs.length) return;
      const ctx = { ...s, past: segs.slice(0, si) };
      const start = s.start === "inherited" ? null : (ev.starts || {})[s.start];
      blocks.push({ k: "vol", name: ev.name, note: start ? `起于「${start.label}」` : "" });
      const yrs = (chs[0].state && chs[0].state.years) || [];
      if (yrs.length) blocks.push({ k: "years", items: yrs.map(y => ({ when: y.when || "", what: y.what || "" })) });
      chs.forEach((c, i) => {
        const st = c.state || {};
        const brief = c.text ? "" : (st.events || []).filter(e => e.known !== false).map(e => `${e.date ? e.date + "，" : ""}${e.who || ""}${e.what || ""}${e.result ? "，" + e.result : ""}`).join("\n") || st.chronicle || "";
        if (c.text || brief) {
          blocks.push({ k: "ch", n: i + 1, title: strip(c.title) || `第${E.cn(i + 1)}回`, text: c.text || "", brief,
            ...(c.imageId ? { imageId: c.imageId, imageCaption: c.imageCaption || "" } : {}) });
          chapters++; chars += String(c.text || brief).length;
        }
        if (c.decision) blocks.push({ k: "order", who: E.orderLabel(ctx, i), text: c.decision });
      });
      const e = (chs[chs.length - 1].state || {}).ending;
      if (e) { end = { title: e.title || "", type: e.type || "", summary: e.summary || "" }; blocks.push({ k: "end", ...end }); }
      else end = null;
    });
    const names = [...new Set(segs.filter(s => (s.chapters || []).length).map(s => E.era(s).name))];
    const first = E.era(segs[0]), s0 = segs[0];
    const start = s0.start === "inherited" ? null : (first.starts || {})[s0.start];
    const last = E.era(segs[segs.length - 1]);
    const hero = last.player || first.player || "";
    const title = end && end.title ? `${hero ? hero + "-" : ""}${end.title}` : names.length > 1 ? `${names[0]}至${names[names.length - 1]}` : names[0] || "无名";
    const sub = [names.length > 1 ? `${names[0]}至${names[names.length - 1]}` : names[0], start ? `起于「${start.label}」` : "", `${E.cn(chapters)}回`].filter(Boolean).join(" · ");
    // 一条路一本：局号 + 历代命令与结局的指纹
    const path = segs.map(s => (s.chapters || []).map(c => c.decision || "").join("|") + "#" + (((s.chapters || []).at(-1) || {}).state || {}).ending?.title).join("/");
    let h = 0; for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) | 0;
    return { id: `${g.storyId}-${(h >>> 0).toString(36)}`, title, sub, eras: names, chapters, chars, end, blocks,
      ...(g.coverImageId ? { coverImageId: g.coverImageId, coverCaption: g.coverCaption || "" } : {}) };
  }

  // 内容指纹：同一局没变就不重写
  const sig = a => { let h = 0; const s = JSON.stringify(a.blocks) + a.title + (a.coverImageId || ""); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return `${s.length}:${h}`; };

  function split(blocks) {
    const parts = [[]]; let size = 0;
    for (const b of blocks) {
      const n = new Blob([JSON.stringify(b)]).size;
      if (size + n > PART && parts[parts.length - 1].length) { parts.push([]); size = 0; }
      parts[parts.length - 1].push(b); size += n;
    }
    return parts;
  }

  /* ───────── 存储：插件、db 或 localStorage ───────── */
  let backend = null;
  async function open() {
    if (backend) return backend;
    if (G.AT_HOST && G.AT_HOST.shelf) {
      backend = {
        kind: "plugin",
        async list() { return G.AT_HOST.shelf.list(); },
        async get(id) { return G.AT_HOST.shelf.get(id); },
        async put(a, meta) { return G.AT_HOST.shelf.put(a, meta); },
        async del(id) { return G.AT_HOST.shelf.del(id); },
      };
      return backend;
    }
    let db = null, uid = null;
    try {
      if (G.claude && typeof G.claude.use === "function") {
        const [d, u] = await Promise.all([G.claude.use("db"), G.claude.use("user")]);
        if (d && u) { uid = await u.id(); if (uid) db = d; }
      }
    } catch (e) { db = null; }
    if (db) {
      const col = () => db.collection(`data/users/${uid}`);
      const timed = (p, ms = 15000) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error("timeout")), ms))]);
      backend = {
        kind: "db",
        async list() {
          const q = await timed(col().get());
          return q.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.title);
        },
        async get(id) {
          const m = await timed(col().doc(id).get());
          if (!m.exists) return null;
          const meta = m.data(), ref = col().doc(id).collection("p");
          const ps = await timed(Promise.all(Array.from({ length: meta.parts || 0 }, (_, i) => ref.doc(String(i)).get())));
          return { id, ...meta, blocks: ps.flatMap(p => (p.exists && p.data().blocks) || []) };
        },
        async put(a, meta) {
          const parts = split(a.blocks), ref = col().doc(a.id).collection("p");
          const old = await timed(col().doc(a.id).get());
          const oldN = old.exists ? old.data().parts || 0 : 0;
          for (let i = 0; i < parts.length; i++) await timed(ref.doc(String(i)).set({ blocks: parts[i] }));
          await timed(col().doc(a.id).set({ ...meta, parts: parts.length }));
          for (let i = parts.length; i < oldN; i++) { try { await ref.doc(String(i)).delete(); } catch (e) {} }
        },
        async del(id) {
          const m = await timed(col().doc(id).get());
          const n = m.exists ? m.data().parts || 0 : 0;
          await timed(col().doc(id).delete());
          for (let i = 0; i < n; i++) { try { await col().doc(id).collection("p").doc(String(i)).delete(); } catch (e) {} }
        },
      };
    } else {
      const read = () => { try { const o = JSON.parse(localStorage.getItem(LOCAL) || "{}"); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } };
      const write = o => localStorage.setItem(LOCAL, JSON.stringify(o));
      backend = {
        kind: "local",
        async list() { return Object.values(read()).map(({ blocks, ...m }) => m); },
        async get(id) { return read()[id] || null; },
        async put(a, meta) { const o = read(); o[a.id] = { id: a.id, ...meta, blocks: a.blocks }; write(o); },
        async del(id) { const o = read(); delete o[id]; write(o); },
      };
    }
    return backend;
  }

  let cache = null;   // 书架目录（不含正文）
  async function list(force) {
    if (cache && !force) return cache;
    const b = await open();
    cache = (await b.list()).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
    return cache;
  }
  const has = id => !!(cache && cache.some(x => x.id === id));

  // 完本：这一时代打到了结局。nextEra 为空就是这条世界线到头了（自动上架）；还能接下一时代的，要玩家点「就此完本」
  const ended = g => !!(g && g.chapters && g.chapters.length && (g.chapters.at(-1).state || {}).ending);
  const final = g => ended(g) && !E.nextEra(g);
  const idOf = g => (g.storyId ? build(g).id : null);

  // 收进书架：只收完本；同一条路已在就只在内容变了时重写。返回 { changed, article }
  async function put(g) {
    if (!ended(g)) throw new Error("unfinished");
    if (!g.storyId) g.storyId = newId();
    const a = build(g);
    if (!a.chapters) throw new Error("empty");
    const b = await open();
    if (!cache) await list();
    const prev = cache.find(x => x.id === a.id);
    const s = sig(a);
    if (prev && prev.sig === s) return { changed: false, article: prev };
    const meta = { title: a.title, sub: a.sub, eras: a.eras, chapters: a.chapters, chars: a.chars, end: a.end, sig: s,
      ...(a.coverImageId ? { coverImageId: a.coverImageId, coverCaption: a.coverCaption || "" } : {}),
      createdAt: prev ? prev.createdAt : Date.now(), updatedAt: Date.now() };
    await b.put(a, meta);
    cache = [{ id: a.id, ...meta }, ...cache.filter(x => x.id !== a.id)];
    return { changed: true, article: cache[0] };
  }
  async function get(id) { return (await open()).get(id); }
  async function del(id) { await (await open()).del(id); if (cache) cache = cache.filter(x => x.id !== id); }

  // 纯文本（下载用）
  function toText(a) {
    const L = [`${a.title}`, a.sub || "", ""];
    for (const b of a.blocks || []) {
      if (b.k === "vol") L.push("", `【${b.name}】${b.note ? "　" + b.note : ""}`, "");
      else if (b.k === "years") L.push("其间数年", ...b.items.map(y => `　${y.when}　${y.what}`), "");
      else if (b.k === "ch") L.push(`第${E.cn(b.n)}回　${b.title}`, "", ...(b.text || b.brief).split(/\n+/).map(s => s.trim()).filter(Boolean).map(s => `　　${s}`), "");
      else if (b.k === "order") L.push(`〔${b.who}〕${b.text}`, "");
      else if (b.k === "end") L.push(`终章「${b.title}」${b.type ? "（" + b.type + "）" : ""}`, b.summary, "");
    }
    return L.join("\n");
  }

  AT.shelf = { build, split, ended, final, idOf, put, get, del, list, has, toText, open, backend: () => backend && backend.kind };
})();
