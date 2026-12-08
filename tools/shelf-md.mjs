// 书架 → Markdown：把 artifact db 里的书架（data/users/<id>/ 下每本书的目录 + p/ 正文分段）转成一本书一个 .md 文件，外加 README.md 目录。
// 用法：node tools/shelf-md.mjs <输入目录> <输出目录>
//   输入目录：list.jsonl（书架目录，db_list 的结果，一行一本）和 <书id>.jsonl（该书 p/ 子集合的 db_list 结果）
//   输出目录：备份仓库的工作副本；只改 README.md 和 书/ 下的文件，书架上删掉的书也从 书/ 删掉。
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
  const L = [`# ${md(a.title)}`, "", `> ${md(a.sub || "")} · ${wan(a.chars || 0)} · ${date(a.updatedAt)}`, ""];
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
for (const f of fs.readdirSync(dir)) if (f.endsWith(".md") && !keep.has(f)) fs.rmSync(path.join(dir, f));
for (const b of books) fs.writeFileSync(path.join(dir, b.file), toMd(b));

const rows = [...books].reverse().map(b => `| [${md(b.title)}](书/${encodeURI(b.file)}) | ${md((b.eras || []).join("、"))} | ${b.chapters || ""} | ${wan(b.chars || 0)} | ${date(b.updatedAt)} |`);
fs.writeFileSync(path.join(outDir, "README.md"), [
  "# AlterTale 书架", "",
  "在 [AlterTale](https://claude.ai/artifact/7JHSKrEPrL8BpSvMWpN56A) 里打到结局的每一局，整理成一本书。书名是「主角-终局判词」。", "",
  "由 Claude 从网页书架自动同步，请不要手改 书/ 下的文件。", "",
  `共 ${books.length} 本。`, "",
  "| 书名 | 时代 | 回数 | 字数 | 更新 |", "|---|---|---|---|---|", ...rows, "",
].join("\n"));
console.log(`${books.length} 本 → ${outDir}`);
