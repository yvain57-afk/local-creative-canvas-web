import test from 'node:test'
import assert from 'node:assert/strict'
import { retainBrowserViewState, restoreBrowserViewState } from '../src/runtime/browserViewState.js'

const snapshot={store:{'page:old':{typeName:'page'},'page:new':{typeName:'page'}}}
const view=id=>({version:1,currentPageId:id,camera:{x:1,y:2,z:1}})
const storage=()=>{const map=new Map();return {getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)}}
test('reload restores this tab page despite a different shared current page',()=>{
  const tab=storage(),otherTab=storage()
  retainBrowserViewState(tab,'/project/canvas',view('page:new'))
  retainBrowserViewState(otherTab,'/project/canvas',view('page:old'))
  assert.deepEqual(restoreBrowserViewState(tab,'/project/canvas',view('page:old'),snapshot),view('page:new'))
  assert.deepEqual(restoreBrowserViewState(tab,'/different/canvas',view('page:old'),snapshot),view('page:old'))
})
test('removed pages, corrupt values and unavailable storage fall back safely',()=>{
  const tab=storage(),fallback=view('page:old')
  for(const invalid of [view('page:missing'),{...view('page:new'),camera:{x:0,y:0,z:0}},null]) {
    retainBrowserViewState(tab,'/canvas',invalid)
    assert.equal(restoreBrowserViewState(tab,'/canvas',fallback,snapshot),fallback)
  }
  assert.equal(restoreBrowserViewState({getItem:()=>{throw new Error('unavailable')}},'/canvas',fallback,snapshot),fallback)
  assert.doesNotThrow(()=>retainBrowserViewState({setItem:()=>{throw new Error('quota')}},'/canvas',fallback))
})
