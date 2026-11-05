import { useEffect, useRef, useState } from 'react'
import { MousePointer2, Hand, Undo2, Redo2, Download, Minus, Plus, Scan, Images, LayoutGrid, FilePlus2, Pencil } from 'lucide-react'
import { downloadCowartFile, readCowartPageAsset } from '../cowartClient.js'
import { requestCanvasSave } from '../runtime/canvasRuntime.js'
import { createImageArchive, downloadArchive } from './imageArchive.js'
import { arrangeSelectedImages } from './arrangeImages.js'

export default function SimpleCanvasTools(){
  const [state,setState]=useState({pages:[],selected:0}),[error,setError]=useState(''),[downloading,setDownloading]=useState(false)
  const [pageNotice,setPageNotice]=useState(''),[pageBusy,setPageBusy]=useState(false),[renaming,setRenaming]=useState(null),pageLock=useRef(false)
  useEffect(()=>{let frame,dispose;const attach=()=>{const e=window.__cowartEditor;if(!e){frame=requestAnimationFrame(attach);return}e.user.updateUserPreferences({isSnapMode:true});const sync=()=>setState({pages:e.getPages(),page:e.getCurrentPageId(),selected:e.getSelectedShapes().filter(s=>s.type==='image').length,images:e.getCurrentPageShapes().filter(s=>s.type==='image').length});sync();dispose=e.store.listen(sync)};attach();return()=>{cancelAnimationFrame(frame);dispose?.()}},[])
  const editor=()=>window.__cowartEditor
  async function pageAction(action){
    if(pageLock.current)return
    pageLock.current=true;setPageBusy(true);setError('');setPageNotice('')
    try{if(await requestCanvasSave({ensureSnapshot:true,ensureViewState:true})!==true)throw new Error('请先保存当前画布，再操作页面');await action()}
    catch(e){setError(e.message)}finally{pageLock.current=false;setPageBusy(false)}
  }
  async function newPage(){await pageAction(async()=>{
    const e=editor(),names=new Set(e.getPages().map(p=>p.name));let n=1
    while(names.has('页面 '+n)||names.has('Page '+n))n++
    const id='page:'+crypto.randomUUID()
    e.markHistoryStoppingPoint('new-page');e.createPage({id,name:'页面 '+n})
    if(!e.getPage(id))throw new Error('未能创建页面，可能已达到画布页面数量上限')
    e.setCurrentPage(id);setRenaming(null)
    if(await requestCanvasSave({forceSnapshot:true,ensureSnapshot:true,ensureViewState:true})!==true)throw new Error('新页面尚未保存成功，请重试保存；已有页面保留')
    setPageNotice('已新建并保存空白页面；原内容仍在原页面')
  })}
  async function renamePage(event){event.preventDefault();if(!renaming)return;const name=renaming.name.trim();if(!name){setError('请输入页面名称');return}await pageAction(async()=>{
    const e=editor();if(e.getCurrentPageId()!==renaming.id)throw new Error('页面已切换，请重新选择要重命名的页面')
    e.markHistoryStoppingPoint('rename-page');e.updatePage({id:renaming.id,name})
    if(await requestCanvasSave({forceSnapshot:true,ensureSnapshot:true,ensureViewState:true})!==true)throw new Error('页面名称尚未保存，请重试保存')
    setRenaming(null)
  })}
  async function switchPage(id){await pageAction(async()=>{setRenaming(null);editor().setCurrentPage(id);if(await requestCanvasSave({ensureViewState:true})!==true)throw new Error('页面切换尚未保存，请重试')})}
  async function download(){if(downloading)return;setDownloading(true);setError('');try{
    const e=editor(),assets=e.getSelectedShapes().filter(s=>s.type==='image').map(s=>e.getAsset(s.props.assetId))
    if(!assets.length||assets.some(a=>!a))throw new Error('请先选择有效的图片')
    if(await requestCanvasSave()!==true)throw new Error('请先保存画布')
    const entries=[]
    for(const asset of assets){const src=asset.props.src;let dataUrl=src;if(!src.startsWith('data:')){const file=await readCowartPageAsset(src);dataUrl=`data:${file.mimeType};base64,${file.dataBase64}`}
      if(assets.length===1){await downloadCowartFile({dataUrl,fileName:asset.props.name||'图片.png'});return}
      if(!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl))throw new Error('图片原始数据不可用，未下载不完整的包')
      const response=await fetch(dataUrl);entries.push({name:asset.props.name||'图片.png',data:new Uint8Array(await response.arrayBuffer())})
    }
    downloadArchive(createImageArchive(entries),`Local-Creative-${assets.length}张原图.zip`)
  }catch(e){setError(e.message)}finally{setDownloading(false)}}
  function arrange(){try{arrangeSelectedImages(editor());setError('')}catch(e){setError(e.message)}}
  return <div className="lcc-simple-tools" aria-label="常用画布工具"><select aria-label="当前画布页面" value={state.page||''} disabled={pageBusy} onChange={e=>void switchPage(e.target.value)}>{state.pages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><button aria-label="新建画布页面" title="新建空白页面，保留已有画布" disabled={pageBusy} onClick={()=>void newPage()}><FilePlus2 size={17}/><span>新建</span></button><button aria-label="重命名当前页面" title="重命名当前页面" disabled={pageBusy} onClick={()=>setRenaming({id:state.page,name:editor()?.getPage(state.page)?.name||''})}><Pencil size={16}/></button>{renaming&&<form className="lcc-page-name" onSubmit={e=>void renamePage(e)}><input aria-label="页面名称" value={renaming.name} autoFocus disabled={pageBusy} onChange={e=>setRenaming({...renaming,name:e.target.value})} onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape')setRenaming(null)}}/><button type="submit" disabled={pageBusy}>保存名称</button><button type="button" disabled={pageBusy} onClick={()=>setRenaming(null)}>取消</button></form>}{[[MousePointer2,'选择',()=>editor()?.setCurrentTool('select')],[Hand,'拖动画布',()=>editor()?.setCurrentTool('hand')],[Undo2,'撤销',()=>editor()?.undo()],[Redo2,'重做',()=>editor()?.redo()],[Minus,'缩小',()=>editor()?.zoomOut()],[Plus,'放大',()=>editor()?.zoomIn()],[Scan,'全览',()=>editor()?.zoomToFit({animation:{duration:180}})]].map(([Icon,label,run])=><button key={label} aria-label={label} title={label} onClick={run}><Icon size={17}/></button>)}<button aria-label="全选本页图片" title="全选本页图片，也可按住Shift逐张选择" disabled={!state.images} onClick={()=>{const e=editor();e.setCurrentTool('select');e.select(...e.getCurrentPageShapes().filter(s=>s.type==='image').map(s=>s.id))}}><Images size={17}/></button><button aria-label="排列选中图片" title="等间距排列选中图片，可撤销" disabled={state.selected<2} onClick={arrange}><LayoutGrid size={17}/></button><button aria-label="下载选中图片" title={state.selected>1?`打包下载${state.selected}张原图（ZIP）`:'下载选中原图'} disabled={!state.selected||downloading} onClick={()=>void download()}><Download size={17}/>{state.selected>1&&<small>{state.selected}</small>}</button><span className="lcc-page-summary" role="status">{pageBusy?'正在保存页面…':pageNotice||`${state.images||0} 张图片 · 共 ${state.pages.length} 页`}</span>{downloading&&<span role="status">正在打包原图…</span>}{error&&<span role="alert">{error}</span>}</div>
}
