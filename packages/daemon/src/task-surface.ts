import type {Clarification} from '../adapters/planner/types.js'
import type {Service} from './service.js'
import type {PlanView} from '../core/src/progress/index.js'

export type Component={id:string;component:string;[key:string]:unknown}
export type Intent=
  | {kind:'decision';cardId:string;version:number;values:string[]}
  | {kind:'select';index:number;value:string}
  | {kind:'options';choices:string[];multiple:boolean}
  | {kind:'clarify'; questions:Clarification[]}
  | {kind:'add'}
  | {kind:'form';fields:{id:string;label:string;required:boolean}[]}
  | {kind:'draftAction';planId:string;revision:number;ops:('revise'|'confirm'|'delete')[]}
  | {kind:'edit'|'node';nodeId:string;title:string}
  | {kind:'card';cardId:string;cardKind:string;version:number;runId?:string}
  | {kind:'preview';nodeId:string;path:string;runId:string;sha256:string;version:number}
export type Query={planId?:string;requestId?:string;sinceRevision?:number}
const phases:Record<string,string>={pending:'待开始',ready:'已就绪',running:'执行中',submitted:'复核中',needs_rework:'待修正',unresolved:'待处理',waiting_human:'等你确认',waiting_user:'等你补充',waiting_external:'等待外部结果',done:'已完成',failed:'未通过'}
const stages:Record<string,string>={signed:'已签收',completed:'已完成',active:'执行中',stopped:'已停止',tripped:'预算暂停',cancelled:'已取消',redraft:'待修改'}
const cardNames:Record<string,string>={failure:'处理失败',decision:'选择方案',change:'核对变更',timeout:'处理超时',recovery:'核对中断',budget:'核对预算',signoff:'查看待签收成果',plan:'核对计划'}
const activityNames={plan:'拆解目标',repair:'校验草案',write:'制作成果',compare:'比较方案',review:'复核成果'}
const clip=(s:string|undefined,n=500)=>(s??'').slice(0,n)
const text=(id:string,value:string):Component=>({id,component:'Text',text:clip(value,8000)})
const hive=(id:string,component:string,props:object):Component=>({'@catalogId':'hive:task-v1',id,component,...props})
export function valid(ok:unknown,code='INVALID_ACTION'):asserts ok{if(!ok)throw Error(code)}
export function only(obj:object,accepted:string[]){return !!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>accepted.includes(k))}
function options(id:string,question:string,choices:string[],multiple:boolean,actions:Map<string,Intent>){
  valid(choices.length<=20&&choices.every(x=>typeof x==='string'&&x.trim()&&x.length<=1000),'INVALID_CHOICES')
  actions.set(id,{kind:'options',choices,multiple})
  return hive(id,'HiveOptions',{question:clip(question,8000),choices,multiple})
}
export function resolveIntent(intent:Intent,context:Record<string,unknown>){
  if(intent.kind==='form'){
    valid(only(context,['values'])&&context.values&&typeof context.values==='object'&&!Array.isArray(context.values))
    const values=context.values as Record<string,unknown>
    valid(Object.keys(values).every(k=>intent.fields.some(f=>f.id===k)))
    for(const f of intent.fields){
      const v=values[f.id]
      valid(v===undefined||typeof v==='string'&&(v as string).length<=1000)
      if(f.required)valid(typeof v==='string'&&(v as string).trim().length>0)
    }
    return {kind:'fill',value:intent.fields.filter(f=>String(values[f.id]??'').trim()).map(f=>`${f.label}：${String(values[f.id]).trim()}`).join('\n')}
  }
  if(intent.kind==='draftAction'){
    valid(only(context,['op'])&&typeof context.op==='string'&&intent.ops.includes(context.op as never))
    return {kind:'draft',op:context.op,planId:intent.planId,revision:intent.revision}
  }
  if(intent.kind==='select'){valid(only(context,['index'])&&context.index===intent.index);return {value:intent.value}}
  if(intent.kind==='decision'){
    const {indexes,supplement=''}=context
    valid(only(context,['indexes','supplement'])&&Array.isArray(indexes)&&indexes.length===1&&supplement==='')
    const index=indexes[0]
    valid(Number.isInteger(index)&&index>=0&&index<intent.values.length)
    return {kind:'card',cardKind:'decision',cardId:intent.cardId,version:intent.version,choice:intent.values[index]}
  }
  if(intent.kind==='clarify'){
    if (only(context,['skip']) && context.skip===true) return {kind:'fill',value:'跳过本轮澄清，请按你的判断完善方案，仍需我确认后执行。'}
    const {answers}=context
    if (intent.questions.length===1 && !answers) {
      const q=intent.questions[0]!
      return answer(q,context)
    }
    valid(only(context,['answers']) && Array.isArray(answers) && answers.length===intent.questions.length)
    const value=intent.questions.map((q,i)=>`${q.question} ${answer(q,answers[i]).value}`).join('\n')
    valid(value.length<=8000)
    return {kind:'fill',value}
  }
  if(intent.kind==='add'){
    valid(only(context,['text']) && typeof context.text==='string' && context.text.trim() && context.text.length<=4000)
    return {kind:'fill',value:`新增步骤：${context.text.trim()}`}
  }
  if(intent.kind==='card' && intent.cardKind==='signoff' && 'feedback' in context){
    valid(only(context,['feedback']) && typeof context.feedback==='string' && context.feedback.trim() && context.feedback.length<=4000)
    return {...intent,feedback:context.feedback.trim()}
  }
  if(intent.kind==='options')return answer(intent,context)
  if(intent.kind==='edit'){
    if(only(context,['remove']) && context.remove===true)return {kind:'fill',value:`删除步骤「${intent.title}」，请同步核对依赖关系。`}
    valid(only(context,['text'])&&typeof context.text==='string'&&context.text.trim()&&context.text.length<=4000)
    return {kind:'fill',value:`调整「${intent.title}」：${context.text.trim()}`}
  }
  valid(only(context,[]))
  return intent
}
function answer(intent:{choices:string[];multiple:boolean},context:Record<string,unknown>){
    valid(only(context,['indexes','supplement']))
    const {indexes,supplement=''}=context
    valid(only(context,['indexes','supplement'])&&Array.isArray(indexes)&&typeof supplement==='string'&&supplement.length<=4000)
    valid(indexes.length<=(intent.multiple?intent.choices.length:1)&&new Set(indexes).size===indexes.length)
    valid(indexes.every(i=>Number.isInteger(i)&&i>=0&&i<intent.choices.length))
    const value=[indexes.map(i=>intent.choices[i]).join('、'),supplement.trim()].filter(Boolean).join('\n')
    valid(value&&value.length<=8000)
    return {kind:'fill',value}
}
export function question(answer:string,choices:string[],multiple:boolean){
  const actions=new Map<string,Intent>()
  const body=choices.length?[options('options',answer,choices,multiple,actions)]:[text('summary',answer)]
  return {body,actions}
}
export function projection(service:Service,{planId,requestId}:Query){
  valid(Boolean(planId)!==Boolean(requestId),'INVALID_SURFACE')
  const actions=new Map<string,Intent>(),body:Component[]=[]
  const activeSteps = new Map<string,{name:string;note:string;startedAt:string}>()
  const activity=(nodeNames?:Map<string,string>)=>{
    const rows=service.activity(planId?{planId}:{requestId:requestId!}).slice(-20).filter(r=>{
      if (!r.nodeId || !nodeNames?.has(r.nodeId) || r.endedAt || r.failed || activeSteps.has(r.nodeId)) return true
      activeSteps.set(r.nodeId,{name:activityNames[r.kind],note:clip(r.notes.at(-1),600),startedAt:r.startedAt})
      return false
    })
    if(!rows.length)return
    const items=rows.map(r=>({name:activityNames[r.kind],status:r.failed?'未完成':r.endedAt?'已完成':'进行中',note:clip(r.notes.at(-1),600),tokens:r.tokens??null,input:r.input??null,cached:r.cached??null,output:r.output??null,startedAt:r.startedAt,endedAt:r.endedAt}))
    body.push(hive('activity','HiveLog',{items}))
  }
  if(!planId){
    valid(typeof requestId==='string'&&requestId.length<=150,'INVALID_SURFACE')
    body.push(text('summary','正在准备方案'));activity()
    return {body,actions,identity:{requestId}}
  }
  valid(typeof planId==='string'&&planId.length<=150,'INVALID_SURFACE')
  valid(typeof service.store.draftDeletion!=='function'||!service.store.draftDeletion(planId),'STALE_DRAFT')
  const {draft,approval}=service.store.latest(planId)
  const project=service.projects().find(p=>p.rounds.some(r=>r.planId===planId))
  const round=project?.rounds.find(r=>r.planId===planId)?.round
  const past=!!project&&project.rounds.some(r=>r.round>round!)
  const view=approval?service.show(planId) as PlanView:undefined
  valid(!view||Array.isArray(view.nodes)&&!view.isolated,'INVALID_SURFACE')
  const readonly=!!(past||view?.readOnly)
  const nodes=view?.nodes??draft.nodes
  const names=new Map(nodes.map(n=>[n.id,n.title]))
  const finished=view?.nodes.filter(n=>n.phase==='done').length??0
  const cards=view?.cards??[]
  const awaiting=cards.some(c=>c.kind==='signoff')
  const stage=view?(awaiting?'待签收':stages[view.stage]??'计划进度'):'草案'
  const heading=[round?`第 ${round} 轮`:'',readonly?'只读':'',stage,view?`${finished} / ${nodes.length} 步完成`:`${nodes.length} 个步骤`]
  body.push(text('summary',heading.filter(Boolean).join(' · ')))
  const routes = !view && service.routed ? service.router.snapshot().resolved : []
  if(!view){
    const rows=[['目标',clip(draft.goal,200)],['材料',clip(draft.materials?.map(m=>m.name).join('、')||'无附件',200)]]
    const draftOps:('revise'|'confirm'|'delete')[]=['revise','delete',...(!readonly&&draft.validation?.canConfirm?['confirm' as const]:[])]
    if(!readonly)actions.set('draftCard',{kind:'draftAction',planId:draft.id,revision:draft.revision,ops:draftOps})
    const criteria=[...(draft.success?String(draft.success).split(/[；;\n]/).map(x=>x.trim()).filter(Boolean):[]),...(draft.deliverables?.map(d=>clip(d.title,200))||[])].filter((x,i,a)=>x&&a.indexOf(x)===i).slice(0,8)
    body.push(hive('draftCard','NidoDraft',{title:clip(draft.name,200),subtitle:readonly?'只读草稿':'草稿 · 待确认',goal:clip(draft.goal,3000),criteria,assumptions:clip(draft.limitation||draft.validation?.message||'',600),canConfirm:false,readonly:true}))
    body.push(hive('draftInfo','HiveTable',{rows}))
    const val=draft.validation
    if(!readonly&&val?.choices?.length){
      const questions=val.questions??[{question:val.question||val.message||'请补充信息',choices:val.choices,multiple:false,recommended:0}]
      valid(questions.length>=1 && questions.length<=4 && questions.every(q=>q.question?.trim() && q.question.length<=8000 &&
        typeof q.multiple==='boolean' && q.choices.length>=1 && q.choices.length<=20 && q.choices.every(v=>v.trim() && v.length<=1000) &&
        Number.isInteger(q.recommended) && q.recommended>=0 && q.recommended<q.choices.length),'INVALID_CHOICES')
      actions.set('clarify',{kind:'clarify',questions})
      const first=questions[0]!
      body.push(hive('clarify','HiveOptions',{question:first.question,choices:first.choices,multiple:first.multiple,questions}))
    }
    else if(val&&!val.canConfirm&&val.message)body.push(text('validation',val.question||val.message))
  }
  if(!readonly)for(const [i,nodeId] of (view?.inbox?.todos??[]).entries()){
    const id='material'+i
    actions.set(id,{kind:'card',cardId:nodeId,cardKind:'material',version:view!.revision})
    body.push(hive(id,'HiveIssue',{title:'补充本人材料',detail:clip(names.get(nodeId)),interactive:true}))
  }
  for(const [i,card] of cards.entries()){
    const opts=card.decision?.options
    if(card.kind==='decision'&&!readonly&&opts?.length&&opts.length<=20&&opts.every(o=>typeof o.label==='string'&&o.label.length<=1000&&typeof o.note==='string')){
      const id='decision'+i
      actions.set(id,{kind:'decision',cardId:card.id,version:card.version,values:opts.map(o=>o.note)})
      body.push(hive(id,'NidoDecision',{question:clip(card.decision?.prompt||names.get(card.nodeId??''),2000),options:opts.map(o=>({label:o.label,note:o.note||''})),allowNote:false,submitLabel:'核对选择'}))
      continue
    }
    const id='issue'+i
    const title=cardNames[card.kind]??'查看待办'
    const detail=card.clarification||card.decision?.prompt||names.get(card.nodeId??'')||''
    if(!readonly)actions.set(id,{kind:'card',cardKind:card.kind,cardId:card.id,version:card.version,...(card.runId&&{runId:card.runId})})
    body.push(hive(id,'HiveIssue',{title,detail:clip(detail),interactive:!readonly,...(!readonly&&card.kind==='signoff'&&{feedback:true})}))
  }
  const manifest=[...(view?.signed??[]).flatMap(r=>r.manifest),...cards.flatMap(c=>c.manifest??[])]
  const seen=new Set<string>()
  for(const item of manifest){
    const identity=JSON.stringify([item.nodeId,item.runId,item.path,item.sha256])
    if(seen.has(identity))continue
    seen.add(identity)
    const id='result'+(seen.size-1)
    actions.set(id,{...item,kind:'preview'})
    body.push(hive(id,'HiveResult',{title:clip(names.get(item.nodeId)||item.path),detail:/^n\d+-v\d+-[0-9a-f]{8,}/.test(item.path)?'已核对版本 · v'+item.version:clip(item.path),interactive:true}))
  }
  if (view) {
    const count=cards.length+(view.inbox?.todos?.length??0)
    heading.push(`${seen.size} 个结果`,count?`${count} 项需要你看`:'暂无待办')
    body[0]=text('summary',heading.filter(Boolean).join(' · '))
  }
  if(view&&!readonly&&!['signed','completed','stopped','cancelled'].includes(view.stage)&&!awaiting)activity(names)
  for(const [index,node] of nodes.entries()){
    const id='task'+index,live=view?.nodes[index]
    const mode=readonly?'read':live?'inspect':'edit'
    const parents=node.dependsOn.map(k=>names.get(k)??k)
    const output=live?.outputs.find(o=>o.runId===live.current)
    const problem=live?.phase==='done'?'':live?.feedback||live?.waiting?.reason||(output?.check?.ok===false?output.check.reason:'')||(live?.phase==='failed'?live.runs?.at(-1)?.reason:'')
    const route=routes.find(r=>r.purpose==='compose')
    const model=live?'':node.capability?.startsWith('human.')?'由你处理':route?.model && !route.error?
      `执行模型 · ${route.provider?.label} / ${route.model.remoteId}`:service.routed?'执行模型未配置':'使用本地服务'
    const detail=[model,parents.length?'依赖 '+parents.join('、'):'',problem||output?.summary||node.instruction].filter(Boolean).join('\n')
    if(!readonly)actions.set(id,{kind:live?'node':'edit',nodeId:node.id,title:node.title})
    body.push(hive(id,'HiveTask',{mode,...(activeSteps.has(node.id)&&{live:activeSteps.get(node.id)}),title:clip(node.title),detail:clip(detail,2000),status:live?(live.branchStopped?'分支已停止':phases[live.phase]??'待核对'):`步骤 ${index+1}`,attention:!!problem}))
  }
  if(!view&&!readonly){
    actions.set('addStep',{kind:'add'})
    body.push(hive('addStep','HiveStep',{text:'添加一步',editable:true}))
  }
  if(view){
    const unresolved=view.nodes.filter(n=>!n.branchStopped&&['failed','needs_rework','unresolved'].includes(n.phase)).map(n=>n.title)
    const receipt=[['交付成果',`${seen.size} 件`],['待处理',clip([...unresolved,...cards.filter(c=>c.kind!=='signoff').map(c=>cardNames[c.kind])].join('、')||'无',200)],['用量',view.usageUnknown?.tokens||view.usage?.tokens==null?'未知':`${view.usage.tokens} Token`]]
    body.push(hive('receipt','HiveTable',{rows:receipt}))
    const history=view.corrections?.slice(-10).map(c=>[clip(names.get(c.nodeId)||'调整',200),clip(c.reason,200)])
    if(history?.length)body.push(hive('history','HiveTable',{rows:history}))
  }
  const identity={round,readonly,revision:view?.revision??draft.revision,stage,bindings:view?.nodes.map(n=>[n.id,n.version,n.runId,n.current]),cards:cards.map(c=>[c.id,c.version,c.runId,c.decision?.questionVersion,c.decision?.evidenceVersion])}
  return {body,actions,identity}
}
