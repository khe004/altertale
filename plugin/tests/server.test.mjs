import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
import { loadLifeData } from "../server/lifeDataLoader.mjs";
import { AlterTaleStore } from "../server/store.mjs";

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
