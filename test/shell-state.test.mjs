import assert from "node:assert/strict";
import test from "node:test";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

test("the shell reducer keeps one focused surface and closes the top layer first", async () => {
  const { createInitialShellState, reduceShellState } = await import("../src/shell/shellState.js");

  const initial = createInitialShellState();
  assert.deepEqual(initial, {
    dockExpanded: false,
    activeDrawer: null,
    activePopover: null,
  });

  const dockOpen = reduceShellState(initial, { type: "toggle-dock" });
  assert.deepEqual(dockOpen, {
    dockExpanded: true,
    activeDrawer: 'create',
    activePopover: null,
  });

  const productOpen = reduceShellState(dockOpen, { type: "open-drawer", drawer: "products" });
  assert.deepEqual(productOpen, {
    dockExpanded: false,
    activeDrawer: "products",
    activePopover: null,
  });

  const drawerClosed = reduceShellState(productOpen, { type: "escape" });
  assert.deepEqual(drawerClosed, {
    dockExpanded: false,
    activeDrawer: null,
    activePopover: null,
  });
  assert.equal(reduceShellState(drawerClosed, { type: "escape" }), drawerClosed);
});

test("the product drawer action toggles the same drawer and closes the dock", async () => {
  const { createInitialShellState, reduceShellState } = await import("../src/shell/shellState.js");
  const initial = createInitialShellState();
  const productOpen = reduceShellState(
    { ...initial, dockExpanded: true },
    { type: "toggle-drawer", drawer: "products" },
  );

  assert.deepEqual(productOpen, { dockExpanded: false, activeDrawer: "products", activePopover: null });
  assert.deepEqual(
    reduceShellState(productOpen, { type: "toggle-drawer", drawer: "products" }),
    initial,
  );
});

test("the creative dock only submits the intended command shortcut outside IME composition", async () => {
  const { isCreativeDockSubmitShortcut } = await import("../src/shell/shellState.js");
  const textarea = {};
  const enabled = { enabled: true, textarea };

  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", metaKey: true, target: textarea }, enabled), true);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", ctrlKey: true, target: textarea }, enabled), true);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", metaKey: true, target: textarea, repeat: true }, enabled), false);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", metaKey: true, target: textarea, isComposing: true }, enabled), false);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", metaKey: true, target: {} }, enabled), false);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", metaKey: true, target: textarea }, { ...enabled, enabled: false }), false);
  assert.equal(isCreativeDockSubmitShortcut({ key: "Enter", target: textarea }, enabled), false);
  assert.equal(isCreativeDockSubmitShortcut({ key: "k", metaKey: true, target: textarea }, enabled), false);
});

test("the creative dock prevents the command shortcut only when it submits", async () => {
  const { handleCreativeDockSubmitShortcut } = await import("../src/shell/shellState.js");
  let prevented = 0;
  let submitted = 0;
  const shortcut = {
    key: "Enter",
    metaKey: true,
    target: {},
    preventDefault() { prevented += 1; },
  };
  const textarea = shortcut.target;

  assert.equal(handleCreativeDockSubmitShortcut(
    shortcut,
    () => { submitted += 1; },
    { enabled: true, textarea },
  ), true);
  assert.deepEqual({ prevented, submitted }, { prevented: 1, submitted: 1 });

  for (const event of [
    { key: "Enter", preventDefault() { prevented += 1; } },
    { key: "Enter", ctrlKey: true, isComposing: true, preventDefault() { prevented += 1; } },
  ]) {
    assert.equal(handleCreativeDockSubmitShortcut(
      event,
      () => { submitted += 1; },
      { enabled: true, textarea },
    ), false);
  }
  assert.deepEqual({ prevented, submitted }, { prevented: 1, submitted: 1 });
});

test("the creative dock send lock admits only one concurrent send and unlocks afterward", async () => {
  const { createCreativeDockSendLock } = await import("../src/shell/shellState.js");
  const pending = deferred();
  const lock = createCreativeDockSendLock();
  let sends = 0;
  const first = lock.run(async () => {
    sends += 1;
    await pending.promise;
  });
  const second = lock.run(async () => { sends += 1; });

  assert.equal(second, null);
  assert.equal(sends, 1);
  pending.resolve();
  await first;
  await lock.run(async () => { sends += 1; });
  assert.equal(sends, 2);
});

test("a successful creative dock send trims the prompt and clears the draft", async () => {
  const { submitCreativeDockPrompt } = await import("../src/shell/shellState.js");
  const sentPrompts = [];

  const result = await submitCreativeDockPrompt({
    draft: "  为这篇文章生成三张横版配图  ",
    send: async (prompt) => sentPrompts.push(prompt),
  });

  assert.deepEqual(sentPrompts, ["为这篇文章生成三张横版配图"]);
  assert.deepEqual(result, {
    status: "sent",
    draft: "",
    message: "已发送到当前 Codex 对话。",
  });
});

test("a failed creative dock send keeps the original draft for retry", async () => {
  const { submitCreativeDockPrompt } = await import("../src/shell/shellState.js");

  const result = await submitCreativeDockPrompt({
    draft: "保留这段未发送的提示词",
    send: async () => {
      throw new Error("当前对话暂时不可用");
    },
  });

  assert.deepEqual(result, {
    status: "error",
    draft: "保留这段未发送的提示词",
    message: "当前对话暂时不可用",
  });
});

test("a resolved error response keeps the draft and uses only safe text feedback", async () => {
  const { submitCreativeDockPrompt } = await import("../src/shell/shellState.js");
  const draft = "保留这段提示词";

  assert.deepEqual(await submitCreativeDockPrompt({
    draft,
    send: async () => ({
      isError: true,
      content: [
        { type: "image", data: "PRIVATE" },
        { type: "text", text: "  当前对话拒绝了这次请求  " },
      ],
    }),
  }), {
    status: "error",
    draft,
    message: "当前对话拒绝了这次请求",
  });

  assert.deepEqual(await submitCreativeDockPrompt({
    draft,
    send: async () => ({ isError: true, content: [{ type: "image", data: "PRIVATE" }] }),
  }), {
    status: "error",
    draft,
    message: "发送失败，请稍后重试。",
  });
});

test("a creative dock prompt can be transformed for a product-aware send", async () => {
  const { submitCreativeDockPrompt } = await import("../src/shell/shellState.js");
  const sentPrompts = [];

  const result = await submitCreativeDockPrompt({
    draft: "  做一组高尔夫海报  ",
    preparePrompt: (instruction) => `PRODUCT\n${instruction}`,
    send: async (prompt) => sentPrompts.push(prompt),
  });

  assert.deepEqual(sentPrompts, ["PRODUCT\n做一组高尔夫海报"]);
  assert.equal(result.status, "sent");
  assert.equal(result.draft, "");
});

test("a product prompt preparation failure keeps the original draft", async () => {
  const { submitCreativeDockPrompt } = await import("../src/shell/shellState.js");
  const draft = "保留产品生成要求";
  let sendCalled = false;

  const result = await submitCreativeDockPrompt({
    draft,
    preparePrompt() {
      throw new Error("产品母版暂时不可用");
    },
    send: async () => {
      sendCalled = true;
    },
  });

  assert.equal(sendCalled, false);
  assert.deepEqual(result, {
    status: "error",
    draft,
    message: "产品母版暂时不可用",
  });
});
