import type { Card } from '../core/src/progress/types.js'
import type { Service } from './service.js'
import { requireRemote as check } from './remote-wire.js'

// Only project current human choices and small complete text deliveries. Do not serialize
// the local view: it also contains model receipts, material references and execution history.
type View = Extract<ReturnType<Service['show']>, {planningCall: unknown}>
function item(view:View, card:Card) {
  const ref={planId:view.id,revision:view.revision,cardId:card.id,version:card.version}
  const desktop={kind:'desktop',title:'请回电脑处理'} as const
  if(view.needsReview || view.readOnly) return desktop
  if(card.kind==='decision') {
    const spec=card.decision
    const node=view.nodes.find(n=>n.id===card.nodeId)
    const choices=spec?.options.map(o=>o.label) ?? node?.choices ?? []
    if(!node || choices.length<2 || choices.length>3 || choices.some(x=>x.length>120))return desktop
    if(spec && (spec.basis.gap || spec.basis.conflict || !spec.basis.summary || spec.basis.rows.length>3))
      return {...desktop,title:'依据不足或需要对比更多材料，请回电脑核对'}
    return {kind:'decision',ref,title:spec?.prompt || node.title,choices,
      basis:spec?.basis.summary ?? '',effects:spec?.options.map(o=>o.note) ?? [],
      evidence:spec?.basis.rows.map(r=>r.join(' · ')) ?? []} as const
  }
  if(card.kind!=='signoff' || card.manifest?.length!==1)return desktop
  const file=card.manifest[0]!
  const node=view.nodes.find(n=>n.id===file.nodeId && n.current===file.runId)
  const output=node?.outputs.find(o=>o.runId===file.runId && o.version===file.version)
  const artifact=output?.artifacts.find(a=>a.sha256===file.sha256 && a.path===file.path)
  if(!artifact || !('text' in artifact) || typeof artifact.text!=='string' || !artifact.text.trim() ||
    artifact.text.length>1000 || !/\.(txt|md)$/i.test(file.path))return desktop
  return {kind:'signoff',ref:{...ref,previewHash:file.sha256},title:node!.title,preview:artifact.text} as const
}
export function digestForDevice(service:Service,write:boolean) {
  const plans=[]
  for(const plan of service.list()) {
    if(!('planningCall' in plan) || !('id' in plan)) continue
    const v=plan as View
    if(v.archived || v.isolated) continue
    plans.push({id:v.id,title:v.name,progress:v.progress,items:v.cards.map(c=>item(v,c))})
  }
  return {write,plans}
}
type Action = {planId:string;revision:number;cardId:string;version:number;action:string;choice?:string;note?:string;previewHash?:string}
export async function act(service:Service,input:Action,requestId:string) {
  check(typeof input.planId==='string')
  const v=service.show(input.planId)
  check('planningCall' in v && !v.readOnly && !v.archived && v.revision===input.revision,'STALE')
  const card=v.cards.find(c=>c.id===input.cardId && c.version===input.version)
  check(card,'STALE')
  const current=item(v,card)
  const base={type:'decide' as const,cardId:card.id,version:card.version}
  const meta={revision:v.revision,requestId}
  if(current.kind==='decision') {
    check(input.action==='choose' && typeof input.choice==='string' && current.choices.includes(input.choice))
    const spec=card.decision
    await service.decide(v.id,{actor:'user',command:{...base,approve:true,note:input.choice}},
      {...meta,...(spec && {questionVersion:spec.questionVersion,evidenceVersion:spec.evidenceVersion})})
  } else {
    check(current.kind==='signoff' && input.previewHash===current.ref.previewHash,'STALE')
    if(input.action==='return') {
      check(typeof input.note==='string' && input.note.trim() && input.note.length<=300)
      await service.decide(v.id,{actor:'user',command:{...base,approve:false,note:input.note.trim(),
        targets:[card.manifest![0]!.nodeId]}},meta)
    } else {
      check(input.action==='sign')
      await service.decide(v.id,{actor:'user',command:{...base,approve:true,previewed:card.manifest!}},meta)
    }
  }
  return {changed:true}
}
