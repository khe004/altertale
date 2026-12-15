import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadLifeData } from "./lifeDataLoader.mjs";

function listEraFiles(repoRoot) {
  const erasDir = path.join(repoRoot, "web", "data", "eras");
  const preferred = [
    "ruchuan.js",
    "hanzhong.js",
    "jingzhou.js",
    "fujingzhou.js",
    "beifa.js",
    "yiling.js",
    "dongxi.js",
    "kongming.js",
    "nanzheng.js",
    "qishan.js",
    "zaichu.js",
    "wuzhang.js",
    "guanzhong.js",
    "qianli.js",
  ];
  const all = fs.readdirSync(erasDir).filter((f) => f.endsWith(".js"));
  const rest = all.filter((f) => !preferred.includes(f)).sort();
  return [...preferred.filter((f) => all.includes(f)), ...rest].map((f) => path.join("data", "eras", f));
}

export function createEngineContext(repoRoot) {
  const sandbox = {
    AT: {},
    console,
    Math,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    Error,
    SyntaxError,
    TypeError,
    TextEncoder,
    Blob,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  const webRoot = path.join(repoRoot, "web");
  const scripts = [
    path.join("data", "characters.js"),
    path.join("data", "background.js"),
    ...listEraFiles(repoRoot),
    "engine.js",
    path.join("data", "lives", "index.js"),
    "life.js",
    "shelf.js",
  ];

  for (const rel of scripts) {
    const abs = path.join(webRoot, rel);
    const code = fs.readFileSync(abs, "utf8");
    vm.runInContext(code, ctx, { filename: rel });
  }

  return {
    ctx,
    repoRoot,
    AT: ctx.AT,
    E: ctx.AT.engine,
    L: ctx.AT.life,
    shelf: ctx.AT.shelf,
  };
}

function applyWestIndex(AT, res) {
  if (!res || AT.lives?.west) return;
  const L = (AT.lives = AT.lives || {});
  const base = (L.eras = L.eras || []).length;
  if (Array.isArray(res.eras)) L.eras.push(...res.eras);
  if (Array.isArray(res.books)) (L.books = L.books || []).push(...res.books);
  L.west = (res.data || []).map((r) => {
    const copy = [...r];
    copy[3] = (copy[3] || 0) + base;
    return copy;
  });
}

export async function ensureLifeLoaded(env, { books = [], thin = false, name = "", lifeEra = null } = {}) {
  const { AT, L } = env;
  if (lifeEra && !AT.eras[lifeEra.id]) {
    L.register(lifeEra);
  }
  if (thin && !AT.lives.pilot) {
    const res = await loadLifeData(env.repoRoot, "pilot");
    AT.lives.pilot = res.data;
  }
  const hasWestBook = books.some((b) => String(b).startsWith("west/"));
  if (hasWestBook && !AT.lives.west) {
    const res = await loadLifeData(env.repoRoot, "west/index");
    applyWestIndex(AT, res);
  }
  for (const id of books) {
    if (AT.lifeBooks && AT.lifeBooks[id]) continue;
    const res = await loadLifeData(env.repoRoot, id);
    if (res.kind === "book" && res.id) {
      AT.lifeBooks = AT.lifeBooks || {};
      AT.lifeBooks[res.id] = res.data;
    }
  }
  if (name) {
    let p = L.find(name);
    if (!p && !AT.lives.pilot) {
      const res = await loadLifeData(env.repoRoot, "pilot");
      AT.lives.pilot = res.data;
      p = L.find(name);
    }
    if (!p && !AT.lives.west) {
      try {
        const res = await loadLifeData(env.repoRoot, "west/index");
        applyWestIndex(AT, res);
        p = L.find(name);
      } catch {}
    }
    return p;
  }
  return null;
}

function shelfSig(article) {
  let h = 0;
  const s = JSON.stringify(article.blocks) + article.title;
  for (let i = 0; i < s.length; i += 1) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return `${s.length}:${h}`;
}

export async function syncShelfOnServer(env, store, game, shelfBackup = null) {
  if (!game || !env.shelf.ended(game)) return false;
  if (game.lifeEra && !env.AT.eras[game.era]) {
    env.L.register(game.lifeEra);
  }
  const hadStoryId = Boolean(game.storyId);
  const existingId = hadStoryId ? env.shelf.idOf(game) : null;
  if (existingId && game.shelfOff === existingId) return false;
  const existing = existingId ? await store.getShelf(existingId) : null;
  if (!env.shelf.final(game) && !existing) return false;

  if (!game.storyId) {
    game.storyId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }
  const article = env.shelf.build(game);
  if (!article.chapters) return false;
  const sig = shelfSig(article);
  if (existing && existing.sig === sig) return false;

  const meta = {
    title: article.title,
    sub: article.sub,
    eras: article.eras,
    chapters: article.chapters,
    chars: article.chars,
    end: article.end,
    ...(article.coverImageId ? { coverImageId: article.coverImageId, coverCaption: article.coverCaption || "" } : {}),
    sig,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  await store.putShelf(article, meta);
  if (shelfBackup) {
    shelfBackup.syncBook(article, meta).catch(() => {});
  }
  return !hadStoryId;
}
