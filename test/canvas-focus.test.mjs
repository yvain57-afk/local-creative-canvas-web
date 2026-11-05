import assert from "node:assert/strict";
import test from "node:test";

test("a valid new focus request selects its batch and zooms exactly once per session", async () => {
  const { applyCowartFocusRequest } = await import("../src/canvasFocus.js");
  assert.equal(typeof applyCowartFocusRequest, "function");
  const calls = [];
  const editor = {
    getPage: (id) => id === "page:page" ? { id } : null,
    getShape: (id) => id.startsWith("shape:") ? { id } : null,
    setCurrentPage: (id) => calls.push(["page", id]),
    setSelectedShapes: (ids) => calls.push(["select", ids]),
    zoomToBounds: (bounds, options) => calls.push(["zoom", bounds, options]),
  };
  const request = {
    version: 1,
    requestId: "focus-1",
    pageId: "page:page",
    shapeIds: ["shape:first", "shape:second"],
    bounds: { x: 100, y: 200, width: 760, height: 640 },
    createdAt: "2026-08-20T08:00:00.000Z",
  };

  const first = applyCowartFocusRequest(editor, request, null);
  const repeated = applyCowartFocusRequest(editor, request, first.requestId);

  assert.deepEqual(first, { applied: true, requestId: "focus-1", reason: null });
  assert.deepEqual(repeated, { applied: false, requestId: "focus-1", reason: "already-applied" });
  assert.deepEqual(calls, [
    ["page", "page:page"],
    ["select", ["shape:first", "shape:second"]],
    ["zoom", { x: 100, y: 200, w: 760, h: 640 }, { animation: { duration: 220 }, force: true }],
  ]);
});
