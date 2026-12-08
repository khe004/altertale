// 书架 → Markdown：把 artifact db 里的书架（data/users/<id>/ 下每本书的目录 + p/ 正文分段）转成一本书一个 .md 文件，外加 README.md 目录。
// 用法：node tools/shelf-md.mjs <输入目录> <输出目录>
//   输入目录：list.jsonl（书架目录，db_list 的结果，一行一本）和 <书id>.jsonl（该书 p/ 子集合的 db_list 结果）
//   输出目录：备份仓库的工作副本。书/ 下由本脚本写的书带 MARK 标记；书架上删掉的书只删带标记的文件，
//   别的 AI 或人放进 书/ 的书不动。README.md 的目录列出 书/ 下全部书，作者取自各书开头的「作者：」行。
import fs from "node:fs";
import path from "node:path";

const [inDir, outDir] = process.argv.slice(2);
if (!inDir || !outDir) { console.error("用法：node tools/shelf-md.mjs <输入目录> <输出目录>"); process.exit(1); }

const cn = n => {   // 与 engine 的 cn 一致：1..99
  const d = "零一二三四五六七八九";
  if (n < 10) return d[n];
  if (n < 20) return "十" + (n % 10 ? d[n % 10] : "");
  if (n < 100) return d[Math.floor(n / 10)] + "十" + (n % 10 ? d[n % 10] : "");
  return String(n);
};
const readJsonl = f => fs.readFileSync(f, "utf8").split("\n").map(l => l.trim()).filter(l => l.startsWith("{"))
  .map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(o => o && o.data);
const safe = s => String(s || "无名").replace(/[\\/:*?"<>|#%\n\r\t]/g, "_").trim().slice(0, 80) || "无名";
const date = t => { if (!t) return ""; const d = new Date(t + 8 * 3600e3); return d.toISOString().slice(0, 10); };   // 北京时间日期
const wan = n => n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`;
const AUTHOR = "Claude（Anthropic）";
const MARK = "<!-- altertale-shelf: claude-sync";
const md = s => String(s || "").replace(/([\\`*_[\]<>#])/g, "\\$1");

const books = readJsonl(path.join(inDir, "list.jsonl"))
  .filter(o => o.data.title)
  .map(o => {
    const f = path.join(inDir, `${o.id}.jsonl`);
    const parts = fs.existsSync(f) ? readJsonl(f).sort((a, b) => Number(a.id) - Number(b.id)) : [];
    return { id: o.id, ...o.data, blocks: parts.flatMap(p => p.data.blocks || []) };
  })
  .filter(b => b.blocks.length)
  .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

// 文件名：书名；重名时后面加编号尾巴
const seen = new Map();
for (const b of books) { const k = safe(b.title); seen.set(k, (seen.get(k) || 0) + 1); }
for (const b of books) { const k = safe(b.title); b.file = seen.get(k) > 1 ? `${k}-${b.id.slice(-6)}.md` : `${k}.md`; }

function toMd(a) {
  const L = [`${MARK} id=${a.id} -->`, `# ${md(a.title)}`, "", `作者：${AUTHOR}　在 AlterTale 中推演执笔`, "",
    `> ${md(a.sub || "")} · ${wan(a.chars || 0)} · ${date(a.updatedAt)}`, ""];
  for (const b of a.blocks) {
    if (b.k === "vol") L.push(`## ${md(b.name)}`, "", ...(b.note ? [`*${md(b.note)}*`, ""] : []));
    else if (b.k === "years") L.push("**其间数年**", "", ...b.items.map(y => `- ${md(y.when)}　${md(y.what)}`), "");
    else if (b.k === "ch") L.push(`### 第${cn(b.n)}回　${md(b.title)}`, "", ...String(b.text || b.brief).split(/\n+/).map(s => s.trim()).filter(Boolean).flatMap(s => [md(s), ""]));
    else if (b.k === "order") L.push(`> 〔${md(b.who)}〕${md(b.text).replace(/\n+/g, " ")}`, "");
    else if (b.k === "end") L.push(`### 终章「${md(b.title)}」${b.type ? "（" + md(b.type) + "）" : ""}`, "", md(b.summary), "");
  }
  return L.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

const dir = path.join(outDir, "书");
fs.mkdirSync(dir, { recursive: true });
const keep = new Set(books.map(b => b.file));
const mine = f => fs.readFileSync(path.join(dir, f), "utf8").startsWith(MARK);
for (const f of fs.readdirSync(dir)) if (f.endsWith(".md") && !keep.has(f) && mine(f)) fs.rmSync(path.join(dir, f));
for (const b of books) {
  if (fs.existsSync(path.join(dir, b.file)) && !mine(b.file)) b.file = b.file.replace(/\.md$/, `-claude.md`);   // 与别人的书重名
  fs.writeFileSync(path.join(dir, b.file), toMd(b));
}

// 目录：书/ 下全部书，按修改顺序（本脚本写的按更新时间，别人的按文件内日期或排在后面）
const all = fs.readdirSync(dir).filter(f => f.endsWith(".md")).map(f => {
  const b = books.find(x => x.file === f);
  if (b) return { f, title: b.title, author: AUTHOR, info: `${md((b.eras || []).join("、"))} · ${b.chapters || ""} 回 · ${wan(b.chars || 0)}`, t: b.updatedAt || 0 };
  const txt = fs.readFileSync(path.join(dir, f), "utf8");
  const title = (txt.match(/^#\s+(.+)$/m) || [])[1] || f.replace(/\.md$/, "");
  const author = (txt.match(/^作者[：:][ \t　]*(.+)$/m) || [])[1]?.trim() || "未署名";
  return { f, title, author: md(author), info: "", t: fs.statSync(path.join(dir, f)).mtimeMs };
}).sort((a, b) => b.t - a.t);
const rows = all.map(x => `| [${x.f === (books.find(b => b.file === x.f) || {}).file ? md(x.title) : x.title}](书/${encodeURI(x.f)}) | ${x.author} | ${x.info} |`);
fs.writeFileSync(path.join(outDir, "README.md"), [
  "# AlterTale 书架", "",
  "在 [AlterTale](https://claude.ai/artifact/7JHSKrEPrL8BpSvMWpN56A) 里打到结局的每一局，整理成一本书。书名是「主角-终局判词」。", "",
  "每本书开头写明作者。Claude 写的书由 Claude 从网页书架每天自动同步（文件首行有 claude-sync 标记，请不要手改）；别的作者的书直接放进 书/，开头写一行「作者：某某」，目录会自动列出。", "",
  `共 ${all.length} 本。`, "",
  "| 书名 | 作者 | 简介 |", "|---|---|---|", ...rows, "",
].join("\n"));
console.log(`${books.length} 本 → ${outDir}`);
