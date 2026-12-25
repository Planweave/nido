import {taskCatalog} from './task-components.js'
import {permission,allowModels} from './ai-settings.js'
import {renderMarkdown} from './markdown.js'

// The standalone desktop demo has no daemon bundle. Keep the native views usable there.
const runtime = await (typeof document === 'undefined'
  ? import('./vendor/a2ui-node.js')
  : import('./vendor/a2ui.js').catch(() => null))
const hiveCatalog = runtime && taskCatalog(runtime)
const basic = runtime?.basicCatalog
runtime?.setMarkdownRenderer(renderMarkdown)
const id = v => typeof v === 'string' && /^[A-Za-z_]\w{0,79}$/.test(v)
const keys = (x, fields) => Object.keys(x).every(k => fields.includes(k))

// Catalog schemas validate shape. Hive accepts only literal values, static children and select events.
export function validateComponent(c) {
  if (!runtime || !id(c?.id) || typeof c.component !== 'string') return false
  const {id: key, component, '@catalogId': owner, ...props} = c
  if (owner === hiveCatalog.id) {
    if (!hiveCatalog.components.get(component)?.schema.safeParse(props).success) return false
    if (component === 'HiveOptions') return !(props.review && (props.multiple || props.questions)) && props.choices.every(value => value.trim()) &&
      (!props.questions || props.questions.every(q => q.question.trim() && q.choices.every(value => value.trim()) &&
        Number.isInteger(q.recommended) && q.recommended >= 0 && q.recommended < q.choices.length))
    if (component === 'HiveLog') return props.items.every(row => ['tokens','input','cached','output'].every(k =>
      row[k] == null || Number.isSafeInteger(row[k]) && row[k] >= 0))
    return true
  }
  if (owner !== undefined || !['Text','Column','Row','List','Button'].includes(component)) return false
  if (!basic.components.get(component)?.schema.safeParse(props).success) return false
  if (component === 'Text') return keys(props,['text','variant']) && typeof props.text === 'string' && props.text.length <= 8000 && (!props.variant || props.variant === 'caption')
  if (component !== 'Button') return keys(props,['children']) && Array.isArray(props.children) && props.children.every(id)
  const event = props.action?.event
  return keys(props,['child','action']) && id(props.child) && event?.name === 'select' && keys(props.action,['event']) &&
    keys(event,['name','context']) && Number.isSafeInteger(event.context?.index) && keys(event.context,['index'])
}
export const actionMessage=(surfaceId,sourceComponentId,name,context,timestamp=new Date().toISOString())=>({version:'1.0',action:{name,surfaceId,sourceComponentId,timestamp,context}})

function checkMessage(message, surfaceId, revision) {
  const type = Object.keys(message).find(key => key !== 'version')
  const data = message[type]
  if (Object.keys(message).length !== 2 || message.version !== '1.0' || data?.surfaceId !== surfaceId) throw Error('INVALID_MESSAGE')
  switch (type) {
    case 'createSurface': if (data.catalogId === basic.id && keys(data,['surfaceId','catalogId'])) return; break
    case 'deleteSurface': if (keys(data,['surfaceId'])) return; break
    case 'updateDataModel': if (data.path === '/revision' && data.value === revision && keys(data,['surfaceId','path','value'])) return; break
    case 'updateComponents': {
      const list = data.components
      if (!keys(data,['surfaceId','components']) || !Array.isArray(list) || !list.length || list.length > 100 ||
          !list.every(validateComponent) || new Set(list.map(c => c.id)).size !== list.length) throw Error('INVALID_COMPONENT')
      return
    }
  }
  throw Error('INVALID_MESSAGE')
}
function checkTree(components) {
  const seen = new Set()
  function visit(key, depth) {
    const c = components.get(key)
    if (!c || depth > 12 || seen.has(key)) throw Error('INVALID_TREE')
    if (c.component === 'Button' && components.get(c.child)?.component !== 'Text') throw Error('INVALID_TREE')
    seen.add(key)
    for (const child of c.children ?? (c.child ? [c.child] : [])) visit(child, depth + 1)
  }
  visit('root', 1)
  if (seen.size !== components.size) throw Error('INVALID_TREE')
}
export function decode(frame, previous) {
  const {surfaceId, revision, base, messages} = frame
  if (!runtime || typeof surfaceId !== 'string' || !surfaceId || !Number.isSafeInteger(revision) || revision <= 0 ||
      !Number.isSafeInteger(base) || base < 0 || !Array.isArray(messages) || messages.length > 100 || JSON.stringify(frame).length > 360000) throw Error('INVALID_FRAME')
  if (previous?.surfaceId === surfaceId && previous.revision >= revision) return previous
  if (base !== 0 && (previous?.surfaceId !== surfaceId || base !== previous.revision)) throw Error('GAP')
  if (!messages.length || base >= revision || (!base && !messages[0].createSurface)) throw Error('INVALID_FRAME')
  for (const [index, message] of messages.entries()) {
    checkMessage(message, surfaceId, revision)
    if (message.deleteSurface && index !== messages.length - 1) throw Error('INVALID_MESSAGE')
    if (message.createSurface && (base || index)) throw Error('INVALID_MESSAGE')
  }
  // Stage deltas on an independent processor. A bad frame cannot change a mounted control.
  const components = new Map()
  const state = {surfaceId, revision, base, components}
  const processor = new runtime.MessageProcessor([basic, hiveCatalog], action => {
    const c = components.get(action.sourceComponentId)
    if (c && action.surfaceId === surfaceId && action.name === 'select') return state.choose?.(c, action.context)
  }, {validationConfig: runtime.STRICT_VALIDATION})
  try {
    if (base && previous.components.size) processor.processMessages([
      {version:'1.0', createSurface:{surfaceId, catalogId:basic.id}},
      {version:'1.0', updateComponents:{surfaceId, components:[...previous.components.values()]}},
    ])
    processor.processMessages(messages)
    const surface = processor.getSurface(surfaceId)
    if (surface) {
      for (const [id, model] of surface.componentsModel.entries) {
        const owner = model.catalog.id === hiveCatalog.id ? {'@catalogId':hiveCatalog.id} : {}
        components.set(id, {id, component:model.type, ...owner, ...model.properties})
        if (components.size > 100) throw Error('INVALID_COMPONENT')
      }
      checkTree(components)
      if (JSON.stringify([...components.values()]).length > 360000) throw Error('INVALID_FRAME')
    } else if (!messages.at(-1).deleteSurface) throw Error('INVALID_FRAME')
    state.processor = processor
    return state
  } catch (error) {
    processor.dispose()
    throw error
  }
}
export function renderFrame(el, state, choose) {
  const previous = el.state
  state.choose = (c, context) => {
    if (el.state === state && el.isConnected) return choose?.(c, context)
  }
  el.state = state
  if (!state.components.size) el.replaceChildren()
  else {
    // Retain Lit's DOM for the same logical controls (including selection and IME state).
    const reuse = state.base && previous?.surfaceId === state.surfaceId &&
      JSON.stringify(previous.components.get('root')) === JSON.stringify(state.components.get('root')) &&
      [...state.components.values()].every(c => c.component !== 'HiveOptions' ||
        JSON.stringify(previous.components.get(c.id)) === JSON.stringify(c))
    const view = reuse && el.firstElementChild instanceof runtime.A2uiSurface ? el.firstElementChild : document.createElement('a2ui-surface')
    view.surface = state.processor.getSurface(state.surfaceId)
    if (view.parentNode !== el) el.replaceChildren(view)
  }
  if (previous && previous !== state) previous.processor.dispose()
}
async function send(el,service,c,context,apply){
  const state=el.state
  if(!state||el.pending||!el.isConnected)return
  el.pending=true
  const notice=el.parentElement.querySelector('[data-surface-error]')
  try{
    if(notice)notice.textContent=''
    const result=await service.surfaceAction({requestId:crypto.randomUUID(),revision:state.revision,message:actionMessage(state.surfaceId,c.id,'select',context)})
    if(!el.isConnected || state!==el.state)throw Error('STALE_SURFACE')
    await apply(result)
    if (result.kind==='fill' && (c.questions || c.editable || c.mode==='edit')) {
      const widget=el.querySelector(`[data-a2ui-id="${c.id}"]`)
      widget?.applied?.(result.value)
    }
  }catch(e){
    if(notice)notice.textContent=e.message==='STALE_SURFACE'?'内容已更新，请核对最新步骤。':e.message||'操作未完成，请重试。'
  }finally{el.pending=false}
}
// Outside the protocol tree: generated components can never trigger cancellation.
function nativeStops(el,service,query,ids){
  const parent=el.parentElement?.querySelector('[data-native-stops]')
  if(!parent||!service.stopModelCall||!Array.isArray(ids))return
  const stamp=JSON.stringify(ids)
  if(parent.dataset.ids===stamp)return
  parent.dataset.ids=stamp
  parent.replaceChildren(...ids.map((callId,index)=>{
    const button=document.createElement('button')
    button.type='button';button.className='btn'
    button.textContent=ids.length===1?'停止本次模型调用':`停止调用 ${index+1}`
    button.onclick=async()=>{
      if(!await permission('只停止这次调用，已发送的材料无法撤回，已产生的费用可能仍会计入。'))return
      if(!button.isConnected)return
      button.disabled=true
      try{await service.stopModelCall({...query,callId});button.textContent='已请求停止'}
      catch{button.textContent='调用已变化，请刷新核对'}
    }
    return button
  }))
}
export async function syncSurface(el,service,apply){
  if(!el||!service?.surface||el.loading||el.pending)return
  el.loading=true
  try{
    const query=el.dataset.plan?{planId:el.dataset.plan}:{requestId:el.dataset.request}
    const expected=query.planId??'planning-'+query.requestId
    let frame=await service.surface({...query,sinceRevision:el.state?.revision})
    const revision=el.dataset.revision??el.dataset.draft
    if(revision && String(frame.planRevision)!==revision)throw Error('STALE_SURFACE')
    let next
    try{next=decode(frame,el.state)}catch(e){if(e.message!=='GAP')throw e;const full=await service.surface(query);if(revision&&String(full.planRevision)!==revision)throw Error('STALE_SURFACE');frame=full;next=decode(full)}
    if(next.surfaceId!==expected)throw Error('INVALID_SURFACE')
    if(el.isConnected)nativeStops(el,service,query,frame.activeCalls)
    if(el.isConnected&&next!==el.state){
      renderFrame(el,next,(c,context)=>send(el,service,c,context,apply))
      el.dataset.ready=next.components.size?'yes':'no'
    }
  }catch{
    el.dataset.ready='no';el.replaceChildren();el.state?.processor.dispose();el.state=null
    nativeStops(el,service,null,[])
  }finally{el.loading=false}
}
function append(input,value){
  const next=[input.value,value].filter(Boolean).join('\n')
  if(next.length>input.maxLength)throw Error('内容过长，请先精简输入。')
  input.value=next;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus()
}
export function attachChat(el,service,input){
  if(!el||!input)return
  const answer=el.querySelector('[role=status]'),button=el.querySelector('button')
  button.onclick=async()=>{
    const text=input.value.trim();if(!text)return input.focus()
    button.disabled=true
    try{
      const preview=await service.previewRoute(),r=preview.resolved.find(x=>x.purpose==='chat')
      if(r.error)throw Error('请先在设置中分配对话模型')
      if(!await allowModels([r],'只发送本次输入框中的文字，不发送附件。') || !el.isConnected)return
      answer.textContent='正在回答…'
      const frame=await service.chat({text,revision:preview.revision})
      try{renderFrame(answer,decode(frame),(c,context)=>send(answer,service,c,context,({value})=>append(input,value)))}
      catch{answer.textContent=frame.fallback||'无法显示回复'}
    }catch(e){answer.textContent=e.message}finally{button.disabled=false}
  }
}
