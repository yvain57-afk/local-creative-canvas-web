import test from 'node:test'
import assert from 'node:assert/strict'
import { nextWebImageOrigin } from '../mcp/lib/web-image-layout.mjs'
import { planSelectedImageGrid } from '../src/web/arrangeImages.js'

const overlaps = (a,b) => a.x < b.x+b.width && a.x+a.width > b.x && a.y < b.y+b.height && a.y+a.height > b.y
test('each logical series keeps all 5, 6 or 30 images on its own row',()=>{
  const occupied=[]
  for(const count of [5,6,30]){
    const groupId='series-'+count,items=[]
    for(let index=0;index<count;index++){
      const size={width:360,height:240+(index%2)*120},origin=nextWebImageOrigin({occupied,groupId,index,columns:count,...size})
      const item={...origin,...size,groupId,index};items.push(item);occupied.push(item)
    }
    assert.equal(new Set(items.map(i=>i.y)).size,1)
    assert.equal(items[0].x,0)
  }
  for(let i=0;i<occupied.length;i++)for(let j=i+1;j<occupied.length;j++)assert.ok(!overlaps(occupied[i],occupied[j]))
})
test('incremental mixed-aspect images use four aligned columns, clear rows and separate series',()=>{
  const occupied=[{x:-200,y:50,width:500,height:600}],original={...occupied[0]}
  for(let index=0;index<10;index++){
    const size={width:360,height:[240,480,360][index%3]}
    const origin=nextWebImageOrigin({occupied,groupId:'first',index,...size})
    const item={...origin,...size,groupId:'first',index}
    assert.ok(occupied.every(other=>!overlaps(item,other)));occupied.push(item)
  }
  assert.deepEqual(occupied[0],original)
  const group=occupied.slice(1)
  assert.equal(group[0].y,group[3].y);assert.equal(group[4].y,group[7].y);assert.equal(group[8].y,group[9].y)
  assert.equal(group[0].x,group[4].x);assert.equal(group[4].x,group[8].x)
  const next=nextWebImageOrigin({occupied,groupId:'next',index:0,width:360,height:240})
  assert.ok(next.y>Math.max(...occupied.map(b=>b.y+b.height)))
})
test('new results avoid a user-moved obstruction without moving existing work',()=>{
  const occupied=[{x:0,y:0,width:360,height:240,groupId:'batch',index:0},{x:400,y:0,width:360,height:1000}]
  const result=nextWebImageOrigin({occupied,groupId:'batch',index:1,width:360,height:480})
  assert.equal(result.y,0,'an obstruction must not force this series to a new row')
  assert.ok(occupied.every(other=>!overlaps({...result,width:360,height:480},other)))
  assert.throws(()=>nextWebImageOrigin({occupied,groupId:'batch',index:-1,width:360,height:480}),/排列/)
})
test('manual arrangement keeps mixed image bounds in aligned columns without resizing',()=>{
  const bounds=Array.from({length:8},(_,i)=>({x:i%2?-30:100,y:70,width:i%2?360.00000000000006:240,height:i%3?300:600}))
  const positions=planSelectedImageGrid(bounds)
  const placed=positions.map((p,i)=>({...bounds[i],...p}))
  assert.equal(positions[0].y,positions[3].y);assert.equal(positions[4].y,positions[7].y);assert.equal(positions[0].x,positions[4].x)
  for(let i=0;i<placed.length;i++)for(let j=i+1;j<placed.length;j++)assert.ok(!overlaps(placed[i],placed[j]))
})
