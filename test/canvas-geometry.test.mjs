import assert from 'node:assert/strict';
import test from 'node:test';
import { shapePageBounds, pageIdForRecord } from '../mcp/lib/canvas-geometry.mjs';
test('nested rotations produce real page coordinates instead of translating local rectangles only',()=>{
  const store={'page:a':{id:'page:a',typeName:'page'},frame:{id:'frame',typeName:'shape',x:100,y:200,rotation:Math.PI/2,parentId:'page:a',props:{w:100,h:100}},child:{id:'child',typeName:'shape',x:10,y:20,rotation:Math.PI/2,parentId:'frame',props:{w:30,h:40}}};
  const b=shapePageBounds(store,store.child);assert.ok(Math.abs(b.x-50)<1e-9);assert.ok(Math.abs(b.y-170)<1e-9);assert.ok(Math.abs(b.width-30)<1e-9);assert.ok(Math.abs(b.height-40)<1e-9);assert.equal(pageIdForRecord(store,'child'),'page:a');
});
