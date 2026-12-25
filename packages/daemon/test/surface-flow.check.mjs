import test from 'node:test'
import assert from 'node:assert/strict'
import {Surfaces} from '../../../dist/connect/app/daemon/surface-builder.js'
import {decode,actionMessage} from '../../../dist/connect/app/web/a2ui.js'

const event=(frame,id,context={})=>({requestId:'test-'+id,revision:frame.revision,message:actionMessage(frame.surfaceId,id,'select',context)})
function fixture(){
  const nodes=[{id:'a',title:'整理材料',instruction:'核对事实',dependsOn:[],phase:'done',outputs:[]},{id:'b',title:'写稿',instruction:'完成正文',dependsOn:['a'],phase:'submitted',outputs:[],current:'run2'}]
  const saved={draft:{goal:'写邀请函',nodes,revision:1,validation:{question:'邀请谁？',choices:['邻居','同事']}}}
  const view={id:'p',revision:2,stage:'active',nodes,cards:[],signed:[],usage:{tokens:80}}
  const project={rounds:[{planId:'p',round:1}]}
  const service={store:{latest:()=>saved},projects:()=>[project],show:()=>view,activity:()=>[]}
  return {saved,view,project,service}
}
test('draft clarification and edits are proposals, approval invalidates stale forms',()=>{
  const {service,saved}=fixture(),host=new Surfaces()
  const frame=host.project(service,{planId:'p'}),state=decode(frame)
  assert.match(state.components.get('task1').detail,/整理材料/)
  assert.equal(state.components.get('clarify').component,'HiveOptions')
  const reply=host.act(event(frame,'clarify',{indexes:[0],supplement:'附近住户'}),service)
  assert.equal(reply.kind,'fill');assert.match(reply.value,/邻居/);assert.match(reply.value,/附近住户/)
  assert.throws(()=>host.act(event(frame,'task0',{text:'',confirm:true}),service))
  const edit=event(frame,'task1',{text:'改成双语'})
  assert.match(host.act(edit,service).value,/改成双语/)
  saved.approval={}
  assert.throws(()=>host.act(edit,service),/STALE/)
})
test('review and receipt are bound to live cards, output hashes and round',()=>{
  const {service,saved,view,project}=fixture(),host=new Surfaces();saved.approval={}
  view.cards=[{kind:'failure',id:'card',version:1,nodeId:'b',runId:'run2'}]
  const first=host.project(service,{planId:'p'})
  assert.equal(host.act(event(first,'issue0'),service).cardId,'card')
  view.cards[0].version++
  assert.throws(()=>host.act(event(first,'issue0'),service),/STALE/)
  view.cards=[];view.stage='signed';view.revision++
  view.signed=[{manifest:[{nodeId:'b',runId:'run2',path:'letter.md',sha256:'digest',version:1}]}]
  const final=host.project(service,{planId:'p'})
  assert.match(decode(final).components.get('summary').text,/签收/)
  assert.equal(host.act(event(final,'result0'),service).sha256,'digest')
  project.rounds.push({planId:'p2',round:2})
  const history=decode(host.project(service,{planId:'p'}))
  assert.match(history.components.get('summary').text,/只读/)
  assert.equal(history.components.get('task0').mode,'read')
  assert.throws(()=>host.act(event(final,'result0'),service),/STALE/)
})
test('chat options support multi selection and reject duplicate, unknown or oversized fields',()=>{
  const host=new Surfaces(),frame=host.question('q','选择渠道',['邮件','电话'],true)
  assert.equal(host.act(event(frame,'options',{indexes:[0,1],supplement:'下午'})).value,'邮件、电话\n下午')
  for(const context of [{indexes:[1,1]},{indexes:[2]},{indexes:[0],submit:true},{indexes:[],supplement:'x'.repeat(4001)}])assert.throws(()=>host.act({...event(frame,'options',context),requestId:'invalid'}))
})

test('material and decision controls only request a native review; no approval action',()=>{
  const {service,saved,view}=fixture(),host=new Surfaces();saved.approval={}
  view.inbox={todos:['a']}
  view.cards=[{kind:'decision',id:'d',version:3,nodeId:'b',decision:{questionVersion:4,evidenceVersion:'e',prompt:'时间？',options:[{label:'周五',note:'Friday'},{label:'周六',note:'Saturday'}]}}]
  const frame=host.project(service,{planId:'p'})
  const material=host.act(event(frame,'material0'),service)
  assert.equal(material.cardKind,'material');assert.equal(material.cardId,'a')
  const choice=host.act(event(frame,'decision0',{indexes:[1],supplement:''}),service)
  assert.equal(choice.kind,'card');assert.equal(choice.choice,'Saturday');assert.equal(choice.cardId,'d')
  assert.throws(()=>host.act(event(frame,'decision0',{indexes:[0,1]}),service))
  view.cards[0].decision.evidenceVersion='e2'
  assert.throws(()=>host.act(event(frame,'decision0',{indexes:[1]}),service),/STALE/)
})

test('evidence surfaces show a receipt without requiring a nonempty diff',()=>{
  const host=new Surfaces()
  const r={runId:'run',version:2,state:'unchanged',digest:'a',checks:'',diff:'',changes:[],usage:null,attempt:1}
  const state=decode(host.evidence(r))
  assert.match(state.components.get('summary').text,/未产生改动/)
  assert.equal(state.components.has('diff'),false)
  assert.equal(state.components.get('checks').rows.at(-1)[1],'未知')
})
