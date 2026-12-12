import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

const VALID_NAME_RE = /^(?:west\/)?[a-z0-9_-]+$/i;

export async function loadLifeData(repoRoot, name) {
  const clean = String(name || "").trim().replace(/\.js$/i, "");
  if (!VALID_NAME_RE.test(clean)) {
    throw new Error(`非法史料标识: ${name}`);
  }
  const livesRoot = path.resolve(repoRoot, "web", "data", "lives");
  const filePath = path.resolve(livesRoot, `${clean}.js`);
  if (!filePath.startsWith(livesRoot + path.sep)) {
    throw new Error(`路径越界: ${name}`);
  }

  const code = await fs.readFile(filePath, "utf8");
  const sandbox = {
    AT: { lives: { eras: [], books: [] }, lifeBooks: {} },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  vm.runInNewContext(code, sandbox, { timeout: 2000, filename: `${clean}.js` });

  if (clean === "geo") {
    return { kind: "geo", id: "geo", data: sandbox.AT.lifeGeo || null };
  }
  if (clean === "pilot") {
    return { kind: "pilot", id: "pilot", data: sandbox.AT.lives?.pilot || [] };
  }
  if (clean === "west/index") {
    return {
      kind: "westIndex",
      id: "west/index",
      data: sandbox.AT.lives?.west || [],
      eras: sandbox.AT.lives?.eras || [],
      books: sandbox.AT.lives?.books || [],
    };
  }
  if (clean === "west/geo") {
    return { kind: "westGeo", id: "west/geo", data: sandbox.AT.lifeGeoWest || null };
  }
  const books = sandbox.AT.lifeBooks || {};
  const keys = Object.keys(books);
  const bookId = books[clean] ? clean : keys[0];
  if (!bookId) {
    throw new Error(`未在 ${clean}.js 中找到史料卷数据`);
  }
  return { kind: "book", id: bookId, data: books[bookId] };
}
