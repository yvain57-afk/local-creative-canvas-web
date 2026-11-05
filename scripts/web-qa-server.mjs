// Isolated UI fixture only. Never use this entry point for real generation.
import { createServer } from 'vite'
import { PNG } from 'pngjs'
import { mkdir, realpath, readFile, readdir } from 'node:fs/promises'
import { dirname, resolve, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { saveCowartCanvasSnapshot, readCowartCanvasState } from '../mcp/lib/canvas-storage.mjs'
import { webApiPlugin } from '../web/api-plugin.mjs'
import { createKeychainStore } from '../web/keychain-store.mjs'
const requested = process.argv[2]
if (!requested) throw new Error('A disposable QA project path is required')
await mkdir(requested, { recursive: true })
const projectDir = await realpath(requested), root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (dirname(projectDir)!==await realpath(tmpdir()) || !basename(projectDir).startsWith('local-creative-canvas-qa-')) throw new Error('QA requires a temporary local-creative-canvas-qa-* directory')
process.env.COWART_PROJECT_DIR = projectDir
delete process.env.COWART_CANVAS_DIR
delete process.env.LCC_WEB_APP
const scope = { projectDir, canvasDir: join(projectDir, 'canvas') }
if (!(await readCowartCanvasState(scope)).snapshot) await saveCowartCanvasSnapshot(scope, { schema: { schemaVersion: 2, sequences: {} }, store: { 'page:page': { id:'page:page',typeName:'page',name:'网页验收（测试图片）',index:'a1',meta:{} } } })
const image = new PNG({ width:1536,height:1024 }); image.data.fill(210)
const bytes = PNG.sync.write(image)
const planFile = process.argv.includes('--plan-file') ? resolve(process.argv[process.argv.indexOf('--plan-file')+1]) : null
if(planFile&&!planFile.startsWith(resolve(projectDir,'..')+'/'))throw new Error('Fixture plan must be in the dedicated QA directory')
const replay = planFile ? JSON.parse(await readFile(planFile,'utf8')).plan : null
let fixtureCalls=(await readdir(join(scope.canvasDir,'web-image-jobs')).catch(()=>[])).filter(n=>n.endsWith('.png')).length
const digitRows=['111101101101111','010110010010111','111001111100111','111001111001111','101101111001001','111100111001111','111100111101111','111001001001001','111101111101111','111101111001111']
function numberedFixture(index,size){
 const [width,height]=/^\d+x\d+$/.test(size||'')?size.split('x').map(Number):[1536,1024]
 const png=new PNG({width,height})
 for(let i=0;i<png.data.length;i+=4){png.data[i]=190+index*3%45;png.data[i+1]=195+index*7%40;png.data[i+2]=185+index*5%50;png.data[i+3]=255}
 for(const [d,n]of String(index).split('').entries())for(let y=0;y<5;y++)for(let x=0;x<3;x++)if(digitRows[Number(n)][y*3+x]==='1')for(let yy=0;yy<55;yy++)for(let xx=0;xx<55;xx++){
 const i=((340+y*55+yy)*png.width+480+d*230+x*55+xx)*4;png.data[i]=55;png.data[i+1]=60;png.data[i+2]=65
 }
 return PNG.sync.write(png)
}
async function fixtureFetch(url, options) {
  if (url.endsWith('/responses')) {
    const request = JSON.parse(options.body), content = request.input.at(-1).content
    const context = JSON.parse(Array.isArray(content)?content.find(c=>c.type==='input_text').text:content)
    const images = Array.isArray(content)?content.filter(c=>c.type==='input_image'):[]
    if(request.text.format.name==='reference_analysis')return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:`测试识别：已接收${images.length}张原始参考图片，可见图形、颜色与构图（本地夹具返回）`,descriptions:images.map((_,i)=>`参考图${i+1}：测试图形图片`)})}]}]}))
    if(replay)return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...replay,groups:replay.groups.map((group,g)=>({...group,items:replay.items.filter(i=>i.groupIndex===g).map(({prompt,size})=>({prompt,size}))}))})}]}]}))
    const continuation = context.history.length > 0 && /继续|再来/.test(context.request)
    const count = Number(context.request.match(/(\d+)张/)?.[1] || 1)
    const brief = continuation ? context.history.at(-1).brief : context.request
    const size = /3:4/.test(brief) ? '1536x2048' : /16:9/.test(brief) ? '2048x1152' : 'auto'
    const plan = { brief, usePreviousStyle: continuation, referenceSummary:images.length?`测试识别：根据${images.length}张参考图片和提示词创作`:'', items: Array.from({ length:count }, (_,i)=>({ prompt:`${brief} · 测试图片第${i+1}张`, size })) }
    return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(plan)}]}]}))
  }
  if(replay)await new Promise(resolve=>setTimeout(resolve,1200))
  const fixtureBytes=replay?numberedFixture(++fixtureCalls,JSON.parse(options.body).size):bytes
  return new Response(JSON.stringify({data:[{b64_json:fixtureBytes.toString('base64')}],usage:{total_tokens:0}}),{headers:{'x-request-id':'fixture-not-a-real-api-request'}})
}
const credentialStore = process.argv.includes('--keychain-test') ? createKeychainStore(projectDir, { service:'com.yvainair.local-creative-canvas.qa-reconnect' }) : undefined
const server = await createServer({ root, cacheDir:join(projectDir,'.cache/vite-qa'), configFile:resolve(root,'vite.config.js'), define:{__LCC_WEB_APP__:'true'}, plugins:[webApiPlugin(scope,{testLabel:'测试环境 · 图片是本地夹具，未调用真实 API',fetch:fixtureFetch,credentialStore})], server:{host:'127.0.0.1',port:43219,strictPort:true} })
await server.listen(); console.log('UI fixture: http://127.0.0.1:43219/')
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void server.close().then(()=>process.exit(0)))
