import { useEffect, useRef, useState } from 'react'
import { canvasSessionId } from '../cowartClient.js'
import { requestCanvasSave, requestCanvasRefresh, requestCanvasLocate } from '../runtime/canvasRuntime.js'
import './webWorkbench.css'

export const IS_WEB_APP = typeof __LCC_WEB_APP__ !== 'undefined' && __LCC_WEB_APP__
async function api(path, body) {
  const response = await fetch('/api/web-images' + path, { signal: AbortSignal.timeout(path === '/connect' || path === '/references/analyze' ? 150000 : 30000), ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  const data = await response.json()
  if (!response.ok) { const error = new Error(data.error || `请求失败 ${response.status}`); error.status = response.status; throw error }
  return data
}
const running = job => job && ['planning', 'generating'].includes(job.status)
const label = job => {
  if (!job) return '⌘ / Ctrl + Enter 生成'
  if (job.status === 'planning') return '正在理解整组要求与分期顺序…'
  if (job.status === 'saved') return `已完成 ${job.completed}/${job.total} 张 · 已加入画布`
  if (job.status !== 'generating') return `已完成 ${job.completed || 0}/${job.total || '?'} 张 · 已暂停`
  const next=job.items?.find(i=>i.status!=='saved'),group=job.plan?.groups?.[next?.groupIndex]
  return `已加入画布 ${job.completed}/${job.total} 张 · ${group ? `${group.title} 第${next.position+1}/${group.imageCount}张` : '正在生成'}`
}
const draftKey = pageId => `lcc-creative-draft:${location.origin}:${pageId}`
const referenceKey = pageId => draftKey(pageId) + ':references'
export default function WebImageWorkbench({ active, onImport, referenceUpload }) {
  const [config, setConfig] = useState(null), [key, setKey] = useState(''), [prompt, setPrompt] = useState(''), [mode, setMode] = useState('create')
  const [job, setJob] = useState(null), [turns, setTurns] = useState([]), [message, setMessage] = useState(''), [busy, setBusy] = useState(false)
  const [source, setSource] = useState(null), [pageId, setPageId] = useState(null), [loading, setLoading] = useState(true)
  const [references,setReferences] = useState([]), [selectedImages,setSelectedImages] = useState([]), [analysis,setAnalysis] = useState(null)
  const referencesRef = useRef([])
  const lock = useRef(false), refreshed = useRef(''), pageRef = useRef(null), historyVersion = useRef(0)
  useEffect(() => { if (active) void api('/status').then(setConfig).catch(e => setMessage(e.message)) }, [active])
  useEffect(() => {
    let frame, unsubscribe
    function attach() {
      const editor = window.__cowartEditor
      if (!editor) { frame = requestAnimationFrame(attach); return }
      const update = () => {
        const id = editor.getCurrentPageId()
        if (id !== pageRef.current) {
          pageRef.current = id; setPageId(id); setLoading(true); setJob(null); setTurns([]); setMessage(''); setAnalysis(null); setPrompt(localStorage.getItem(draftKey(id)) || '')
          let saved; try { saved=JSON.parse(localStorage.getItem(referenceKey(id))||'null') } catch { saved=null }
          const ids=Array.isArray(saved?.ids)?saved.ids.filter(id=>typeof id==='string'):[]
          referencesRef.current=ids;setReferences(ids);setMode(saved?.mode==='edit'?'edit':'create')
        }
        const s = editor.getOnlySelectedShape()
        setSource(s?.type === 'image' ? { id: s.id, label: s.props.altText || '选中图片' } : null)
        setSelectedImages(editor.getSelectedShapes().filter(s=>s.type==='image').map(s=>s.id))
      }
      update(); unsubscribe = editor.store.listen(update)
    }
    attach(); return () => { cancelAnimationFrame(frame); unsubscribe?.() }
  }, [])
  async function sync(id) {
    const version = ++historyVersion.current
    const history = await api('/conversation?pageId=' + encodeURIComponent(id))
    if (pageRef.current !== id || version !== historyVersion.current) return
    setTurns(history.turns); setJob(history.turns.at(-1) || null); setLoading(false)
  }
  useEffect(() => { if (active && pageId) void sync(pageId).catch(e => { if (pageRef.current === pageId) { setMessage(e.message); setLoading(false) } }) }, [active, pageId])
  function changePrompt(value) { setPrompt(value); if (pageId) localStorage.setItem(draftKey(pageId), value) }
  function attachReferences(ids,nextMode='create') {
    const unique=[...new Set(ids)];referencesRef.current=unique;setReferences(unique);setAnalysis(null);setMode(nextMode)
    if(pageRef.current)localStorage.setItem(referenceKey(pageRef.current),JSON.stringify({ids:unique,mode:nextMode}))
  }
  useEffect(()=>{if(referenceUpload?.pageId===pageRef.current)attachReferences([...referencesRef.current,...referenceUpload.shapeIds],referencesRef.current.length?mode:'create')},[referenceUpload?.id])
  function changeMode(nextMode){setMode(nextMode);if(pageId)localStorage.setItem(referenceKey(pageId),JSON.stringify({ids:references,mode:nextMode}))}
  async function recognize(){await run(async()=>{
    if(await requestCanvasSave({ensureSnapshot:true})!==true)throw new Error('请先保存参考图片')
    const id=pageRef.current,ids=[...referencesRef.current],result=await api('/references/analyze',{pageId:id,shapeIds:ids})
    if(pageRef.current===id&&JSON.stringify(referencesRef.current)===JSON.stringify(ids))setAnalysis(result)
  })}
  useEffect(() => {
    if (!running(job)) return
    const id = pageId
    const timer = setTimeout(() => { void api('/batches/' + job.id).then(next => {
      if (pageRef.current !== id) return
      setJob(next); setTurns(old => old.map(t => t.id === next.id ? next : t))
    }).catch(e => { if (pageRef.current === id) setMessage(e.message + '；点击核对状态，不要重复提交。') }) }, 1200)
    return () => clearTimeout(timer)
  }, [job, pageId])
  useEffect(() => {
    if (!job?.completed || refreshed.current === `${job.id}:${job.completed}`) return
    refreshed.current = `${job.id}:${job.completed}`
    void requestCanvasRefresh().then(ok => { if (!ok) setMessage('结果已保存，请刷新画布；无需重新生成。') })
  }, [job?.id, job?.completed])
  async function run(action) {
    if (lock.current) return
    lock.current = true; setBusy(true); setMessage('')
    try { await action() } catch (error) { setMessage(error.message) }
    finally { lock.current = false; setBusy(false) }
  }
  async function generate() {
    await run(async () => {
      const id = pageRef.current
      if (await requestCanvasSave({ ensureSnapshot: true }) !== true) throw new Error('请先保存画布再生成')
      if (pageRef.current !== id) throw new Error('页面已切换，请在当前页面重新提交创作要求')
      if (mode === 'edit' && !references.length && !source) throw new Error('请先上传或选择一张原图')
      const request = { id: 'batch-' + crypto.randomUUID(), prompt: prompt.trim(), mode, pageId: id, referenceShapeIds: references, sourceShapeId: mode === 'edit' ? references[0] || source?.id : null, originSessionId: canvasSessionId }
      const pending = { id: request.id, input: request, status: 'planning', completed: 0, total: 0, items: [] }
      setJob(pending)
      try {
        const accepted = await api('/batches', request)
        if (pageRef.current === id) { setJob(accepted); setTurns(old => [...old, accepted]); changePrompt('') }
      } catch (error) {
        if (pageRef.current === id) setJob({ ...pending, status: error.status && error.status < 500 ? 'rejected' : 'unknown', error: error.message })
        throw error
      }
    })
  }
  const working = running(job), disabled = busy || working || loading || job?.status === 'unknown'
  const unknown = job?.items?.some(i => ['unknown', 'generating', 'saving'].includes(i.status))
  const warning = job?.items?.find(i => i.job?.warning)?.job.warning
  const missingReference=references.some(id=>window.__cowartEditor?.getShape(id)?.type!=='image')
  const referenceSummary=analysis?.summary||(JSON.stringify(job?.input?.referenceShapeIds)===JSON.stringify(references)?job?.plan?.referenceSummary:null)
  return <section className="lcc-simple-composer" aria-label="图片创作">
    {!!job?.plan?.groups?.length&&<details className="lcc-batch-plan" aria-label="本轮分组清单"><summary>{job.plan.groups.length}组 · 共{job.total}张 · 每组一行</summary><div>{job.plan.groups.map((group,index)=>{
      const items=job.items.filter(i=>i.groupIndex===index),completed=items.filter(i=>i.status==='saved').length
      return <article key={index}><strong>{group.title} · {completed}/{group.imageCount}张 · 一行{group.imageCount}张</strong><p>{group.brief}</p><ol>{items.map(i=><li key={i.id}><span>{i.status==='saved'?'已入画布':i.status==='file_ready'?'已落盘待入库':['generating','saving'].includes(i.status)?'进行中':i.status==='unknown'?'待核对':i.status==='failed'?'失败':'待生成'}</span> {i.prompt}</li>)}</ol></article>
    })}</div></details>}
    {turns.length > 0 && <details className="lcc-creative-history"><summary>本页创作记录 · {turns.length} 轮</summary><div>{turns.map(t => <article key={t.id}><p>{t.input.prompt}</p><small>{label(t)}</small>{t.status==='paused'&&t.id!==job?.id&&<button disabled={disabled} onClick={()=>void run(async()=>setJob(await api('/batches/'+t.id)))}>查看未完成项</button>}</article>)}</div></details>}
    {references.length>0&&<div className="lcc-reference-panel" aria-label="已附加参考图"><div className="lcc-reference-images">{references.map((id,index)=>{const shape=window.__cowartEditor?.getShape(id),asset=shape&&window.__cowartEditor.getAsset(shape.props.assetId);return <div key={id} className="lcc-reference-item"><img src={'/api/web-images/reference-image?pageId='+encodeURIComponent(pageId)+'&shapeId='+encodeURIComponent(id)} alt={`参考图 ${index+1}`} onError={e=>{e.currentTarget.style.visibility='hidden'}}/><span title={asset?.props.name}>{index+1}</span><button aria-label={`移除参考图 ${index+1}`} disabled={disabled} onClick={()=>attachReferences(references.filter(r=>r!==id),references.length>1?mode:'create')}>×</button></div>})}</div><div className="lcc-reference-actions"><button aria-pressed={mode==='create'} disabled={disabled} onClick={()=>changeMode('create')}>参考生成新图</button><button aria-pressed={mode==='edit'} disabled={disabled} onClick={()=>changeMode('edit')}>{references.length>1?'修改图1，其余作参考':'修改原图'}</button><button disabled={disabled||!config?.configured||missingReference} onClick={()=>void recognize()}>识别图片</button><button disabled={disabled} onClick={()=>attachReferences([])}>清除参考</button></div>{missingReference&&<p role="alert">有参考图已被删除，请移除或重新上传。</p>}{referenceSummary&&<details className="lcc-reference-summary" open><summary>图片识别结果</summary><p>{referenceSummary}</p></details>}</div>}
    <div className="lcc-simple-prompt"><textarea aria-label="API 图片要求" rows={2} value={prompt} disabled={disabled} onChange={e=>changePrompt(e.target.value)} placeholder={mode==='edit'?'描述怎样修改原图，例如“把沙发改成棕色皮质，保持房间不变”…':references.length?'结合参考图描述新图片，也可以直接说张数和比例…':'描述整组创意，例如“第一期5张讲准备，第二期6张讲练习，保持同一风格”…'} onKeyDown={e=>{e.stopPropagation();if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing&&!e.repeat&&prompt.trim()&&config?.configured&&!disabled&&!missingReference){e.preventDefault();void generate()}}}/><button className="lcc-simple-send" disabled={disabled||!config?.configured||!prompt.trim()||missingReference||job?.status==='unknown'||(mode==='edit'&&!references.length&&!source)} onClick={()=>void generate()}>{working?'创作中…':'生成'}</button></div>
    <div className="lcc-simple-options"><button onClick={onImport} disabled={disabled}>＋ 上传参考图</button>{selectedImages.length>0&&<button disabled={disabled} onClick={()=>attachReferences([...references,...selectedImages])}>选中图片作参考</button>}{source&&!references.length&&<button onClick={()=>attachReferences([source.id],'edit')} disabled={disabled}>修改选中图片</button>}
      <span className="lcc-simple-hint" role="status">{message||job?.error||(loading?'正在读取本页创作记录…':config?.configured===false?'API 未连接，请在设置中连接；保存后重启可自动恢复':label(job))}{warning&&<span> · {warning}</span>}</span>
      {!!job?.completed&&<button onClick={()=>void requestCanvasLocate()}>查看结果</button>}
      {working&&<button disabled={busy||job.stopRequested} onClick={()=>void run(async()=>setJob(await api('/batches/'+job.id+'/stop',{})))}>{job.stopRequested?'正在停止后续…':'停止后续'}</button>}
      {job&&['planning','generating','paused','unknown'].includes(job.status)&&<button disabled={busy} onClick={()=>void run(async()=>{const current=await api('/batches/'+job.id);setJob(current);setTurns(old=>old.map(t=>t.id===current.id?current:t))})}>核对状态</button>}
      {job?.status==='paused'&&!unknown&&<button disabled={busy||!config?.configured} onClick={()=>void run(async()=>setJob(await api('/batches/'+job.id+'/resume',{})))}>继续未完成项</button>}
      <details className="lcc-simple-settings"><summary aria-label="API 设置">设置</summary><div><label>API Key<input aria-label="OpenAI API Key" type="password" autoComplete="off" value={key} onChange={e=>setKey(e.target.value)} placeholder={config?.configured?'已配置；留空保持不变':'sk-…'}/></label><button disabled={busy||!key.trim()} onClick={()=>void run(async()=>{const next=await api('/connect',{apiKey:key.trim()});setConfig(next);setKey('');setMessage(next.credentialSaved?'API 已连接，重启后会自动恢复':'API 已连接（本次会话）')})}>保存密钥</button><p>{config?.credentialError||(config?.credentialSaved?'已保存到本机钥匙串，重启后自动连接':config?.configured?'API 已配置':config?.credentialStorage==='keychain'?'连接后保存到本机钥匙串，重启后自动连接':'请先配置 API Key')} · 创作记录保存在本页</p></div></details>
    </div>
    {config?.testLabel&&<small>{config.testLabel}</small>}
  </section>
}
