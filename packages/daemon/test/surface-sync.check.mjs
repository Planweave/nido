import test from 'node:test'
import assert from 'node:assert/strict'
import {Surfaces} from '../../../dist/connect/app/daemon/surface-builder.js'
import {decode,syncSurface} from '../../../dist/connect/app/web/a2ui.js'

test('old and duplicated frames do not replace newer controls; malformed fragments never partially apply',()=>{
  const host=new Surfaces()
  const frame=host.build('p','开始',['等待'])
  const first=decode(frame)
  const second=decode(host.build('p','执行中',['等待'],[],first.revision),first)
  assert.equal(decode(frame,second),second)
  assert.equal(second.components.get('line0').text,'等待')
  const invalid=host.build('p','完成',['完成'],[],second.revision)
  invalid.messages[0].updateComponents.components.push({component:'RawHTML',id:'rogue',html:'<script/>'})
  assert.throws(()=>decode(invalid,second),/INVALID_COMPONENT/)
  assert.equal(second.components.get('summary').text,'执行中')
  const removed=decode({surfaceId:'p',base:second.revision,revision:second.revision+1,messages:[{version:'1.0',deleteSurface:{surfaceId:'p'}}]},second)
  assert.equal(removed.components.size,0)
})
test('lost delta requests full snapshot; invalid fallback does not mount controls',async()=>{
  const calls=[]
  const el={dataset:{plan:'p'},isConnected:true,replaceChildren(){this.empty=true}}
  await syncSurface(el,{surface:async query=>{
    calls.push(query)
    return calls.length===1?{base:1,surfaceId:'p',revision:3,messages:[]}:{base:0,surfaceId:'p',revision:3,messages:[{version:'2.0',createSurface:{surfaceId:'p'}}]}
  }})
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1],{planId:'p'})
  assert.equal(el.dataset.ready,'no')
  assert.equal(el.empty,true)
})
test('foreign action identity and unknown properties cannot submit a business decision',()=>{
  const host=new Surfaces(),frame=host.question('foreign','要采用哪种方案？',['A','B'])
  const action={surfaceId:'foreign',sourceComponentId:'options',timestamp:new Date().toISOString(),name:'select',context:{indexes:[0]}}
  const send=patch=>host.act({revision:frame.revision,requestId:'one',message:{version:'1.0',action:{...action,...patch}}})
  for (const patch of [{name:'signoff'},{surfaceId:'other'},{sourceComponentId:'unknown'},{context:{indexes:[0,1]}},{context:{indexes:[0],path:'../'}},{approve:true}])assert.throws(()=>send(patch))
  assert.equal(send({}).value,'A')
  assert.throws(()=>send({context:{indexes:[1]}}),/COLLISION/)
})
