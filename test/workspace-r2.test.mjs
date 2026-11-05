import test from 'node:test';
import assert from 'node:assert/strict';
import * as shell from '../src/shell/shellState.js';
test('U01: all primary entries, including creation, share one surface',()=>{
  let state=shell.createInitialShellState();
  for(const drawer of ['design','products','prompt','workflow','help','create','generation','properties']){
    state=shell.reduceShellState(state,{type:'open-drawer',drawer});
    assert.equal(state.activeDrawer,drawer);
    assert.equal(state.dockExpanded,drawer==='create');
    state=shell.reduceShellState(state,{type:'toggle-drawer',drawer});
    assert.equal(state.activeDrawer,null);
  }
});
test('U05,U07: Escape closes a subordinate owner before its panel, never during IME',()=>{
  let state=shell.reduceShellState(shell.createInitialShellState(),{type:'open-drawer',drawer:'properties'});
  state=shell.reduceShellState(state,{type:'open-popover',owner:'properties',popover:'color'});
  assert.equal(state.activePopover,'color');
  assert.equal(shell.reduceShellState(state,{type:'escape',isComposing:true}),state);
  state=shell.reduceShellState(state,{type:'escape'});assert.equal(state.activeDrawer,'properties');assert.equal(state.activePopover,null);
  state=shell.reduceShellState(state,{type:'escape'});assert.equal(state.activeDrawer,null);
});
test('U03,U04: measure the widget, not outer window; short height uses task mode',()=>{
  assert.equal(typeof shell.workspaceLayout,'function');
  for(const [w,h,mode] of [[1440,900,'wide'],[1100,800,'wide'],[874,936,'compact'],[760,640,'compact'],[759,640,'task'],[420,900,'task'],[390,844,'task'],[600,360,'task']])assert.equal(shell.workspaceLayout(w,h).mode,mode);
  assert.equal(shell.workspaceLayout(874,936).panelWidth,304);
});
