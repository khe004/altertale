import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { AgyJobManager, listAgyModels } from "./agyRunner.mjs";
import { generateAlterTaleImage, ImageJobManager } from "./imageRunner.mjs";
import { loadLifeData } from "./lifeDataLoader.mjs";
import { AlterTaleShelfBackup } from "./shelfBackup.mjs";
import { AlterTaleStore } from "./store.mjs";
import { AlterTaleTurnManager } from "./turnRunner.mjs";

const APP_URI = "ui://altertale/app.html";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveArg(argv, flag) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith(`--${flag}=`)) {
      const v = a.slice(flag.length + 3).trim();
      if (v) return v;
    } else if (a === `--${flag}` && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return "";
}

function resolveDataDir(argv) {
  return (
    resolveArg(argv, "data-dir") ||
    process.env.ALTERTALE_DATA_DIR?.trim() ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "altertale")
  );
}

function resolveRepoRoot(argv) {
  return (
    resolveArg(argv, "repo-root") ||
    process.env.ALTERTALE_REPO_ROOT?.trim() ||
    path.resolve(__dirname, "../..")
  );
}

function resolveHtmlPath() {
  if (process.env.ALTERTALE_APP_HTML?.trim()) {
    return process.env.ALTERTALE_APP_HTML.trim();
  }
  return path.resolve(__dirname, "../dist/app.html");
}

function jsonResult(payload, textOverride) {
  return {
    content: [{ type: "text", text: textOverride || JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(message) {
  return {
    isError: true,
    content: [{ type: "text", text: String(message || "未知错误") }],
  };
}

export async function createAlterTaleServer({ dataDir, repoRoot, htmlPath, shelfBackupRepo, enableShelfBackup } = {}) {
  const argv = process.argv.slice(2);
  const resolvedDataDir = dataDir || resolveDataDir(argv);
  const resolvedRepoRoot = repoRoot || resolveRepoRoot(argv);
  const resolvedHtmlPath = htmlPath || resolveHtmlPath();

  const store = new AlterTaleStore(resolvedDataDir);
  await store.ensureInitialized();

  const tmpRoot = path.resolve(os.tmpdir());
  const inTmp = path.resolve(resolvedDataDir).startsWith(tmpRoot + path.sep);
  const shelfBackup = new AlterTaleShelfBackup({
    dataDir: resolvedDataDir,
    store,
    repoUrl: shelfBackupRepo || undefined,
    enabled: enableShelfBackup ?? (Boolean(shelfBackupRepo) || !inTmp),
  });

  const jobs = new AgyJobManager({
    cwd: store.agyCwd,
    getConfig: () => store.getAgyConfigSync(),
  });
  const turnManager = new AlterTaleTurnManager({
    store,
    repoRoot: resolvedRepoRoot,
    shelfBackup,
  });
  const imageJobs = new ImageJobManager({ store });

  const server = new McpServer({
    name: "altertale",
    version: "0.1.0",
  });

  registerAppResource(
    server,
    "天命未定 · AlterTale UI",
    APP_URI,
    {
      description: "AlterTale (天命未定) interactive counterfactual story game UI",
    },
    async () => {
      const html = await fs.readFile(resolvedHtmlPath, "utf8");
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
                csp: {
                  resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"],
                },
              },
            },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "altertale_open",
    {
      title: "天命未定 · AlterTale",
      description: "打开「天命未定 · AlterTale」交互式历史反事实推演面板（支持三国蜀汉线、千里走单骑、随机一生与持久化书架）。",
      inputSchema: {
        view: z.enum(["game", "shelf"]).optional().describe("可选，打开后聚焦的视图（game 或 shelf）"),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "天命未定" },
            { type: "global", title: "天命未定" },
          ],
        },
      },
    },
    async ({ view } = {}) => {
      const [game, shelfList, agyConfig] = await Promise.all([
        store.getKv("altertale-jingzhou-v1"),
        store.listShelf(),
        store.getAgyConfig(),
      ]);
      const summary = {
        view: view || "game",
        hasSave: Boolean(game),
        era: game?.era || null,
        chapters: Array.isArray(game?.chapters) ? game.chapters.length : 0,
        shelfCount: shelfList.length,
        agyConfig,
      };
      const text = game
        ? `已打开「天命未定 · AlterTale」面板（当前存档：${game.era || "未知时代"} 第${summary.chapters}回，书架共 ${shelfList.length} 篇，推演模型 ${agyConfig.defaultModel}）。`
        : `已打开「天命未定 · AlterTale」面板（书架共 ${shelfList.length} 篇，推演模型 ${agyConfig.defaultModel}）。请在面板内选择时代或历史人物开局。`;
      return jsonResult(summary, text);
    },
  );

  const APP_ONLY = { ui: { visibility: ["app"] } };

  registerAppTool(
    server,
    "altertale_bootstrap",
    {
      title: "AlterTale Bootstrap",
      description: "Initialize AlterTale UI with persisted saves, AGY model config, and shelf list.",
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      const [kv, agyConfig, models, shelfList] = await Promise.all([
        store.getAllKv({ omitLargeCallLog: true }),
        store.getAgyConfig(),
        listAgyModels(),
        store.listShelf(),
      ]);
      return jsonResult({
        kv,
        agyConfig,
        models,
        shelfList,
        dataDir: store.dataDir,
        activeTask: turnManager.getActiveTaskSummary(),
      });
    },
  );

  registerAppTool(
    server,
    "altertale_kv_get",
    {
      title: "AlterTale KV Get",
      description: "Read a persisted key from AlterTale store.",
      inputSchema: { key: z.string() },
      _meta: APP_ONLY,
    },
    async ({ key }) => {
      const value = await store.getKv(key);
      return jsonResult({ key, value });
    },
  );

  registerAppTool(
    server,
    "altertale_kv_set",
    {
      title: "AlterTale KV Set",
      description: "Persist a key-value entry to AlterTale store.",
      inputSchema: { key: z.string(), value: z.any() },
      _meta: APP_ONLY,
    },
    async ({ key, value }) => {
      if (key === "altertale-jingzhou-v1" && value && typeof value === "object") {
        const merged = await turnManager.syncActiveIllustrations(value);
        if (merged) {
          return jsonResult({ ok: true, mergedIntoActiveTask: true });
        }
      }
      await store.setKv(key, value);
      if (key === "altertale-agy-config") {
        const agyConfig = await store.getAgyConfig();
        return jsonResult({ ok: true, agyConfig });
      }
      return jsonResult({ ok: true });
    },
  );

  registerAppTool(
    server,
    "altertale_kv_delete",
    {
      title: "AlterTale KV Delete",
      description: "Delete a persisted key from AlterTale store.",
      inputSchema: { key: z.string() },
      _meta: APP_ONLY,
    },
    async ({ key }) => {
      await store.deleteKv(key);
      return jsonResult({ ok: true });
    },
  );

  registerAppTool(
    server,
    "altertale_shelf_list",
    {
      title: "AlterTale Shelf List",
      description: "List saved shelf story metadata.",
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => jsonResult({ items: await store.listShelf() }),
  );

  registerAppTool(
    server,
    "altertale_shelf_get",
    {
      title: "AlterTale Shelf Get",
      description: "Read a complete shelf story article by ID.",
      inputSchema: { id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ id }) => jsonResult({ article: await store.getShelf(id) }),
  );

  registerAppTool(
    server,
    "altertale_shelf_put",
    {
      title: "AlterTale Shelf Put",
      description: "Save or update a shelf story article and back it up to altertale-shelf.",
      inputSchema: { article: z.any(), meta: z.any() },
      _meta: APP_ONLY,
    },
    async ({ article, meta }) => {
      const res = await store.putShelf(article, meta);
      shelfBackup.syncBook(article, meta).catch(() => {});
      return jsonResult(res);
    },
  );

  registerAppTool(
    server,
    "altertale_shelf_delete",
    {
      title: "AlterTale Shelf Delete",
      description: "Delete a shelf story article by ID.",
      inputSchema: { id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ id }) => {
      const res = await store.deleteShelf(id);
      shelfBackup.deleteBook(id).catch(() => {});
      return jsonResult(res);
    },
  );

  registerAppTool(
    server,
    "altertale_shelf_backup",
    {
      title: "AlterTale Shelf Backup",
      description: "Sync all locally saved finished books to khe004/altertale-shelf as Gemini neon.",
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const list = await store.listShelf();
        const items = [];
        for (const meta of list) {
          const article = await store.getShelf(meta.id);
          if (article) items.push({ article, meta });
        }
        const res = await shelfBackup.syncAll(items);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  registerAppTool(
    server,
    "altertale_export_file",
    {
      title: "AlterTale Export File",
      description: "Write exported save JSON or story text to the plugin exports directory.",
      inputSchema: { filename: z.string(), data: z.string() },
      _meta: APP_ONLY,
    },
    async ({ filename, data }) => jsonResult(await store.saveExportFile(filename, data)),
  );

  registerAppTool(
    server,
    "altertale_load_life_data",
    {
      title: "AlterTale Load Life Data",
      description: "Safely load historical biography volume or map data as structured JSON.",
      inputSchema: { name: z.string() },
      _meta: APP_ONLY,
    },
    async ({ name }) => {
      try {
        const res = await loadLifeData(resolvedRepoRoot, name);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  registerAppTool(
    server,
    "altertale_list_models",
    {
      title: "AlterTale List AGY Models",
      description: "List available AGY CLI models and current tier configuration.",
      inputSchema: { force: z.boolean().optional() },
      _meta: APP_ONLY,
    },
    async ({ force } = {}) => {
      const [models, agyConfig] = await Promise.all([
        listAgyModels({ force: Boolean(force) }),
        store.getAgyConfig(),
      ]);
      return jsonResult({ models, agyConfig });
    },
  );

  registerAppTool(
    server,
    "altertale_llm_start",
    {
      title: "AlterTale LLM Start",
      description: "Start a streaming story generation job via local agy CLI.",
      inputSchema: {
        prompt: z.string(),
        tier: z.enum(["default", "quick", "complex"]).nullish(),
        model: z.string().nullish(),
      },
      _meta: APP_ONLY,
    },
    async ({ prompt, tier, model }) => {
      const started = jobs.startJob({ prompt, tier: tier || "default", model: model || undefined });
      return jsonResult(started);
    },
  );

  registerAppTool(
    server,
    "altertale_llm_poll",
    {
      title: "AlterTale LLM Poll",
      description: "Poll incremental text deltas and completion status for an AGY generation job.",
      inputSchema: {
        jobId: z.string(),
        offset: z.number().int().min(0).optional(),
        waitMs: z.number().int().min(0).max(5000).optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ jobId, offset, waitMs }) => {
      const res = await jobs.pollJob(jobId, offset || 0, waitMs ?? 1200);
      return jsonResult(res);
    },
  );

  registerAppTool(
    server,
    "altertale_llm_cancel",
    {
      title: "AlterTale LLM Cancel",
      description: "Cancel a running AGY generation job.",
      inputSchema: { jobId: z.string() },
      _meta: APP_ONLY,
    },
    async ({ jobId }) => jsonResult(jobs.cancelJob(jobId)),
  );

  registerAppTool(
    server,
    "altertale_turn_start",
    {
      title: "AlterTale Turn Start",
      description: "Start a host-managed background turn (decide, narrate, transition, or compileLife) that persists directly to disk even if the UI disconnects.",
      inputSchema: {
        kind: z.enum(["decide", "narrate", "transition", "compileLife"]),
        gameSnapshot: z.any().optional(),
        decision: z.string().nullish(),
        preset: z.array(z.any()).nullish(),
        chapterIndex: z.number().int().min(0).nullish(),
        person: z.any().optional(),
        pull: z.string().nullish(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const cleanArgs = {
          ...args,
          decision: args.decision ?? undefined,
          preset: Array.isArray(args.preset) ? args.preset : undefined,
          chapterIndex: args.chapterIndex ?? undefined,
          pull: args.pull ?? undefined,
        };
        return jsonResult(await turnManager.startTask(cleanArgs));
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  registerAppTool(
    server,
    "altertale_turn_poll",
    {
      title: "AlterTale Turn Poll",
      description: "Poll progress and updated save state of a host-managed background turn.",
      inputSchema: {
        taskId: z.string(),
        afterSeq: z.number().int().min(0).optional(),
        waitMs: z.number().int().min(0).max(5000).optional(),
        afterGameVersion: z.number().int().min(0).optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ taskId, afterSeq, waitMs, afterGameVersion }) => {
      const res = await turnManager.pollTask(taskId, afterSeq || 0, waitMs ?? 1200, afterGameVersion || 0);
      return jsonResult(res);
    },
  );

  registerAppTool(
    server,
    "altertale_turn_cancel",
    {
      title: "AlterTale Turn Cancel",
      description: "Cancel a host-managed background turn.",
      inputSchema: { taskId: z.string() },
      _meta: APP_ONLY,
    },
    async ({ taskId }) => jsonResult(await turnManager.cancelTask(taskId)),
  );

  registerAppTool(
    server,
    "altertale_turn_status",
    {
      title: "AlterTale Turn Status",
      description: "Fetch the latest persisted save and any currently running background turn.",
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      const game = await store.getKv("altertale-jingzhou-v1");
      return jsonResult({
        game,
        activeTask: turnManager.getActiveTaskSummary(),
      });
    },
  );

  const IMAGE_GENERATE_SCHEMA = {
    kind: z.enum(["cover", "chapter"]).nullish(),
    eraName: z.string().nullish(),
    player: z.string().nullish(),
    civ: z.string().nullish(),
    date: z.string().nullish(),
    coverDate: z.string().nullish(),
    lifeSpan: z.string().nullish(),
    wounds: z.string().nullish(),
    isEnding: z.boolean().nullish(),
    title: z.string().nullish(),
    setting: z.string().nullish(),
    text: z.string().nullish(),
    selfTitle: z.string().nullish(),
    referenceImageId: z.string().nullish(),
    model: z.string().nullish(),
  };

  const toImageArgs = (args = {}) => ({
    kind: args.kind || "chapter",
    eraName: args.eraName || "",
    player: args.player || "",
    civ: args.civ || "",
    date: args.date || "",
    coverDate: args.coverDate || "",
    lifeSpan: args.lifeSpan || "",
    wounds: args.wounds || "",
    isEnding: Boolean(args.isEnding),
    title: args.title || "",
    setting: args.setting || "",
    text: args.text || "",
    selfTitle: args.selfTitle || "",
    referenceImageId: args.referenceImageId || "",
    model: args.model || "",
  });

  registerAppTool(
    server,
    "altertale_image_generate",
    {
      title: "AlterTale Image Generate",
      description: "Generate a cover or chapter illustration for the active AlterTale story using Nano Banana.",
      inputSchema: IMAGE_GENERATE_SCHEMA,
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await generateAlterTaleImage({
          store,
          ...toImageArgs(args),
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  registerAppTool(
    server,
    "altertale_image_start",
    {
      title: "AlterTale Image Start",
      description: "Start an asynchronous cover or chapter illustration job and return its jobId immediately.",
      inputSchema: IMAGE_GENERATE_SCHEMA,
      _meta: APP_ONLY,
    },
    async (args) => jsonResult(imageJobs.start(toImageArgs(args))),
  );

  registerAppTool(
    server,
    "altertale_image_poll",
    {
      title: "AlterTale Image Poll",
      description: "Poll status and result of a running AlterTale illustration job.",
      inputSchema: {
        jobId: z.string(),
        waitMs: z.number().int().min(0).max(4000).nullish(),
      },
      _meta: APP_ONLY,
    },
    async ({ jobId, waitMs }) => jsonResult(await imageJobs.poll(jobId, waitMs ?? 1500)),
  );

  registerAppTool(
    server,
    "altertale_image_get",
    {
      title: "AlterTale Image Get",
      description: "Load a persisted story cover or chapter illustration by image ID.",
      inputSchema: { id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ id }) => {
      try {
        const img = await store.getImage(id);
        if (!img) return jsonResult({ id, missing: true });
        return jsonResult({
          id: img.id,
          caption: img.caption || "",
          mimeType: img.mimeType,
          bytes: img.bytes,
          dataUrl: img.dataUrl,
        });
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  registerAppTool(
    server,
    "altertale_image_delete",
    {
      title: "AlterTale Image Delete",
      description: "Delete a persisted story cover or chapter illustration by image ID.",
      inputSchema: { id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ id }) => {
      try {
        await store.deleteImage(id);
        return jsonResult({ ok: true });
      } catch (err) {
        return errorResult(err?.message || String(err));
      }
    },
  );

  return { server, store, jobs, turnManager, shelfBackup, imageJobs };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const { server } = await createAlterTaleServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
