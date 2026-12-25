// Pass the installed Ajv 2020 module via AJV_MODULE when running outside the workspace.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Surfaces } from '../../../dist/connect/app/daemon/surface-builder.js'
import { actionMessage } from '../../../dist/connect/app/web/a2ui.js'
const { default: Ajv } = await import(process.env.AJV_MODULE || 'ajv/dist/2020.js')
const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url)))
const ajv = new Ajv({ strict: false, validateFormats: false })
ajv.addSchema(read('a2ui-v1/common_types.json'))
function check(name) {
  const validate = ajv.compile(read('a2ui-v1/' + name + '.json'))
  return value => assert.ok(validate(value), JSON.stringify(validate.errors))
}
const message = check('agent_to_renderer')
const action = check('renderer_to_agent')
const catalog = read('../../desktop/hive-catalog.json')
check('catalog_definition')(catalog)
const host = new Surfaces()
const nodes = [{ id:'a', title:'写作', instruction:'起草', phase:'submitted', dependsOn:[], outputs:[] }]
const saved = { draft:{ revision:1, nodes, validation:{question:'哪一天？', choices:['周五','周六']} } }
const view = { revision:2, nodes, stage:'active', cards:[{id:'c',version:1,kind:'failure',nodeId:'a'}], signed:[], usage:{tokens:5} }
const service = { store:{latest:()=>saved}, show:()=>view, projects:()=>[], activity:()=>[{kind:'write',notes:['进行中']}] }
const query = {planId:'test'}
const frames = [host.question('chat','选择日期',['周五','周六'],true),host.project(service,query),host.project(service,{requestId:'r'})]
saved.approval = {}
frames.push(host.project(service,query))
view.cards=[]; view.stage='signed'; view.revision++
view.signed.push({manifest:[{path:'letter.md',sha256:'digest',runId:'run',version:1,nodeId:'a'}]})
frames.push(host.project(service,query),host.evidence({runId:'run',state:'accepted',version:3,changes:['a'],checks:'PASS 1',diff:'+ new',usage:5}))
const seen=new Set()
for(const frame of frames)for(const m of frame.messages){
  message(m)
  for(const c of m.updateComponents?.components??[]){
    const {'@catalogId':owner,id,component,...props}=c
    if(!owner)continue
    assert.equal(owner,catalog.catalogId)
    const validate=ajv.compile(catalog.components[component])
    assert.ok(validate(props),JSON.stringify(validate.errors))
    seen.add(component)
  }
}
action(actionMessage('chat','options','select',{indexes:[0,1],supplement:'下午'}))
console.log('PASS A2UI 1.0 messages, action, catalog and extension properties:',[...seen].join(', '))
