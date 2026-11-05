import assert from 'node:assert/strict';
import test from 'node:test';
import { editableLayoutSchema, layoutFromTemplate, renderEditableLayout } from '../src/design/editableLayout.js';
test('three templates produce independent editable Chinese text and exact target dimensions',()=>{
  for(const id of ['guandan','product','game']){
    const layout=layoutFromTemplate(id), html=renderEditableLayout(layout);
    assert.ok(layout.layers.every(l=>l.type==='text'));assert.match(html,/data-layer="title"/);
    assert.match(html,new RegExp(`width:${layout.width}px`));assert.ok(!html.includes('http://')&&!html.includes('https://'));
  }
  const g=layoutFromTemplate('guandan');assert.equal(g.width/g.height,3/4);
});
test('layer changes are local structured data and untrusted text cannot execute HTML',()=>{
  const layout=layoutFromTemplate('product');layout.layers[0].text='<script>steal()</script>';layout.layers[0].fontSize=42;layout.layers[0].x=100;
  const html=renderEditableLayout(layout);assert.ok(!html.includes('<script>steal()'));assert.ok(html.includes('&lt;script&gt;'));assert.match(html,/font-size:42px/);assert.match(html,/left:100px/);
  assert.throws(()=>editableLayoutSchema.parse({...layout,layers:[{id:'bad',type:'image',assetUrl:'https://remote/pixel',x:0,y:0,width:10,height:10}]}));
});
