import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("single image and HTML mutations share the canvas transaction lock", async () => {
  const source = await readFile(new URL("../mcp/server.mjs", import.meta.url), "utf8");

  assert.match(source, /withCowartCanvasTransaction/);
  assert.match(source, /runImageDelivery\(args, \(transaction, delivery\) => insertCowartImageInTransaction\(args, transaction, delivery\)\)/);
  assert.match(source, /insertCowartHtmlDraftInTransaction\(args, transaction\)/);
  assert.match(source, /saveCowartReferenceImageInTransaction\(args, transaction\)/);
  assert.match(source, /transaction\.readCanvasState/);
  assert.match(source, /transaction\.saveCanvasSnapshot/);
  assert.match(source, /transaction\.writePageAsset/);
});

test("product asset copies and metadata commit run inside the shared storage transaction", async () => {
  const source = await readFile(new URL("../mcp/lib/project-library.mjs", import.meta.url), "utf8");

  assert.match(
    source,
    /export async function saveProductMasterWithAssets[\s\S]*?withCowartCanvasTransaction[\s\S]*?saveProductMasterWithAssetsUnlocked/,
  );
  assert.match(
    source,
    /saveProductMasterWithAssetsUnlocked[\s\S]*?saveProductMasterUnlocked\(args, normalizedInput\)/,
  );
});

test("Vite active canvas routes use the shared storage module", async () => {
  const source = await readFile(new URL("../vite.config.js", import.meta.url), "utf8");

  assert.doesNotMatch(source, /process\.cwd\(\)/);
  assert.match(source, /resolveCowartScope/);
  assert.match(source, /readCowartCanvasState as readSharedCanvasState/);
  assert.match(source, /saveCowartCanvasSnapshot as saveSharedCanvasSnapshot/);
  assert.match(source, /readCowartSelectionState as readSharedSelectionState/);
  assert.match(source, /writeCowartSelectionState as writeSharedSelectionState/);
  assert.match(source, /readCowartViewState as readSharedViewState/);
  assert.match(source, /writeCowartViewState as writeSharedViewState/);
  assert.match(source, /withCowartCanvasTransaction/);

  const activeRoutes = source.slice(source.indexOf("function canvasStoragePlugin"));
  assert.match(activeRoutes, /readSharedCanvasState\(storageArgs/);
  assert.match(activeRoutes, /saveSharedCanvasSnapshot\(\{\s*\.\.\.storageArgs,\s*protectPageRecords: true,\s*protectImageRecords: true,/);
  assert.match(activeRoutes, /readSharedSelectionState\(storageArgs/);
  assert.match(activeRoutes, /writeSharedSelectionState\(storageArgs/);
  assert.match(activeRoutes, /readSharedViewState\(storageArgs/);
  assert.match(activeRoutes, /writeSharedViewState\(storageArgs/);
  assert.doesNotMatch(activeRoutes, /await writeJsonAtomic\(/);
  assert.doesNotMatch(activeRoutes, /await loadCanvasSnapshot\(/);
  assert.doesNotMatch(activeRoutes, /await saveCanvasSnapshot\(/);
});

test("Vite canvas events use persistent revisions and publish only content commits", async () => {
  const source = await readFile(new URL("../vite.config.js", import.meta.url), "utf8");

  assert.match(source, /createCanvasRevisionBroadcaster/);
  assert.match(source, /readCowartContentRevision as readSharedContentRevision/);
  assert.doesNotMatch(source, /canvasEventVersion/);
  assert.doesNotMatch(source, /canvasEventClients/);
  assert.match(
    source,
    /createCanvasRevisionBroadcaster\([\s\S]*?readSharedContentRevision\(storageArgs\)/,
  );
  assert.match(source, /knownRevision[\s\S]*?revisionBroadcaster\.subscribe/);
  assert.match(
    source,
    /server\.httpServer\?\.once\('close',[\s\S]*?revisionBroadcaster\?\.dispose/,
  );

  const htmlRoute = source.slice(
    source.indexOf("server.middlewares.use('/api/html-draft'"),
    source.indexOf("server.middlewares.use('/api/canvas-events'"),
  );
  const selectionRoute = source.slice(
    source.indexOf("server.middlewares.use('/api/selection'"),
    source.indexOf("server.middlewares.use('/api/view-state'"),
  );
  const viewRoute = source.slice(
    source.indexOf("server.middlewares.use('/api/view-state'"),
    source.indexOf("server.middlewares.use('/api/canvas'"),
  );
  const canvasRoute = source.slice(source.indexOf("server.middlewares.use('/api/canvas'"));

  assert.match(htmlRoute, /publishCommitted\(mutation\.result\.revision/);
  assert.match(canvasRoute, /publishCommitted\(result\.revision/);
  assert.doesNotMatch(selectionRoute, /publishCommitted/);
  assert.doesNotMatch(viewRoute, /publishCommitted/);
});
