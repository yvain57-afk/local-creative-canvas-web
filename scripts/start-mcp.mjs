import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED_RUNTIME_IMPORTS = [
  "@modelcontextprotocol/ext-apps/server",
  "@modelcontextprotocol/sdk/server/mcp.js",
  "fractional-indexing",
  "proper-lockfile",
  "react",
  "react-dom",
  "tldraw",
  "zod",
];

const require = createRequire(import.meta.url);
const missing = REQUIRED_RUNTIME_IMPORTS.filter((specifier) => {
  try {
    require.resolve(specifier);
    return false;
  } catch {
    return true;
  }
});

if (missing.length > 0) {
  const setupPath = path.join(ROOT_DIR, "scripts", "setup-plugin.mjs");
  const quotedPath = process.platform === "win32"
    ? `"${setupPath}"`
    : `'${setupPath.replace(/'/g, "'\\''")}'`;
  console.error(
    `Local Creative Canvas 缺少运行依赖：${missing.join(", ")}。\n`
    + "启动已停止，没有联网安装或现场编译。请明确运行一次安装修复：\n"
    + `node ${quotedPath}\n`
    + "完成后重新加载插件。项目 canvas/ 中的素材不会被安装脚本删除。",
  );
  process.exitCode = 1;
} else {
  process.chdir(ROOT_DIR);
  await import(pathToFileURL(path.join(ROOT_DIR, "mcp", "server.mjs")).href);
}
