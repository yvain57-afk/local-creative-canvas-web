import { parentPort } from 'node:worker_threads'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { PNG } from 'pngjs'
import { createWebImageService } from '../../web/image-service.mjs'
import { createCreativeSession } from '../../web/creative-session.mjs'
import { validateImageSize, validatePlan } from '../../web/image-plan.mjs'
import { readCowartCanvasState, saveCowartCanvasSnapshot } from '../../mcp/lib/canvas-storage.mjs'
import { insertLocalCreativeImageBatch } from '../../mcp/lib/image-batch.mjs'

const key = 'sk-fixture-only-not-a-real-secret-1234', dirs = [], results = []
const cases = [], test = (name, run) => cases.push({ name, run })
const input = prompt => ({ id:'batch-'+randomUUID(), prompt, pageId:'page:page' })
const image = new PNG({ width:1024, height:1024 }); image.data.fill(180)
const encoded = PNG.sync.write(image).toString('base64')
const output = () => new Response(JSON.stringify({data:[{b64_json:encoded}]}))
const plan = (count=3, usePreviousStyle=false, size='1536x2048') => ({ brief:'暖棕皮质家具；石材墙面；真实灯光，竖版3:4', usePreviousStyle, items:Array.from({length:count},(_,i)=>({prompt:`独立家具画面 ${i+1}`,size})) })
async function fixture(fetch) {
  const projectDir = await mkdtemp(join(tmpdir(),'lcc-conversation-')); dirs.push(projectDir)
  const scope = {projectDir,canvasDir:join(projectDir,'canvas')}
  await saveCowartCanvasSnapshot(scope,{schema:{schemaVersion:2,sequences:{}},store:{'page:page':{id:'page:page',typeName:'page',name:'Test',index:'a1',meta:{}}}})
  const images = createWebImageService(scope,{fetch}); images.configure(key)
  return {scope,images,sessions:createCreativeSession(scope,images)}
}
function plannerResponse(value) { return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]})) }
async function seedReference(scope, fill=180) {
  const png=new PNG({width:1024,height:1024});png.data.fill(fill)
  const bytes=PNG.sync.write(png),file=join(scope.projectDir,'reference-'+randomUUID()+'.png')
  await writeFile(file,bytes)
  const receipt=await insertLocalCreativeImageBatch({...scope,pageId:'page:page',operationId:'seed-'+randomUUID(),images:[{imagePath:file}]})
  return {receipt,id:receipt.shapeIds[0],url:'data:image/png;base64,'+bytes.toString('base64')}
}
test('uploaded reference pixels reach both vision planning and image generation; previews cache across restarts',async()=>{
  const vision=[],imagesSent=[]
  const fetch=async(url,options)=>{
    const body=JSON.parse(options.body)
    if(url.endsWith('/responses')) {
      const content=body.input.at(-1).content
      assert.ok(Array.isArray(content));assert.equal(content.filter(p=>p.type==='input_image').length,2)
      vision.push(body)
      if(body.text.format.name==='reference_analysis')return plannerResponse({summary:'可见两张不同明度的测试图片',descriptions:['第一张测试图','第二张测试图']})
      const context=JSON.parse(content[0].text);assert.match(context.request,/参考/)
      return plannerResponse({...plan(1,false,context.mode==='edit'?'auto':'1536x2048'),referenceSummary:'可见两张不同明度的测试图片'})
    }
    imagesSent.push({url,body});return output()
  }
  const{scope,images,sessions}=await fixture(fetch),a=await seedReference(scope,160),b=await seedReference(scope,210)
  const shapeIds=[a.id,b.id],originals=(await readCowartCanvasState(scope)).snapshot.store
  const preview={pageId:'page:page',shapeIds}
  await Promise.all([images.analyzeReferences(preview),images.analyzeReferences(preview)])
  assert.equal(vision.length,1)
  const restarted=createWebImageService(scope,{fetch});restarted.configure(key)
  assert.equal((await restarted.analyzeReferences(preview)).cached,true);assert.equal(vision.length,1)
  assert.equal((await restarted.referencePreview('page:page',a.id)).bytes.toString('base64'),a.url.split(',')[1])
  const request={...input('结合参考图创作竖版新图片'),referenceShapeIds:shapeIds}
  await sessions.start(request);await sessions.wait(request.id);const created=await sessions.get(request.id)
  assert.equal(created.status,'saved');assert.ok(created.plan.referenceSummary)
  assert.deepEqual(vision[1].input.at(-1).content.filter(p=>p.type==='input_image').map(p=>p.image_url),[a.url,b.url])
  assert.match(imagesSent[0].url,/edits$/);assert.deepEqual(imagesSent[0].body.images.map(p=>p.image_url),[a.url,b.url]);assert.equal(imagesSent[0].body.size,'1536x2048')
  const resultStore=(await readCowartCanvasState(scope)).snapshot.store
  assert.equal(resultStore[created.items[0].job.receipt.shapeIds[0]].meta.localCreative.delivery.intent,'create_image')
  assert.deepEqual(resultStore[a.id],originals[a.id]);assert.deepEqual(resultStore[b.id],originals[b.id])
  const edit={...input('根据辅助参考修改原图'),mode:'edit',sourceShapeId:a.id,referenceShapeIds:shapeIds}
  await sessions.start(edit);await sessions.wait(edit.id)
  assert.equal((await sessions.get(edit.id)).status,'saved');assert.equal(imagesSent[1].body.size,'1024x1024');assert.deepEqual(imagesSent[1].body.images.map(p=>p.image_url),[a.url,b.url])
})
test('reference changes between vision and generation stop before the image API request',async()=>{
  let release,entered,calls=0;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r)
  const{scope,sessions}=await fixture(async url=>{if(url.endsWith('/responses')){entered();await gate;return plannerResponse({...plan(1),referenceSummary:'测试参考图'})}calls++;return output()})
  const ref=await seedReference(scope),request={...input('参考图片生成'),referenceShapeIds:[ref.id]}
  await sessions.start(request);await started
  const changed=new PNG({width:1024,height:1024});changed.data.fill(60);await writeFile(ref.receipt.assetFiles[0],PNG.sync.write(changed))
  release();await sessions.wait(request.id)
  assert.equal((await sessions.get(request.id)).status,'paused');assert.equal(calls,0)
})
test('invalid, missing and cross-page references fail before vision or generation calls',async()=>{
  let calls=0;const{scope,sessions,images}=await fixture(async()=>{calls++;throw new Error('must not call')})
  const ref=await seedReference(scope)
  await assert.rejects(images.analyzeReferences({pageId:'page:other',shapeIds:[ref.id]}),/当前页面/)
  await assert.rejects(sessions.start({...input('参考'),referenceShapeIds:['shape:missing']}),/原图/)
  await assert.rejects(sessions.start({...input('参考'),referenceShapeIds:Array.from({length:17},(_,i)=>'shape:test-'+i)}),/16/)
  assert.equal(calls,0)
})
test('10 images then another 10 survive a service restart and use actual style-reference pixels', async () => {
  const requests=[], contexts=[]
  const fetch = async (url,options) => {
    const body=JSON.parse(options.body)
    if(url.endsWith('/responses')) { contexts.push(JSON.parse(body.input.at(-1).content)); assert.equal(body.text.format.strict,true); assert.equal(body.store,false); return plannerResponse(plan(10,contexts.length>1)) }
    requests.push({url,body}); return output()
  }
  const {scope,images,sessions}=await fixture(fetch), first=input('生成10张棕色皮质家具图片，竖版3:4')
  await Promise.all([sessions.start(first),sessions.start(first)]); await sessions.wait(first.id)
  assert.equal((await sessions.get(first.id)).completed,10)
  const restartedImages=createWebImageService(scope,{fetch}); restartedImages.configure(key)
  const restarted=createCreativeSession(scope,restartedImages), second=input('继续这个风格，再来10张')
  await restarted.start(second); await restarted.wait(second.id)
  const batch=await restarted.get(second.id)
  assert.equal(batch.status,'saved'); assert.equal(batch.completed,10); assert.equal(requests.length,20)
  assert.equal(contexts[1].history[0].request,first.prompt); assert.equal(contexts[1].history[0].completed,10)
  assert.ok(contexts[1].history[0].brief.includes('真实灯光'))
  assert.ok(requests.every(r=>r.body.size==='1536x2048'&&r.body.quality==='high'&&r.body.n===1))
  assert.match(requests[0].url,/generations$/)
  for(const r of requests.slice(1)) { assert.match(r.url,/edits$/); assert.equal(r.body.images[0].image_url,`data:image/png;base64,${encoded}`) }
  const snapshot=(await readCowartCanvasState(scope)).snapshot
  assert.equal(Object.values(snapshot.store).filter(r=>r.type==='image'&&r.typeName==='shape').length,20)
  const shapes=Object.values(snapshot.store).filter(r=>r.type==='image'&&r.typeName==='shape')
  for(let i=0;i<shapes.length;i++)for(let j=i+1;j<shapes.length;j++){
    const a=shapes[i],b=shapes[j]
    assert.ok(!(a.x<b.x+b.props.w&&a.x+a.props.w>b.x&&a.y<b.y+b.props.h&&a.y+a.props.h>b.y),'successive results must not overlap')
  }
  const firstRow=shapes.filter(s=>s.meta.localCreative.webLayout?.groupId===first.id).sort((a,b)=>a.meta.localCreative.webLayout.index-b.meta.localCreative.webLayout.index)
  assert.equal(firstRow[0].y,firstRow[3].y);assert.equal(firstRow[0].x,firstRow[4].x)
  await restarted.start(second); await restarted.resume(second.id); assert.equal(requests.length,20)
  await assert.rejects(restarted.start({...second,prompt:'另一条要求'}),/另一条/)
  const disk=(await readdir(join(scope.canvasDir,'creative-sessions'))).filter(n=>n.endsWith('.json'))
  for(const name of disk) assert.ok(!(await readFile(join(scope.canvasDir,'creative-sessions',name),'utf8')).includes(key))
  // A new subject does not inherit the old image reference; auto is forwarded.
  const fresh=createWebImageService(scope,{fetch:async(url,options)=>url.endsWith('/responses')?plannerResponse(plan(1,false,'auto')):(requests.push({url,body:JSON.parse(options.body)}),output())});fresh.configure(key)
  const s=createCreativeSession(scope,fresh), next=input('独立新主题：星空，只要1张')
  await s.start(next);await s.wait(next.id);assert.match(requests.at(-1).url,/generations$/);assert.equal(requests.at(-1).body.size,'auto')
})
test('partial failure resumes pending images without regenerating saved ones', async () => {
  let calls=0, fail=true
  const {images,sessions}=await fixture(async url=>url.endsWith('/responses')?plannerResponse(plan()):(++calls===2&&fail?new Response('{}',{status:429}):output()))
  const req=input('3张');await sessions.start(req);await sessions.wait(req.id)
  const partial=await sessions.get(req.id);assert.equal(partial.status,'paused');assert.equal(partial.completed,1);assert.equal(calls,2)
  const firstId=partial.items[0].id;fail=false
  await Promise.all([sessions.resume(req.id),sessions.resume(req.id)]);await sessions.wait(req.id)
  const final=await sessions.get(req.id);assert.equal(final.completed,3);assert.equal(calls,4);assert.equal(final.items[0].id,firstId);assert.equal(final.items[1].attempts.length,1)
  assert.equal((await images.get(firstId)).status,'saved')
})
test('ambiguous image request stops the batch and never repeats on resume', async()=>{
  let calls=0
  const {sessions}=await fixture(async url=>{if(url.endsWith('/responses'))return plannerResponse(plan());calls++;if(calls===2)throw new Error('timeout');return output()})
  const req=input('3张');await sessions.start(req);await sessions.wait(req.id)
  assert.equal((await sessions.get(req.id)).completed,1);await assert.rejects(sessions.resume(req.id),/尚未确认/);assert.equal(calls,2)
})
test('recovering the first saved file restores its style anchor without another paid image request',async()=>{
  const requests=[]
  const fetch=async(url,options)=>{if(url.endsWith('/responses'))return plannerResponse(plan());requests.push({url,body:JSON.parse(options.body)});return output()}
  const {scope}=await fixture(fetch)
  const interruptedImages=createWebImageService(scope,{fetch,deliver:async()=>{throw new Error('simulated storage failure')}});interruptedImages.configure(key)
  const interrupted=createCreativeSession(scope,interruptedImages),req=input('3张')
  await interrupted.start(req);await interrupted.wait(req.id);const partial=await interrupted.get(req.id)
  assert.equal(partial.items[0].status,'file_ready');assert.equal(requests.length,1)
  const images=createWebImageService(scope,{fetch});images.configure(key);const resumed=createCreativeSession(scope,images)
  await resumed.resume(req.id);await resumed.wait(req.id);const done=await resumed.get(req.id)
  assert.equal(done.completed,3);assert.equal(requests.length,3);assert.equal(done.items[0].id,partial.items[0].id)
  for(const r of requests.slice(1)){assert.match(r.url,/edits$/);assert.equal(r.body.images[0].image_url,`data:image/png;base64,${encoded}`)}
})
test('stop waits for the current result, restart resumes remaining immutable IDs', async()=>{
  let release,entered;const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);let calls=0
  const fetch=async url=>{if(url.endsWith('/responses'))return plannerResponse(plan());calls++;if(calls===1){entered();await gate}return output()}
  const {scope,sessions}=await fixture(fetch),req=input('3张')
  await sessions.start(req);await started;await sessions.stop(req.id);sessions.dispose();release();await sessions.wait(req.id)
  const old=await sessions.get(req.id);assert.equal(old.completed,1);assert.equal(old.status,'paused');assert.equal(calls,1)
  const images=createWebImageService(scope,{fetch});images.configure(key);const next=createCreativeSession(scope,images)
  await next.resume(req.id);await next.wait(req.id);const done=await next.get(req.id)
  assert.equal(done.completed,3);assert.equal(calls,3);assert.deepEqual(done.items.map(i=>i.id),old.items.map(i=>i.id))
})
test('invalid plan or unsupported dimensions fail before the first image request',async()=>{
  validateImageSize('auto');validateImageSize('2048x1152');validateImageSize('1536x2048')
  assert.throws(()=>validateImageSize('5000x1000'),/未自动/);assert.throws(()=>validateImageSize('1080x1440'),/16/);assert.throws(()=>validatePlan(plan(0)))
  let calls=0;const{sessions}=await fixture(async url=>{if(url.endsWith('/responses'))return plannerResponse(plan(1,false,'5000x1000'));calls++;return output()})
  const req=input('5000x1000');await sessions.start(req);await sessions.wait(req.id);assert.equal(calls,0);assert.equal((await sessions.get(req.id)).status,'paused')
})
test('conversation history is isolated per canvas page and missing keys do not create paid work',async()=>{
  const{scope,sessions}=await fixture(async url=>url.endsWith('/responses')?plannerResponse(plan(1)):output())
  const req=input('一张');await sessions.start(req);await sessions.wait(req.id)
  assert.equal((await sessions.history('page:other')).turns.length,0)
  const empty=createCreativeSession(scope,createWebImageService(scope))
  await assert.rejects(empty.start(input('没有密钥')),/API Key/);assert.equal((await sessions.history('page:page')).turns.length,1)
})
const groupedPlan = counts => ({brief:'保持同一小怪兽角色与黑白素描画风',usePreviousStyle:false,referenceSummary:'',totalImages:counts.reduce((a,b)=>a+b,0),groups:counts.map((count,g)=>({title:`第${g+1}期`,brief:`本期主题${g+1}，连续情节`,imageCount:count,items:Array.from({length:count},(_,i)=>({prompt:`主题${g+1}独立画面${i+1}`,size:'1536x2048'}))}))})
test('5+6 logical episodes deliver one at a time, keep separate rows and resume immutable IDs after restart',async()=>{
  const requests=[];let entered,release
  const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r)
  const fetch=async(url,options)=>{
    if(url.endsWith('/responses'))return plannerResponse(groupedPlan([5,6]))
    requests.push(JSON.parse(options.body))
    if(requests.length===7){entered();await gate}
    return output()
  }
  const {scope,sessions}=await fixture(fetch),req=input('先用5张讲准备，再用6张讲进阶，两期同一角色，逐张生成')
  await sessions.start(req);await started
  const before=await sessions.get(req.id)
  assert.equal(before.completed,6)
  const saved=(await readCowartCanvasState(scope)).snapshot
  assert.equal(Object.values(saved.store).filter(s=>s.typeName==='shape'&&s.type==='image').length,6,'each completed result is already on canvas while next API request waits')
  await sessions.stop(req.id);sessions.dispose();release();await sessions.wait(req.id)
  const partial=await sessions.get(req.id);assert.equal(partial.completed,7)
  const oldIds=partial.items.map(i=>i.id)
  const images=createWebImageService(scope,{fetch});images.configure(key)
  const next=createCreativeSession(scope,images)
  await Promise.all([next.resume(req.id),next.resume(req.id)]);await next.wait(req.id)
  const done=await next.get(req.id)
  assert.equal(done.completed,11);assert.equal(requests.length,11)
  assert.deepEqual(done.items.map(i=>i.id),oldIds)
  assert.deepEqual(done.items.slice(0,7).map(i=>i.request),partial.items.slice(0,7).map(i=>i.request))
  const shapes=Object.values((await readCowartCanvasState(scope)).snapshot.store).filter(s=>s.typeName==='shape'&&s.type==='image')
  for(const [g,count] of [5,6].entries()){
    const group=shapes.filter(s=>s.meta.localCreative.webLayout.groupId===`${req.id}:group:${g}`).sort((a,b)=>a.meta.localCreative.webLayout.index-b.meta.localCreative.webLayout.index)
    assert.equal(group.length,count);assert.equal(new Set(group.map(s=>s.y)).size,1)
    assert.ok(group.every(s=>s.meta.localCreative.webLayout.columns===count))
    for(let i=1;i<count;i++)assert.ok(group[i].x>=group[i-1].x+group[i-1].props.w)
  }
  for(let i=0;i<11;i++)assert.match(requests[i].prompt,new RegExp(i<5?`主题1独立画面${i+1}`:`主题2独立画面${i-4}`))
  assert.ok(requests.slice(0,5).every(r=>!r.prompt.includes('主题2')))
  await next.resume(req.id);await next.start(req);assert.equal(requests.length,11)
})
test('six episodes of five images produce all 30 in order with six rows',async()=>{
  let calls=0
  const {scope,sessions}=await fixture(async url=>url.endsWith('/responses')?plannerResponse(groupedPlan([5,5,5,5,5,5])):(calls++,output()))
  const req=input('连续六期，每期五张，从入门到进阶讲完整的训练过程')
  await sessions.start(req);await sessions.wait(req.id)
  const done=await sessions.get(req.id);assert.equal(done.completed,30);assert.equal(calls,30)
  const shapes=Object.values((await readCowartCanvasState(scope)).snapshot.store).filter(s=>s.typeName==='shape'&&s.type==='image')
  assert.equal(shapes.length,30);assert.equal(new Set(shapes.map(s=>s.y)).size,6)
  assert.deepEqual(done.items.map(i=>i.request.webLayout.index),Array.from({length:30},(_,i)=>i%5))
})
test('a grouped planner count mismatch pauses before any image API request',async()=>{
  let calls=0;const bad=groupedPlan([5,6]);bad.groups[1].items.pop()
  const {sessions}=await fixture(async url=>url.endsWith('/responses')?plannerResponse(bad):(calls++,output()))
  const req=input('5+6张');await sessions.start(req);await sessions.wait(req.id)
  assert.equal(calls,0);assert.match((await sessions.get(req.id)).error,/数量/)
})
try { for(const c of cases){await c.run();results.push(c.name)}parentPort.postMessage({ok:true,results}) }
catch(e){parentPort.postMessage({ok:false,error:e.stack,results})}
finally{await Promise.all(dirs.map(p=>rm(p,{recursive:true,force:true})))}
