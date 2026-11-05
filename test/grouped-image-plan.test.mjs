import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePlan } from '../web/image-plan.mjs'
const group=(title,count)=>({title,brief:`${title}的连续故事`,imageCount:count,items:Array.from({length:count},(_,i)=>({prompt:`${title}第${i+1}幕`,size:'1536x2048'}))})
const plan=()=>({brief:'保持小怪兽和球童外观一致，黑白素描',usePreviousStyle:false,referenceSummary:'',totalImages:11,groups:[group('第一期',5),group('第二期',6)]})
test('logical episodes flatten in order with per-group positions and lengths',()=>{
  const result=validatePlan(plan())
  assert.equal(result.items.length,11)
  assert.deepEqual(result.groups.map(g=>g.imageCount),[5,6])
  assert.deepEqual(result.items.map(i=>[i.groupIndex,i.position]),[...Array.from({length:5},(_,i)=>[0,i]),...Array.from({length:6},(_,i)=>[1,i])])
  assert.match(result.items[5].prompt,/第二期第1幕/)
})
test('incomplete group or total counts cannot silently start fewer images',()=>{
  const incomplete=plan();incomplete.groups[1].items.pop()
  assert.throws(()=>validatePlan(incomplete),/数量|完整/)
  const badTotal=plan();badTotal.totalImages=12
  assert.throws(()=>validatePlan(badTotal),/数量|完整/)
})
test('legacy saved plans remain readable without changing their item identity',()=>{
  const old={brief:'旧图',usePreviousStyle:false,items:[{prompt:'内容',size:'auto'}]}
  assert.deepEqual(validatePlan(old),old)
})
