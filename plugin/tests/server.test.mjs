import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AgyJobManager,
  parseAgyStreamLine,
  parseModelsOutput,
  pickModelForTier,
} from "../server/agyRunner.mjs";
import { createAlterTaleServer } from "../server/index.mjs";
import { createEngineContext, ensureLifeLoaded } from "../server/engineContext.mjs";
import { buildStyledImagePrompt, computeAgingContext, generateAlterTaleImage, ImageJobManager, parseAgyImageResult, parseHistoricalYear } from "../server/imageRunner.mjs";
import { loadLifeData } from "../server/lifeDataLoader.mjs";
import { AlterTaleShelfBackup } from "../server/shelfBackup.mjs";
import { AlterTaleStore } from "../server/store.mjs";
import { AlterTaleTurnManager, isSamePlaythrough } from "../server/turnRunner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "..");

test("AlterTaleStore KV, AGY config, shelf CRUD, and exports", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-store-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  await store.setKv("altertale-jingzhou-v1", { era: "jingzhou", chapters: [{ title: "第一回" }] });
  const loaded = await store.getKv("altertale-jingzhou-v1");
  assert.equal(loaded.era, "jingzhou");

  const nextCfg = await store.setAgyConfig({ defaultModel: "gemini-4-neon-high" });
  assert.equal(nextCfg.defaultModel, "gemini-4-neon-high");
  assert.equal(store.getAgyConfigSync().defaultModel, "gemini-4-neon-high");

  const largeLogs = Array.from({ length: 10 }, (_, i) => ({
    id: `c${i}`,
    prompt: "x".repeat(40_000),
    text: "y".repeat(10_000),
  }));
  await store.setKv("altertale-call-log", largeLogs);
  const allKv = await store.getAllKv({ omitLargeCallLog: true });
  assert.ok(allKv["altertale-call-log"].length <= 4);
  assert.ok(Buffer.byteLength(JSON.stringify(allKv["altertale-call-log"]), "utf8") <= 120 * 1024);

  await store.putShelf({ id: "s1", blocks: [{ k: "ch", n: 1, title: "一", text: "正文" }] }, { title: "荆州", updatedAt: 100 });
  const list = await store.listShelf();
  assert.equal(list.length, 1);
  assert.equal(list[0].blocks, undefined);
  const full = await store.getShelf("s1");
  assert.equal(full.blocks.length, 1);
  await store.deleteShelf("s1");
  assert.equal((await store.listShelf()).length, 0);

  const exp = await store.saveExportFile("../evil/test-save.json", '{"ok":true}');
  assert.ok(exp.path.startsWith(store.exportsDir + path.sep));
  assert.equal(await fs.readFile(exp.path, "utf8"), '{"ok":true}');
});

test("lifeDataLoader loads anshi, pilot, geo safely and blocks traversal", async () => {
  const anshi = await loadLifeData(REPO_ROOT, "anshi");
  assert.equal(anshi.kind, "book");
  assert.equal(anshi.id, "anshi");
  assert.ok(Array.isArray(anshi.data.events) && anshi.data.events.length > 0);

  const pilot = await loadLifeData(REPO_ROOT, "pilot");
  assert.equal(pilot.kind, "pilot");
  assert.ok(Array.isArray(pilot.data) && pilot.data.length > 0);

  const geo = await loadLifeData(REPO_ROOT, "geo");
  assert.equal(geo.kind, "geo");
  assert.ok(Array.isArray(geo.data.arcs) && geo.data.arcs.length > 0);

  const westIdx = await loadLifeData(REPO_ROOT, "west/index");
  assert.equal(westIdx.kind, "westIndex");
  assert.ok(Array.isArray(westIdx.data) && westIdx.data.length > 0);
  assert.ok(Array.isArray(westIdx.eras) && westIdx.eras.length > 0);
  assert.ok(Array.isArray(westIdx.books) && westIdx.books.length > 0);

  const westBook = await loadLifeData(REPO_ROOT, "west/sanshi");
  assert.equal(westBook.kind, "book");
  assert.equal(westBook.id, "west/sanshi");
  assert.ok(Array.isArray(westBook.data.events) && westBook.data.events.length > 0);

  const westGeo = await loadLifeData(REPO_ROOT, "west/geo");
  assert.equal(westGeo.kind, "westGeo");
  assert.equal(westGeo.id, "west/geo");
  assert.ok(Array.isArray(westGeo.data?.arcs) && westGeo.data.arcs.length > 0);
  assert.ok(Array.isArray(westGeo.data?.rings) && westGeo.data.rings.length > 0);

  const env = createEngineContext(REPO_ROOT);
  const galileo = await ensureLifeLoaded(env, { name: "伽利略", books: ["west/sanshi"] });
  assert.equal(galileo?.name, "伽利略");
  assert.equal(galileo?.era, "近代早期");
  assert.equal(galileo?.civ, "west");
  assert.ok(env.L.book("west/sanshi"));
  assert.ok(env.L.buildCompilePrompt(env.L.material(galileo)).includes("伽利略"));

  await assert.rejects(() => loadLifeData(REPO_ROOT, "../engine"), /非法史料标识/);
  await assert.rejects(() => loadLifeData(REPO_ROOT, "../../etc/passwd"), /非法史料标识/);
});

test("agyRunner parsers, tier mapping, and AgyJobManager cancellation", async () => {
  const models = parseModelsOutput(
    "\r⠋ Fetching...\nclaude-sonnet-5-5-medium       Claude Sonnet 5.5 (Medium)\ngemini-4-hydrogen-low          Gemini 4 Hydrogen (Low)\n",
  );
  assert.deepEqual(models, [
    { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
    { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)" },
  ]);

  assert.equal(pickModelForTier({ defaultModel: "a", quickModel: "b", complexModel: "c" }, "quick"), "b");
  assert.equal(pickModelForTier({ defaultModel: "a", quickModel: "b", complexModel: "c" }, "complex"), "c");
  assert.equal(pickModelForTier({ defaultModel: "a", quickModel: "b", complexModel: "c" }, "default", "override"), "override");

  const initEv = parseAgyStreamLine('{"event":"init","conversation_id":"cid-1","init":{"model":"m1"}}');
  assert.deepEqual(initEv, { kind: "init", conversationId: "cid-1", model: "m1" });

  const deltaEv = parseAgyStreamLine(
    '{"event":"step_update","step_update":{"conversation_id":"cid-1","step_type":"agent_response","state":"ACTIVE","text_delta":"你好"}}',
  );
  assert.equal(deltaEv.kind, "delta");
  assert.equal(deltaEv.delta, "你好");

  const resEv = parseAgyStreamLine(
    '{"event":"result","result":{"conversation_id":"cid-1","status":"SUCCESS","response":"你好世界","usage":{"input_tokens":10,"output_tokens":2}}}',
  );
  assert.equal(resEv.kind, "result");
  assert.equal(resEv.response, "你好世界");

  const mgr = new AgyJobManager();
  assert.deepEqual(mgr.cancelJob("nonexistent"), { ok: false, status: "missing" });
  const missingPoll = await mgr.pollJob("nonexistent", 0, 10);
  assert.equal(missingPoll.status, "missing");
  assert.equal(missingPoll.done, true);
});

test("MCP server exposes ui:// resource, entrypoints, bootstrap, and life loader", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-mcp-"));
  const { server } = await createAlterTaleServer({
    dataDir: tmp,
    repoRoot: REPO_ROOT,
    htmlPath: path.join(PLUGIN_ROOT, "dist", "app.html"),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const resources = await client.listResources();
  const uiRes = resources.resources.find((r) => r.uri === "ui://altertale/app.html");
  assert.ok(uiRes);

  const readRes = await client.readResource({ uri: "ui://altertale/app.html" });
  assert.equal(readRes.contents[0].mimeType, "text/html;profile=mcp-app");
  assert.ok(readRes.contents[0].text.includes("window.AT_HOST"));
  assert.ok(readRes.contents[0].text.length < 10 * 1024 * 1024);

  const tools = await client.listTools();
  const openTool = tools.tools.find((t) => t.name === "altertale_open");
  assert.ok(openTool);
  assert.equal(openTool._meta?.ui?.resourceUri, "ui://altertale/app.html");
  const entrypoints = openTool._meta?.["com.google.antigravity/ui"]?.entrypoints || [];
  assert.ok(entrypoints.some((e) => e.type === "aux_pane"));
  assert.ok(entrypoints.some((e) => e.type === "global"));

  const bootTool = tools.tools.find((t) => t.name === "altertale_bootstrap");
  assert.deepEqual(bootTool._meta?.ui?.visibility, ["app"]);

  const openResult = await client.callTool({ name: "altertale_open", arguments: {} });
  assert.equal(openResult.structuredContent.hasSave, false);

  const bootResult = await client.callTool({ name: "altertale_bootstrap", arguments: {} });
  assert.ok(bootResult.structuredContent.agyConfig.defaultModel);
  assert.ok(Array.isArray(bootResult.structuredContent.models));

  const lifeResult = await client.callTool({ name: "altertale_load_life_data", arguments: { name: "pilot" } });
  assert.equal(lifeResult.structuredContent.kind, "pilot");
  assert.ok(lifeResult.structuredContent.data.length > 0);

  // Regression: Random Life ch1 choices have routes: [], so E.choiceRoutes() returns null;
  // altertale_turn_start must accept preset: null without Zod -32602 validation failure.
  const startNullPreset = await client.callTool({
    name: "altertale_turn_start",
    arguments: { kind: "decide", gameSnapshot: null, decision: "", preset: null },
  });
  assert.equal(startNullPreset.isError, true);
  assert.ok(!(startNullPreset.content?.[0]?.text || "").includes("Expected array, received null"));

  await client.close();
  await server.close();
});

test("MCP server starts normally when invoked through a symlink", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-symlink-"));
  const linkDir = path.join(tmp, "plugin-link");
  const dataDir = path.join(tmp, "data");
  await fs.symlink(PLUGIN_ROOT, linkDir);

  const serverEntry = path.join(linkDir, "server", "index.mjs");
  const out = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverEntry, `--data-dir=${dataDir}`], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timeout: stdout=${stdout} stderr=${stderr}`));
    }, 5000);
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) reject(new Error(`exit ${code}: ${stderr}`));
      else resolve(stdout);
    });
    child.stdin.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      }) + "\n",
    );
  });

  const msg = JSON.parse(out.trim().split("\n")[0]);
  assert.equal(msg.result?.serverInfo?.name, "altertale");
});

test("AlterTaleTurnManager executes full decide -> save -> narrate -> save -> shelf cycle in background", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-turn-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  let callIdx = 0;
  const simJson = JSON.stringify({
    date: "建安二十四年八月",
    chronicle: "关羽进逼襄樊，曹仁退保樊城",
    assessment: "襄樊战局初开，东吴尚无异动。",
    events: [
      { date: "八月上旬", who: "关羽", where: "樊城", what: "进军樊城外围", why: "乘胜北伐", result: "曹仁闭城固守", known: true },
    ],
    intel: ["曹仁固守樊城待援"],
    hidden: ["吕蒙暗调水军"],
    foreshadow: [],
    plans: [{ side: "魏", goal: "守樊城", plan: "急调于禁来援", status: "在途", knows: "关羽兵盛" }],
    canon: {},
    places: { "江陵": "刘", "襄阳": "曹", "樊城": "曹" },
    gauges: { "士气": 75, "荆州防务": 68, "北伐声势": 72, "孙刘盟谊": 52, "粮草": 70, "天年": 68 },
    figures: [{ name: "关羽", where: "樊城", note: "围城" }],
    forces: [],
    orders: [],
    delivered: [],
    autonomous: [],
    counsel: [{ who: "诸葛亮", how: "飞书", says: "荆州防务不可空虚。", choice: 1 }],
    choices: [
      { label: "传令关羽稳扎稳打", plan: "令关羽分兵留守江陵", detail: "兼顾根本", by: "诸葛亮" },
      { label: "增兵助关羽", plan: "自成都遣偏师东下", detail: "增强北伐兵力", by: "法正" },
      { label: "静观其变", plan: "暂不调兵", detail: "留待下回再议", by: "" },
    ],
  });

  const mockRunPrompt = async ({ prompt, onDelta }) => {
    callIdx += 1;
    if (prompt.includes("只输出一个 JSON") && prompt.includes("choices")) {
      return { text: simJson, model: "gemini-4-neon-medium", tier: "default", inTok: 100, outTok: 200 };
    }
    if (onDelta) {
      onDelta("第二回\n水涨襄江", "第二回\n水涨襄江");
      onDelta("第二回\n水涨襄江\n\n关羽率大军围困樊城，曹仁闭门坚守。", "\n\n关羽率大军围困樊城，曹仁闭门坚守。");
    }
    return {
      text: "TITLE: 水涨襄江云长围樊\n\n关羽率大军围困樊城，曹仁闭门坚守，连日秋雨渐急。",
      model: "gemini-4-neon-medium",
      tier: "default",
      inTok: 120,
      outTok: 80,
    };
  };

  const mgr = new AlterTaleTurnManager({ store, repoRoot: REPO_ROOT, runPromptFn: mockRunPrompt });
  const initGame = mgr.env.E.newGame("jingzhou", "canon");
  const choice = initGame.chapters[0].state.choices[0];
  const preset = mgr.env.E.choiceRoutes(initGame, choice);

  const started = await mgr.startTask({
    kind: "decide",
    gameSnapshot: initGame,
    decision: `${choice.label}：${choice.plan}`,
    preset,
  });
  assert.equal(started.alreadyRunning, false);
  assert.ok(started.taskId);

  // Even without a browser client polling every delta, waiting for completion produces full persisted game
  let finalPoll = await mgr.pollTask(started.taskId, started.seq, 2000, 0);
  while (!finalPoll.done) {
    finalPoll = await mgr.pollTask(started.taskId, finalPoll.seq, 2000, finalPoll.gameVersion || 0);
  }
  assert.equal(finalPoll.status, "done");
  assert.equal(finalPoll.game.chapters.length, 2);
  assert.ok(finalPoll.game.chapters[1].text.includes("关羽率大军围困樊城"));

  // Verify persisted directly to disk without client save()
  const persisted = await store.getKv("altertale-jingzhou-v1");
  assert.equal(persisted.chapters.length, 2);
  assert.equal(persisted.chapters[1].state.chronicle, "关羽进逼襄樊，曹仁退保樊城");
  assert.ok(persisted.chapters[1].text.includes("关羽率大军围困樊城"));
});

test("AlterTaleTurnManager cancels cleanly and rolls back pending decision", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-cancel-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const slowRunPrompt = ({ signal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ text: "{}", model: "m" }), 5000);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(Object.assign(new Error("已取消"), { code: "cancelled" }));
      });
    });

  const mgr = new AlterTaleTurnManager({ store, repoRoot: REPO_ROOT, runPromptFn: slowRunPrompt });
  const initGame = mgr.env.E.newGame("jingzhou", "canon");
  const started = await mgr.startTask({
    kind: "decide",
    gameSnapshot: initGame,
    decision: "暂不发令",
    preset: [],
  });
  assert.ok(mgr.getActiveTaskSummary());
  await mgr.cancelTask(started.taskId);

  let poll = await mgr.pollTask(started.taskId, 0, 2000, 0);
  while (!poll.done) poll = await mgr.pollTask(started.taskId, poll.seq, 2000, 0);
  assert.equal(poll.status, "cancelled");
  assert.equal(mgr.getActiveTaskSummary(), null);

  const persisted = await store.getKv("altertale-jingzhou-v1");
  assert.equal(persisted.chapters.length, 1);
  assert.equal(persisted.pending, undefined);
});

test("AlterTaleTurnManager prevents stale client snapshot from overwriting already-narrated chapter", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-stale-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  let modelCalls = 0;
  const mgr = new AlterTaleTurnManager({
    store,
    repoRoot: REPO_ROOT,
    runPromptFn: async () => {
      modelCalls += 1;
      return { text: "should not run", model: "m" };
    },
  });

  const diskGame = mgr.env.E.newGame("jingzhou", "canon");
  diskGame.chapters.push({ title: "第二回", text: "已有后台写好的正文", state: diskGame.chapters[0].state });
  await store.setKv("altertale-jingzhou-v1", diskGame);

  const staleSnapshot = JSON.parse(JSON.stringify(diskGame));
  staleSnapshot.chapters[1].text = "";

  const res = await mgr.startTask({ kind: "narrate", gameSnapshot: staleSnapshot, chapterIndex: 1 });
  assert.equal(res.alreadyCompleted, true);
  assert.equal(res.game.chapters[1].text, "已有后台写好的正文");
  assert.equal(modelCalls, 0);
});

test("AlterTaleShelfBackup syncs Gemini neon books without clobbering claude-sync books", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-backup-"));
  const bareRepo = path.join(tmp, "remote.git");
  const seedRepo = path.join(tmp, "seed");
  const dataDir = path.join(tmp, "data");

  execFileSync("git", ["init", "--bare", "-b", "main", bareRepo]);
  execFileSync("git", ["clone", bareRepo, seedRepo]);
  execFileSync("git", ["config", "user.name", "Seed"], { cwd: seedRepo });
  execFileSync("git", ["config", "user.email", "seed@example.com"], { cwd: seedRepo });

  await fs.mkdir(path.join(seedRepo, "书"), { recursive: true });
  await fs.writeFile(
    path.join(seedRepo, "书", "刘禹锡-诗豪终老洛阳.md"),
    "<!-- altertale-shelf: claude-sync id=c1 -->\n# 刘禹锡-诗豪终老洛阳\n\n作者：Claude（Anthropic）　在 AlterTale 中推演执笔\n\n> 刘禹锡的一生 · 起于「东宫之变」 · 七回 · 7308 字 · 2026-12-08\n\n正文。\n",
  );
  await fs.writeFile(
    path.join(seedRepo, "README.md"),
    "# AlterTale 书架\n\n共 1 本。\n\n| 书名 | 作者 | 简介 |\n|---|---|---|\n| [刘禹锡-诗豪终老洛阳](书/%E5%88%98%E7%A6%B9%E9%94%A1-%E8%AF%97%E8%B1%AA%E7%BB%88%E8%80%81%E6%B4%9B%E9%98%B3.md) | Claude（Anthropic） | 刘禹锡的一生 · 7 回 · 7308 字 |\n",
  );
  execFileSync("git", ["add", "-A"], { cwd: seedRepo });
  execFileSync("git", ["commit", "-m", "init"], { cwd: seedRepo });
  execFileSync("git", ["push", "origin", "main"], { cwd: seedRepo });

  const backup = new AlterTaleShelfBackup({ dataDir, repoUrl: bareRepo, enabled: true });
  const article = {
    id: "g1-abc123",
    title: "刘禹锡-诗豪终老洛阳",
    sub: "刘禹锡的一生 · 起于「东宫之变」 · 一回",
    eras: ["刘禹锡的一生"],
    chapters: 1,
    chars: 500,
    blocks: [
      { k: "vol", name: "刘禹锡的一生", note: "起于「东宫之变」" },
      { k: "ch", n: 1, title: "东宫风云", text: "测试正文内容。" },
      { k: "end", title: "诗豪终老洛阳", type: "成局", summary: "诗豪终老洛阳。" },
    ],
  };
  const meta = { title: article.title, eras: article.eras, chapters: 1, chars: 500, updatedAt: Date.now() };
  const putRes = await backup.syncBook(article, meta);
  assert.equal(putRes.changed, true);

  // Verify both books exist in remote repo
  const verifyDir = path.join(tmp, "verify");
  execFileSync("git", ["clone", bareRepo, verifyDir]);
  const files = await fs.readdir(path.join(verifyDir, "书"));
  assert.ok(files.includes("刘禹锡-诗豪终老洛阳.md"));
  assert.ok(files.includes("刘禹锡-诗豪终老洛阳-gemini-neon.md"));
  const geminiMd = await fs.readFile(path.join(verifyDir, "书", "刘禹锡-诗豪终老洛阳-gemini-neon.md"), "utf8");
  assert.ok(geminiMd.includes("作者：Gemini neon"));
  const readme = await fs.readFile(path.join(verifyDir, "README.md"), "utf8");
  assert.ok(readme.includes("共 2 本"));
  assert.ok(readme.includes("Claude（Anthropic）"));
  assert.ok(readme.includes("Gemini neon"));

  // Delete removes only Gemini neon's book, preserving Claude's
  const delRes = await backup.deleteBook("g1-abc123");
  assert.equal(delRes.changed, true);
  execFileSync("git", ["pull", "origin", "main"], { cwd: verifyDir });
  const afterDel = await fs.readdir(path.join(verifyDir, "书"));
  assert.deepEqual(afterDel, ["刘禹锡-诗豪终老洛阳.md"]);
});

test("AlterTaleStore saves, retrieves, lists, deletes images and blocks invalid IDs", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-imgstore-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const sampleBytes = Buffer.from("RIFFxxxxWEBP");
  const saved = await store.saveImage({
    id: "img-test-1",
    buffer: sampleBytes,
    mimeType: "image/webp",
    meta: { caption: "朱雀桥边夕阳", kind: "chapter", model: "gemini-nano-banana-2.1" },
  });
  assert.equal(saved.id, "img-test-1");
  assert.ok(saved.dataUrl.startsWith("data:image/webp;base64,"));

  const got = await store.getImage("img-test-1");
  assert.equal(got.caption, "朱雀桥边夕阳");
  assert.deepEqual(got.buffer, sampleBytes);

  const list = await store.listImages();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "img-test-1");

  await assert.rejects(() => store.getImage("../evil"), /非法图片标识/);
  await assert.rejects(() => store.deleteImage("a/b"), /非法图片标识/);

  await store.deleteImage("img-test-1");
  assert.equal(await store.getImage("img-test-1"), null);
  assert.equal((await store.listImages()).length, 0);

  await fs.rm(tmp, { recursive: true, force: true });
});

test("imageRunner enforces style by civ, passes cover reference, and exposes MCP image tools", async () => {
  const cnPrompt = buildStyledImagePrompt({ scene: "Tang poet by the river.", civ: "", kind: "cover", player: "刘禹锡", hasReference: false });
  assert.ok(cnPrompt.includes("Xuan paper"));
  assert.ok(cnPrompt.includes("ZERO red seals"));

  const westPrompt = buildStyledImagePrompt({ scene: "Joan of Arc before Reims.", civ: "west", kind: "chapter", player: "贞德", hasReference: true });
  assert.ok(westPrompt.includes("European historical oil painting"));
  assert.ok(westPrompt.includes("IDENTITY & STYLE LOCK"));
  assert.ok(!westPrompt.includes("age cues"));
  assert.ok(westPrompt.includes("ZERO text"));

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-imgrun-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=";
  const requests = [];
  const mockFetch = async (_url, opts) => {
    requests.push(JSON.parse(opts.body));
    return {
      ok: true,
      async json() {
        return {
          outputs: [{ type: "image", mime_type: "image/png", data: tinyPngB64 }],
        };
      },
    };
  };

  const cover = await generateAlterTaleImage({
    store,
    kind: "cover",
    eraName: "贞德的一生",
    player: "贞德",
    civ: "west",
    date: "1429年",
    text: "少女披甲赴希农。",
    apiKey: "test-key",
    fetchFn: mockFetch,
    runPromptFn: async () => ({ text: '{"caption":"希农城堡初见","scene":"Young peasant woman in armor in stone hall."}' }),
    compressFn: async (buf, mime) => ({ buffer: buf, mimeType: mime }),
  });
  assert.equal(cover.caption, "希农城堡初见");
  assert.equal(requests[0].input.length, 1);
  assert.equal(requests[0].response_format.aspect_ratio, "16:9");

  const ch1 = await generateAlterTaleImage({
    store,
    kind: "chapter",
    eraName: "贞德的一生",
    player: "贞德",
    civ: "west",
    date: "1429年7月",
    title: "第五章　兰斯的圣油",
    text: "查理七世在兰斯大教堂受膏加冕。",
    referenceImageId: cover.id,
    apiKey: "test-key",
    fetchFn: mockFetch,
    runPromptFn: async () => { throw new Error("simulate quick model fallback"); },
    compressFn: async (buf, mime) => ({ buffer: buf, mimeType: mime }),
  });
  assert.equal(ch1.caption, "兰斯的圣油");
  assert.equal(requests[1].input.length, 2);
  assert.equal(requests[1].input[1].type, "image");

  // Also test AlterTaleShelfBackup syncing images into 书/img/ and markdown links
  const bareRepo = path.join(tmp, "remote.git");
  const seedRepo = path.join(tmp, "seed");
  execFileSync("git", ["init", "--bare", "-b", "main", bareRepo]);
  execFileSync("git", ["clone", bareRepo, seedRepo]);
  execFileSync("git", ["config", "user.name", "Seed"], { cwd: seedRepo });
  execFileSync("git", ["config", "user.email", "seed@example.com"], { cwd: seedRepo });
  await fs.writeFile(path.join(seedRepo, "README.md"), "# init\n");
  execFileSync("git", ["add", "-A"], { cwd: seedRepo });
  execFileSync("git", ["commit", "-m", "init"], { cwd: seedRepo });
  execFileSync("git", ["push", "origin", "main"], { cwd: seedRepo });

  const backup = new AlterTaleShelfBackup({ dataDir: tmp, store, repoUrl: bareRepo, enabled: true });
  await backup.syncBook(
    {
      id: "joan-1",
      title: "贞德-圣女殉道",
      sub: "贞德的一生 · 一回",
      eras: ["贞德的一生"],
      chapters: 1,
      chars: 200,
      coverImageId: cover.id,
      coverCaption: cover.caption,
      blocks: [
        { k: "ch", n: 1, title: "兰斯的圣油", text: "正文内容。", imageId: ch1.id, imageCaption: ch1.caption },
      ],
    },
    { title: "贞德-圣女殉道", eras: ["贞德的一生"], chapters: 1, chars: 200, updatedAt: Date.now() },
  );

  const verifyDir = path.join(tmp, "verify");
  execFileSync("git", ["clone", bareRepo, verifyDir]);
  const imgFiles = await fs.readdir(path.join(verifyDir, "书", "img"));
  assert.ok(imgFiles.some((f) => f.includes("-cover.")));
  assert.ok(imgFiles.some((f) => f.includes("-ch1.")));
  const md = await fs.readFile(path.join(verifyDir, "书", "贞德-圣女殉道.md"), "utf8");
  assert.ok(md.includes("![希农城堡初见](img/"));
  assert.ok(md.includes("![兰斯的圣油](img/"));

  // MCP tool get/delete roundtrip
  const { server } = await createAlterTaleServer({ dataDir: tmp, repoRoot: REPO_ROOT, enableShelfBackup: false });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "img-test", version: "0.1" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const gotTool = await client.callTool({ name: "altertale_image_get", arguments: { id: ch1.id } });
  assert.equal(gotTool.structuredContent.id, ch1.id);
  assert.ok(gotTool.structuredContent.dataUrl.startsWith("data:image/"));
  const delTool = await client.callTool({ name: "altertale_image_delete", arguments: { id: ch1.id } });
  assert.equal(delTool.structuredContent.ok, true);
  const missingTool = await client.callTool({ name: "altertale_image_get", arguments: { id: ch1.id } });
  assert.equal(missingTool.structuredContent.missing, true);
  await Promise.all([client.close(), server.close()]);

  await fs.rm(tmp, { recursive: true, force: true });
});

test("imageRunner parses agy results, prioritizes agy channel with reference cleanup, and falls back to REST with 402 hint", async () => {
  assert.deepEqual(
    parseAgyImageResult('Invoked subagent.\n{"path":"/Users/a/brain/1/out.jpg"}'),
    { path: "/Users/a/brain/1/out.jpg", error: "" },
  );
  assert.deepEqual(
    parseAgyImageResult('{"error":"HTTP 503 UNAVAILABLE"}'),
    { path: "", error: "HTTP 503 UNAVAILABLE" },
  );
  assert.deepEqual(
    parseAgyImageResult("Image written to /tmp/test_scene_01.webp cleanly."),
    { path: "/tmp/test_scene_01.webp", error: "" },
  );

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-agyimg-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=";
  const tinyBuf = Buffer.from(tinyPngB64, "base64");

  const refSaved = await store.saveImage({
    id: "img-ref-cover",
    buffer: tinyBuf,
    mimeType: "image/png",
    meta: { caption: "封面定妆", kind: "cover", model: "agy:nano-banana" },
  });

  // 1) auto 通道优先调用 agyImageFn，并传入真实临时参考图且结束后自动清理
  let observedRefPath = "";
  let restCalled = 0;
  const agyRes = await generateAlterTaleImage({
    store,
    kind: "chapter",
    eraName: "唐代·永贞革新",
    player: "刘禹锡",
    civ: "cn",
    date: "永贞元年",
    title: "第一回　巴山楚水",
    text: "刘禹锡江畔远眺。",
    referenceImageId: refSaved.id,
    runPromptFn: async () => ({ text: '{"caption":"巴山远眺","scene":"Tang poet looking over river."}' }),
    agyImageFn: async ({ referenceImagePath }) => {
      observedRefPath = referenceImagePath;
      const st = await fs.stat(referenceImagePath);
      assert.ok(st.isFile() && st.size > 0);
      return { buffer: tinyBuf, mimeType: "image/png", model: "agy:nano-banana" };
    },
    fetchFn: async () => {
      restCalled += 1;
      throw new Error("should not call REST when agy succeeds");
    },
    compressFn: async (buf, mime) => ({ buffer: buf, mimeType: mime }),
  });

  assert.equal(restCalled, 0);
  assert.equal(agyRes.model, "agy:nano-banana");
  assert.ok(observedRefPath.length > 0);
  await assert.rejects(() => fs.stat(observedRefPath), { code: "ENOENT" });

  // 2) auto 通道在 agy 失败且提供 apiKey 时回退 Gemini REST，且 402 返回清晰中文提示
  let fallbackFetchCalls = 0;
  const fallbackOk = await generateAlterTaleImage({
    store,
    kind: "cover",
    eraName: "唐代·永贞革新",
    player: "刘禹锡",
    civ: "cn",
    provider: "auto",
    apiKey: "fallback-key",
    runPromptFn: async () => ({ text: '{"caption":"长安夜雪","scene":"Tang poet in snow."}' }),
    agyImageFn: async () => {
      throw new Error("agy unavailable");
    },
    fetchFn: async () => {
      fallbackFetchCalls += 1;
      return {
        ok: true,
        async json() {
          return { outputs: [{ type: "image", mime_type: "image/png", data: tinyPngB64 }] };
        },
      };
    },
    compressFn: async (buf, mime) => ({ buffer: buf, mimeType: mime }),
  });
  assert.equal(fallbackFetchCalls, 1);
  assert.equal(fallbackOk.model, "gemini-nano-banana-2.1");

  await assert.rejects(
    () =>
      generateAlterTaleImage({
        store,
        kind: "cover",
        eraName: "唐代·永贞革新",
        player: "刘禹锡",
        civ: "cn",
        provider: "auto",
        apiKey: "depleted-key",
        runPromptFn: async () => ({ text: '{"caption":"长安夜雪","scene":"Tang poet in snow."}' }),
        agyImageFn: async () => {
          throw new Error("agy failed");
        },
        fetchFn: async () => ({
          ok: false,
          status: 402,
          statusText: "Payment Required",
          async text() {
            return "Your prepayment credits are depleted";
          },
        }),
        compressFn: async (buf, mime) => ({ buffer: buf, mimeType: mime }),
      }),
    /预付额度不足（HTTP 402）/,
  );

  await fs.rm(tmp, { recursive: true, force: true });
});

test("ImageJobManager & MCP altertale_image_start/poll run async without blocking", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-imgjob-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const stages = [];
  const fakeMgr = new ImageJobManager({
    store,
    generateFn: async ({ onStage }) => {
      onStage("正在提炼画面");
      await new Promise((r) => setTimeout(r, 20));
      onStage("正在绘制插画");
      await new Promise((r) => setTimeout(r, 20));
      return { id: "img-async-1", caption: "async caption", mimeType: "image/webp", bytes: 42, dataUrl: "data:image/webp;base64,QQ==", model: "agy:nano-banana", ms: 40 };
    },
  });

  const started = fakeMgr.start({ kind: "cover", player: "刘禹锡" });
  assert.ok(started.jobId.startsWith("imgjob-"));
  assert.equal(started.status, "running");

  let finalPoll = null;
  for (let i = 0; i < 10; i += 1) {
    const p = await fakeMgr.poll(started.jobId, 20);
    if (p.stage) stages.push(p.stage);
    if (p.done) {
      finalPoll = p;
      break;
    }
  }
  assert.ok(finalPoll && finalPoll.done);
  assert.equal(finalPoll.status, "done");
  assert.equal(finalPoll.result.dataUrl, "data:image/webp;base64,QQ==");
  assert.ok(stages.includes("正在绘制插画") || stages.includes("绘墨完成"));

  const missing = await fakeMgr.poll("imgjob-missing", 0);
  assert.equal(missing.done, true);
  assert.equal(missing.status, "missing");

  const errMgr = new ImageJobManager({
    store,
    generateFn: async () => {
      throw new Error("模拟生图失败");
    },
  });
  const errJob = errMgr.start({});
  const errPoll = await errMgr.poll(errJob.jobId, 200);
  assert.equal(errPoll.done, true);
  assert.equal(errPoll.status, "error");
  assert.equal(errPoll.error, "模拟生图失败");

  // Also verify MCP altertale_image_start / altertale_image_poll endpoints exist and respond immediately
  const { server } = await createAlterTaleServer({ dataDir: tmp, repoRoot: REPO_ROOT, enableShelfBackup: false });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "imgjob-mcp", version: "0.1" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const pollMissing = await client.callTool({ name: "altertale_image_poll", arguments: { jobId: "nonexistent", waitMs: 0 } });
  assert.equal(pollMissing.structuredContent.done, true);
  assert.equal(pollMissing.structuredContent.status, "missing");
  await Promise.all([client.close(), server.close()]);

  await fs.rm(tmp, { recursive: true, force: true });
});

test("parseHistoricalYear & computeAgingContext prevent age regression and over-aging across long campaigns", () => {
  assert.equal(parseHistoricalYear("前139年六月下旬"), -139);
  assert.equal(parseHistoricalYear("建安二十四年（219年）"), 219);
  assert.equal(parseHistoricalYear("1429年7月"), 1429);

  // 张骞：?–前114，从前139出发到前126/123/121/114
  const ch3 = computeAgingContext({
    kind: "chapter",
    date: "前126年六月下旬",
    coverDate: "前139年六月下旬",
    lifeSpan: "?–前114",
    player: "张骞",
  });
  assert.equal(ch3.yearsElapsed, 13);
  assert.equal(ch3.age, null);
  assert.ok(ch3.zhSummary.includes("严禁逆生长回封面无须青年貌"));
  assert.ok(ch3.enDirective.includes("STRICTLY FORBIDDEN to regress"));
  assert.ok(ch3.enDirective.includes("DO NOT over-age into a white-haired 65+ elder"));

  const ch4 = computeAgingContext({
    kind: "chapter",
    date: "前123年五月下旬",
    coverDate: "前139年六月下旬",
    lifeSpan: "?–前114",
    player: "张骞",
  });
  assert.equal(ch4.yearsElapsed, 16);
  assert.ok(ch4.enDirective.includes("aged +16 years"));

  const ch5 = computeAgingContext({
    kind: "chapter",
    date: "前121年七月下旬",
    coverDate: "前139年六月下旬",
    lifeSpan: "?–前114",
    player: "张骞",
  });
  assert.equal(ch5.yearsElapsed, 18);
  assert.ok(ch5.enDirective.includes("aged +18 years"));

  const ch6 = computeAgingContext({
    kind: "chapter",
    date: "前114年八月下旬",
    coverDate: "前139年六月下旬",
    lifeSpan: "?–前114",
    player: "张骞",
    wounds: "积劳病逝",
    isEnding: true,
  });
  assert.equal(ch6.yearsElapsed, 25);
  assert.ok(ch6.enDirective.includes("salt-and-pepper"));
  assert.ok(ch6.enDirective.includes("DO NOT over-age into an 80-year-old"));

  // 刘禹锡：772–842
  const liu = computeAgingContext({
    kind: "chapter",
    date: "开成二年（837年）",
    coverDate: "永贞元年（805年）",
    lifeSpan: "772–842",
    player: "刘禹锡",
  });
  assert.equal(liu.coverAge, 33);
  assert.equal(liu.age, 65);
  assert.equal(liu.yearsElapsed, 32);
  assert.ok(liu.enDirective.includes("at age 65"));

  const styled = buildStyledImagePrompt({
    scene: "Zhang Qian kneeling before Emperor Wu.",
    civ: "cn",
    kind: "chapter",
    player: "张骞",
    hasReference: true,
    agingDirective: ch4.enDirective,
  });
  assert.ok(styled.includes("IDENTITY & STYLE LOCK"));
  assert.ok(styled.includes("AGE & APPEARANCE CONTINUITY"));
  assert.ok(!styled.includes("age cues"));
});

test("AlterTaleTurnManager preserves concurrent cover and chapter illustrations across background decide+narrate", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "altertale-turn-img-"));
  const store = new AlterTaleStore(tmp);
  await store.ensureInitialized();

  const simJson = JSON.stringify({
    date: "建安二十四年八月",
    chronicle: "关羽进逼襄樊，曹仁退保樊城",
    assessment: "襄樊战局初开，东吴尚无异动。",
    events: [{ date: "八月上旬", who: "关羽", where: "樊城", what: "进军樊城外围", why: "乘胜北伐", result: "曹仁闭城固守", known: true }],
    intel: [],
    hidden: [],
    foreshadow: [],
    plans: [],
    canon: {},
    places: { 江陵: "刘", 襄阳: "曹", 樊城: "曹" },
    gauges: { 士气: 75, 荆州防务: 68, 北伐声势: 72, 孙刘盟谊: 52, 粮草: 70, 天年: 68 },
    figures: [{ name: "关羽", where: "樊城", note: "围城" }],
    forces: [],
    orders: [],
    delivered: [],
    autonomous: [],
    counsel: [],
    choices: [
      { label: "传令关羽稳扎稳打", plan: "稳守兼顾", detail: "兼顾根本", by: "诸葛亮" },
      { label: "静观其变", plan: "暂不调兵", detail: "留待下回", by: "" },
    ],
  });

  let releaseSim;
  const simStarted = new Promise((res) => {
    const origResolve = res;
    releaseSim = origResolve;
  });
  let markSimEntered;
  const enteredSim = new Promise((res) => {
    markSimEntered = res;
  });

  const mgr = new AlterTaleTurnManager({
    store,
    repoRoot: REPO_ROOT,
    runPromptFn: async ({ prompt }) => {
      if (prompt.includes("只输出一个 JSON") && prompt.includes("choices")) {
        markSimEntered();
        await simStarted;
        return { text: simJson, model: "gemini-4-neon-medium", tier: "default", inTok: 50, outTok: 100 };
      }
      return {
        text: "TITLE: 水涨襄江云长围樊\n\n关羽率大军围困樊城，曹仁闭门坚守，连日秋雨渐急。",
        model: "gemini-4-neon-medium",
        tier: "default",
        inTok: 60,
        outTok: 50,
      };
    },
  });

  const initGame = mgr.env.E.newGame("jingzhou", "canon");
  const choice = initGame.chapters[0].state.choices[0];
  const preset = mgr.env.E.choiceRoutes(initGame, choice);

  const started = await mgr.startTask({
    kind: "decide",
    gameSnapshot: initGame,
    decision: `${choice.label}：${choice.plan}`,
    preset,
  });
  await enteredSim;

  // 回合推演期间，前端在旧 1 回快照上异步生成了封面与第 1 回插图并保存
  const clientSnap = JSON.parse(JSON.stringify(initGame));
  clientSnap.coverImageId = "img-concurrent-cover";
  clientSnap.coverCaption = "襄阳城下备战";
  clientSnap.chapters[0].imageId = "img-concurrent-ch1";
  clientSnap.chapters[0].imageCaption = "江陵点兵出师";
  const merged = await mgr.syncActiveIllustrations(clientSnap);
  assert.equal(merged, true);

  // 不同时代/新开局不会错合并到当前任务
  const otherGame = mgr.env.E.newGame("hanzhong", "canon");
  otherGame.coverImageId = "img-other-era";
  assert.equal(isSamePlaythrough(initGame, otherGame), false);
  assert.equal(await mgr.syncActiveIllustrations(otherGame), false);

  releaseSim();
  let finalPoll = await mgr.pollTask(started.taskId, started.seq, 2000, 0);
  while (!finalPoll.done) {
    finalPoll = await mgr.pollTask(started.taskId, finalPoll.seq, 2000, finalPoll.gameVersion || 0);
  }
  assert.equal(finalPoll.status, "done");
  assert.equal(finalPoll.game.chapters.length, 2);
  assert.ok(finalPoll.game.chapters[1].text.includes("关羽率大军围困樊城"));
  assert.equal(finalPoll.game.coverImageId, "img-concurrent-cover");
  assert.equal(finalPoll.game.coverCaption, "襄阳城下备战");
  assert.equal(finalPoll.game.chapters[0].imageId, "img-concurrent-ch1");

  const persisted = await store.getKv("altertale-jingzhou-v1");
  assert.equal(persisted.chapters.length, 2);
  assert.equal(persisted.coverImageId, "img-concurrent-cover");
  assert.equal(persisted.chapters[0].imageId, "img-concurrent-ch1");

  await fs.rm(tmp, { recursive: true, force: true });
});
