import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_AGY_CONFIG = {
  defaultModel: "gemini-4-neon-medium",
  quickModel: "gemini-4-hydrogen-low",
  complexModel: "gemini-4-neon-high",
  cleanConversation: true,
};

export const FALLBACK_MODELS = [
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
  { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)" },
  { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
];

export function resolveAgyBin() {
  const candidates = [];
  if (process.env.AGY_BIN?.trim()) candidates.push(process.env.AGY_BIN.trim());
  try {
    const found = execFileSync("which", ["agy"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (found) candidates.push(found);
  } catch {}
  candidates.push(
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy",
  );
  for (const p of candidates) {
    if (!p) continue;
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return "agy";
}

function stripAnsi(s) {
  return String(s || "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "\n");
}

export function parseModelsOutput(raw) {
  const clean = stripAnsi(raw);
  const models = [];
  const seen = new Set();
  for (const line of clean.split("\n")) {
    const trimmed = line.replace(/^[\s⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+/, "").trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([a-z0-9][a-z0-9._-]{2,})\s{2,}(.+)$/);
    if (!m) continue;
    const [, id, label] = m;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: label.trim() });
  }
  return models;
}

let modelCache = { at: 0, models: null };

export async function listAgyModels({ force = false } = {}) {
  const now = Date.now();
  if (!force && modelCache.models && now - modelCache.at < 60_000) {
    return modelCache.models;
  }
  const agyBin = resolveAgyBin();
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(agyBin, ["models"], { stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("agy models timeout"));
      }, 10_000);
      child.stdout.on("data", (d) => { buf += d.toString("utf8"); });
      child.stderr.on("data", (d) => { err += d.toString("utf8"); });
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(buf);
        else reject(new Error(err.trim() || `agy models exited ${code}`));
      });
    });
    const parsed = parseModelsOutput(out);
    if (parsed.length) {
      modelCache = { at: now, models: parsed };
      return parsed;
    }
  } catch {}
  return modelCache.models || FALLBACK_MODELS;
}

export function normalizeAgyConfig(raw = {}) {
  return {
    defaultModel: String(raw.defaultModel || DEFAULT_AGY_CONFIG.defaultModel).trim() || DEFAULT_AGY_CONFIG.defaultModel,
    quickModel: String(raw.quickModel || DEFAULT_AGY_CONFIG.quickModel).trim() || DEFAULT_AGY_CONFIG.quickModel,
    complexModel: String(raw.complexModel || DEFAULT_AGY_CONFIG.complexModel).trim() || DEFAULT_AGY_CONFIG.complexModel,
    cleanConversation: raw.cleanConversation !== false,
  };
}

export function pickModelForTier(config, tier, explicitModel) {
  if (explicitModel && String(explicitModel).trim()) return String(explicitModel).trim();
  const cfg = normalizeAgyConfig(config);
  if (tier === "quick") return cfg.quickModel;
  if (tier === "complex") return cfg.complexModel;
  return cfg.defaultModel;
}

export function parseAgyStreamLine(line) {
  const s = String(line || "").trim();
  if (!s || !s.startsWith("{")) return null;
  let obj;
  try {
    obj = JSON.parse(s);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  if (obj.event === "init") {
    return {
      kind: "init",
      conversationId: obj.conversation_id || null,
      model: obj.init?.model || null,
    };
  }
  if (obj.event === "step_update" && obj.step_update) {
    const su = obj.step_update;
    if (su.step_type === "agent_response" && typeof su.text_delta === "string" && su.text_delta.length > 0) {
      return {
        kind: "delta",
        conversationId: su.conversation_id || null,
        delta: su.text_delta,
        state: su.state || null,
        usage: su.usage || null,
      };
    }
    if (su.step_type === "tool") {
      return {
        kind: "tool",
        toolName: su.tool_name || null,
      };
    }
    return { kind: "step", stepType: su.step_type || null, state: su.state || null };
  }
  if (obj.event === "result" && obj.result) {
    const r = obj.result;
    return {
      kind: "result",
      conversationId: r.conversation_id || null,
      status: r.status || "SUCCESS",
      response: typeof r.response === "string" ? r.response : null,
      error: r.error || null,
      usage: r.usage || null,
      durationSeconds: r.duration_seconds || 0,
    };
  }
  return null;
}

export function cleanAgyConversation(conversationId, agyBin = resolveAgyBin()) {
  if (!conversationId) return;
  try {
    const child = spawn(agyBin, ["conversations", "clean", "--yes", conversationId], {
      stdio: "ignore",
      detached: true,
    });
    child.unref();
  } catch {}
}

export function wrapStoryPrompt(prompt) {
  return (
    "[纯文本故事引擎模式：严禁调用任何工具、终端命令、文件读写或联网搜索，直接按以下指令输出纯文本内容。]\n\n" +
    String(prompt || "")
  );
}

export async function runAgyPrompt({
  prompt,
  model = DEFAULT_AGY_CONFIG.defaultModel,
  tier = "default",
  cwd,
  signal,
  onDelta,
  cleanConversation = true,
  wrapPrompt = true,
  agyBin = resolveAgyBin(),
}) {
  if (signal?.aborted) {
    throw Object.assign(new Error("已取消"), { code: "cancelled" });
  }
  const workDir = cwd || fs.mkdtempSync(path.join(os.tmpdir(), "altertale-agy-"));
  fs.mkdirSync(workDir, { recursive: true });

  const args = [
    "--model",
    model,
    "--disable-slash-commands",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
  ];

  const payload = wrapPrompt ? wrapStoryPrompt(prompt) : String(prompt || "");
  const stdinLine = JSON.stringify({ event: "user", message: { content: payload } }) + "\n";

  return await new Promise((resolve, reject) => {
    const child = spawn(agyBin, args, {
      cwd: workDir,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });

    let stdoutBuf = "";
    let stderrBuf = "";
    let accText = "";
    let conversationId = null;
    let appliedModel = model;
    let resultEvent = null;
    let settled = false;
    let killTimer = null;

    const cleanupListeners = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
      if (killTimer) clearTimeout(killTimer);
    };

    const onAbort = () => {
      if (settled) return;
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 2000);
      settled = true;
      cleanupListeners();
      if (cleanConversation && conversationId) cleanAgyConversation(conversationId, agyBin);
      reject(Object.assign(new Error("已取消"), { code: "cancelled" }));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const handleLine = (line) => {
      const ev = parseAgyStreamLine(line);
      if (!ev) return;
      if (ev.conversationId && !conversationId) conversationId = ev.conversationId;
      if (ev.kind === "init" && ev.model) {
        appliedModel = ev.model;
      } else if (ev.kind === "delta") {
        accText += ev.delta;
        if (typeof onDelta === "function") {
          try { onDelta(accText, ev.delta); } catch {}
        }
      } else if (ev.kind === "result") {
        resultEvent = ev;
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
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(Object.assign(new Error(`启动 agy 失败: ${err.message}`), { code: "spawn_error" }));
    });

    child.on("close", (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      if (settled) return;
      settled = true;
      cleanupListeners();

      if (cleanConversation && conversationId) {
        cleanAgyConversation(conversationId, agyBin);
      }

      if (signal?.aborted) {
        return reject(Object.assign(new Error("已取消"), { code: "cancelled" }));
      }

      if (resultEvent && resultEvent.status && resultEvent.status !== "SUCCESS" && resultEvent.status !== "MAX_TOKENS") {
        const msg = resultEvent.error || stderrBuf.trim() || `agy 返回状态 ${resultEvent.status}`;
        return reject(Object.assign(new Error(msg), { code: "upstream_error", status: resultEvent.status }));
      }

      if (code !== 0 && !resultEvent && !accText) {
        const msg = stderrBuf.trim() || `agy 退出码 ${code}`;
        return reject(Object.assign(new Error(msg), { code: "upstream_error" }));
      }

      const finalText = (resultEvent?.response && resultEvent.response.length >= accText.length)
        ? resultEvent.response
        : (accText || resultEvent?.response || "");
      const usage = resultEvent?.usage || {};

      resolve({
        text: finalText,
        model: appliedModel,
        tier,
        inTok: usage.input_tokens || 0,
        outTok: usage.output_tokens || 0,
        thinkingTok: usage.thinking_tokens || 0,
        cacheReadTok: usage.cache_read_tokens || 0,
        truncated: resultEvent?.status === "MAX_TOKENS",
        conversationId,
      });
    });

    try {
      child.stdin.end(stdinLine);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanupListeners();
        reject(Object.assign(new Error(`写入 agy stdin 失败: ${err.message}`), { code: "stdin_error" }));
      }
    }
  });
}

export class AgyJobManager {
  constructor({ cwd, getConfig } = {}) {
    this.cwd = cwd;
    this.getConfig = getConfig || (() => DEFAULT_AGY_CONFIG);
    this.jobs = new Map();
    this.caffeinateProc = null;
  }

  syncMacAwake() {
    if (process.platform !== "darwin") return;
    let active = 0;
    for (const j of this.jobs.values()) {
      if (!j.done) active++;
    }
    if (active > 0 && !this.caffeinateProc) {
      try {
        const proc = spawn("caffeinate", ["-d", "-i", "-w", String(process.pid)], { stdio: "ignore" });
        proc.on("error", () => {
          if (this.caffeinateProc === proc) this.caffeinateProc = null;
        });
        proc.on("exit", () => {
          if (this.caffeinateProc === proc) this.caffeinateProc = null;
        });
        this.caffeinateProc = proc;
      } catch {}
    } else if (active === 0 && this.caffeinateProc) {
      try { this.caffeinateProc.kill("SIGTERM"); } catch {}
      this.caffeinateProc = null;
    }
  }

  pruneOldJobs() {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (job.done && now - job.finishedAt > 10 * 60_000) {
        this.jobs.delete(id);
      }
    }
  }

  startJob({ prompt, tier = "default", model }) {
    this.pruneOldJobs();
    const cfg = normalizeAgyConfig(this.getConfig());
    const chosenModel = pickModelForTier(cfg, tier, model);
    const jobId = crypto.randomUUID();
    const ac = new AbortController();
    const job = {
      jobId,
      model: chosenModel,
      tier,
      text: "",
      done: false,
      status: "running",
      error: null,
      inTok: 0,
      outTok: 0,
      thinkingTok: 0,
      truncated: false,
      createdAt: Date.now(),
      finishedAt: 0,
      controller: ac,
      waiters: new Set(),
    };
    this.jobs.set(jobId, job);
    this.syncMacAwake();

    const notify = () => {
      for (const wake of job.waiters) wake();
      job.waiters.clear();
    };

    runAgyPrompt({
      prompt,
      model: chosenModel,
      tier,
      cwd: this.cwd,
      signal: ac.signal,
      cleanConversation: cfg.cleanConversation,
      onDelta: (fullText) => {
        job.text = fullText;
        notify();
      },
    })
      .then((res) => {
        job.text = res.text || job.text;
        job.model = res.model || job.model;
        job.inTok = res.inTok || 0;
        job.outTok = res.outTok || 0;
        job.thinkingTok = res.thinkingTok || 0;
        job.truncated = !!res.truncated;
        job.done = true;
        job.status = "done";
        job.finishedAt = Date.now();
        this.syncMacAwake();
        notify();
      })
      .catch((err) => {
        job.done = true;
        job.status = err?.code === "cancelled" ? "cancelled" : "error";
        job.error = {
          code: err?.code || "upstream_error",
          message: err?.message || String(err),
        };
        job.finishedAt = Date.now();
        this.syncMacAwake();
        notify();
      });

    return { jobId, model: chosenModel, tier };
  }

  async pollJob(jobId, offset = 0, waitMs = 1200) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { jobId, done: true, status: "missing", error: { code: "not_found", message: "任务不存在或已过期" } };
    }
    const safeOffset = Math.max(0, Number(offset) || 0);
    if (!job.done && job.text.length <= safeOffset && waitMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          job.waiters.delete(wake);
          resolve();
        }, Math.min(waitMs, 5000));
        const wake = () => {
          clearTimeout(timer);
          job.waiters.delete(wake);
          resolve();
        };
        job.waiters.add(wake);
      });
    }
    const delta = job.text.slice(safeOffset);
    return {
      jobId: job.jobId,
      done: job.done,
      status: job.status,
      delta,
      textLength: job.text.length,
      model: job.model,
      tier: job.tier,
      inTok: job.inTok,
      outTok: job.outTok,
      thinkingTok: job.thinkingTok,
      truncated: job.truncated,
      error: job.error,
    };
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return { ok: false, status: "missing" };
    if (!job.done) {
      job.controller.abort();
    }
    return { ok: true, status: job.status };
  }
}
