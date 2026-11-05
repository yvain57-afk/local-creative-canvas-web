import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import test from "node:test";

import { cowartStaticHtml } from "../mcp/lib/cowart-static-widget.mjs";
import { assertClassicWidgetHtml } from "../mcp/lib/native-widget-artifact.mjs";
import { inlineWidget } from "../mcp/lib/widget-resource.mjs";

test("the native widget artifact is valid classic JavaScript", async () => {
  const html = inlineWidget({
    html: await cowartStaticHtml(),
    appVersion: "native-widget-artifact-test",
    initialDisplayMode: "fullscreen",
  });
  const scripts = Array.from(
    html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi),
    (match) => ({ attributes: match[1], source: match[2] }),
  );

  assert.ok(scripts.length > 0, "expected the widget artifact to contain inline scripts");

  for (const [index, script] of scripts.entries()) {
    assert.doesNotMatch(
      script.attributes,
      /\btype\s*=\s*["']module["']/i,
      "Codex native widgets require classic inline scripts",
    );
    assert.equal(
      /\bimport\.meta\b/.test(script.source),
      false,
      `classic widget script ${index + 1} must not contain import.meta`,
    );
    assert.doesNotThrow(
      () => new Script(script.source, { filename: `native-widget-script-${index + 1}.js` }),
      `classic widget script ${index + 1} must parse before Codex mounts it`,
    );
  }
});

async function temporaryArtifact(t) {
  const artifactDir = await mkdtemp(join(tmpdir(), "canvas-native-artifact-"));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  return artifactDir;
}

async function writeArtifact(artifactDir, html, pluginVersion = "test-version") {
  await writeFile(join(artifactDir, "canvas.html"), html);
  await writeFile(join(artifactDir, "manifest.json"), JSON.stringify({
    formatVersion: 1,
    pluginVersion,
    htmlSha256: createHash("sha256").update(html).digest("hex"),
  }));
}

test("classic validation rejects the import.meta white-screen regression and module scripts", () => {
  for (const html of [
    "<script>console.log(import.meta.url)</script>",
    '<script type="module">console.log(1)</script>',
    '<script src="./assets/main.js"></script>',
  ]) {
    assert.throws(() => assertClassicWidgetHtml(html), /classic|module script|external script/);
  }
  assert.deepEqual(assertClassicWidgetHtml("<script>globalThis.ready=true</script>"), {
    scriptCount: 1,
    bytes: 38,
  });
});

test("opening a prebuilt widget needs only its artifact, without Vite or node_modules", async (t) => {
  const artifactDir = await temporaryArtifact(t);
  const html = "<script>globalThis.ready=true</script>";
  await writeArtifact(artifactDir, html);
  assert.equal(await cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), html);
  assert.deepEqual((await readdir(artifactDir)).sort(), ["canvas.html", "manifest.json"]);
});

test("missing widgets fail with a repair instruction and never create build output", async (t) => {
  const artifactDir = await temporaryArtifact(t);
  await assert.rejects(cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), {
    code: "COWART_WIDGET_ARTIFACT_MISSING",
    message: /npm run build:widget/,
  });
  assert.deepEqual(await readdir(artifactDir), []);
});

test("a rebuilt artifact refreshes cached HTML and mismatched versions are rejected", async (t) => {
  const artifactDir = await temporaryArtifact(t);
  const first = "<script>globalThis.version=1</script>";
  const second = "<script>globalThis.version=2</script>";
  await writeArtifact(artifactDir, first);
  assert.equal(await cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), first);
  await writeArtifact(artifactDir, second);
  assert.equal(await cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), second);
  await assert.rejects(cowartStaticHtml({ artifactDir, expectedVersion: "wrong-version" }), {
    code: "COWART_WIDGET_ARTIFACT_INVALID",
  });
});

test("modified artifact bytes cannot be served using an old valid manifest", async (t) => {
  const artifactDir = await temporaryArtifact(t);
  await writeArtifact(artifactDir, "<script>globalThis.version=1</script>");
  await cowartStaticHtml({ artifactDir, expectedVersion: "test-version" });
  await writeFile(join(artifactDir, "canvas.html"), "<script>globalThis.version=2</script>");
  await assert.rejects(cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), {
    code: "COWART_WIDGET_ARTIFACT_INVALID",
  });
});

test("a manifest cannot bless JavaScript that will fail to parse in Codex", async (t) => {
  const artifactDir = await temporaryArtifact(t);
  await writeArtifact(artifactDir, "<script>console.log(import.meta.url)</script>");
  await assert.rejects(cowartStaticHtml({ artifactDir, expectedVersion: "test-version" }), (error) => {
    assert.equal(error.code, "COWART_WIDGET_ARTIFACT_INVALID");
    assert.match(error.cause.message, /classic script/);
    return true;
  });
});
