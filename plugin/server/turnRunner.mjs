import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { pickModelForTier, runAgyPrompt } from "./agyRunner.mjs";
import { createEngineContext, ensureLifeLoaded, syncShelfOnServer } from "./engineContext.mjs";

const LOG_STORE = "altertale-call-log";
const GAME_STORE = "altertale-jingzhou-v1";
const LIFE_PENDING = "altertale-life-pending";
const LOG_MAX = 40;
const LOG_CHARS = 1_500_000;

function cloneGame(g) {
  return g ? JSON.parse(JSON.stringify(g)) : null;
}

export function isSamePlaythrough(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (!a.era || a.era !== b.era) return false;
  if ((a.start || "") !== (b.start || "")) return false;
  if (a.storyId && b.storyId && a.storyId !== b.storyId) return false;
  const t0a = a.chapters?.[0]?.title;
  const t0b = b.chapters?.[0]?.title;
  if (t0a && t0b && t0a !== t0b) return false;
  return true;
}

export function syncIllustrationFields(targetGame, sourceGame, { authoritative = false } = {}) {
  if (!isSamePlaythrough(targetGame, sourceGame)) return false;
  let changed = false;

  if (sourceGame.coverImageId) {
    if (
      targetGame.coverImageId !== sourceGame.coverImageId ||
      (targetGame.coverCaption || "") !== (sourceGame.coverCaption || "")
    ) {
      targetGame.coverImageId = sourceGame.coverImageId;
      targetGame.coverCaption = sourceGame.coverCaption || "";
      changed = true;
    }
  } else if (authoritative && (targetGame.coverImageId || targetGame.coverCaption)) {
    delete targetGame.coverImageId;
    delete targetGame.coverCaption;
    changed = true;
  }

  const tgtChs = Array.isArray(targetGame.chapters) ? targetGame.chapters : [];
  const srcChs = Array.isArray(sourceGame.chapters) ? sourceGame.chapters : [];
  const count = Math.min(tgtChs.length, srcChs.length);
  for (let i = 0; i < count; i += 1) {
    const tc = tgtChs[i];
    const sc = srcChs[i];
    if (!tc || !sc) continue;
    if (sc.imageId) {
      if (tc.imageId !== sc.imageId || (tc.imageCaption || "") !== (sc.imageCaption || "")) {
        tc.imageId = sc.imageId;
        tc.imageCaption = sc.imageCaption || "";
        changed = true;
      }
    } else if (authoritative && (tc.imageId || tc.imageCaption)) {
      delete tc.imageId;
      delete tc.imageCaption;
      changed = true;
    }
  }

  return changed;
}

export class AlterTaleTurnManager {
  constructor({ store, repoRoot, runPromptFn = runAgyPrompt, shelfBackup = null } = {}) {
    this.store = store;
    this.repoRoot = repoRoot;
    this.runPromptFn = runPromptFn;
    this.shelfBackup = shelfBackup;
    this.env = createEngineContext(repoRoot);
    this.activeTask = null;
    this.recentTasks = new Map();
    this.caffeinateProc = null;
  }

  syncMacAwake(active) {
    if (process.platform !== "darwin") return;
    if (active && !this.caffeinateProc) {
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
    } else if (!active && this.caffeinateProc) {
      try { this.caffeinateProc.kill("SIGTERM"); } catch {}
      this.caffeinateProc = null;
    }
  }

  getActiveTaskSummary() {
    const t = this.activeTask;
    if (!t || t.done) return null;
    return {
      taskId: t.taskId,
      kind: t.kind,
      phase: t.phase,
      narrating: t.narrating,
      streamText: t.streamText,
      seq: t.seq,
      startedAt: t.startedAt,
      era: t.game?.era || null,
      pending: t.game?.pending || null,
      compileName: t.compileName || null,
      game: t.game,
    };
  }

  notify(task) {
    task.seq += 1;
    for (const wake of task.waiters) wake();
    task.waiters.clear();
  }

  pruneRecent() {
    const now = Date.now();
    for (const [id, task] of this.recentTasks.entries()) {
      if (task.done && now - task.finishedAt > 10 * 60_000) {
        this.recentTasks.delete(id);
      }
    }
  }

  async persistGame(game) {
    if (!game) return;
    const disk = await this.store.getKv(GAME_STORE).catch(() => null);
    if (isSamePlaythrough(game, disk)) {
      syncIllustrationFields(game, disk, { authoritative: false });
    }
    await this.store.setKv(GAME_STORE, cloneGame(game));
  }

  async syncActiveIllustrations(clientGame) {
    const task = this.activeTask;
    if (!task || task.done || !isSamePlaythrough(task.game, clientGame)) {
      return false;
    }
    const changed = syncIllustrationFields(task.game, clientGame, { authoritative: true });
    if (changed) {
      task.gameVersion += 1;
    }
    await this.store.setKv(GAME_STORE, cloneGame(task.game));
    return true;
  }

  async recordUsage(game, role, chapter, prompt, res, t0) {
    const ms = Date.now() - t0;
    if (game) {
      game.usage = game.usage || [];
      game.usage.push({
        role,
        chapter,
        model: res.model,
        tier: res.tier || "",
        inChars: prompt.length,
        outChars: (res.text || "").length,
        inTok: res.inTok || 0,
        outTok: res.outTok || 0,
        ms,
      });
    }
    const existing = await this.store.getKv(LOG_STORE);
    const logs = Array.isArray(existing) ? [...existing] : [];
    const eraObj = game ? this.env.E.era(game) : null;
    logs.push({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at: Date.now(),
      era: game ? game.era : "",
      eraName: eraObj ? eraObj.name : "",
      role,
      chapter,
      model: res.model || "",
      tier: res.tier || "",
      inTok: res.inTok || 0,
      outTok: res.outTok || 0,
      ms,
      truncated: !!res.truncated,
      prompt,
      text: res.text || "",
    });
    while (logs.length > LOG_MAX) logs.shift();
    let size = logs.reduce((n, c) => n + c.prompt.length + c.text.length, 0);
    while (logs.length > 1 && size > LOG_CHARS) {
      const dropped = logs.shift();
      size -= dropped.prompt.length + dropped.text.length;
    }
    await this.store.setKv(LOG_STORE, logs);
  }

  async callModel(task, prompt, { tier = "default", stream = false } = {}) {
    const cfg = this.store.getAgyConfigSync();
    const model = pickModelForTier(cfg, tier);
    const res = await this.runPromptFn({
      prompt,
      model,
      tier,
      cwd: this.store.agyCwd,
      signal: task.controller.signal,
      cleanConversation: cfg.cleanConversation,
      onDelta: stream
        ? (fullText) => {
            task.streamText = fullText;
            this.notify(task);
          }
        : undefined,
    });
    return {
      text: res.text || "",
      model: res.model || model,
      tier: res.tier || tier,
      inTok: res.inTok || 0,
      outTok: res.outTok || 0,
      truncated: !!res.truncated,
    };
  }

  async fixLatinOnServer(task, game, p, chapterIdx) {
    const { E } = this.env;
    if (!E.LATIN.test(p)) return p;
    for (const tier of ["quick", "default"]) {
      const fp = E.buildLatinFixPrompt([p]);
      const f0 = Date.now();
      try {
        const fr = await this.callModel(task, fp, { tier });
        await this.recordUsage(game, "fix", chapterIdx, fp, fr, f0);
        const t = fr.text.replace(/^\s*=====\s*$/gm, "").trim();
        if (t && !E.LATIN.test(t) && t.length > p.length * 0.6 && t.length < p.length * 1.4) {
          return t;
        }
      } catch (e) {
        if (e?.code === "cancelled") throw e;
      }
    }
    return p.replace(/[A-Za-z]+/g, "");
  }

  async runNarratePhase(task, game, chapterIdx) {
    const { E } = this.env;
    task.phase = "narrate";
    task.narrating = chapterIdx;
    task.streamText = "";
    this.notify(task);

    const prompt = E.buildNarratePrompt(game, chapterIdx);
    const t0 = Date.now();
    const res = await this.callModel(task, prompt, { tier: "default", stream: true });
    await this.recordUsage(game, "narrate", chapterIdx, prompt, res, t0);

    const out = E.splitStory(res.text);
    if (!out.text) throw Object.assign(new Error("说书人没写出东西"), { code: "empty_completion" });

    game.chapters[chapterIdx].title = out.title || game.chapters[chapterIdx].title;
    game.chapters[chapterIdx].text = out.text;
    task.game = game;
    task.gameVersion += 1;
    await this.persistGame(game);

    const paras = out.text.split(/\n+/).filter(Boolean);
    const fixedParas = [];
    for (const para of paras) {
      fixedParas.push(await this.fixLatinOnServer(task, game, para, chapterIdx));
    }
    const fixedText = fixedParas.join("\n\n");
    const fixedTitle = out.title ? await this.fixLatinOnServer(task, game, out.title, chapterIdx) : out.title;
    const fmt = E.storyFormatProblems(fixedTitle, fixedText);
    const finalOut = { title: fixedTitle, text: fixedText };
    if (fmt.length) {
      try {
        const fp = E.buildStoryFormatFixPrompt(fixedTitle, fixedText, fmt);
        const t1 = Date.now();
        const r2 = await this.callModel(task, fp, { tier: "quick" });
        await this.recordUsage(game, "format", chapterIdx, fp, r2, t1);
        Object.assign(finalOut, E.applyStoryFormatFix(fixedTitle, fixedText, r2.text));
      } catch (e) {
        if (e?.code === "cancelled") throw e;
      }
    }

    game.chapters[chapterIdx].title = finalOut.title || game.chapters[chapterIdx].title;
    game.chapters[chapterIdx].text = finalOut.text;
    task.streamText = "";
    task.narrating = -1;
    task.game = game;
    task.gameVersion += 1;
    await this.persistGame(game);
    const shelfChanged = await syncShelfOnServer(this.env, this.store, game, this.shelfBackup);
    if (shelfChanged) await this.persistGame(game);
  }

  async executeDecide(task, { decision, preset }) {
    const { E } = this.env;
    const game = task.game;
    const railWas = { rail: game.rail, railOff: game.railOff };
    let simSucceeded = false;

    try {
      let routes = [];
      let verdict = null;
      if (Array.isArray(preset) && preset.length) {
        routes = preset;
      } else if (decision !== E.WAIT_ORDER) {
        const rp = E.buildRoutePrompt(game, decision);
        const r0 = Date.now();
        try {
          const rr = await this.callModel(task, rp, { tier: "quick" });
          await this.recordUsage(game, "route", game.chapters.length, rp, rr, r0);
          routes = E.parseRoutes(game, rr.text);
          verdict = E.parseCanonVerdict(rr.text);
        } catch (e) {
          if (e?.code === "cancelled") throw e;
        }
      }

      E.applyRail(game, decision, verdict);
      const orders = E.scheduleOrders(game, routes);
      const prompt = E.buildSimPrompt(game, decision, orders);

      let state = null;
      for (let k = 0; k < 2 && !state; k += 1) {
        const t0 = Date.now();
        const res = await this.callModel(task, prompt, { tier: "default" });
        await this.recordUsage(game, "sim", game.chapters.length, prompt, res, t0);
        try {
          const st = E.parseSim(game, res.text, orders);
          if (res.truncated && !st.ending && st.choices.length < 3) {
            throw Object.assign(new Error("推演被截断"), { code: "truncated" });
          }
          state = st;
        } catch (e) {
          if (k === 1) throw (e && e.code ? e : Object.assign(new Error("推演结果不完整"), { code: "no_state" }));
        }
      }

      const problems = E.checkSim(game, state, decision);
      if (problems.length) {
        const fp = E.buildRepairPrompt(prompt, problems);
        const t1 = Date.now();
        try {
          const r2 = await this.callModel(task, fp, { tier: "default" });
          await this.recordUsage(game, "repair", game.chapters.length, fp, r2, t1);
          const s2 = E.parseSim(game, r2.text, orders);
          s2.repaired = problems;
          s2.unresolved = E.checkSim(game, s2, decision);
          state = s2;
        } catch (e) {
          if (e?.code === "cancelled") throw e;
          state.unresolved = problems;
        }
      }

      const cur = game.chapters[game.chapters.length - 1];
      cur.decision = decision;
      cur.policy = JSON.parse(JSON.stringify(game.policy));
      game.chapters.push({ title: `第${E.cn(game.chapters.length + 1)}回`, text: "", state });
      delete game.pending;
      simSucceeded = true;
      task.gameVersion += 1;
      await this.persistGame(game);
      this.notify(task);
    } catch (e) {
      if (!simSucceeded) {
        game.rail = railWas.rail;
        game.railOff = railWas.railOff;
        delete game.pending;
        await this.persistGame(game);
      }
      throw e;
    }

    try {
      await this.runNarratePhase(task, game, game.chapters.length - 1);
    } catch (e) {
      e.narrate = true;
      throw e;
    }
  }

  async executeNarrateOnly(task, { chapterIndex }) {
    try {
      await this.runNarratePhase(task, task.game, chapterIndex);
    } catch (e) {
      e.narrate = true;
      throw e;
    }
  }

  async executeTransition(task) {
    const { E } = this.env;
    const game = task.game;
    let result = null;
    try {
      if (E.canonTransition(game)) {
        result = E.applyCanonTransition(game);
      } else if (!game.gap && E.gapPoint(game)) {
        const prompt = E.buildGapPrompt(game);
        const t0 = Date.now();
        const res = await this.callModel(task, prompt, { tier: "default" });
        await this.recordUsage(game, "gap", game.chapters.length, prompt, res, t0);
        if (res.truncated) throw Object.assign(new Error("过渡被截断"), { code: "truncated" });
        E.applyGap(game, res.text);
      } else {
        const prompt = E.buildTransitionPrompt(game);
        const t0 = Date.now();
        const res = await this.callModel(task, prompt, { tier: "default" });
        await this.recordUsage(game, "transition", game.chapters.length, prompt, res, t0);
        if (res.truncated) throw Object.assign(new Error("过渡被截断"), { code: "truncated" });
        let text = res.text;
        const problems = E.checkTransition(game, res.text);
        if (problems.length) {
          try {
            const fp = E.buildTransitionRepairPrompt(prompt, problems);
            const t1 = Date.now();
            const r2 = await this.callModel(task, fp, { tier: "default" });
            await this.recordUsage(game, "transition", game.chapters.length, fp, r2, t1);
            if (!r2.truncated && E.parsesAsTransition(r2.text)) text = r2.text;
          } catch (e) {
            if (e?.code === "cancelled") throw e;
          }
        }
        result = E.applyTransition(game, text);
      }
      task.gameVersion += 1;
      await this.persistGame(game);
      this.notify(task);
    } catch (e) {
      e.transition = true;
      throw e;
    }

    const cur = game.chapters[game.chapters.length - 1];
    if (result && cur && !cur.text) {
      try {
        await this.runNarratePhase(task, game, game.chapters.length - 1);
      } catch (e) {
        e.narrate = true;
        throw e;
      }
    } else {
      const shelfChanged = await syncShelfOnServer(this.env, this.store, game, this.shelfBackup);
      if (shelfChanged) await this.persistGame(game);
    }
  }

  async executeCompileLife(task, { person, pull }) {
    const { E, L } = this.env;
    const books = Array.isArray(person?.books) ? person.books : [];
    const thin = Boolean(person?.thin);
    await ensureLifeLoaded(this.env, { books, thin, name: person?.name });
    const p = L.find(person?.name);
    if (!p) throw new Error(`未找到历史人物「${person?.name || ""}」`);

    const M = L.material(p);
    const prompt = L.buildCompilePrompt(M);
    const t0 = Date.now();
    await this.store.setKv(LIFE_PENDING, { name: p.name, books: p.books, thin: p.n < L.THIN, ...(p.civ ? { civ: p.civ } : {}), pull: pull || "", at: t0 });

    try {
      const res = await this.callModel(task, prompt, { tier: "default", stream: true });
      if (res.truncated) throw new Error("编纂结果太长被截断了，再试一次");
      let C;
      try {
        C = E.parseJSON(res.text);
      } catch {
        throw new Error("编纂结果读不出来，再试一次");
      }
      const { era } = L.buildEra(M, C);
      L.register(era);
      const game = E.newGame(era.id, "life");
      game.lifeEra = era;
      if (pull) game.pull = pull;
      await this.recordUsage(game, "compile", 0, prompt, res, t0);
      task.game = game;
      task.streamText = "";
      task.gameVersion += 1;
      await this.persistGame(game);
    } finally {
      await this.store.deleteKv(LIFE_PENDING);
    }
  }

  async startTask({ kind, gameSnapshot, decision, preset, chapterIndex, person, pull }) {
    this.pruneRecent();
    if (this.activeTask && !this.activeTask.done) {
      return {
        alreadyRunning: true,
        activeTask: this.getActiveTaskSummary(),
      };
    }

    const persisted = cloneGame(await this.store.getKv(GAME_STORE));
    if (kind === "narrate" && persisted && gameSnapshot && persisted.era === gameSnapshot.era) {
      const snapText = gameSnapshot.chapters?.[chapterIndex]?.text;
      const diskText = persisted.chapters?.[chapterIndex]?.text;
      if (!snapText && diskText) {
        return { alreadyCompleted: true, game: persisted };
      }
    }
    if (kind === "decide" && persisted && gameSnapshot && persisted.era === gameSnapshot.era) {
      const snapLen = Array.isArray(gameSnapshot.chapters) ? gameSnapshot.chapters.length : 0;
      const diskLen = Array.isArray(persisted.chapters) ? persisted.chapters.length : 0;
      const cleanDec = String(decision || "").trim();
      if (diskLen > snapLen && snapLen > 0 && persisted.chapters[snapLen - 1]?.decision === cleanDec) {
        return { alreadyCompleted: true, game: persisted };
      }
    }

    let game = cloneGame(gameSnapshot) || persisted;
    if (kind !== "compileLife") {
      if (!game) throw new Error("没有可继续的存档");
      if (gameSnapshot && persisted && isSamePlaythrough(game, persisted)) {
        syncIllustrationFields(game, persisted, { authoritative: false });
      }
      if (game.lifeEra && !this.env.AT.eras[game.era]) {
        this.env.L.register(game.lifeEra);
      }
      if (kind === "decide") {
        const cleanDec = String(decision || "").trim();
        if (!cleanDec) throw new Error("手令不能为空");
        game.pending = cleanDec;
        decision = cleanDec;
      }
      await this.persistGame(game);
    }

    const initialPhase = kind === "decide" ? "sim"
      : kind === "narrate" ? "narrate"
      : kind === "transition" ? "transition"
      : "compile";

    const task = {
      taskId: crypto.randomUUID(),
      kind,
      phase: initialPhase,
      narrating: kind === "narrate" ? chapterIndex : -1,
      streamText: "",
      seq: 1,
      gameVersion: 1,
      startedAt: Date.now(),
      finishedAt: 0,
      done: false,
      status: "running",
      error: null,
      compileName: person?.name || null,
      game,
      controller: new AbortController(),
      waiters: new Set(),
    };

    this.activeTask = task;
    this.recentTasks.set(task.taskId, task);
    this.syncMacAwake(true);

    const runner = kind === "decide"
      ? this.executeDecide(task, { decision, preset })
      : kind === "narrate"
      ? this.executeNarrateOnly(task, { chapterIndex })
      : kind === "transition"
      ? this.executeTransition(task)
      : kind === "compileLife"
      ? this.executeCompileLife(task, { person, pull })
      : Promise.reject(new Error(`未知任务类型: ${kind}`));

    runner
      .then(() => {
        task.done = true;
        task.status = "done";
        task.finishedAt = Date.now();
        this.syncMacAwake(false);
        this.notify(task);
      })
      .catch((err) => {
        task.done = true;
        task.status = err?.code === "cancelled" ? "cancelled" : "error";
        task.error = {
          code: err?.code || "upstream_error",
          message: err?.message || String(err),
          narrate: Boolean(err?.narrate),
          transition: Boolean(err?.transition),
        };
        task.streamText = "";
        task.narrating = -1;
        task.finishedAt = Date.now();
        this.syncMacAwake(false);
        this.notify(task);
      });

    return {
      alreadyRunning: false,
      taskId: task.taskId,
      kind: task.kind,
      phase: task.phase,
      narrating: task.narrating,
      seq: task.seq,
    };
  }

  async pollTask(taskId, afterSeq = 0, waitMs = 1200, afterGameVersion = 0) {
    const task = (this.activeTask && this.activeTask.taskId === taskId ? this.activeTask : null) || this.recentTasks.get(taskId);
    if (!task) {
      const latestGame = await this.store.getKv(GAME_STORE);
      return {
        taskId,
        done: true,
        status: "missing",
        seq: afterSeq,
        gameVersion: afterGameVersion,
        game: latestGame,
      };
    }

    if (!task.done && task.seq <= afterSeq && waitMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          task.waiters.delete(wake);
          resolve();
        }, Math.min(waitMs, 5000));
        const wake = () => {
          clearTimeout(timer);
          task.waiters.delete(wake);
          resolve();
        };
        task.waiters.add(wake);
      });
    }

    const sendGame = task.done || task.gameVersion > afterGameVersion;
    return {
      taskId: task.taskId,
      kind: task.kind,
      phase: task.phase,
      narrating: task.narrating,
      seq: task.seq,
      streamText: task.streamText,
      done: task.done,
      status: task.status,
      error: task.error,
      gameVersion: task.gameVersion,
      game: sendGame ? task.game : undefined,
    };
  }

  async cancelTask(taskId) {
    const task = (this.activeTask && this.activeTask.taskId === taskId ? this.activeTask : null) || this.recentTasks.get(taskId);
    if (!task) return { ok: false, status: "missing" };
    if (!task.done) {
      task.controller.abort();
    }
    return { ok: true, status: task.status };
  }
}
