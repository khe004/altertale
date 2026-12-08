import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "..");
const WEB_ROOT = path.join(REPO_ROOT, "web");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");
const OUT_HTML = path.join(DIST_DIR, "app.html");

function escapeInlineScript(code) {
  return String(code).replace(/<\/script/gi, "<\\/script");
}

async function bundleBridge() {
  const res = await build({
    entryPoints: [path.join(PLUGIN_ROOT, "web", "mcp-bridge.mjs")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    minify: true,
  });
  return res.outputFiles[0].text;
}

async function runBuild() {
  const [htmlRaw, bridgeJs] = await Promise.all([
    fs.readFile(path.join(WEB_ROOT, "index.html"), "utf8"),
    bundleBridge(),
  ]);

  const scriptTagRe = /<script\s+src="([^"]+)"><\/script>/g;
  const matches = [...htmlRaw.matchAll(scriptTagRe)];
  if (!matches.length) {
    throw new Error("未在 web/index.html 中找到任何外链 <script src=...> 标签");
  }

  let out = "";
  let cursor = 0;
  let injectedBridge = false;

  for (const m of matches) {
    const [full, src] = m;
    out += htmlRaw.slice(cursor, m.index);
    cursor = m.index + full.length;

    if (!injectedBridge) {
      out += `<script>\n${escapeInlineScript(bridgeJs)}\n</script>\n`;
      injectedBridge = true;
    }

    const filePath = path.resolve(WEB_ROOT, src);
    if (!filePath.startsWith(WEB_ROOT + path.sep)) {
      throw new Error(`非法脚本路径: ${src}`);
    }
    const js = await fs.readFile(filePath, "utf8");
    out += `<script>\n${escapeInlineScript(js)}\n</script>`;
  }
  out += htmlRaw.slice(cursor);

  const remainingSrc = out.match(/<script\s+[^>]*src=/i);
  if (remainingSrc) {
    throw new Error(`构建产物仍存在未内联脚本: ${remainingSrc[0]}`);
  }

  await fs.mkdir(DIST_DIR, { recursive: true });
  await fs.writeFile(OUT_HTML, out, "utf8");
  const stat = await fs.stat(OUT_HTML);
  const mb = (stat.size / (1024 * 1024)).toFixed(2);
  console.log(`Built ${OUT_HTML} (${stat.size} bytes / ${mb} MiB)`);
  if (stat.size >= 8 * 1024 * 1024) {
    throw new Error(`单文件超过 8 MiB 安全阈值 (${mb} MiB)`);
  }
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
