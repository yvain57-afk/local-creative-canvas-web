import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createImageArchive } from '../src/web/imageArchive.js'

test('ZIP round-trips Unicode filenames, duplicate names and exact original bytes through an independent ZIP reader',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lcc-zip-'))
  try{
    const entries=[{name:'棕色沙发.png',data:new Uint8Array([137,80,78,71,0,255,40])},{name:'棕色沙发.png',data:new Uint8Array([0,1,2,3,4])},{name:'../unsafe/照片.webp',data:new Uint8Array([9,8,7])}]
    const path=join(dir,'test.zip');await writeFile(path,new Uint8Array(await createImageArchive(entries).arrayBuffer()))
    const read=JSON.parse(execFileSync('python3',['-c','import zipfile,sys,json,hashlib; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([{"name":i.filename,"sha256":hashlib.sha256(z.read(i)).hexdigest()} for i in z.infolist()]))',path],{encoding:'utf8'}))
    assert.equal(read.length,3);assert.match(read[0].name,/棕色沙发.png/);assert.notEqual(read[0].name,read[1].name)
    assert.ok(read.every(e=>!e.name.includes('/')))
    assert.deepEqual(read.map(e=>e.sha256),entries.map(e=>createHash('sha256').update(e.data).digest('hex')))
    assert.throws(()=>createImageArchive([]),/数量/);assert.throws(()=>createImageArchive([{name:'bad',data:null}]),/不完整/)
  }finally{await rm(dir,{recursive:true,force:true})}
})
