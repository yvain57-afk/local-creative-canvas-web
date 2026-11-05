import { ArrowUp, Boxes, MessageCircle, FileText, ImagePlus, Scan, HelpCircle, RefreshCw, Save, X, Workflow, SlidersHorizontal, ChevronLeft } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { sendCowartFollowUpMessage } from '../cowartClient.js'
import ProductShelf from '../products/ProductShelf.jsx'
import ExternalPromptComposer from '../prompts/ExternalPromptComposer.jsx'
import CanvasNodesPanel from '../workflows/CanvasNodesPanel.jsx'
import DesignWorkbench from '../design/DesignWorkbench.jsx'
import WebImageWorkbench, { IS_WEB_APP } from '../web/WebImageWorkbench.jsx'
import SimpleCanvasTools from '../web/SimpleCanvasTools.jsx'
import { buildExternalPromptRequest } from '../prompts/externalPrompt.js'
import { getCanvasRuntime, subscribeCanvasRuntime, requestCanvasSave, requestCanvasRefresh, requestCanvasLocate } from '../runtime/canvasRuntime.js'
import { createCreativeDockSendLock, handleCreativeDockSubmitShortcut, submitCreativeDockPrompt, workspaceLayout } from './shellState.js'
import { getWorkspaceState, subscribeWorkspace, dispatchWorkspace as dispatch, updateWorkspaceGeometry } from './workspaceState.js'
import { getConnection, setConnection } from '../workflows/canvasNodeEditor.js'

const ENTRIES = [
  ['design','本地设计工作台','设计',Boxes], ['products','产品母版','产品',Boxes],
  ['prompt','套用外部提示词','提示词',FileText], ['workflow','画布节点','节点',Workflow],
  ['properties','对象属性','属性',SlidersHorizontal], ['create','描述你想生成什么','创作',MessageCircle],
  ['generation','对象生成输入','生成',ImagePlus], ['help','画布使用帮助','帮助',HelpCircle]
]
const TITLES = { design:'本地设计工作台',products:'产品母版',prompt:'套用提示词',workflow:'画布节点',properties:'对象属性',create:'创作对话',generation:'对象生成输入',help:'操作说明' }

export default function CanvasShell({ children, onProductOpen = null }) {
  const shellState = useSyncExternalStore(subscribeWorkspace, getWorkspaceState)
  const runtime = useSyncExternalStore(subscribeCanvasRuntime, getCanvasRuntime)
  const [size,setSize] = useState({width:0,height:0})
  const [stageSize,setStageSize] = useState({width:0,height:0})
  const [draft,setDraft] = useState(''), [sendState,setSendState] = useState('idle'), [liveMessage,setLiveMessage] = useState('')
  const [productContext,setProductContext] = useState(null), [isEmpty,setIsEmpty] = useState(false), [importing,setImporting] = useState(false), [workflowGoal,setWorkflowGoal] = useState('')
  const [referenceUpload,setReferenceUpload] = useState(null)
  const rootRef=useRef(null),stageRef=useRef(null),panelRef=useRef(null),fileInputRef=useRef(null),textareaRef=useRef(null),triggerRef=useRef(null),sendLockRef=useRef(createCreativeDockSendLock())
  const updateProductContext=useCallback(value=>setProductContext(value),[])
  const layout=workspaceLayout(size.width,size.height),active=shellState.activeDrawer
  const task=!IS_WEB_APP && layout.mode==='task' && Boolean(active)

  useEffect(()=>{
    const observer=new ResizeObserver(entries=>{const rect=entries[0].contentRect;setSize({width:Math.round(rect.width),height:Math.round(rect.height)})})
    observer.observe(rootRef.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    const observer=new ResizeObserver(entries=>{const {width,height}=entries[0].contentRect;setStageSize(previous=>previous.width===width&&previous.height===height?previous:{width,height})})
    observer.observe(stageRef.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    updateWorkspaceGeometry({mode:layout.mode,stageVisible:!task,width:size.width,height:size.height,panel:active,stageWidth:stageSize.width,stageHeight:stageSize.height})
    let frame
    const update=()=>{const editor=window.__cowartEditor;if(editor&&(editor.getInstanceState().isDragging||editor.getEditingShapeId())){frame=requestAnimationFrame(update);return}if(editor&&!task)editor.updateViewportScreenBounds(editor.getContainer(),false)}
    frame=requestAnimationFrame(update)
    return ()=>cancelAnimationFrame(frame)
  },[size.width,size.height,stageSize.width,stageSize.height,active,task,layout.mode])
  useEffect(()=>{const openNode=()=>{setWorkflowGoal('');dispatch({type:'open-drawer',drawer:'workflow'})};window.addEventListener('local-creative:edit-node',openNode);return()=>window.removeEventListener('local-creative:edit-node',openNode)},[])
  useEffect(()=>{let frame,dispose;const attach=()=>{const editor=window.__cowartEditor;if(!editor){frame=requestAnimationFrame(attach);return}const update=()=>setIsEmpty(editor.getCurrentPageShapes().length===0);update();dispose=editor.store.listen(update)};attach();return()=>{cancelAnimationFrame(frame);dispose?.()}},[])
  useEffect(()=>{if(task)requestAnimationFrame(()=>panelRef.current?.querySelector('button')?.focus())},[task,active])

  function closePanel(){dispatch({type:'close-all'});requestAnimationFrame(()=>triggerRef.current?.focus())}
  function openPanel(event,drawer){triggerRef.current=event.currentTarget;const willOpen=active!==drawer;dispatch({type:'toggle-drawer',drawer});if(drawer==='products'&&willOpen)onProductOpen?.()}
  async function retryRuntime(refresh=false){try{const ok=await(refresh?requestCanvasRefresh():requestCanvasSave());if(!ok)throw new Error('尚未保存成功，当前修改仍保留。请重试或导出备份。')}catch(e){setLiveMessage(e.message);setSendState('error')}}
  async function importImages(event){const files=Array.from(event.target.files||[]);event.target.value='';if(!files.length)return;setImporting(true);try{if(files.some(f=>!/^image\//.test(f.type)))throw new Error('请选择图片文件；文章和视频可直接发给 Codex。');const editor=window.__cowartEditor;if(!editor)throw new Error('画布尚未就绪');await editor.putExternalContent({type:'files',files,point:editor.getViewportPageBounds().center});editor.zoomToSelection({animation:{duration:180}});if(IS_WEB_APP){if(await requestCanvasSave({forceSnapshot:true,ensureSnapshot:true})!==true)throw new Error('图片尚未保存成功，请先重试保存');setReferenceUpload({id:crypto.randomUUID(),pageId:editor.getCurrentPageId(),shapeIds:editor.getSelectedShapes().filter(s=>s.type==='image').map(s=>s.id)})}setLiveMessage('已导入 '+files.length+' 张图片。')}catch(e){setLiveMessage(e.message);setSendState('error')}finally{setImporting(false)}}
  async function sendDraft(){if(!draft.trim())return;const pending=sendLockRef.current.run(async()=>{setSendState('sending');const result=await submitCreativeDockPrompt({draft,preparePrompt:instruction=>productContext?buildExternalPromptRequest({source:instruction,referenceMode:'product',productContext}):instruction,send:async prompt=>{if(await requestCanvasSave()!==true)throw new Error('请先重试保存画布，再发送。');return sendCowartFollowUpMessage(prompt)}});setDraft(result.draft);setSendState(result.status);setLiveMessage(result.message)});if(pending)await pending}
  function panelKeyboard(event){
    if(event.nativeEvent?.isComposing||event.isComposing||event.keyCode===229)return
    if(event.key==='Escape'){
      const more=rootRef.current?.querySelector('.lcc-global-more[open]')
      if(more){more.open=false;event.preventDefault();event.stopPropagation();return}
      if(Array.from(panelRef.current?.querySelectorAll('.lc-wf-preview,[data-lcc-popover]')||[]).some(el=>el.getClientRects().length))return
      if(document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"],[data-lcc-popover]'))return
      if(shellState.activePopover){dispatch({type:'escape'});event.preventDefault();event.stopPropagation();return}
      if(document.activeElement?.tagName==='SELECT')return
      if(getConnection()){setConnection(null);event.preventDefault();event.stopPropagation();return}
      if(window.__cowartEditor?.getEditingShapeId()){window.__cowartEditor.setEditingShape(null);event.preventDefault();event.stopPropagation();return}
      event.preventDefault();event.stopPropagation();closePanel();return
    }
    if(task&&event.key==='Tab'){const controls=Array.from(panelRef.current.querySelectorAll('button,input,select,textarea,[tabindex="0"]')).filter(e=>!e.disabled&&e.getClientRects().length);if(controls.length&&((event.shiftKey&&event.target===controls[0])||(!event.shiftKey&&event.target===controls.at(-1)))){event.preventDefault();(event.shiftKey?controls.at(-1):controls[0]).focus()}}
    handleCreativeDockSubmitShortcut(event,()=>void sendDraft(),{enabled:active==='create',textarea:textareaRef.current})
  }
  const statusLabel=runtime.status==='error'?'保存 / 同步失败':runtime.status==='saving'||runtime.status==='retrying'?'正在保存…':runtime.dirty?'有未保存修改':runtime.status==='loading'?'正在加载…':'已保存到本机'
  if(IS_WEB_APP)return <div ref={rootRef} className="cowart-shell lcc-simple-web" data-lcc-workspace data-mode="simple" aria-label="简洁图片画布"><header className="lcc-simple-header"><strong>Local Creative</strong><SimpleCanvasTools/><span role="status">{statusLabel}</span></header><div ref={stageRef} className="lcc-stage" data-lcc-stage>{children}</div><WebImageWorkbench compact active referenceUpload={referenceUpload} onImport={()=>fileInputRef.current?.click()}/><input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-label="选择导入图片" onChange={importImages}/>{(runtime.error||sendState==='error')&&<div className="lcc-simple-error" role="alert">{runtime.error||liveMessage}<button onClick={()=>void retryRuntime(runtime.operation==='refresh')}>重试{runtime.operation==='refresh'?'刷新':'保存'}</button></div>}</div>
  return <div ref={rootRef} className="cowart-shell lcc-workspace" data-lcc-workspace data-mode={layout.mode} data-task={task} data-panel-open={Boolean(active)} style={{'--lcc-panel-width':layout.panelWidth+'px','--lcc-rail-width':layout.railWidth+'px','--lcc-header-height':layout.headerHeight+'px'}} aria-label="Local Creative Canvas 工作台">
    <header className="cowart-shell-status" aria-label="项目与连接状态">
      {task?<button type="button" aria-label="返回画布" onClick={closePanel}><ChevronLeft size={17}/></button>:<span className="cowart-shell-brand-mark">LC</span>}
      <div className="cowart-shell-project"><strong>Local Creative Canvas</strong><span>{IS_WEB_APP?'网页工作台':'本地工作区'}</span></div>
      <span className="cowart-shell-connection" data-state={runtime.status} role="status" title={runtime.error||statusLabel}>{statusLabel}</span>
      <button type="button" aria-label={runtime.status==='error'?'重试保存画布':'保存画布'} onClick={()=>void retryRuntime()} disabled={runtime.status==='saving'}><Save size={16}/></button>
      <button type="button" aria-label="定位结果" title={runtime.presentationMessage||'定位已保存作品，不重新生成'} onClick={()=>{if(task)closePanel();requestAnimationFrame(()=>void requestCanvasLocate())}}><Scan size={16}/></button>
      <details className="lcc-global-more"><summary aria-label="更多工作区操作">···</summary><div><button type="button" aria-label="刷新画布" onClick={()=>void retryRuntime(true)}><RefreshCw size={16}/>刷新画布</button><button type="button" aria-label="查看全部内容" onClick={()=>window.__cowartEditor?.zoomToFit({animation:{duration:180}})}>全览</button><button type="button" aria-label="定位选中" onClick={()=>window.__cowartEditor?.zoomToSelection({animation:{duration:180}})}>定位选中</button>{runtime.presentationMessage&&<p role="status">{runtime.presentationMessage}</p>}</div></details>
    </header>
    <nav className="cowart-shell-rail" aria-label="工作台入口">
      {ENTRIES.map(([drawer,label,text,Icon])=><button type="button" key={drawer} className="cowart-shell-rail-button" aria-label={label} aria-expanded={active===drawer} data-active={active===drawer} onClick={e=>openPanel(e,drawer)}><Icon size={19}/><span>{text}</span></button>)}
      <button type="button" className="cowart-shell-rail-button" aria-label="导入图片" disabled={importing} onClick={()=>fileInputRef.current?.click()}><ImagePlus size={19}/><span>导入</span></button>
    </nav>
    <div ref={stageRef} className="lcc-stage" data-lcc-stage inert={task?true:undefined} aria-hidden={task?'true':'false'}>{children}{isEmpty&&!active&&<div className="cowart-shell-empty"><h1>从一张图开始</h1><p>把素材放上画布，保留原件继续创作。</p><button onClick={()=>fileInputRef.current?.click()}>导入第一张图片</button></div>}</div>
    <aside ref={panelRef} className="lcc-primary-panel" data-lcc-primary-panel={active||undefined} hidden={!active} aria-label={TITLES[active]||'共用操作区'} role="dialog" aria-modal={task} onKeyDownCapture={panelKeyboard} onKeyDown={e=>e.stopPropagation()} onPointerDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}>
      <header className="lcc-inspector-header"><div><small>LOCAL / {active?.toUpperCase()}</small><h2>{TITLES[active]}</h2></div><button type="button" data-lcc-critical="close" aria-label="关闭操作区" onClick={closePanel}><X size={19}/></button></header>
      <div className="lcc-panel-slot" hidden={active!=='design'}><DesignWorkbench embedded onClose={closePanel}/></div>
      <div className="lcc-panel-slot" data-product-shelf-slot hidden={active!=='products'}><ProductShelf active={active==='products'} onSelectionChange={updateProductContext}/></div>
      <div className="lcc-panel-slot" hidden={active!=='prompt'}><ExternalPromptComposer active={active==='prompt'} productContext={productContext} onClose={closePanel}/></div>
      <div className="lcc-panel-slot" hidden={active!=='workflow'}><CanvasNodesPanel active={active==='workflow'} productContext={productContext} initialGoal={workflowGoal} onClose={closePanel}/></div>
      <div className="lcc-panel-slot lcc-properties" id="lcc-properties-slot" hidden={active!=='properties'}><div id="lcc-properties-actions-slot"/></div>
      <div className="lcc-panel-slot lcc-generation" hidden={IS_WEB_APP||active!=='generation'}><p className="lcc-panel-hint">选择 AI 图片、HTML 或空 Slides 框，在这里填写。切换面板不会发送或清空草稿。</p><div id="lcc-generation-slot"/></div>
      {IS_WEB_APP&&<div className="lcc-panel-slot" hidden={!['create','generation'].includes(active)}><WebImageWorkbench active={['create','generation'].includes(active)}/></div>}
      <div className="lcc-panel-slot" hidden={active!=='help'}><div className="lcc-panel-body cowart-shell-help"><p>拖入图片，或点击「导入」。</p><p>空格拖动平移，滚轮缩放。⌘Z 撤销，⇧⌘Z 重做，Delete 删除。</p><p>全览查看所有内容；定位选中只查看所选对象，定位结果查看已保存交付。</p><p>图片、HTML 与 Slides 生成输入共用本操作区。查看版本不等于采纳。</p><p>普通面板切换保留会话草稿；设计及创作草稿在宿主关闭前请保存或复制。提示词草稿沿用本机存储。</p></div><footer className="lcc-panel-footer"><button data-lcc-critical="help-close" onClick={closePanel}>返回画布</button></footer></div>
      <div className="lcc-panel-slot" hidden={IS_WEB_APP||active!=='create'}><form className="lcc-create-form" aria-label="创作对话" onSubmit={e=>{e.preventDefault();void sendDraft()}}><div className="lcc-panel-body"><label htmlFor="cowart-shell-prompt">告诉 Codex 你想在画布上完成什么</label>{productContext&&<p data-product-context>{productContext.selection.productName} · {productContext.selection.variantName}</p>}<textarea ref={textareaRef} id="cowart-shell-prompt" value={draft} readOnly={sendState==='sending'} onChange={e=>setDraft(e.target.value)} placeholder="描述你想完成的作品…" rows={7}/><p>⌘ / Ctrl + Enter 发送；中文组词期间不发送。</p><button type="button" disabled={!draft.trim()||sendState==='sending'} onClick={()=>{setWorkflowGoal(draft.trim());dispatch({type:'open-drawer',drawer:'workflow'})}}>先做设计方案</button></div><footer className="lcc-panel-footer"><p role="status" aria-live="polite">{liveMessage}</p><button type="submit" data-lcc-critical="create-send" disabled={!draft.trim()||sendState==='sending'}><ArrowUp size={17}/>发送到 Codex</button></footer></form></div>
    </aside>
    <input ref={fileInputRef} type="file" accept="image/*" multiple hidden aria-label="选择导入图片" onChange={importImages}/>
    {(runtime.error||liveMessage||runtime.presentationMessage)&&<div className="lcc-workspace-feedback" data-state={runtime.error?'error':sendState}><details><summary role={runtime.error?'alert':'status'}>{runtime.error?'保存 / 同步失败':liveMessage||runtime.presentationMessage}</summary><p>{runtime.error||liveMessage||runtime.presentationMessage}</p>{runtime.error&&<button onClick={()=>void retryRuntime(runtime.operation==='refresh')}>重试{runtime.operation==='refresh'?'刷新':'保存'}</button>}</details></div>}
  </div>
}
