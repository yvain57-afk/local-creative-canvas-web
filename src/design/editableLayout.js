import { z } from 'zod'

const geometry = { id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), x: z.number().finite().min(-16384).max(16384), y: z.number().finite().min(-16384).max(16384), width: z.number().positive().max(16384), height: z.number().positive().max(16384) }
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export const editableLayoutSchema = z.object({ version: z.literal(1), width: z.number().int().min(16).max(8192), height: z.number().int().min(16).max(8192), background: color, layers: z.array(z.discriminatedUnion('type', [
  z.object({ ...geometry, type: z.literal('text'), text: z.string().max(5000), fontSize: z.number().min(8).max(600), fontFamily: z.enum(['system-ui','serif','sans-serif','monospace']).default('system-ui'), color, weight: z.enum(['400','600','700']).default('400') }),
  z.object({ ...geometry, type: z.literal('image'), assetUrl: z.string().regex(/^\/page-assets\/[^?#]+$/), fit: z.enum(['contain','cover']).default('contain') }),
])).max(60) })
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
export function renderEditableLayout(input) {
  const layout = editableLayoutSchema.parse(input)
  const layers = layout.layers.map(layer => {
    const style = `position:absolute;left:${layer.x}px;top:${layer.y}px;width:${layer.width}px;height:${layer.height}px;`
    return layer.type === 'text'
      ? `<div data-layer="${layer.id}" style="${style}font-family:${layer.fontFamily};font-size:${layer.fontSize}px;font-weight:${layer.weight};color:${layer.color};white-space:pre-wrap;overflow:hidden;line-height:1.2">${escape(layer.text)}</div>`
      : `<img data-layer="${layer.id}" src="${escape(layer.assetUrl)}" style="${style}object-fit:${layer.fit}" alt="">`
  }).join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local editable layout</title><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,-apple-system,sans-serif}main{position:relative;width:${layout.width}px;height:${layout.height}px;background:${layout.background};transform:scale(var(--scale,1));transform-origin:top left}</style></head><body><main>${layers}</main><script>const resize=()=>document.documentElement.style.setProperty('--scale',Math.min(innerWidth/${layout.width},innerHeight/${layout.height}));new ResizeObserver(resize).observe(document.body);resize();</script></body></html>`
}

export const LAYOUT_TEMPLATES = [
  { id:'guandan', name:'掼蛋教学', width:1080, height:1440, background:'#182735', title:'掼蛋入门\n看懂出牌规则', subtitle:'第 01 课 · 基础教学' },
  { id:'product', name:'产品宣传', width:1080, height:1350, background:'#EAE6DD', title:'产品标题', subtitle:'填写经核实的产品说明' },
  { id:'game', name:'游戏宣传', width:1920, height:1080, background:'#151A26', title:'游戏标题', subtitle:'玩法亮点 · 填写真实内容' },
]
export function layoutFromTemplate(id) {
  const t = LAYOUT_TEMPLATES.find(t=>t.id===id)
  if(!t) throw new Error('未知版式模板')
  const light = t.id === 'product'
  const geometry = layers => layers.map(layer => Object.fromEntries(Object.entries(layer).map(([k,v])=>[k, typeof v==='number' ? Math.round(v) : v])))
  return editableLayoutSchema.parse({version:1,width:t.width,height:t.height,background:t.background,layers:geometry([
    {id:'title',type:'text',x:t.width*0.08,y:t.height*0.12,width:t.width*0.84,height:t.height*0.32,text:t.title,fontSize:t.width*0.065,color:light?'#182735':'#F3EEE3',weight:'700'},
    {id:'subtitle',type:'text',x:t.width*0.08,y:t.height*0.7,width:t.width*0.84,height:t.height*0.2,text:t.subtitle,fontSize:t.width*0.027,color:light?'#3C4A51':'#C8D4DA',weight:'400'},
  ])})
}
