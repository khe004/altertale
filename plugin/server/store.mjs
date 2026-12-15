import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_AGY_CONFIG, normalizeAgyConfig } from "./agyRunner.mjs";

const AGY_CONFIG_KEY = "altertale-agy-config";

function sanitizeSegment(raw, fallback = "item") {
  const cleaned = String(raw || "")
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, "_")
    .replace(/^\.+/, "");
  return cleaned || fallback;
}

function validateImageId(id) {
  const clean = String(id || "").trim();
  if (!clean || clean.includes("..") || !/^[a-zA-Z0-9_-]{3,80}$/.test(clean)) {
    throw new Error(`非法图片标识: ${id}`);
  }
  return clean;
}

function extForMime(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m.includes("webp")) return "webp";
  if (m.includes("png")) return "png";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  return "webp";
}

export class AlterTaleStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.kvPath = path.join(this.dataDir, "kv.json");
    this.shelfDir = path.join(this.dataDir, "shelf");
    this.imagesDir = path.join(this.dataDir, "images");
    this.exportsDir = path.join(this.dataDir, "exports");
    this.agyCwd = path.join(this.dataDir, "agy-cwd");
    this.kvCache = null;
    this.writeQueue = Promise.resolve();
  }

  async ensureInitialized() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.shelfDir, { recursive: true });
    await fs.mkdir(this.imagesDir, { recursive: true });
    await fs.mkdir(this.exportsDir, { recursive: true });
    await fs.mkdir(this.agyCwd, { recursive: true });
    await this.loadKv();
  }

  async loadKv() {
    if (this.kvCache) return this.kvCache;
    try {
      const raw = await fs.readFile(this.kvPath, "utf8");
      const parsed = JSON.parse(raw);
      this.kvCache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      this.kvCache = {};
    }
    return this.kvCache;
  }

  async flushKv() {
    const data = JSON.stringify(this.kvCache || {}, null, 1);
    const tmp = `${this.kvPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, data, "utf8");
    await fs.rename(tmp, this.kvPath);
  }

  enqueueKvWrite(fn) {
    this.writeQueue = this.writeQueue.then(async () => {
      await this.loadKv();
      const result = await fn(this.kvCache);
      await this.flushKv();
      return result;
    });
    return this.writeQueue;
  }

  async getKv(key) {
    const kv = await this.loadKv();
    return Object.prototype.hasOwnProperty.call(kv, key) ? kv[key] : null;
  }

  async setKv(key, value) {
    return this.enqueueKvWrite((kv) => {
      kv[String(key)] = value;
      return { ok: true };
    });
  }

  async deleteKv(key) {
    return this.enqueueKvWrite((kv) => {
      delete kv[String(key)];
      return { ok: true };
    });
  }

  async getAllKv({ omitLargeCallLog = true } = {}) {
    const kv = await this.loadKv();
    const out = { ...kv };
    if (omitLargeCallLog && Array.isArray(out["altertale-call-log"])) {
      const kept = out["altertale-call-log"].slice(-4);
      while (kept.length > 0 && Buffer.byteLength(JSON.stringify(kept), "utf8") > 120 * 1024) {
        kept.shift();
      }
      out["altertale-call-log"] = kept;
    }
    return out;
  }

  getAgyConfigSync() {
    const raw = this.kvCache && this.kvCache[AGY_CONFIG_KEY];
    return normalizeAgyConfig(raw || DEFAULT_AGY_CONFIG);
  }

  async getAgyConfig() {
    const raw = await this.getKv(AGY_CONFIG_KEY);
    return normalizeAgyConfig(raw || DEFAULT_AGY_CONFIG);
  }

  async setAgyConfig(partial) {
    const current = await this.getAgyConfig();
    const next = normalizeAgyConfig({ ...current, ...(partial || {}) });
    await this.setKv(AGY_CONFIG_KEY, next);
    return next;
  }

  shelfFilePath(id) {
    const safeId = sanitizeSegment(id, "story");
    return path.join(this.shelfDir, `${safeId}.json`);
  }

  async listShelf() {
    await fs.mkdir(this.shelfDir, { recursive: true });
    const entries = await fs.readdir(this.shelfDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(this.shelfDir, entry.name), "utf8");
        const doc = JSON.parse(raw);
        if (!doc || !doc.title) continue;
        const { blocks: _blocks, ...meta } = doc;
        items.push(meta);
      } catch {}
    }
    return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getShelf(id) {
    try {
      const raw = await fs.readFile(this.shelfFilePath(id), "utf8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async putShelf(article, meta) {
    await fs.mkdir(this.shelfDir, { recursive: true });
    const id = article?.id || meta?.id;
    if (!id) throw new Error("missing article id");
    const doc = { ...meta, id, blocks: article.blocks || [] };
    if (article?.coverImageId) {
      doc.coverImageId = article.coverImageId;
      doc.coverCaption = article.coverCaption || "";
    } else {
      delete doc.coverImageId;
      delete doc.coverCaption;
    }
    const p = this.shelfFilePath(id);
    const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, JSON.stringify(doc), "utf8");
    await fs.rename(tmp, p);
    return { ok: true, id };
  }

  async deleteShelf(id) {
    try {
      await fs.unlink(this.shelfFilePath(id));
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    return { ok: true };
  }

  imageMetaPath(id) {
    const safeId = validateImageId(id);
    return path.join(this.imagesDir, `${safeId}.json`);
  }

  imageFilePath(id, ext = "webp") {
    const safeId = validateImageId(id);
    const safeExt = extForMime(ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`);
    return path.join(this.imagesDir, `${safeId}.${safeExt}`);
  }

  async saveImage({ id, buffer, mimeType = "image/webp", meta = {} }) {
    const safeId = validateImageId(id);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("图片数据为空");
    }
    await fs.mkdir(this.imagesDir, { recursive: true });
    const ext = extForMime(mimeType);
    const imgPath = this.imageFilePath(safeId, ext);
    const metaPath = this.imageMetaPath(safeId);

    // 清理同 ID 的其他格式旧文件
    for (const candidateExt of ["webp", "png", "jpg"]) {
      if (candidateExt === ext) continue;
      await fs.rm(this.imageFilePath(safeId, candidateExt), { force: true }).catch(() => {});
    }

    const tmpImg = `${imgPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpImg, buffer);
    await fs.rename(tmpImg, imgPath);

    const storedMeta = {
      id: safeId,
      mimeType,
      ext,
      bytes: buffer.length,
      caption: String(meta.caption || ""),
      model: String(meta.model || ""),
      kind: String(meta.kind || "chapter"),
      createdAt: meta.createdAt || Date.now(),
    };
    const tmpMeta = `${metaPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpMeta, JSON.stringify(storedMeta), "utf8");
    await fs.rename(tmpMeta, metaPath);

    return {
      ...storedMeta,
      dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
    };
  }

  async getImage(id) {
    const safeId = validateImageId(id);
    try {
      const metaRaw = await fs.readFile(this.imageMetaPath(safeId), "utf8");
      const meta = JSON.parse(metaRaw);
      const ext = meta?.ext || extForMime(meta?.mimeType);
      const buffer = await fs.readFile(this.imageFilePath(safeId, ext));
      const mimeType = meta?.mimeType || `image/${ext === "jpg" ? "jpeg" : ext}`;
      return {
        ...meta,
        id: safeId,
        mimeType,
        ext,
        buffer,
        dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
      };
    } catch {
      return null;
    }
  }

  async deleteImage(id) {
    const safeId = validateImageId(id);
    await fs.rm(this.imageMetaPath(safeId), { force: true }).catch(() => {});
    for (const ext of ["webp", "png", "jpg"]) {
      await fs.rm(this.imageFilePath(safeId, ext), { force: true }).catch(() => {});
    }
    return { ok: true };
  }

  async listImages() {
    await fs.mkdir(this.imagesDir, { recursive: true });
    const entries = await fs.readdir(this.imagesDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(this.imagesDir, entry.name), "utf8");
        const meta = JSON.parse(raw);
        if (meta && meta.id) items.push(meta);
      } catch {}
    }
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async saveExportFile(filename, data) {
    await fs.mkdir(this.exportsDir, { recursive: true });
    const base = path.basename(String(filename || "altertale-export.json"));
    const safeName = sanitizeSegment(base, "altertale-export.json");
    const target = path.join(this.exportsDir, safeName);
    await fs.writeFile(target, String(data ?? ""), "utf8");
    return { path: target, filename: safeName, bytes: Buffer.byteLength(String(data ?? ""), "utf8") };
  }
}
