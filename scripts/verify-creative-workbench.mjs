import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PNG } from 'pngjs';
import { tmpdir } from 'node:os';
const { default: playwright } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root=await realpath(fileURLToPath(new URL('..',import.meta.url)));
const base=process.env.CREATIVE_QA_DIR||join(tmpdir(),'local-creative-workbench-qa');await mkdir(base,{recursive:true});
const output=await mkdtemp(join(await realpath(base),'workbench-')),fixture=join(output,'fixture');await mkdir(fixture);
const report={environment:'development browser + actual source MCP + mocked host download transport; NOT native widget acceptance',output,checks:[],errors:[],toolCalls:[]};
const client=new Client({name:'workbench-browser-test',version:'1'}),transport=new StdioClientTransport({command:process.execPath,args:[join(root,'mcp/server.mjs')]});
const env={...process.env,COWART_PROJECT_DIR:fixture};delete env.COWART_CANVAS_DIR;
const server=spawn(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','43227','--strictPort'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
let logs='',browser;server.stdout.on('data',x=>logs+=x);server.stderr.on('data',x=>logs+=x);
const origin='http://127.0.0.1:43227';
async function until(fn){const deadline=Date.now()+15000;while(Date.now()<deadline){if(await fn())return;await new Promise(r=>setTimeout(r,80))}throw new Error('Timed out waiting for test condition')}
async function check(name,fn){await fn();report.checks.push(name);console.log(`PASS ${name}`)}
try{
  await client.connect(transport);
  await until(async()=>{if(server.exitCode!==null)throw new Error(logs);try{return(await fetch(origin)).ok}catch{return false}});
  browser=await playwright.chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>report.errors.push(e.message));
  await page.exposeFunction('__qaTool',async request=>{
    report.toolCalls.push(request.name);
    if(request.name==='download_cowart_file'){
      const path=join(output,request.arguments.fileName);const buffer=Buffer.from(request.arguments.dataUrl.split(',')[1],'base64');await writeFile(path,buffer);
      if(request.arguments.mimeType==='image/png'){const png=PNG.sync.read(buffer);report.exportDimensions={width:png.width,height:png.height}}
      return {structuredContent:{assetPath:path},content:[]};
    }
    return client.callTool({...request,arguments:{...request.arguments,projectDir:fixture}});
  });
  await page.goto(origin);await page.waitForFunction(()=>Boolean(window.__cowartEditor));
  await check('fallback route creates structured HTML through the same source MCP, not a parallel renderer',async()=>{
    await page.getByRole('button',{name:'本地设计工作台',exact:true}).click();await page.getByRole('button',{name:'创建新版式',exact:true}).click();
    await page.waitForFunction(()=>window.__cowartEditor.getCurrentPageShapes().some(s=>s.meta?.localCreative?.layout));
    const data=await page.evaluate(()=>window.__cowartEditor.getCurrentPageShapes().find(s=>s.meta?.localCreative?.layout).meta.localCreative.layout);
    assert.equal(data.width,1080);assert.equal(data.height,1440);
  });
  await page.evaluate(projectDir=>{window.openai={toolOutput:{projectDir}};window.cowartMcp={callServerTool:r=>window.__qaTool(r)}},fixture);
  await check('local title/font/position changes save independently, preserving prior HTML file',async()=>{
    await page.getByRole('textbox',{name:'title文字',exact:true}).fill('本地改字\n不重新生图');
    const titleInputs = page.locator('fieldset').first().getByRole('spinbutton');
    await titleInputs.nth(0).fill('64'); await titleInputs.nth(1).fill('110');
    await page.getByRole('button',{name:'保存调整',exact:true}).click();
    await page.waitForFunction(()=>window.__cowartEditor.getCurrentPageShapes().some(s=>s.meta?.localCreative?.layoutHistory?.length===1));
    const title = await page.evaluate(()=>window.__cowartEditor.getSelectedShapes()[0].meta.localCreative.layout.layers.find(l=>l.id==='title'));
    assert.equal(title.fontSize,64); assert.equal(title.x,110);
    await page.screenshot({path:join(output,'editable-title.png')});
  });
  await check('explicit adoption and ordered PNG export use layout target pixels without model calls',async()=>{
    await page.getByRole('button',{name:'采纳选中版本',exact:true}).click();
    await page.waitForFunction(()=>window.__cowartEditor.getSelectedShapes().some(s=>s.meta?.localCreative?.adoption==='adopted'));
    await page.getByRole('button',{name:'列入已采纳的选中项',exact:true}).click();await page.getByRole('button',{name:'按顺序导出',exact:true}).click();
    await until(()=>Boolean(report.exportDimensions));assert.deepEqual(report.exportDimensions,{width:1080,height:1440});
    assert.ok(report.toolCalls.every(n=>!n.includes('imagegen')&&!n.includes('generate')));
  });
  await check('panel remains accessible and does not create document overflow on a narrow screen',async()=>{
    await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:join(output,'narrow-panel.png')});
  });
  assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=error.stack;process.exitCode=1;console.error(error)}
finally{await browser?.close();server.kill('SIGTERM');await client.close();await transport.close();await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));await writeFile(join(output,'vite.log'),logs);console.log(`Report: ${output}`)}
