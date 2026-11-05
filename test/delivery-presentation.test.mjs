import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeliveryPresenter } from '../src/runtime/deliveryPresentation.js';
function fixture(extra = {}) {
  let focused = 0, acknowledged = 0, decoded = 0;
  const states = [];
  const editor = { getPage: () => ({}), getShape: () => ({type:'image', props:{assetId:'asset:1'}}), getAsset: () => ({}), getCurrentPageId: () => 'page:1', getShapesPageBounds: () => ({x:0,y:0,w:100,h:100}), getViewportPageBounds: () => ({x:0,y:0,w:200,h:200}), setCurrentPage: () => {}, setSelectedShapes: () => {}, zoomToBounds: () => focused++ };
  const p = createDeliveryPresenter({ editor, sessionId:'session-1', openedAt:0, canApply:()=>true, decodeAsset:async()=>{decoded++}, acknowledge:async()=>{acknowledged++}, wait:async()=>{}, onState:s=>states.push(s), ...extra });
  const request = {version:1,requestId:'focus-1',operationId:'op-1',pageId:'page:1',shapeIds:['shape:1'],bounds:{x:0,y:0,width:100,height:100},originSessionId:'session-1',createdAt:new Date().toISOString()};
  return {p,request,editor,states,counts:()=>({focused,acknowledged,decoded})};
}
test('display acknowledgment follows successful decode and real viewport intersection only once', async()=>{
  const f=fixture(); f.p.offer(f.request); await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(f.counts(),{focused:1,acknowledged:1,decoded:1});
  f.p.offer(f.request); await f.p.retry(); assert.equal(f.counts().focused,1);
});
test('another window and old restored focus wait for explicit locate', async()=>{
  const f=fixture({openedAt:Date.now()+1000}); f.p.offer({...f.request,originSessionId:'another-window'}); await f.p.retry();
  assert.equal(f.counts().focused,0); assert.equal(await f.p.locate(),true);
});
test('dirty saves, image decode failure and offscreen results never acknowledge displayed', async()=>{
  const dirty=fixture({canApply:()=>false}); dirty.p.offer(dirty.request); await dirty.p.locate(); assert.equal(dirty.counts().acknowledged,0);
  const corrupt=fixture({decodeAsset:async()=>{throw new Error('decode failed')}}); corrupt.p.offer(corrupt.request); await new Promise(r=>setTimeout(r,0)); assert.equal(corrupt.counts().acknowledged,0); assert.equal(corrupt.states.at(-1).presentationState,'focus_failed');
  const outside=fixture(); outside.editor.getViewportPageBounds=()=>({x:500,y:500,w:100,h:100}); outside.p.offer(outside.request); await new Promise(r=>setTimeout(r,0)); assert.equal(outside.counts().acknowledged,0);
});
test('hidden stage or changed layout during decode stays pending, then retries the same operation', async()=>{
  for (const cause of ['hidden','layout']) {
    let visible=true, epoch=0, release
    const blocked=new Promise(resolve=>{release=resolve})
    const f=fixture({canApply:()=>visible,layoutEpoch:()=>epoch,decodeAsset:()=>blocked})
    f.p.offer(f.request)
    if(cause==='hidden')visible=false;else epoch++
    release();await new Promise(r=>setTimeout(r,0))
    assert.equal(f.counts().focused,0);assert.equal(f.counts().acknowledged,0)
    visible=true;assert.equal(await f.p.retry(),true);assert.equal(f.counts().acknowledged,1)
  }
});
test('viewport loses the result during focus wait or page changes during ACK without publishing displayed',async()=>{
  const moved=fixture({wait:async()=>{moved.editor.getViewportPageBounds=()=>({x:500,y:500,w:100,h:100})}})
  moved.p.offer(moved.request);await new Promise(r=>setTimeout(r,0));assert.equal(moved.counts().acknowledged,0)
  const page=fixture({acknowledge:async()=>{page.editor.getCurrentPageId=()=> 'page:other'}})
  page.p.offer(page.request);await new Promise(r=>setTimeout(r,0));assert.ok(!page.states.some(state=>state.presentationState==='displayed'))
});
