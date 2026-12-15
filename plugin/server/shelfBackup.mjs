import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_SHELF_REPO = "https://github.com/khe004/altertale-shelf.git";
export const GEMINI_AUTHOR = "Gemini neon";
export const GEMINI_MARK = "<!-- altertale-shelf: gemini-neon-sync";

function cn(n) {
  const d = "零一二三四五六七八九";
  if (n < 10) return d[n];
  if (n < 20) return "十" + (n % 10 ? d[n % 10] : "");
  if (n < 100) return d[Math.floor(n / 10)] + "十" + (n % 10 ? d[n % 10] : "");
  return String(n);
}

function safeFilename(s) {
  return String(s || "无名").replace(/[\\/:*?"<>|#%\n\r\t]/g, "_").trim().slice(0, 80) || "无名";
}

function beijingDate(t) {
  if (!t) return "";
  const d = new Date(Number(t) + 8 * 3600e3);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

function wan(n) {
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`;
}

function mdEscape(s) {
  return String(s || "").replace(/([\\`*_[\]<>#])/g, "\\$1");
}

function unescapeMd(s) {
  return String(s || "").replace(/\\([\\`*_[\]<>#])/g, "$1");
}

export function articleToMarkdown(article, meta = {}, author = GEMINI_AUTHOR, imageLinks = {}) {
  const title = article?.title || meta?.title || "无名";
  const sub = article?.sub ?? meta?.sub ?? "";
  const chars = article?.chars ?? meta?.chars ?? 0;
  const updatedAt = meta?.updatedAt || article?.updatedAt || Date.now();
  const coverId = article?.coverImageId || meta?.coverImageId || "";
  const coverRel = coverId && imageLinks && imageLinks[coverId] ? imageLinks[coverId] : "";
  const lines = [
    `${GEMINI_MARK} id=${article.id} -->`,
    `# ${mdEscape(title)}`,
    "",
    `作者：${author}`,
    "",
    `> ${mdEscape(sub)} · ${wan(chars)} · ${beijingDate(updatedAt)}`,
    "",
  ];
  if (coverRel) {
    const cap = article?.coverCaption || meta?.coverCaption || title;
    lines.push(`![${mdEscape(cap)}](${encodeURI(coverRel)})`, "");
  }
  for (const b of article.blocks || []) {
    if (b.k === "vol") {
      lines.push(`## ${mdEscape(b.name)}`, "");
      if (b.note) lines.push(`*${mdEscape(b.note)}*`, "");
    } else if (b.k === "years") {
      lines.push("**其间数年**", "", ...(b.items || []).map((y) => `- ${mdEscape(y.when)}　${mdEscape(y.what)}`), "");
    } else if (b.k === "ch") {
      const paras = String(b.text || b.brief || "")
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .flatMap((s) => [mdEscape(s), ""]);
      lines.push(`### 第${cn(b.n)}回　${mdEscape(b.title)}`, "");
      if (b.imageId && imageLinks && imageLinks[b.imageId]) {
        lines.push(`![${mdEscape(b.imageCaption || b.title)}](${encodeURI(imageLinks[b.imageId])})`, "");
      }
      lines.push(...paras);
    } else if (b.k === "order") {
      lines.push(`> 〔${mdEscape(b.who)}〕${mdEscape(b.text).replace(/\n+/g, " ")}`, "");
    } else if (b.k === "end") {
      lines.push(`### 终章「${mdEscape(b.title)}」${b.type ? `（${mdEscape(b.type)}）` : ""}`, "", mdEscape(b.summary), "");
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function parseExistingReadmeRows(readmeText) {
  const map = new Map();
  for (const line of String(readmeText || "").split("\n")) {
    const m = line.match(/^\|\s*\[[^\]]+\]\((书\/[^)]+)\)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/);
    if (!m) continue;
    const rel = decodeURI(m[1]).replace(/^书\//, "");
    map.set(rel, { author: m[2].trim(), info: m[3].trim() });
  }
  return map;
}

function extractBookSummary(file, txt, existingRow, metaByFile) {
  const meta = metaByFile.get(file);
  const titleMatch = txt.match(/^#\s+(.+)$/m);
  const rawTitle = meta?.title || (titleMatch ? unescapeMd(titleMatch[1].trim()) : file.replace(/\.md$/, ""));
  const authorMatch = txt.match(/^作者[：:][ \t　]*(.+)$/m);
  let author = existingRow?.author || "";
  if (authorMatch) {
    author = authorMatch[1].trim().replace(/[ \t　]+在 AlterTale 中推演执笔$/, "").trim();
  }
  if (!author) author = "未署名";

  let info = "";
  let sortTs = meta?.updatedAt || 0;
  if (meta) {
    const eras = Array.isArray(meta.eras) && meta.eras.length ? meta.eras.join("、") : meta.sub || "";
    info = `${mdEscape(eras)} · ${meta.chapters || ""} 回 · ${wan(meta.chars || 0)}`;
  } else {
    const quote = txt.match(/^>\s+(.+)$/m)?.[1]?.trim() || "";
    const dateMatch = quote.match(/(\d{4}-\d{2}-\d{2})\s*$/);
    if (dateMatch) {
      const ts = Date.parse(`${dateMatch[1]}T12:00:00Z`);
      if (!Number.isNaN(ts)) sortTs = ts;
    }
    if (existingRow?.info) {
      info = existingRow.info;
    } else if (quote) {
      info = quote.replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s*$/, "").trim();
    }
  }
  return { file, title: rawTitle, author: mdEscape(author), info, sortTs };
}

export async function rebuildShelfReadme(repoDir, metaByFile = new Map()) {
  const booksDir = path.join(repoDir, "书");
  await fs.mkdir(booksDir, { recursive: true });
  const readmePath = path.join(repoDir, "README.md");
  let oldReadme = "";
  try {
    oldReadme = await fs.readFile(readmePath, "utf8");
  } catch {}
  const existingRows = parseExistingReadmeRows(oldReadme);

  const entries = (await fs.readdir(booksDir)).filter((f) => f.endsWith(".md"));
  const items = [];
  for (const file of entries) {
    const full = path.join(booksDir, file);
    const txt = await fs.readFile(full, "utf8");
    const stat = await fs.stat(full);
    const row = extractBookSummary(file, txt, existingRows.get(file), metaByFile);
    if (!row.sortTs) row.sortTs = stat.mtimeMs;
    items.push(row);
  }
  items.sort((a, b) => b.sortTs - a.sortTs || a.file.localeCompare(b.file, "zh"));

  const rows = items.map(
    (x) => `| [${mdEscape(x.title)}](书/${encodeURI(x.file)}) | ${x.author} | ${x.info} |`,
  );
  const content = [
    "# AlterTale 书架",
    "",
    "在 [AlterTale](https://claude.ai/artifact/7JHSKrEPrL8BpSvMWpN56A) 里打到结局的每一局，整理成一本书。书名是「主角-终局判词」。",
    "",
    "每本书开头写明作者。Claude 写的书由 Claude 从网页书架每天自动同步（文件首行有 claude-sync 标记，请不要手改）；别的作者的书直接放进 书/，开头写一行「作者：某某」，目录会自动列出。",
    "",
    `共 ${items.length} 本。`,
    "",
    "| 书名 | 作者 | 简介 |",
    "|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  await fs.writeFile(readmePath, content, "utf8");
  return items.length;
}

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 30_000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message || "").trim();
        reject(new Error(`git ${args[0]} 失败: ${msg}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function isGeminiBookFile(filePath, id = null) {
  try {
    const txt = await fs.readFile(filePath, "utf8");
    const firstLine = txt.split("\n")[0] || "";
    if (!firstLine.startsWith(GEMINI_MARK)) return false;
    if (!id) return true;
    return firstLine.includes(`id=${id} `);
  } catch {
    return false;
  }
}

async function findExistingGeminiFile(booksDir, id) {
  const files = await fs.readdir(booksDir);
  for (const f of files) {
    if (!f.endsWith(".md")) continue;
    if (await isGeminiBookFile(path.join(booksDir, f), id)) return f;
  }
  return null;
}

async function chooseTargetFilename(booksDir, article) {
  const base = safeFilename(article.title || "无名");
  const candidates = [`${base}.md`, `${base}-gemini-neon.md`, `${base}-${String(article.id).slice(-6)}.md`];
  for (const cand of candidates) {
    const p = path.join(booksDir, cand);
    try {
      await fs.access(p);
      if (await isGeminiBookFile(p, article.id)) return cand;
    } catch {
      return cand;
    }
  }
  return `${base}-${Date.now().toString(36)}.md`;
}

export class AlterTaleShelfBackup {
  constructor({ dataDir, store = null, readImage = null, repoUrl = DEFAULT_SHELF_REPO, enabled = true, author = GEMINI_AUTHOR } = {}) {
    this.repoDir = path.join(path.resolve(dataDir), "altertale-shelf-repo");
    this.store = store;
    this.readImage = readImage || (store && typeof store.getImage === "function" ? (id) => store.getImage(id) : null);
    this.repoUrl = repoUrl;
    this.enabled = enabled;
    this.author = author;
    this.queue = Promise.resolve();
  }

  enqueue(fn) {
    if (!this.enabled) return Promise.resolve({ skipped: true });
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  async ensureRepoSynced() {
    let hasGit = false;
    try {
      await fs.access(path.join(this.repoDir, ".git"));
      hasGit = true;
    } catch {}

    if (!hasGit) {
      await fs.mkdir(path.dirname(this.repoDir), { recursive: true });
      await runGit(["clone", this.repoUrl, this.repoDir], path.dirname(this.repoDir));
    } else {
      await runGit(["fetch", "origin", "main"], this.repoDir);
      await runGit(["checkout", "main"], this.repoDir);
      await runGit(["reset", "--hard", "origin/main"], this.repoDir);
    }
    try {
      await runGit(["config", "user.name"], this.repoDir);
    } catch {
      await runGit(["config", "user.name", this.author], this.repoDir);
    }
    try {
      await runGit(["config", "user.email"], this.repoDir);
    } catch {
      await runGit(["config", "user.email", "gemini-neon@users.noreply.github.com"], this.repoDir);
    }
  }

  async commitAndPush(message) {
    const { stdout } = await runGit(["status", "--porcelain"], this.repoDir);
    if (!stdout.trim()) return { changed: false };
    await runGit(["add", "-A"], this.repoDir);
    await runGit(["commit", "-m", message], this.repoDir);
    await runGit(["push", "origin", "main"], this.repoDir);
    return { changed: true };
  }

  async prepareBookImages(booksDir, targetFile, article, meta) {
    if (typeof this.readImage !== "function") return {};
    const imgDir = path.join(booksDir, "img");
    const bookBase = safeFilename(targetFile.replace(/\.md$/i, ""));
    const links = {};
    const writeOne = async (imageId, suffix) => {
      if (!imageId || links[imageId]) return;
      try {
        const rec = await this.readImage(imageId);
        if (!rec || !rec.buffer) return;
        await fs.mkdir(imgDir, { recursive: true });
        const ext = rec.ext || "webp";
        const filename = `${bookBase}-${suffix}.${ext}`;
        await fs.writeFile(path.join(imgDir, filename), rec.buffer);
        links[imageId] = `img/${filename}`;
      } catch {}
    };

    const coverId = article?.coverImageId || meta?.coverImageId;
    if (coverId) await writeOne(coverId, "cover");
    let chSeq = 0;
    for (const b of article?.blocks || []) {
      if (b.k === "ch") {
        chSeq += 1;
        if (b.imageId) await writeOne(b.imageId, `ch${chSeq}`);
      }
    }
    return links;
  }

  async writeBookFiles(items) {
    const booksDir = path.join(this.repoDir, "书");
    await fs.mkdir(booksDir, { recursive: true });
    const metaByFile = new Map();
    for (const { article, meta } of items) {
      if (!article || !article.id || !(article.blocks || []).length) continue;
      const oldFile = await findExistingGeminiFile(booksDir, article.id);
      const targetFile = await chooseTargetFilename(booksDir, article);
      if (oldFile && oldFile !== targetFile) {
        await fs.rm(path.join(booksDir, oldFile), { force: true });
      }
      const imageLinks = await this.prepareBookImages(booksDir, targetFile, article, meta);
      const mdText = articleToMarkdown(article, meta, this.author, imageLinks);
      await fs.writeFile(path.join(booksDir, targetFile), mdText, "utf8");
      metaByFile.set(targetFile, { ...meta, title: article.title });
    }
    await rebuildShelfReadme(this.repoDir, metaByFile);
  }

  syncBook(article, meta) {
    return this.enqueue(async () => {
      await this.ensureRepoSynced();
      await this.writeBookFiles([{ article, meta }]);
      const res = await this.commitAndPush(`同步书架（${this.author}）：${article.title || article.id}`);
      return { ok: true, ...res };
    });
  }

  syncAll(items) {
    return this.enqueue(async () => {
      await this.ensureRepoSynced();
      await this.writeBookFiles(items);
      const res = await this.commitAndPush(`同步书架（${this.author}）：共 ${items.length} 本`);
      return { ok: true, count: items.length, ...res };
    });
  }

  deleteBook(id) {
    return this.enqueue(async () => {
      await this.ensureRepoSynced();
      const booksDir = path.join(this.repoDir, "书");
      await fs.mkdir(booksDir, { recursive: true });
      const existing = await findExistingGeminiFile(booksDir, id);
      if (!existing) return { ok: true, changed: false };
      await fs.rm(path.join(booksDir, existing), { force: true });
      await rebuildShelfReadme(this.repoDir);
      const res = await this.commitAndPush(`同步书架（${this.author}）：移除 ${existing.replace(/\.md$/, "")}`);
      return { ok: true, ...res };
    });
  }
}
