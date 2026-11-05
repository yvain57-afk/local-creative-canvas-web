import test from 'node:test';
import assert from 'node:assert/strict';
import { requireTaskSender, handoffPreparedTask } from '../src/runtime/taskHandoff.js';
test('missing sender is rejected before preparation; no invocation or automatic retry',()=>{assert.throws(()=>requireTaskSender(null),/未创建/)});
test('an explicit not-sent response releases only the local unstarted task',async()=>{
  const patches=[];await assert.rejects(handoffPreparedTask({sender:async()=>({isError:true,notSent:true}),message:{},run:{id:'r1'},update:async(id,p)=>patches.push(p)}),/确定未发送/);
  assert.equal(patches[0].handoffState,'not_sent');assert.equal(patches[0].status,'failed');
});
test('accepted then timed-out handoff remains unknown, without a second send',async()=>{
  const patches=[];let sends=0;await assert.rejects(handoffPreparedTask({sender:()=>{sends++;return new Promise(()=>{})},message:{},run:{id:'r2'},timeoutMs:5,update:async(id,p)=>patches.push(p)}),/未确认/);
  assert.equal(sends,1);assert.equal(patches[0].status,'submitted');assert.equal(patches[0].handoffState,'unknown');
});
