import { parentPort } from 'node:worker_threads'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { saveCowartCanvasSnapshot, readCowartCanvasState } from '../../mcp/lib/canvas-storage.mjs'
import { insertLocalCreativeImageBatch } from '../../mcp/lib/image-batch.mjs'

const dir = await mkdtemp(join(tmpdir(), 'lcc-canvas-http-'))
let server
try {
  process.env.COWART_PROJECT_DIR = dir
  delete process.env.COWART_CANVAS_DIR
  delete process.env.LCC_WEB_APP
  const scope = { projectDir: dir, canvasDir: join(dir, 'canvas') }
  const page = (id, index) => ({ id, typeName:'page', name:id, index, meta:{} })
  await saveCowartCanvasSnapshot(scope, { schema:{schemaVersion:2,sequences:{}},store:{'page:page':page('page:page','a1'),'page:second':page('page:second','a2')} })
  const imagePath = join(dir,'original.png')
  await writeFile(imagePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  await insertLocalCreativeImageBatch({ ...scope, pageId:'page:page', images:[{imagePath}] })
  const original = (await readCowartCanvasState(scope)).snapshot
  const image = Object.values(original.store).find(r => r.typeName==='shape' && r.type==='image')
  assert.ok(image, 'real image fixture exists')
  const routes = new Map()
  server = createServer((req,res) => routes.get(req.url)?.(req,res))
  const config = (await import('../../vite.config.js')).default
  config.plugins.find(p=>p.name==='cowart-canvas-storage').configureServer({httpServer:server,middlewares:{use:(route,handler)=>{if(typeof route==='string')routes.set(route,handler)}}})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const endpoint = `http://127.0.0.1:${server.address().port}/api/canvas`
  const put = async body => (await fetch(endpoint,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json()
  const stale = structuredClone(original); delete stale.store['page:second']
  assert.equal((await put(stale)).ok, false, 'legacy stale client must not erase a newer empty page')
  assert.ok((await readCowartCanvasState(scope)).snapshot.store['page:second'])
  const missing = structuredClone(original); delete missing.store[image.id]
  assert.equal((await put(missing)).ok, false, 'unacknowledged image omission must be blocked')
  assert.ok((await readCowartCanvasState(scope)).snapshot.store[image.id])
  const renamed = structuredClone(original); renamed.store['page:second'].name='Renamed'
  globalThis.window = { fetch:(_url,options)=>fetch(endpoint,options) }
  const { saveCowartCanvasSnapshot: saveClient } = await import('../../src/cowartClient.js')
  assert.equal((await saveClient(renamed,{protectImageRecords:true})).ok,true)
  assert.equal((await readCowartCanvasState(scope)).snapshot.store['page:second'].name,'Renamed')
  const deleted = structuredClone(renamed); delete deleted.store[image.id]
  assert.equal((await saveClient(deleted,{protectImageRecords:true,acknowledgedImageShapeDeletes:[image.id]})).ok,true)
  assert.equal((await readCowartCanvasState(scope)).snapshot.store[image.id],undefined)
  parentPort.postMessage({ok:true})
} catch(error) { parentPort.postMessage({ok:false,error:error.stack}) }
finally { if(server)await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true}) }
