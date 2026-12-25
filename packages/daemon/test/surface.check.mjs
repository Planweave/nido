import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Surfaces} from '../../../dist/connect/app/daemon/surface-builder.js'
import {decode,actionMessage,validateComponent} from '../../../dist/connect/app/web/a2ui.js'
const fixture=name=>JSON.parse(readFileSync(new URL('a2ui-v1/'+name+'.json',import.meta.url)))
test('v1.0 official text and actions, reject script, cycle, stale action',()=>{
  for(const t of fixture('text_variants').tests)assert.equal(validateComponent(t.data.updateComponents.components[0]),t.valid)
  const sample=fixture('renderer_messages').tests[0].data
  const {surfaceId,sourceComponentId,name,timestamp,context}=sample.action
  assert.deepEqual(actionMessage(surfaceId,sourceComponentId,name,context,timestamp),sample)
  const host=new Surfaces()
  const first=host.build('plan1','处理中',['检查中'],['查看'])
  const result=decode(first)
  assert.equal(result.components.get('summary').text,'处理中')
  const event={requestId:'one',revision:first.revision,message:actionMessage('plan1','choice0','select',{index:0})}
  assert.deepEqual(host.act(event),{value:'查看'})
  assert.deepEqual(host.act(event),{value:'查看'})
  const changed=host.build('plan1','完成',['检查中'],['查看'],first.revision)
  assert.deepEqual(changed.messages[0].updateComponents.components.map(c=>c.id),['summary'])
  assert.equal(decode(changed,result).components.get('summary').text,'完成')
  assert.throws(()=>host.act({...event,requestId:'two'}),/STALE/)
  assert.throws(()=>decode(changed),/GAP/)
  const reset=host.build('plan1','完成',[],[],changed.revision)
  assert.equal(reset.base,0);assert.equal(decode(reset).components.has('choice0'),false)
  const bad=structuredClone(first);bad.messages[1].updateComponents.components[0].children=['root']
  assert.throws(()=>decode(bad))
  assert.equal(validateComponent({component:'Text',id:'a',text:'abc',onclick:'x'}),false)
})

test('host-only Hive components bind immutable review evidence and reject unsafe props',()=>{
  const host=new Surfaces()
  const frame=host.evidence({runId:'edit',state:'ready',version:4,digest:'abc',diff:'+ new',checks:'PASS 1',changes:['one.js'],usage:12})
  const state=decode(frame)
  assert.equal(state.components.get('diff').component,'HiveDiff')
  assert.equal(state.components.get('diff').text,'+ new')
  assert.equal(state.components.get('checks').component,'HiveTable')
  assert.equal(validateComponent({...state.components.get('diff'),html:'unsafe'}),false)
  assert.equal(validateComponent({...state.components.get('diff'),text:{'@call':'evil'}}),false)
})
