import { App } from "@modelcontextprotocol/ext-apps";

const kvCache = new Map();
const imgCache = new Map();
let kvWriteChain = Promise.resolve();
let agyConfig = {};
let agyModels = [];
let activeTask = null;
let initialized = false;
let readyPromise = null;

const app = new App({ name: "AlterTale", version: "0.1.0" }, {});

function syncHostTheme(ctx) {
  if (!ctx || !ctx.theme) return;
  try {
    if (!document.documentElement.dataset.userTheme) {
      document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
    }
  } catch {}
}

app.ontoolinput = () => {};
app.ontoolresult = (result) => {
  const sc = result && result.structuredContent;
  if (sc && sc.view === "shelf" && typeof window.openShelf === "function") {
    try { window.openShelf(true, null); } catch {}
  }
};
app.onhostcontextchanged = (ctx) => {
  syncHostTheme(ctx);
};

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res && res.isError) {
    const text = (res.content || []).map((c) => c.text || "").join("\n") || "工具调用失败";
    throw new Error(text);
  }
  if (res && res.structuredContent !== undefined) return res.structuredContent;
  const txt = (res && res.content && res.content[0] && res.content[0].text) || "{}";
  try { return JSON.parse(txt); } catch { return { text: txt }; }
}

async function ensureReady() {
  if (initialized) return;
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    await app.connect();
    syncHostTheme(app.getHostContext());
    const boot = await callTool("altertale_bootstrap", {});
    if (boot && boot.kv && typeof boot.kv === "object") {
      for (const [k, v] of Object.entries(boot.kv)) {
        kvCache.set(k, v);
      }
    }
    if (boot && boot.agyConfig) agyConfig = boot.agyConfig;
    if (boot && Array.isArray(boot.models)) agyModels = boot.models;
    activeTask = (boot && boot.activeTask) || null;
    initialized = true;
  })();
  return readyPromise;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

window.AT_HOST = {
  kind: "mcp-app",
  ready: ensureReady,
  getAgyConfig: () => agyConfig,
  getModels: () => agyModels,
  getActiveTask: () => activeTask,
  clearActiveTask: () => { activeTask = null; },
  refreshCallLog: async () => {
    const res = await callTool("altertale_kv_get", { key: "altertale-call-log" });
    if (res && Array.isArray(res.value)) {
      kvCache.set("altertale-call-log", res.value);
      return res.value;
    }
    return null;
  },
  setAgyConfig: async (partial) => {
    const res = await callTool("altertale_kv_set", { key: "altertale-agy-config", value: { ...agyConfig, ...partial } });
    agyConfig = (res && res.agyConfig) || { ...agyConfig, ...partial };
    kvCache.set("altertale-agy-config", agyConfig);
    return agyConfig;
  },
  refreshModels: async () => {
    const res = await callTool("altertale_list_models", { force: true });
    if (res && Array.isArray(res.models)) agyModels = res.models;
    if (res && res.agyConfig) agyConfig = res.agyConfig;
    return res;
  },
  kvGet: (key) => (kvCache.has(key) ? kvCache.get(key) : null),
  kvSetLocal: (key, value) => {
    kvCache.set(key, value);
  },
  kvSet: (key, value) => {
    kvCache.set(key, value);
    kvWriteChain = kvWriteChain
      .then(() => callTool("altertale_kv_set", { key, value }))
      .catch(() => {});
  },
  kvDel: (key) => {
    kvCache.delete(key);
    kvWriteChain = kvWriteChain
      .then(() => callTool("altertale_kv_delete", { key }))
      .catch(() => {});
  },
  shelf: {
    list: async () => {
      await ensureReady();
      const res = await callTool("altertale_shelf_list", {});
      return (res && res.items) || [];
    },
    get: async (id) => {
      await ensureReady();
      const res = await callTool("altertale_shelf_get", { id });
      return (res && res.article) || null;
    },
    put: async (article, meta) => {
      await ensureReady();
      return await callTool("altertale_shelf_put", { article, meta });
    },
    del: async (id) => {
      await ensureReady();
      return await callTool("altertale_shelf_delete", { id });
    },
    backup: async () => {
      await ensureReady();
      return await callTool("altertale_shelf_backup", {});
    },
  },
  saveFile: async (filename, data) => {
    await ensureReady();
    return await callTool("altertale_export_file", { filename, data });
  },
  loadLifeData: async (name) => {
    await ensureReady();
    return await callTool("altertale_load_life_data", { name });
  },
  images: {
    generate: async (payload, onProgress) => {
      await ensureReady();
      const start = await callTool("altertale_image_start", payload || {});
      const jobId = start && start.jobId;
      if (!jobId) throw new Error("无法启动配图任务");

      const deadline = Date.now() + 300_000;
      let pollErrCount = 0;
      for (;;) {
        if (Date.now() > deadline) {
          throw new Error("配图生成超时（超过 5 分钟），请点击重画再试");
        }
        let poll;
        try {
          poll = await callTool("altertale_image_poll", { jobId, waitMs: 1500 });
          pollErrCount = 0;
        } catch (err) {
          pollErrCount += 1;
          if (pollErrCount >= 3) throw err;
          await sleep(400);
          continue;
        }
        if (typeof onProgress === "function") {
          try {
            onProgress({ stage: (poll && poll.stage) || "", elapsedMs: (poll && poll.elapsedMs) || 0 });
          } catch {}
        }
        if (poll && poll.done) {
          if (poll.status === "done" && poll.result) {
            const res = poll.result;
            if (res.id && res.dataUrl) {
              imgCache.set(res.id, { id: res.id, caption: res.caption || "", mimeType: res.mimeType, dataUrl: res.dataUrl });
            }
            return res;
          }
          throw new Error((poll && poll.error) || "配图生成失败");
        }
        await sleep(150);
      }
    },
    get: async (id) => {
      if (!id) return null;
      if (imgCache.has(id)) return imgCache.get(id);
      await ensureReady();
      const res = await callTool("altertale_image_get", { id });
      if (res && !res.missing && res.dataUrl) {
        const entry = { id: res.id || id, caption: res.caption || "", mimeType: res.mimeType, dataUrl: res.dataUrl };
        imgCache.set(id, entry);
        return entry;
      }
      return null;
    },
    delete: async (id) => {
      if (!id) return { ok: true };
      imgCache.delete(id);
      await ensureReady();
      return await callTool("altertale_image_delete", { id });
    },
  },
  turn: {
    start: async (payload) => {
      await ensureReady();
      await kvWriteChain.catch(() => {});
      return await callTool("altertale_turn_start", payload);
    },
    poll: async (taskId, afterSeq = 0, waitMs = 1200, afterGameVersion = 0) => {
      await ensureReady();
      return await callTool("altertale_turn_poll", { taskId, afterSeq, waitMs, afterGameVersion });
    },
    cancel: async (taskId) => {
      await ensureReady();
      return await callTool("altertale_turn_cancel", { taskId });
    },
    status: async () => {
      await ensureReady();
      return await callTool("altertale_turn_status", {});
    },
  },
  callLLM: async (prompt, onText, signal, opts = {}) => {
    await ensureReady();
    if (signal && signal.aborted) {
      throw { code: "cancelled", message: "已取消" };
    }
    const start = await callTool("altertale_llm_start", {
      prompt,
      tier: opts.tier || "default",
      ...(opts.model ? { model: opts.model } : {}),
    });
    const jobId = start && start.jobId;
    if (!jobId) throw { code: "upstream_error", message: "无法启动 AGY 推演任务" };

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      callTool("altertale_llm_cancel", { jobId }).catch(() => {});
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    let acc = "";
    let offset = 0;
    try {
      for (;;) {
        if (aborted || (signal && signal.aborted)) {
          throw { code: "cancelled", message: "已取消" };
        }
        const poll = await callTool("altertale_llm_poll", {
          jobId,
          offset,
          waitMs: 1200,
        });
        if (poll && typeof poll.delta === "string" && poll.delta.length > 0) {
          acc += poll.delta;
          offset = typeof poll.textLength === "number" ? poll.textLength : acc.length;
          if (typeof onText === "function") onText(acc);
        }
        if (poll && poll.done) {
          if (poll.status === "cancelled" || aborted || (signal && signal.aborted)) {
            throw { code: "cancelled", message: "已取消" };
          }
          if (poll.status === "error" || poll.status === "missing") {
            throw {
              code: (poll.error && poll.error.code) || "upstream_error",
              message: (poll.error && poll.error.message) || "AGY 调用失败",
            };
          }
          return {
            text: acc,
            model: poll.model || start.model || "agy",
            tier: poll.tier || opts.tier || "default",
            inTok: poll.inTok || 0,
            outTok: poll.outTok || 0,
            truncated: !!poll.truncated,
          };
        }
        if (!poll || !poll.delta) {
          await sleep(120);
        }
      }
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  },
};
