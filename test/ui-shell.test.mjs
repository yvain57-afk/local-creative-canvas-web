import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const read = path => readFile(new URL('../'+path,import.meta.url),'utf8');
// R2 replaces floating-coordinate/dock-collapse assertions. Real pointer,
// persistence and viewport checks execute in verify-ui-stability.mjs.
test('shell owns real layout outside the single tldraw context; portals keep SDK context',async()=>{
  const app=await read('src/App.jsx');
  assert.match(app,/<CanvasShell>\s*<Tldraw[\s\S]*?<\/CanvasShell>/);
  assert.equal((app.match(/<Tldraw\b/g)||[]).length,1);
  assert.match(app,/createPortal\(<ContainerProvider container=\{container\}/);
  assert.match(app,/<StylePanelContextProvider styles=\{styles\}>/);
  assert.doesNotMatch(app,/VisualStyleLibraryPanel|OPEN_VISUAL_STYLE_LIBRARY_EVENT/);
});
test('shell preserves runtime actions and persistent panel components',async()=>{
  const shell=await read('src/shell/CanvasShell.jsx');
  for(const token of ['subscribeCanvasRuntime','requestCanvasSave','requestCanvasRefresh','requestCanvasLocate','submitCreativeDockPrompt','buildExternalPromptRequest','<ProductShelf','<ExternalPromptComposer','<DesignWorkbench','<CanvasNodesPanel','data-product-shelf-slot','aria-live="polite"']) assert.ok(shell.includes(token),token);
  assert.match(shell,/ResizeObserver/);assert.match(shell,/onKeyDownCapture=\{panelKeyboard\}/);assert.match(shell,/inert=\{task\?true:undefined\}/);
});
test('shared grid keeps quiet tokens, touch targets and reduced motion without costly effects',async()=>{
  const [css,tokens,main]=await Promise.all([read('src/shell/shell.css'),read('src/design/tokens.css'),read('src/main.jsx')]);
  assert.match(css,/grid-template-columns:var\(--lcc-rail-width\) minmax\(0,1fr\) var\(--lcc-panel-width\)/);
  assert.match(css,/min-height:44px/);assert.match(css,/prefers-reduced-motion/);
  assert.doesNotMatch(css+tokens,/(?:linear|radial|conic)-gradient|backdrop-filter|transition:\s*all/i);
  assert.match(tokens,/--cowart-shell-canvas:\s*#141512/);assert.match(tokens,/--cowart-shell-surface:\s*#1c1d19/);
  assert.ok(main.includes('./design/tokens.css')&&main.includes('./shell/shell.css'));
});
