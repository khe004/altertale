import crypto from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanAgyConversation, pickModelForTier, resolveAgyBin, runAgyPrompt } from "./agyRunner.mjs";

export const DEFAULT_IMAGE_MODEL = "gemini-nano-banana-2.1";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const API_REVISION = "2026-05-20";

let cachedShellKey;

export function resolveGeminiApiKey(store = null) {
  const fromEnv = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (fromEnv) return fromEnv;

  try {
    const cfg = store?.getAgyConfigSync?.();
    if (cfg && typeof cfg.geminiApiKey === "string" && cfg.geminiApiKey.trim()) {
      return cfg.geminiApiKey.trim();
    }
  } catch {}

  if (cachedShellKey !== undefined) return cachedShellKey;
  cachedShellKey = "";
  if (process.platform === "darwin" || process.platform === "linux") {
    try {
      const shellBin = process.env.SHELL && process.env.SHELL.includes("zsh") ? process.env.SHELL : "zsh";
      const out = execFileSync(shellBin, ["-ic", 'printf "%s" "$GEMINI_API_KEY"'], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      }).trim();
      if (out) cachedShellKey = out;
    } catch {}
  }
  return cachedShellKey;
}

function runExecFile(bin, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message || "").trim()));
      else resolve({ stdout, stderr });
    });
  });
}

function findBinary(candidates) {
  for (const bin of candidates) {
    try {
      execFileSync("which", [bin], { stdio: "ignore", timeout: 1500 });
      return bin;
    } catch {
      if (bin.startsWith("/")) {
        try {
          execFileSync("test", ["-x", bin], { stdio: "ignore", timeout: 1000 });
          return bin;
        } catch {}
      }
    }
  }
  return null;
}

export async function compressImageBuffer(buffer, inputMime = "image/png") {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("图片数据为空");
  }
  const cwebpBin = findBinary(["/opt/homebrew/bin/cwebp", "/usr/local/bin/cwebp", "cwebp"]);
  const sipsBin = process.platform === "darwin" ? findBinary(["/usr/bin/sips", "sips"]) : null;
  if (!cwebpBin && !sipsBin) {
    return { buffer, mimeType: inputMime || "image/png" };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-img-"));
  const inExt = String(inputMime).includes("jpeg") ? "jpg" : String(inputMime).includes("webp") ? "webp" : "png";
  const inPath = path.join(tmpDir, `in.${inExt}`);
  try {
    await fs.writeFile(inPath, buffer);
    if (cwebpBin) {
      const outPath = path.join(tmpDir, "out.webp");
      try {
        await runExecFile(cwebpBin, ["-quiet", "-q", "82", "-resize", "1120", "0", inPath, "-o", outPath]);
        const webpBuf = await fs.readFile(outPath);
        if (webpBuf.length > 0) {
          return { buffer: webpBuf, mimeType: "image/webp" };
        }
      } catch {}
    }
    if (sipsBin) {
      const outPath = path.join(tmpDir, "out.jpg");
      try {
        await runExecFile(sipsBin, ["-s", "format", "jpeg", "-s", "formatOptions", "84", "-Z", "1120", inPath, "--out", outPath]);
        const jpgBuf = await fs.readFile(outPath);
        if (jpgBuf.length > 0) {
          return { buffer: jpgBuf, mimeType: "image/jpeg" };
        }
      } catch {}
    }
    return { buffer, mimeType: inputMime || "image/png" };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

const KNOWN_LIFE_SPANS = {
  刘备: [161, 223],
  关羽: [160, 220],
  诸葛亮: [181, 234],
};

export function parseHistoricalYear(str) {
  const s = String(str || "").trim();
  if (!s) return null;
  const bce = s.match(/公元前\s*(\d{1,4})|前\s*(\d{1,4})\s*年?|(\d{1,4})\s*BCE?\b/i);
  if (bce) return -Number(bce[1] || bce[2] || bce[3]);
  const paren = s.match(/[（(]\s*(\d{1,4})\s*年?\s*[）)]/);
  if (paren) return Number(paren[1]);
  const ce = s.match(/公元\s*(\d{1,4})\s*年?|(\d{1,4})\s*年/);
  if (ce) return Number(ce[1] || ce[2]);
  const bare = s.match(/^\s*(\d{1,4})\s*$/);
  if (bare) return Number(bare[1]);
  return null;
}

export function parseLifeSpan(lifeSpan = "", player = "") {
  const raw = String(lifeSpan || "").trim();
  let birthYear = null;
  let deathYear = null;
  if (raw) {
    const parts = raw.split(/[–—-]/).slice(0, 2);
    if (parts[0] != null) birthYear = parseHistoricalYear(parts[0]);
    if (parts[1] != null) deathYear = parseHistoricalYear(parts[1]);
  }
  if (birthYear == null && deathYear == null && player && KNOWN_LIFE_SPANS[player]) {
    [birthYear, deathYear] = KNOWN_LIFE_SPANS[player];
  }
  return { birthYear, deathYear };
}

export function computeAgingContext({
  kind = "chapter",
  date = "",
  coverDate = "",
  lifeSpan = "",
  player = "",
  wounds = "",
  isEnding = false,
} = {}) {
  const name = player || "the protagonist";
  const currentYear = parseHistoricalYear(date);
  const coverYear = parseHistoricalYear(coverDate);
  const { birthYear, deathYear } = parseLifeSpan(lifeSpan, player);
  const yearsElapsed =
    currentYear !== null && coverYear !== null && currentYear >= coverYear
      ? currentYear - coverYear
      : null;
  const age =
    birthYear !== null && currentYear !== null && currentYear >= birthYear
      ? currentYear - birthYear
      : null;
  const coverAge =
    birthYear !== null && coverYear !== null && coverYear >= birthYear
      ? coverYear - birthYear
      : null;
  const hasFrailCue = Boolean(isEnding) || /(病|逝|亡|卒|重伤|衰|伤残)/.test(String(wounds || ""));

  if (kind === "cover") {
    if (age !== null) {
      return {
        age,
        coverAge,
        yearsElapsed: 0,
        deathYear,
        zhSummary: `封面时间：${date || "开局"}（主角约 ${age} 岁），请按此时年纪自然刻画，不可显老。`,
        enDirective: `PROTAGONIST AGE (COVER PORTRAIT): Depict ${name} at approximately age ${age}, matching their historical station at the start of the story.`,
      };
    }
    return {
      age: null,
      coverAge: null,
      yearsElapsed: 0,
      deathYear,
      zhSummary: `封面时间：${date || "开局"}，请按开局身份自然刻画主角初始年纪（若初出茅庐当为青年或盛年，切忌过老）。`,
      enDirective: `PROTAGONIST AGE (COVER PORTRAIT): Depict ${name} at the natural starting age fitting their opening historical role.`,
    };
  }

  const ageLabel = age !== null ? `约 ${age} 岁` : "";
  const spanLabel = yearsElapsed !== null ? `距封面已过 ${yearsElapsed} 年` : "";
  const timelineTag = [spanLabel, ageLabel].filter(Boolean).join("，") || "同历史时期";

  if (age !== null && age >= 68) {
    return {
      age,
      coverAge,
      yearsElapsed,
      deathYear,
      zhSummary: `时间线：${timelineTag}${hasFrailCue && wounds ? `（状态：${wounds}）` : ""}。已至高龄晚年，须发苍白、面容饱经沧桑，但眉眼骨相须与封面同一人一致。`,
      enDirective: `AGE & APPEARANCE CONTINUITY: Depict ${name} at advanced age ${age}${hasFrailCue ? " with frail, deeply weathered elderly features" : ""}—white or silver-streaked hair and full grey/white beard (if male), deeply lined face—while preserving the exact bone structure (eyes, nose, brow) of the cover portrait.`,
    };
  }

  if ((age !== null && age >= 55) || (yearsElapsed !== null && yearsElapsed >= 20)) {
    const over65Note = "严禁逆生长回封面青年貌，但也**不要**夸张画成八十岁垂眉雪须的老仙翁，应保留黑发夹半白（鬓角与短须灰白相间）的五十至六十岁积劳中晚年质感。";
    return {
      age,
      coverAge,
      yearsElapsed,
      deathYear,
      zhSummary: `时间线：${timelineTag}${hasFrailCue ? `（${wounds || "晚景/终局"}）` : ""}。主角已步入中晚年（约五十至六十岁），面容清癯风霜、眼角法令纹加深、两鬓及胡须呈灰黑半白；${over65Note}`,
      enDirective: `AGE & APPEARANCE CONTINUITY: ${age !== null ? `Depict ${name} at age ${age}` : `Depict ${name} aged +${yearsElapsed} years older than the cover portrait`}—mature 50s to early 60s weathered appearance${hasFrailCue ? " with thin, worn, convalescent or late-career fatigue" : ""}, salt-and-pepper hair (dark strands visibly mixed with silver at the temples) and a neatly trimmed greying beard/moustache (if male). STRICTLY FORBIDDEN to revert to the smooth youthful face of the cover, and DO NOT over-age into an 80-year-old snow-white-bearded patriarch.`,
    };
  }

  if ((age !== null && age >= 38) || (yearsElapsed !== null && yearsElapsed >= 10)) {
    return {
      age,
      coverAge,
      yearsElapsed,
      deathYear,
      zhSummary: `时间线：${timelineTag}。主角已历十余年风霜、步入壮年后期至中年（肤色晒深、眉眼添岁月刻痕、神情沉毅，男性应蓄整齐深色短须并仅在两鬓略见少许银丝），**严禁逆生长回封面无须青年貌，也严禁提前画成六七十岁满头白发老翁**。`,
      enDirective: `AGE & APPEARANCE CONTINUITY: ${age !== null ? `Depict ${name} at age ${age}` : `Depict ${name} noticeably aged +${yearsElapsed} years older than the cover portrait`}—weathered prime-to-middle-aged face (late 30s to 40s), sun-tanned skin, firmer jawlines, subtle crow's-feet, and dark well-trimmed beard/moustache (if male, with at most faint silver at the temples). STRICTLY FORBIDDEN to regress to the smooth youthful face from the cover portrait, and DO NOT over-age into a white-haired 65+ elder.`,
    };
  }

  if (yearsElapsed !== null && yearsElapsed >= 4) {
    return {
      age,
      coverAge,
      yearsElapsed,
      deathYear,
      zhSummary: `时间线：${timelineTag}。在封面同一张脸上自然增长数年（眉眼更显沉稳、男性可微蓄短须或青茬），仍值盛年勿画老态；同时须采用**全新构图与动作**，不得照搬封面站姿。`,
      enDirective: `AGE & APPEARANCE CONTINUITY: ${age !== null ? `Depict ${name} at age ${age}` : `Depict ${name} visibly +${yearsElapsed} years older than the cover portrait`}—slightly more mature, seasoned expression and subtle fine lines, still vigorous prime adulthood; compose a fresh pose and camera angle rather than copying the cover.`,
    };
  }

  return {
    age,
    coverAge,
    yearsElapsed,
    deathYear,
    zhSummary: `时间线：${timelineTag}。年纪与封面时期相近，保持对应青壮年貌的同时，必须设计**全新的场景构图、视角与人物姿态**，严禁复制封面站姿。`,
    enDirective: `AGE & APPEARANCE CONTINUITY: Same historical stage as the cover (${age !== null ? `age ${age}` : "similar age"}); keep facial bone structure and age stage consistent while using a completely fresh pose, action, and composition (do not copy the cover standing pose).`,
  };
}

export function buildSceneExtractorPrompt({
  kind = "chapter",
  eraName = "",
  player = "",
  civ = "",
  date = "",
  coverDate = "",
  lifeSpan = "",
  wounds = "",
  isEnding = false,
  title = "",
  setting = "",
  text = "",
  selfTitle = "",
}) {
  const isCover = kind === "cover";
  const cleanTitle = String(title || "").replace(/^第[一二三四五六七八九十百零〇\d]+[回章][\s　]*/, "").trim();
  const excerpt = String(text || "").replace(/\s+/g, " ").trim().slice(0, 1400);
  const bg = String(setting || "").replace(/\s+/g, " ").trim().slice(0, 450);
  const aging = computeAgingContext({ kind, date, coverDate, lifeSpan, player, wounds, isEnding });

  return `你是一位精通历史视觉美术指导的编辑。请把下面的历史交互小说片段提炼为适合画成「无任何文字插画」的场景描述。

时代与故事：《${eraName}》
主角：${player || "主角"}${selfTitle ? `（此时身份：${selfTitle}）` : ""}
文明体系：${civ === "west" ? "西方历史（严格遵循当时当地服饰、建筑与器物，严禁东亚元素）" : "中国古代历史（严格遵循当朝服饰、建筑与器物）"}
时间：${date || "（见文）"}${coverDate && !isCover ? `（封面开局时间：${coverDate}）` : ""}
年龄与连续性要求：${aging.zhSummary}
${isCover ? "任务：绘制全书「卷首封面定妆照」，需要清晰展现主角面部轮廓、年代装束与所处时代氛围，作为全书人物骨相一致性的视觉基准。" : `本回标题：${cleanTitle || "本回"}\n任务：从下面正文中挑出最具戏剧张力的「唯一一个瞬间」，写出全新镜头构图（近/中/远景变化）、主角与人物动作、服饰、光影和建筑环境，**不得照搬封面站姿**。`}
${bg ? `背景设定：${bg}` : ""}
${excerpt ? `正文节选：${excerpt}` : ""}

要求：
1. caption：一句凝练的中文图注（8 到 16 字，不带句号与引号）。
2. scene：85 到 140 个英文单词的纯画面视觉描述（Subject with exact age/beard/hairline cues matching the timeline above, Period clothing, Pose/Action, Setting/Architecture, Lighting & Atmosphere, Composition）。如果是单回插图且未省略主角，务必明确写清主角此时在英文里的外貌年龄感（如 whether clean-shaven youth, weathered 40s with short dark beard, or salt-and-pepper 50s）。
3. 严禁要求画面中出现任何文字、书法题字、印章、气泡、标题或现代物品（explicitly forbid any text, letters, calligraphy, red seals, or watermarks）。

只输出一个 JSON 对象，不要代码块标记或其他文字：
{"caption":"...","scene":"..."}`;
}

export function parseSceneBriefJson(raw) {
  const txt = String(raw || "").replace(/```(?:json)?/gi, "").trim();
  const a = txt.indexOf("{");
  const b = txt.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const obj = JSON.parse(txt.slice(a, b + 1));
    const caption = String(obj.caption || "").trim().slice(0, 32);
    const scene = String(obj.scene || "").trim().slice(0, 900);
    if (!scene) return null;
    return { caption, scene };
  } catch {
    return null;
  }
}

export function buildFallbackSceneBrief({ kind, eraName, player, civ, date, title, setting, text, selfTitle }) {
  const cleanTitle = String(title || "").replace(/^第[一二三四五六七八九十百零〇\d]+[回章][\s　]*/, "").trim();
  const caption = kind === "cover"
    ? `${player || eraName} · ${date || "启程"}`.slice(0, 22)
    : (cleanTitle || `${eraName}一景`).slice(0, 22);
  const gist = String(text || setting || "").replace(/\s+/g, " ").trim().slice(0, 180);
  const eraCtx = civ === "west"
    ? `Historical portrait and dramatic scene from European/Mediterranean antiquity or history (${eraName}, ${date}), featuring ${player || "the protagonist"} (${selfTitle || "historical figure"}) in authentic period attire and setting`
    : `Classical Chinese historical scene (${eraName}, ${date}), featuring ${player || "the protagonist"} (${selfTitle || "historical figure"}) in authentic dynasty-accurate robes and architecture`;
  const scene = `${eraCtx}. Dramatic narrative moment inspired by: ${cleanTitle || eraName}. ${gist ? `Context mood: ${gist}.` : ""} Cinematic 16:9 composition, expressive face and posture, zero text or inscriptions.`;
  return { caption, scene };
}

export function buildStyledImagePrompt({ scene, civ = "", kind = "chapter", player = "", hasReference = false, agingDirective = "" }) {
  const refDirective = hasReference
    ? `IDENTITY & STYLE LOCK: Keep the same facial bone structure (eye shape, nose bridge, brow, jawline) and overall brushwork style as ${player || "the main character"} in the attached reference image, while strictly inventing a NEW pose, attire, and composition—DO NOT copy the youthfulness, smoothness, or standing pose of the reference if the current timeline ages them.\n`
    : "";
  const ageBlock = agingDirective ? `${agingDirective}\n` : "";

  if (civ === "west") {
    return `${refDirective}${ageBlock}Style & Medium: Museum-grade classical European historical oil painting blended with subtle copperplate engraving linework and warm aged-parchment lighting. Rich chiaroscuro, muted earth tones, lapis blue, crimson, and burnished bronze palette. Strict historical authenticity for architecture, clothing, and props—strictly NO East Asian motifs, NO Chinese scrolls, seals, or armor.
Hard Constraint: ZERO text, ZERO letters, ZERO Latin words, ZERO borders, ZERO signatures, ZERO watermarks anywhere in the image.
${kind === "cover" ? "Framing: Heroic 16:9 medium-wide environmental portrait showing face clearly and period costume in rich atmospheric depth.\n" : ""}Scene: ${scene}`;
  }

  return `${refDirective}${ageBlock}Style & Medium: Classical Chinese gongbi (fine-line brushwork) with light ink-and-mineral pigments on warm aged Xuan paper, reminiscent of Ming-Qing woodblock illustrated historical editions. Restraint with elegant negative space; mineral indigo, cinnabar vermilion, ochre, and pine-soot ink palette. Strictly dynasty-accurate robes, headgear, and wooden/stone architecture; NO modern objects.
Hard Constraint: ZERO text, ZERO Chinese characters, ZERO red seals, ZERO stamps, ZERO calligraphy captions, ZERO watermarks anywhere in the image.
${kind === "cover" ? "Framing: Refined 16:9 medium-wide historical portrait capturing clear facial features, scholarly or martial bearing, and period setting.\n" : ""}Scene: ${scene}`;
}

export function parseAgyImageResult(rawText) {
  const txt = String(rawText || "").replace(/```(?:json)?/gi, "").trim();
  let lastPath = "";
  let lastError = "";

  // 优先扫描文本中的完整 JSON 对象（从后往前，取最后一个含 path 或 error 的结果）
  for (let i = txt.length - 1; i >= 0; i -= 1) {
    if (txt[i] !== "}") continue;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let j = i; j >= 0; j -= 1) {
      const ch = txt[j];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "}") depth += 1;
      else if (ch === "{") {
        depth -= 1;
        if (depth === 0) {
          try {
            const obj = JSON.parse(txt.slice(j, i + 1));
            if (obj && typeof obj === "object") {
              const p = typeof obj.path === "string" ? obj.path.trim() : "";
              const e = typeof obj.error === "string" ? obj.error.trim() : "";
              if (p || e) {
                return { path: p, error: e };
              }
            }
          } catch {}
          break;
        }
      }
    }
  }

  // 回退：从纯文本中提取绝对图片路径
  const pathMatch = txt.match(/(\/[^\s"'`<>]+\.(?:png|jpe?g|webp))/i);
  if (pathMatch) lastPath = pathMatch[1];
  return { path: lastPath, error: lastError };
}

async function findGeneratedImageInBrainDir(conversationIds = []) {
  const seen = new Set();
  const brainBase = path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
  let best = { filePath: "", mtimeMs: -1 };

  for (const rawId of conversationIds) {
    const convId = String(rawId || "").trim();
    if (!convId || seen.has(convId) || !/^[a-zA-Z0-9_-]{8,128}$/.test(convId)) continue;
    seen.add(convId);
    const dir = path.join(brainBase, convId);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!/\.(?:jpg|jpeg|png|webp)$/i.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      try {
        const st = await fs.stat(full);
        if (st.size > 0 && st.mtimeMs > best.mtimeMs) {
          best = { filePath: full, mtimeMs: st.mtimeMs };
        }
      } catch {}
    }
  }

  return best.filePath;
}

async function prepareReferenceImageFile(refImg) {
  if (!refImg || !Buffer.isBuffer(refImg.buffer) || refImg.buffer.length === 0) {
    return { filePath: "", cleanup: async () => {} };
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-ref-"));
  const cleanup = () => fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  const mime = String(refImg.mimeType || "image/webp").toLowerCase();
  const rawExt = mime.includes("png") ? "png" : mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : "webp";
  const rawPath = path.join(tmpDir, `ref.${rawExt}`);
  await fs.writeFile(rawPath, refImg.buffer);

  if (rawExt !== "webp") {
    return { filePath: rawPath, cleanup };
  }

  const pngPath = path.join(tmpDir, "ref.png");
  const dwebpBin = findBinary(["/opt/homebrew/bin/dwebp", "/usr/local/bin/dwebp", "dwebp"]);
  if (dwebpBin) {
    try {
      await runExecFile(dwebpBin, [rawPath, "-o", pngPath], 10_000);
      const st = await fs.stat(pngPath);
      if (st.size > 0) return { filePath: pngPath, cleanup };
    } catch {}
  }

  const ffmpegBin = findBinary(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"]);
  if (ffmpegBin) {
    try {
      await runExecFile(ffmpegBin, ["-y", "-i", rawPath, pngPath], 12_000);
      const st = await fs.stat(pngPath);
      if (st.size > 0) return { filePath: pngPath, cleanup };
    } catch {}
  }

  const sipsBin = process.platform === "darwin" ? findBinary(["/usr/bin/sips", "sips"]) : null;
  if (sipsBin) {
    try {
      await runExecFile(sipsBin, ["-s", "format", "png", rawPath, "--out", pngPath], 10_000);
      const st = await fs.stat(pngPath);
      if (st.size > 0) return { filePath: pngPath, cleanup };
    } catch {}
  }

  return { filePath: rawPath, cleanup };
}

function isTransientCapacityError(msg = "") {
  const s = String(msg || "");
  return /(?:503|No capacity|UNAVAILABLE|temporarily unavailable)/i.test(s);
}

function mimeTypeFromImagePath(imgPath) {
  const ext = path.extname(String(imgPath || "")).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function formatGeminiRestError(status, errText, statusText) {
  if (status === 402) {
    return "Gemini API 预付额度不足（HTTP 402），已优先推荐使用 Antigravity 内置生图或前往 AI Studio 充值";
  }
  if (status === 401 || status === 403) {
    return `GEMINI_API_KEY 无效或无权访问生图模型（HTTP ${status}）`;
  }
  if (status === 429) {
    return "生图请求触发限流（HTTP 429），请稍后重试";
  }
  if (status === 503) {
    return "生图服务当前算力紧张（HTTP 503），请稍后重试";
  }
  return `生图请求失败 (${status}): ${String(errText || "").slice(0, 200) || statusText}`;
}

async function runSingleAgyImageAttempt({
  styledPrompt,
  imageName,
  referenceImagePath,
  agyModel,
  cwd,
  agyBin,
  timeoutMs,
}) {
  const refBlock = referenceImagePath
    ? `- Pass ImagePaths: ${JSON.stringify([referenceImagePath])} to generate_image so facial features, age, period aura, and art direction stay strictly consistent with this reference portrait.\n`
    : "";

  const agyPrompt = [
    "Call invoke_subagent ONCE with TypeName=\"image-generator\" to generate a single illustration.",
    "Do NOT call any other tools yourself, and do NOT retry if an error occurs.",
    "Instruct image-generator to call generate_image with:",
    `- AspectRatio: "16:9"`,
    `- ImageName: ${JSON.stringify(imageName)}`,
    refBlock ? refBlock.trimEnd() : null,
    "- Prompt (use verbatim style and scene requirements below):",
    styledPrompt,
    "",
    'Wait for image-generator to finish, then reply ONLY with one single-line JSON object: {"path":"<absolute saved image path>"} or {"error":"<exact error message>"}.',
  ]
    .filter((line) => line !== null)
    .join("\n");

  const args = [
    "--mode",
    "auto",
    "--dangerously-skip-permissions",
    "--disable-slash-commands",
    "--model",
    agyModel,
    "--output-format",
    "stream-json",
    "-p",
    agyPrompt,
  ];

  const convIds = new Set();
  const addConvId = (id) => {
    const s = String(id || "").trim();
    if (s) convIds.add(s);
  };

  try {
    const res = await new Promise((resolve, reject) => {
      const child = spawn(agyBin, args, {
        cwd: cwd || os.tmpdir(),
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      });

      let stdoutBuf = "";
      let stderrBuf = "";
      let deltaText = "";
      let resultEvent = null;
      let settled = false;
      let killTimer = null;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        if (err) reject(err);
        else resolve(value);
      };

      const timeoutTimer = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch {}
        killTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch {}
        }, 2000);
        finish(new Error("内置生图超时（150 秒），请稍后重试"));
      }, timeoutMs);

      const handleLine = (line) => {
        const s = String(line || "").trim();
        if (!s || !s.startsWith("{")) return;
        let obj;
        try {
          obj = JSON.parse(s);
        } catch {
          return;
        }
        if (obj.conversation_id) addConvId(obj.conversation_id);
        const su = obj.step_update;
        if (su) {
          if (su.conversation_id) addConvId(su.conversation_id);
          if (su.step_type === "agent_response" && typeof su.text_delta === "string") {
            deltaText += su.text_delta;
          }
          const subagents = su.subagent_info?.subagents;
          if (Array.isArray(subagents)) {
            for (const sub of subagents) {
              if (sub?.conversation_id) addConvId(sub.conversation_id);
            }
          }
        }
        if (obj.event === "result" && obj.result) {
          resultEvent = obj.result;
          if (resultEvent.conversation_id) addConvId(resultEvent.conversation_id);
        }
      };

      child.stdout.on("data", (chunk) => {
        stdoutBuf += chunk.toString("utf8");
        let idx;
        while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleLine(line);
        }
      });

      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        finish(new Error(`启动 agy 生图失败: ${err.message}`));
      });

      child.on("close", (code) => {
        if (stdoutBuf.trim()) handleLine(stdoutBuf);
        const rawText = (typeof resultEvent?.response === "string" && resultEvent.response) || deltaText;
        if (resultEvent?.status && resultEvent.status !== "SUCCESS") {
          finish(new Error(resultEvent.error || rawText.trim() || stderrBuf.trim() || `agy 生图失败 (${code})`));
          return;
        }
        if (code !== 0 && !rawText.trim()) {
          finish(new Error(stderrBuf.trim() || `agy 生图进程异常退出 (${code})`));
          return;
        }
        finish(null, { rawText, convIds: [...convIds] });
      });
    });

    const parsed = parseAgyImageResult(res.rawText);
    const imgPath = parsed.path || (await findGeneratedImageInBrainDir(res.convIds));
    if (!imgPath) {
      throw new Error(parsed.error || "内置生图未返回有效图片路径");
    }
    let buffer;
    try {
      buffer = await fs.readFile(imgPath);
    } catch (err) {
      throw new Error(parsed.error || `读取生成图片失败: ${err.message}`);
    }
    if (!buffer || buffer.length === 0) {
      throw new Error("生成的图片文件为空");
    }
    return {
      buffer,
      mimeType: mimeTypeFromImagePath(imgPath),
      model: "agy:nano-banana",
    };
  } finally {
    // 必须在读取 Buffer 之后再清理会话目录，避免图片未读取即被清除
    for (const id of convIds) {
      cleanAgyConversation(id, agyBin);
    }
  }
}

export async function generateImageViaAgy({
  styledPrompt,
  imageName = "altertale_illus",
  referenceImagePath = "",
  model = "",
  cwd = "",
  agyBin = resolveAgyBin(),
  timeoutMs = 150_000,
  onRetry = null,
}) {
  const agyModel = model && !model.includes("nano-banana") ? model : "gemini-4-hydrogen-low";
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await runSingleAgyImageAttempt({
        styledPrompt,
        imageName,
        referenceImagePath,
        agyModel,
        cwd,
        agyBin,
        timeoutMs,
      });
    } catch (err) {
      lastErr = err;
      if (!isTransientCapacityError(err?.message) || attempt >= 2) {
        throw err;
      }
      if (typeof onRetry === "function") {
        try { onRetry(attempt + 1); } catch {}
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw lastErr;
}

export function extractImageFromInteractionResponse(json) {
  if (!json || typeof json !== "object") return null;
  if (json.output_image && json.output_image.data) {
    return {
      data: json.output_image.data,
      mimeType: json.output_image.mime_type || "image/png",
    };
  }
  const outputs = Array.isArray(json.outputs) ? json.outputs : [];
  for (let i = outputs.length - 1; i >= 0; i -= 1) {
    const item = outputs[i];
    if (item && item.type === "image" && item.data) {
      return {
        data: item.data,
        mimeType: item.mime_type || "image/png",
      };
    }
  }
  return null;
}

export async function generateImageViaGeminiRest({
  apiKey,
  styledPrompt,
  refImg = null,
  model = "",
  fetchFn = globalThis.fetch,
}) {
  if (!apiKey) {
    throw new Error("未检测到 GEMINI_API_KEY，无法调用 Gemini 生图接口");
  }
  if (typeof fetchFn !== "function") {
    throw new Error("当前 Node 运行时不支持 fetch");
  }

  const input = refImg?.buffer
    ? [
        { type: "text", text: styledPrompt },
        { type: "image", mime_type: refImg.mimeType || "image/webp", data: refImg.buffer.toString("base64") },
      ]
    : [{ type: "text", text: styledPrompt }];

  const imageModel = model || process.env.ALTERTALE_IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL;
  const resp = await fetchFn(INTERACTIONS_URL, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
      "Api-Revision": API_REVISION,
    },
    body: JSON.stringify({
      model: imageModel,
      input,
      response_format: {
        type: "image",
        aspect_ratio: "16:9",
        image_size: "1K",
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(formatGeminiRestError(resp.status, errText, resp.statusText));
  }

  const json = await resp.json();
  const extracted = extractImageFromInteractionResponse(json);
  if (!extracted || !extracted.data) {
    throw new Error("生图接口未返回图片内容");
  }

  return {
    buffer: Buffer.from(extracted.data, "base64"),
    mimeType: extracted.mimeType || "image/png",
    model: imageModel,
  };
}

export async function generateAlterTaleImage({
  store,
  kind = "chapter",
  eraName = "",
  player = "",
  civ = "",
  date = "",
  coverDate = "",
  lifeSpan = "",
  wounds = "",
  isEnding = false,
  title = "",
  setting = "",
  text = "",
  selfTitle = "",
  referenceImageId = "",
  model = "",
  provider = "",
  fetchFn = globalThis.fetch,
  runPromptFn = runAgyPrompt,
  agyImageFn = generateImageViaAgy,
  compressFn = compressImageBuffer,
  apiKey: explicitApiKey = "",
  onStage = null,
}) {
  const reportStage = (stage) => {
    if (typeof onStage === "function") {
      try { onStage(stage); } catch {}
    }
  };
  const effectiveProvider = (
    provider ||
    (explicitApiKey ? "gemini" : "") ||
    process.env.ALTERTALE_IMAGE_PROVIDER ||
    "auto"
  )
    .trim()
    .toLowerCase();

  const apiKey = explicitApiKey || resolveGeminiApiKey(store);
  if (effectiveProvider === "gemini" && !apiKey) {
    throw new Error("未检测到 GEMINI_API_KEY，无法生成配图");
  }

  const t0 = Date.now();
  reportStage("正在提炼画面");
  const aging = computeAgingContext({ kind, date, coverDate, lifeSpan, player, wounds, isEnding });
  const extractPrompt = buildSceneExtractorPrompt({
    kind,
    eraName,
    player,
    civ,
    date,
    coverDate,
    lifeSpan,
    wounds,
    isEnding,
    title,
    setting,
    text,
    selfTitle,
  });
  let brief = null;
  const cfg = store?.getAgyConfigSync?.() || {};
  const quickModel = pickModelForTier(cfg, "quick");

  if (typeof runPromptFn === "function") {
    try {
      const res = await runPromptFn({
        prompt: extractPrompt,
        model: quickModel,
        tier: "quick",
        cwd: store?.agyCwd,
        cleanConversation: true,
      });
      brief = parseSceneBriefJson(res?.text);
    } catch {}
  }
  if (!brief) {
    brief = buildFallbackSceneBrief({ kind, eraName, player, civ, date, title, setting, text, selfTitle });
  }

  let refImg = null;
  if (referenceImageId && store?.getImage) {
    refImg = await store.getImage(referenceImageId).catch(() => null);
  }

  const styledPrompt = buildStyledImagePrompt({
    scene: brief.scene,
    civ,
    kind,
    player,
    hasReference: Boolean(refImg?.buffer),
    agingDirective: aging.enDirective,
  });

  const imageName = `altertale_${kind === "cover" ? "cover" : "ch"}_${Date.now().toString(36)}`;
  let generated = null;

  reportStage("正在绘制插画");
  if (effectiveProvider === "gemini") {
    generated = await generateImageViaGeminiRest({ apiKey, styledPrompt, refImg, model, fetchFn });
  } else {
    const refPrep = await prepareReferenceImageFile(refImg);
    let agyErr = null;
    try {
      generated = await agyImageFn({
        styledPrompt,
        imageName,
        referenceImagePath: refPrep.filePath,
        model: quickModel,
        cwd: store?.agyCwd,
        onRetry: () => reportStage("生图算力紧张，正在重试"),
      });
    } catch (err) {
      agyErr = err;
    } finally {
      await refPrep.cleanup();
    }

    if (!generated) {
      if (effectiveProvider === "auto" && apiKey) {
        try {
          generated = await generateImageViaGeminiRest({ apiKey, styledPrompt, refImg, model, fetchFn });
        } catch (restErr) {
          const agyMsg = agyErr?.message || "内置生图失败";
          const restMsg = restErr?.message || "Gemini REST 失败";
          if (isTransientCapacityError(agyMsg) || isTransientCapacityError(restMsg)) {
            throw new Error(`当前生图算力紧张，请稍后点击重试（${agyMsg}）`);
          }
          throw new Error(`内置生图与 Gemini 接口均失败：${agyMsg}；${restMsg}`);
        }
      } else {
        const msg = agyErr?.message || "内置生图失败";
        if (isTransientCapacityError(msg)) {
          throw new Error(`当前生图算力紧张，请稍后点击重试（${msg}）`);
        }
        throw agyErr;
      }
    }
  }

  reportStage("正在压缩保存");
  const compressed = await compressFn(generated.buffer, generated.mimeType);
  const id = `img-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const usedModel = generated.model || DEFAULT_IMAGE_MODEL;

  const saved = await store.saveImage({
    id,
    buffer: compressed.buffer,
    mimeType: compressed.mimeType,
    meta: {
      caption: brief.caption,
      model: usedModel,
      kind,
      createdAt: Date.now(),
    },
  });

  return {
    id: saved.id,
    caption: saved.caption,
    mimeType: saved.mimeType,
    bytes: saved.bytes,
    dataUrl: saved.dataUrl,
    model: usedModel,
    ms: Date.now() - t0,
  };
}

/** 异步管理生图任务，避免单次 MCP 工具调用超过 60s 默认超时 */
export class ImageJobManager {
  constructor({ store, generateFn = generateAlterTaleImage, ttlMs = 10 * 60_000 } = {}) {
    this.store = store;
    this.generateFn = generateFn;
    this.ttlMs = ttlMs;
    this.jobs = new Map();
  }

  prune() {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (job.status !== "running" && job.finishedAt && now - job.finishedAt > this.ttlMs) {
        this.jobs.delete(id);
      }
    }
  }

  start(args = {}) {
    this.prune();
    const jobId = `imgjob-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const job = {
      jobId,
      status: "running",
      stage: "正在提炼画面",
      startedAt: Date.now(),
      finishedAt: 0,
      result: null,
      error: null,
      waiters: new Set(),
    };
    this.jobs.set(jobId, job);

    const notifyWaiters = () => {
      for (const wake of job.waiters) {
        try { wake(); } catch {}
      }
      job.waiters.clear();
    };

    Promise.resolve()
      .then(() =>
        this.generateFn({
          store: this.store,
          ...args,
          onStage: (stage) => {
            if (job.status === "running" && stage) {
              job.stage = String(stage);
            }
          },
        }),
      )
      .then((res) => {
        job.status = "done";
        job.stage = "绘墨完成";
        job.result = res;
        job.finishedAt = Date.now();
        notifyWaiters();
      })
      .catch((err) => {
        job.status = "error";
        job.error = (err && err.message) || String(err) || "配图生成失败";
        job.finishedAt = Date.now();
        notifyWaiters();
      });

    return {
      jobId,
      status: job.status,
      stage: job.stage,
      elapsedMs: 0,
    };
  }

  async poll(jobId, waitMs = 1500) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return {
        jobId,
        done: true,
        status: "missing",
        stage: "",
        elapsedMs: 0,
        error: "生图任务不存在或已过期",
      };
    }

    const clampedWait = Math.max(0, Math.min(Number(waitMs) || 0, 4000));
    if (job.status === "running" && clampedWait > 0) {
      await new Promise((resolve) => {
        let timer = null;
        const wake = () => {
          if (timer) clearTimeout(timer);
          job.waiters.delete(wake);
          resolve();
        };
        job.waiters.add(wake);
        timer = setTimeout(wake, clampedWait);
      });
    }

    const done = job.status !== "running";
    const endAt = done && job.finishedAt ? job.finishedAt : Date.now();
    return {
      jobId,
      done,
      status: job.status,
      stage: job.stage,
      elapsedMs: Math.max(0, endAt - job.startedAt),
      ...(done && job.result ? { result: job.result } : {}),
      ...(done && job.error ? { error: job.error } : {}),
    };
  }
}
