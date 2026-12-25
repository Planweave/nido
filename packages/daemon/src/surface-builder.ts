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
  async chat(service:Service,{text,revision}:{text:string;revision:number}){
    if(typeof text!=='string'||!text.trim()||text.length>8000)throw Error('INVALID_INPUT')
    const key=randomUUID()
    service.router.authorize(key,revision)
    const result=await service.router.model('回答用户的问题。如果必须先澄清，提供可选答案，并用 multiple 标明是否允许多选，否则 choices 为空。\n'+text,{type:'object',additionalProperties:false,properties:{answer:{type:'string'},choices:{type:'array',items:{type:'string'}},multiple:{type:'boolean'}},required:['answer','choices','multiple']},'cheap',undefined,{purpose:'chat',key,callId:randomUUID()})
    const v=result.value as {answer:string;choices:string[];multiple?:boolean}
    if(typeof v?.answer!=='string'||!Array.isArray(v.choices)||!v.choices.every(x=>typeof x==='string'))throw Error('INVALID_RESPONSE')
    if(process.env.HIVE_DISABLE_A2UI==='1')return {fallback:[v.answer,...v.choices].join('\n')}
    return {...this.question(key,v.answer,v.choices,v.multiple===true),fallback:v.answer}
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
