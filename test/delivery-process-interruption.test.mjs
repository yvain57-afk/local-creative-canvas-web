import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const fixture=new URL('./fixtures/delivery-interruption-child.mjs',import.meta.url);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=','base64');
function message(child){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('child checkpoint timeout')),25000);child.once('message',m=>{clearTimeout(timer);resolve(m)});child.once('error',e=>{clearTimeout(timer);reject(e)})})}
async function stop(child){const closed=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await closed;}
test('real process interruption after commit preserves referenced assets and retries original IDs', {timeout:40000},async()=>{
  const projectDir=await mkdtemp(join(tmpdir(),'lcc-interruption-'));let child;
  try {
    await writeFile(join(projectDir,'source.png'),png);
    const snapshot={schema:{schemaVersion:2,sequences:{}},store:{'page:page':{id:'page:page',typeName:'page',name:'Page',index:'a1',meta:{}}}};
    // Initial snapshot is persisted by an isolated MCP process (no tldraw timers
    // are loaded into the node:test controller).
    const {Client}=await import('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
    const client=new Client({name:'process-fault',version:'1'}),transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../mcp/server.mjs',import.meta.url))]});
    try{await client.connect(transport);const r=await client.callTool({name:'save_cowart_canvas_state',arguments:{projectDir,snapshot}});assert.equal(r.isError,undefined)}finally{await client.close();await transport.close()}
    child=fork(fixture,[projectDir,'interrupt'],{stdio:['ignore','ignore','ignore','ipc']});const committed=await message(child);assert.equal(committed.committed,true);await stop(child);child=null;
    // The killed writer's lock must become stale naturally, not be force-cleared.
    await new Promise(resolve=>setTimeout(resolve,11000));
    child=fork(fixture,[projectDir,'resume'],{stdio:['ignore','ignore','ignore','ipc']});const recovered=await message(child);assert.equal(recovered.result.persistenceState,'verified');assert.equal(recovered.result.reused,true);assert.deepEqual(recovered.result.shapeIds,committed.shapeIds);assert.deepEqual(await readFile(recovered.result.assetFiles[0]),png);
    await stop(child);child=null;
  } finally {if(child)await stop(child);await rm(projectDir,{recursive:true,force:true})}
});
