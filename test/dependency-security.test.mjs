import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const minimumSafeVersions = new Map([
  ["@hono/node-server", "1.19.15"],
  ["esbuild", "0.28.1"],
  ["fast-uri", "3.1.5"],
  ["hono", "4.12.34"],
  ["ip-address", "10.3.1"],
  ["nanoid", "3.3.18"],
  ["postcss", "8.5.23"],
]);

const packagesSafeWhenAbsent = new Set(["esbuild"]);

function compareVersions(left, right) {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);

  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }

  return 0;
}

test("locked transitive dependencies meet the known safe minimums", async () => {
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));

  for (const [name, minimum] of minimumSafeVersions) {
    const suffix = `/node_modules/${name}`;
    const matches = Object.entries(lock.packages).filter(([path]) =>
      path === `node_modules/${name}` || path.endsWith(suffix),
    );

    if (matches.length === 0 && packagesSafeWhenAbsent.has(name)) continue;
    assert.ok(matches.length > 0, `${name} must remain represented in package-lock.json`);
    for (const [path, entry] of matches) {
      assert.ok(
        compareVersions(entry.version, minimum) >= 0,
        `${path} is locked to ${entry.version}; expected ${minimum} or newer`,
      );
    }
  }
});
