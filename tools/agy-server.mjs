#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_AGY_CONFIG,
  listAgyModels,
  normalizeAgyConfig,
  runAgyPrompt,
} from "../plugin/server/agyRunner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const WEB_ROOT = path.join(REPO_ROOT, "web");
const CONFIG_FILE = path.join(REPO_ROOT, ".agy-config.json");
const AGY_CWD = path.join(os.tmpdir(), "altertale-agy-server-cwd");

fs.mkdirSync(AGY_CWD, { recursive: true });

function arg(name, def) {
  const idx = process.argv.indexOf("--" + name);
  return idx > 0 && process.argv[idx + 1] ? process.argv[idx + 1] : def;
}

const HOST = arg("host", process.env.HOST || "127.0.0.1");
const PORT = Number(arg("port", process.env.PORT || 8787));

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf8");
    return normalizeAgyConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_AGY_CONFIG };
  }
}

function saveConfig(partial) {
  const next = normalizeAgyConfig({ ...loadConfig(), ...(partial || {}) });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function extractPromptFromMessages(messages) {
  if (!Array.isArray(messages)) return "";
  return messages
    .map((m) => {
      const content = Array.isArray(m?.content)
        ? m.content.map((b) => b?.text || "").join("")
        : String(m?.content || "");
      if (m?.role === "system") return `[系统指令]\n${content}`;
      if (m?.role === "assistant") return `[前文回复]\n${content}`;
      return content;
    })
    .filter(Boolean)
    .join("\n\n");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, authorization",
    });
    return res.end();
  }

  if (req.method === "GET" && pathname === "/api/agy/info") {
    const models = await listAgyModels();
    return sendJson(res, 200, { ok: true, config: loadConfig(), models });
  }

  if (req.method === "GET" && pathname === "/api/agy/models") {
    const force = url.searchParams.get("force") === "1";
    const models = await listAgyModels({ force });
    return sendJson(res, 200, { ok: true, models });
  }

  if (req.method === "POST" && pathname === "/api/agy/config") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const config = saveConfig(body);
      return sendJson(res, 200, { ok: true, config });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err?.message || "invalid JSON" });
    }
  }

  if (req.method === "POST" && pathname === "/v1/chat/completions") {
    let body;
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      return sendJson(res, 400, { error: { message: "invalid JSON body" } });
    }

    const cfg = loadConfig();
    const model = String(body.model || cfg.defaultModel).trim();
    const prompt = extractPromptFromMessages(body.messages);
    const stream = Boolean(body.stream);
    const ac = new AbortController();
    req.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });

    if (stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "access-control-allow-origin": "*",
      });
      let sentLen = 0;
      try {
        const result = await runAgyPrompt({
          prompt,
          model,
          cwd: AGY_CWD,
          signal: ac.signal,
          cleanConversation: cfg.cleanConversation,
          onDelta: (fullText) => {
            const delta = fullText.slice(sentLen);
            sentLen = fullText.length;
            if (!delta || res.writableEnded) return;
            res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: delta } }] })}\n\n`);
          },
        });
        if (result.text.length > sentLen && !res.writableEnded) {
          const rest = result.text.slice(sentLen);
          res.write(`data: ${JSON.stringify({ model: result.model, choices: [{ index: 0, delta: { content: rest } }] })}\n\n`);
        }
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({
            model: result.model,
            choices: [{ index: 0, delta: {}, finish_reason: result.truncated ? "length" : "stop" }],
            usage: { prompt_tokens: result.inTok, completion_tokens: result.outTok },
          })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        }
      } catch (err) {
        if (!res.writableEnded) {
          if (err?.code !== "cancelled") {
            res.write(`data: ${JSON.stringify({ error: { message: err?.message || String(err) } })}\n\n`);
          }
          res.end();
        }
      }
      return;
    }

    try {
      const result = await runAgyPrompt({
        prompt,
        model,
        cwd: AGY_CWD,
        signal: ac.signal,
        cleanConversation: cfg.cleanConversation,
      });
      return sendJson(res, 200, {
        model: result.model,
        choices: [{
          index: 0,
          message: { role: "assistant", content: result.text },
          finish_reason: result.truncated ? "length" : "stop",
        }],
        usage: { prompt_tokens: result.inTok, completion_tokens: result.outTok },
      });
    } catch (err) {
      return sendJson(res, 500, { error: { message: err?.message || String(err) } });
    }
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end("Method Not Allowed");
  }

  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(WEB_ROOT, rel);
  if (filePath !== WEB_ROOT && !filePath.startsWith(WEB_ROOT + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) throw new Error("not file");
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404);
    res.end("Not Found");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AlterTale AGY server running at http://${HOST}:${PORT}`);
});
