import { withCowartCanvasTransaction } from "../../mcp/lib/canvas-storage.mjs";

const projectDir = process.argv[2];
if (!projectDir || typeof process.send !== "function") {
  throw new Error("canvas writer worker requires a project directory and IPC channel.");
}

await withCowartCanvasTransaction({ projectDir }, async () => {
  process.send({ type: "READY" });
  await new Promise((resolve) => {
    const onMessage = (message) => {
      if (message?.type !== "RELEASE") return;
      process.off("message", onMessage);
      resolve();
    };
    process.on("message", onMessage);
  });
});

process.send({ type: "RELEASED" });
process.disconnect();
