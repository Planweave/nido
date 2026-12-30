import {randomUUID} from 'node:crypto'
import type {Service} from './service.js'

import {projection, question, resolveIntent, valid, only, type Component, type Intent, type Query} from './task-surface.js'

type Frame={revision:number;digest:string;components:Component[];actions:Map<string,Intent>;planId?:string}
const catalogId='https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const custom={'@catalogId':'hive:task-v1'}
export class Surfaces {
  private latest=new Map<string,Frame>()
  private actions=new Map<string,string>()
  private next=Date.now()
  private frame(surfaceId:string,projection:{body:Component[];actions:Map<string,Intent>;identity?:object;labels?:Component[]},sinceRevision?:number,planId?:string){
    const {body,actions,identity}=projection
    const prior=this.latest.get(surfaceId)
    const components:Component[]=[{id:'root',component:'Column',children:body.map(c=>c.id)},...body,...(projection.labels??[])]
    valid(components.length<=100,'SURFACE_LIMIT')
    const digest=JSON.stringify([identity,components,[...actions]])
    const revision=prior?.digest===digest?prior.revision:++this.next
    this.latest.set(surfaceId,{revision,digest,components,actions,...(planId&&{planId})})
    if(this.latest.size>256)this.latest.delete(this.latest.keys().next().value!)
    // An omitted component stays in the v1 catalog, so removal needs a fresh snapshot.
    const patch=prior&&sinceRevision===prior.revision&&prior.components.every(c=>components.some(x=>x.id===c.id))
    const envelope={surfaceId,revision,base:patch?prior.revision:0}
    if(patch&&revision===prior.revision)return {...envelope,messages:[]}
    const changed=patch?components.filter(c=>JSON.stringify(c)!==JSON.stringify(prior.components.find(p=>p.id===c.id))):components
    return {...envelope,messages:[
      ...(!patch?[{version:'1.0',createSurface:{surfaceId,catalogId}}]:[]),
      ...(changed.length?[{version:'1.0',updateComponents:{surfaceId,components:changed}}]:[]),
      {version:'1.0',updateDataModel:{surfaceId,path:'/revision',value:revision}},
    ]}
  }
  build(surfaceId:string,summary:string,lines:string[]=[],choices:string[]=[],sinceRevision?:number){
    const actions=new Map<string,Intent>()
    const body:Component[]=[{id:'summary',component:'Text',text:summary},...lines.map((line,i)=>({...custom,id:'line'+i,component:'HiveStep',text:line}))]
    const labels=choices.map((value,index)=>{
      const id='choice'+index
      actions.set(id,{kind:'select',value,index})
      body.push({id,component:'Button',child:'label'+index,action:{event:{name:'select',context:{index}}}})
      return {id:'label'+index,component:'Text',text:value}
    })
    return this.frame(surfaceId,{body,actions,labels},sinceRevision)
  }
  question(surfaceId:string,answer:string,choices:string[],multiple=false){
    return this.frame(surfaceId,question(answer,choices,multiple))
  }
  evidence(run:ReturnType<Service['code']['get']>){
    const surfaceId='code-'+run.runId,revision=run.version
    const status:Record<string,string>={queued:'排队中',editing:'修改中',verifying:'独立复验中',ready:'检查通过，待签收',accepted:'已签收',returned:'已退回',drift:'副本已变化，证据失效',failed:'检查未通过',unverified:'未验证',cancelled:'已停止',interrupted:'上次任务中断',unchanged:'未产生改动'}
    const components=[{id:'root',component:'Column',children:['summary','checks',...(run.diff?['diff']:[])]},
      {id:'summary',component:'Text',text:`${status[run.state]??'待核对'} · 第 ${run.attempt??1} 次`},
      {...custom,id:'checks',component:'HiveTable',rows:[['文件数',String(run.changes.length)],['独立检查',run.checks||'未执行'],['Token',String(run.usage??'未知')]]},
      ...(run.diff?[{...custom,id:'diff',component:'HiveDiff',text:run.diff}]:[])]
    return {surfaceId,revision,base:0,messages:[{version:'1.0',createSurface:{surfaceId,catalogId}},{version:'1.0',updateComponents:{surfaceId,components}}]}
  }
  project(service:Service,query:Query){
    valid(process.env.HIVE_DISABLE_A2UI!=='1','SURFACE_DISABLED')
    const data=projection(service,query)
    const planRevision='revision' in data.identity?data.identity.revision:undefined
    return {...this.frame(query.planId??'planning-'+query.requestId,data,query.sinceRevision,query.planId),planRevision}
  }
  private chatBlocks(blocks: unknown, body: Component[], actions: Map<string, Intent>) {
    if (!Array.isArray(blocks) || blocks.length < 1) return 0
    const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
    const custom = (id: string, component: string, props: object): Component => ({ '@catalogId': 'hive:task-v1', id, component, ...props })
    let made = 0
    let scanned = 0
    for (const raw of blocks) {
      if (scanned++ >= 8 || made >= 4) break
      if (!raw || typeof raw !== 'object') continue
      const b = raw as Record<string, unknown>
      const id = 'blk' + made
      const title = isStr(b.title, 200) ? b.title.trim() : ''
      const note = isStr(b.note, 300) ? b.note.trim() : undefined
      const items = Array.isArray(b.items) ? b.items.slice(0, 8).filter(x => x && typeof x === 'object').map(x => x as Record<string, unknown>) : []
      if (b.kind === 'timeline') {
        const clean = items.filter(i => isStr(i.label, 200) && Number.isFinite(i.start) && Number.isFinite(i.end) && (i.start as number) >= 0 && (i.end as number) <= 100 && (i.end as number) >= (i.start as number))
          .map(i => ({ label: (i.label as string).trim(), ...(isStr(i.note, 200) ? { detail: i.note.trim() } : {}), start: i.start as number, end: i.end as number, ...(isStr(i.value, 80) ? { value: i.value.trim() } : {}), highlight: true }))
        if (!clean.length || !title) continue
        body.push(custom(id, 'NidoTimeline', { title, ...(note ? { note } : {}), items: clean }))
        made++
      } else if (b.kind === 'compare') {
        const rows = items.filter(i => isStr(i.label, 120) && Number.isFinite(i.before) && Number.isFinite(i.after) && (i.before as number) >= 0 && (i.after as number) >= 0)
          .map(i => ({ label: (i.label as string).trim(), before: i.before as number, after: i.after as number, beforeText: String(i.before), afterText: isStr(i.value, 60) ? i.value.trim() : String(i.after) }))
        if (!rows.length || !title) continue
        body.push(custom(id, 'NidoCompare', { title, ...(note ? { note } : {}), rows }))
        made++
      } else if (b.kind === 'criteria') {
        const list = items.filter(i => isStr(i.label, 300))
          .map(i => ({ label: (i.label as string).trim(), state: (i.state === 'passed' || i.state === 'failed' ? i.state : 'review') as 'passed' | 'failed' | 'review' }))
        if (!list.length) continue
        body.push(custom(id, 'NidoCriteria', { ...(title ? { title } : {}), items: list }))
        made++
      } else if (b.kind === 'decision') {
        const opts = items.filter(i => isStr(i.label, 200)).slice(0, 8)
        const choices = opts.map(i => (i.label as string).trim())
        if (!title || !choices.length || new Set(choices).size !== choices.length) continue
        actions.set(id, { kind: 'options', choices, multiple: false })
        body.push(custom(id, 'NidoDecision', { question: title, options: opts.map(i => ({ label: (i.label as string).trim(), ...(isStr(i.note, 400) ? { note: i.note.trim() } : {}) })), allowNote: false, submitLabel: '填入回复' }))
        made++
      } else if (b.kind === 'form') {
        const fields = Array.isArray(b.fields) ? b.fields.slice(0, 6).filter(x => x && typeof x === 'object').map(x => x as Record<string, unknown>)
          .filter(f => typeof f.id === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(f.id) && isStr(f.label, 80))
          .map(f => ({ id: f.id as string, label: (f.label as string).trim(), required: f.required === true })) : []
        if (!fields.length || new Set(fields.map(f => f.id)).size !== fields.length) continue
        actions.set(id, { kind: 'form', fields })
        body.push(custom(id, 'NidoForm', { ...(title ? { title } : {}), fields, submitLabel: '填入回复' }))
        made++
      }
    }
    return made
  }
  async chat(service:Service,{text,revision}:{text:string;revision:number}){
    if(typeof text!=='string'||!text.trim()||text.length>8000)throw Error('INVALID_INPUT')
    const key=randomUUID()
    service.router.authorize(key,revision)
    const blockItem={type:'object',additionalProperties:false,properties:{
      label:{type:'string',maxLength:200},note:{type:'string',maxLength:300},value:{type:'string',maxLength:80},
      start:{type:'number'},end:{type:'number'},before:{type:'number'},after:{type:'number'},state:{type:'string',enum:['passed','failed','review']},
    },required:['label']}
    const result=await service.router.model(
      '回答用户的问题。默认用简洁中文回答 answer。只有当用户询问时间影响、方案取舍、前后效果对比、验收要点或需要补充条件时，才在 blocks 里输出最多 3 个组件块（timeline: items 含 start/end 0-100 和 label/value；compare: items 含 before/after 数字；decision: title 为问题、items 含 label/note 选项；criteria: items 含 label/state(passed/failed/review)；form: fields 含 id/label/required）。普通问答 blocks 留空数组，不要硬塞组件。\n'+text,
      {type:'object',additionalProperties:false,properties:{
        answer:{type:'string'},
        choices:{type:'array',items:{type:'string'}},
        multiple:{type:'boolean'},
        blocks:{type:'array',maxItems:4,items:{type:'object',additionalProperties:false,properties:{
          kind:{type:'string',enum:['timeline','compare','decision','criteria','form']},
          title:{type:'string',maxLength:200},note:{type:'string',maxLength:300},
          items:{type:'array',maxItems:8,items:blockItem},
          fields:{type:'array',maxItems:6,items:{type:'object',additionalProperties:false,properties:{id:{type:'string',maxLength:30},label:{type:'string',maxLength:80},required:{type:'boolean'}},required:['id','label']}},
        },required:['kind','title']}},
      },required:['answer','choices','multiple']},
      'cheap',undefined,{purpose:'chat',key,callId:randomUUID()}
    )
    const v=result.value as {answer:string;choices:string[];multiple?:boolean;blocks?:unknown}
    if(typeof v?.answer!=='string'||!Array.isArray(v.choices)||!v.choices.every(x=>typeof x==='string'))throw Error('INVALID_RESPONSE')
    if(process.env.HIVE_DISABLE_A2UI==='1')return {fallback:v.answer}
    const body:Component[]=[{id:'summary',component:'Text',text:v.answer}],actions=new Map<string,Intent>()
    const made=this.chatBlocks(v.blocks,body,actions)
    if(!made){
      if(v.choices.length) return {...this.question(key,v.answer,v.choices,v.multiple===true),fallback:v.answer}
      return {...this.frame(key,{body,actions,identity:{requestId:key}}),fallback:v.answer}
    }
    return {...this.frame(key,{body,actions,identity:{requestId:key}}),fallback:v.answer}
  }
  act(input:{requestId:string;revision:number;message:{version:string;action:{surfaceId:string;sourceComponentId:string;name:string;context:Record<string,unknown>;timestamp:string}}},service?:Service){
    valid(process.env.HIVE_DISABLE_A2UI!=='1','SURFACE_DISABLED')
    const {requestId,revision,message}=input,a=message?.action
    valid(typeof requestId==='string'&&requestId&&requestId.length<=128&&only(input,['requestId','revision','message']))
    valid(message?.version==='1.0'&&only(message,['action','version'])&&only(a,['name','surfaceId','sourceComponentId','timestamp','context']))
    valid(a.name==='select'&&typeof a.timestamp==='string'&&Number.isFinite(Date.parse(a.timestamp)))
    const frame=this.latest.get(a.surfaceId)
    valid(frame&&frame.revision===revision,'STALE_SURFACE')
    if(frame.planId){
      valid(service,'STALE_SURFACE')
      valid(this.project(service,{planId:frame.planId,sinceRevision:revision}).revision===revision,'STALE_SURFACE')
    }
    const intent=frame.actions.get(a.sourceComponentId)
    valid(intent)
    const result=resolveIntent(intent,a.context)
    const hash=JSON.stringify(input),prior=this.actions.get(requestId)
    valid(!prior||prior===hash,'REQUEST_COLLISION')
    this.actions.set(requestId,hash)
    if(this.actions.size>512)this.actions.delete(this.actions.keys().next().value!)
    return result
  }
}
