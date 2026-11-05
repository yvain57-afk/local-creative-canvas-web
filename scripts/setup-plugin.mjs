import { spawnSync } from "node:child_process";
import { accessSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

function runNpm(args, rootDir) {
  const command = process.platform === "win32" ? "cmd.exe" : "npm";
  const commandArgs = process.platform === "win32"
    ? ["/d", "/s", "/c", "npm", ...args]
    : args;
  const result = spawnSync(command, commandArgs, {
    cwd: rootDir,
    env: { ...process.env, FORCE_COLOR: "0" },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(" ")} 失败（${result.signal || result.status}），后续准备已停止。`);
  }
}

export function setupPlugin({ rootDir = ROOT_DIR, run = runNpm } = {}) {
  try {
    accessSync(path.join(rootDir, "package-lock.json"));
  } catch (cause) {
    throw new Error("安装包缺少 package-lock.json，请使用完整源码或安装包后重试。", { cause });
  }

  run(["ci", "--no-audit", "--no-fund"], rootDir);
  run(["run", "build:widget"], rootDir);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log("正在按锁文件安装依赖并预构建画布，完成后日常打开无需再次安装或编译。");
    setupPlugin();
    console.log("Local Creative Canvas 准备完成。重新加载插件后即可打开画布。");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
