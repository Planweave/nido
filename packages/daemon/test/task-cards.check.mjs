import assert from 'node:assert/strict'
import test from 'node:test'
import {Surfaces} from '../../../dist/connect/app/daemon/surface-builder.js'
import {ActivityLog} from '../../../dist/connect/app/daemon/activity.js'
import {decode, actionMessage} from '../../../dist/connect/app/web/a2ui.js'
import {authorize} from '../../../dist/connect/app/web/ai-settings.js'

function setup() {
  const host = new Surfaces()
  const nodes = [{id:'a',title:'草拟',instruction:'起草正文',capability:'ai.compose',dependsOn:[],phase:'running',outputs:[]}]
  const saved = {draft:{revision:1,goal:'写一封信',materials:[{name:'说明.md'}],nodes,validation:{
    question:'语气？',choices:['轻松','正式'],questions:[
      {question:'语气？',choices:['轻松','正式'],multiple:false,recommended:1},
      {question:'渠道？',choices:['邮件','短信'],multiple:true,recommended:0},
    ],
  }}}
  const view = {revision:2,nodes,stage:'active',cards:[],signed:[]}
  let model = '模拟甲'
  const service = {store:{latest:()=>saved},projects:()=>[],show:()=>view,activity:()=>[],routed:true,
    router:{snapshot:()=>({resolved:[{purpose:'compose',provider:{label:'本机'},model:{remoteId:model}}]})}}
  const frame = () => host.project(service,{planId:'p'})
  const act = (f,id,context) => host.act({requestId:crypto.randomUUID(),revision:f.revision,message:actionMessage('p',id,'select',context)},service)
  return {view,saved,service,frame,act,switchModel:()=>model='模拟乙'}
}

test('clarification validates the whole group, supports other and skip, and never authorizes',()=>{
  const {frame,act,saved} = setup(), f = frame()
  const questions = decode(f).components.get('clarify').questions
  assert.equal(questions.length,2)
  assert.equal(questions[0].recommended,1)
  const answers = [{indexes:[],supplement:'口语'},{indexes:[0,1]}]
  const result = act(f,'clarify',{answers})
  assert.equal(result.kind,'fill')
  assert.match(result.value,/语气.*口语[\s\S]*渠道.*邮件、短信/)
  assert.match(act(f,'clarify',{skip:true}).value,/判断/)
  for (const context of [{answers:[]},{answers:[{indexes:[0,1]},answers[1]]},{answers,confirm:true},{answers,skip:true}]) assert.throws(()=>act(f,'clarify',context))
  assert.equal(saved.approval,undefined)
  saved.draft.validation.questions = Array(5).fill(questions[0])
  assert.throws(frame)
})

test('draft edit/add/remove are scoped proposals, routing changes labels only',()=>{
  const {frame,act,saved,switchModel} = setup(), f=frame(), first=decode(f).components
  assert.match(first.get('task0').detail,/模拟甲/)
  assert.match(first.get('draftInfo').rows.flat().join(''),/说明.md/)
  assert.match(act(f,'task0',{text:'缩短'}).value,/缩短/)
  assert.match(act(f,'task0',{remove:true}).value,/删除.*草拟/)
  assert.match(act(f,'addStep',{text:'排版'}).value,/新增.*排版/)
  assert.throws(()=>act(f,'addStep',{text:'发布',execute:true}))
  assert.equal(saved.draft.nodes.length,1)
  switchModel()
  const second=decode(frame()).components
  assert.deepEqual([...first].map(([id,c])=>[id,c.component]),[...second].map(([id,c])=>[id,c.component]))
  assert.match(second.get('task0').detail,/模拟乙/)
  assert.throws(()=>act(f,'task0',{remove:true}),/STALE/)
})

test('routed authorization fails closed without a native confirmation host',async()=>{
  const route={purpose:'plan',provider:{label:'模拟服务',endpoint:'https://fake.invalid/v1'},model:{remoteId:'m'}}
  for(const resolved of [[],[route]]){
    const paths=[]
    await assert.rejects(authorize(async path=>{paths.push(path);return {routed:true,resolved,revision:7}},'plan',{meta:{}}),resolved.length?/取消/:/授权/)
    assert.deepEqual(paths,['previewRoute'])
  }
})

test('execution keeps time, last public note and separate token counters including zero',async()=>{
  const {service,frame,saved}=setup(), log=new ActivityLog()
  saved.approval={}
  service.activity=()=>log.list('p')
  const call=log.watch('p',async (_prompt,_schema,_tier,note)=>{
    note('整理资料')
    const active=decode(frame()).components.get('activity').items[0]
    assert.equal(active.status,'进行中');assert.equal(active.note,'整理资料');assert.ok(active.startedAt)
    return {usage:{input_tokens:35,cached_input_tokens:0,output_tokens:9}}
  })
  await call('test',{},'cheap')
  const row=decode(frame()).components.get('activity').items[0]
  assert.deepEqual([row.input,row.cached,row.output],[35,0,9]);assert.ok(row.endedAt)
})

test('review reports outstanding work and opens a bound native card for feedback',()=>{
  const {view,frame,saved,act}=setup();saved.approval={}
  view.cards=[{id:'c',kind:'signoff',version:3,manifest:[{nodeId:'a',path:'a.md',version:2,runId:'r',sha256:'d'}]}]
  const f=frame(), state=decode(f)
  assert.match(state.components.get('summary').text,/1 个结果.*1 项/)
  assert.equal(act(f,'issue0',{feedback:'缩短开头'}).feedback,'缩短开头')
  assert.throws(()=>act(f,'issue0',{feedback:'x',approve:true}))
  assert.equal(view.signed.length,0)
})

test('receipt binds preview to signed evidence and lists unresolved steps',()=>{
  const {view,frame,saved,act}=setup();saved.approval={}
  view.nodes[0].phase='failed';view.signed=[{manifest:[{nodeId:'a',path:'a.md',version:2,runId:'r',sha256:'d'}]}]
  const f=frame(), state=decode(f)
  assert.match(state.components.get('receipt').rows.flat().join(''),/草拟/)
  assert.equal(act(f,'result0',{}).sha256,'d')
  assert.throws(()=>act(f,'result0',{accept:true}))
})
