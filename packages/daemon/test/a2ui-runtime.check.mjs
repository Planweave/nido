import test from 'node:test'
import assert from 'node:assert/strict'
import {Surfaces} from '../../../dist/connect/app/daemon/surface-builder.js'
import {decode, syncSurface} from '../../../dist/connect/app/web/a2ui.js'

test('official v1 processor resolves the Hive catalog, with a separate immutable snapshot per revision', () => {
  const host = new Surfaces()
  const first = decode(host.question('chat','何时？',['周五','周六']))
  const model = first.processor.getSurface('chat').componentsModel.get('options')
  assert.equal(model.catalog.id, 'hive:task-v1')
  assert.equal(model.type, 'HiveOptions')
  const second = decode(host.build('p','起草'))
  const third = decode(host.build('p','完成',[],[],second.revision),second)
  assert.equal(second.processor.getSurface('p').componentsModel.get('summary').properties.text,'起草')
  assert.equal(third.processor.getSurface('p').componentsModel.get('summary').properties.text,'完成')
})

test('invalid host content clears old controls and keeps the native fallback',async()=>{
  const host=new Surfaces()
  for(const patch of [
    c=>c.component='UnknownWidget',c=>c.component='Image',c=>c.text={'@call':'openUrl'},
    c=>c.text='x'.repeat(8001),c=>c.text='x'.repeat(360001),c=>c.onClick='run',
  ]){
    const frame=host.build('p','等待')
    patch(frame.messages[1].updateComponents.components[1])
    const el={dataset:{plan:'p'},isConnected:true,replaceChildren(){this.cleared=true}}
    await syncSurface(el,{surface:async()=>frame})
    assert.equal(el.dataset.ready,'no')
    assert.equal(el.cleared,true)
  }
})

test('a deletion ends the frame and out-of-range or foreign widgets are refused', () => {
  const host = new Surfaces()
  const frame = host.question('p', '选择', ['A'])
  const deletion = {version:'1.0', deleteSurface:{surfaceId:'p'}}
  assert.throws(() => decode({...frame, messages:[...frame.messages, deletion, deletion]}))
  for (const patch of [
    {'@catalogId':'external'}, {choices:Array(21).fill('A')}, {choices:[' ']},
    {choices:['x'.repeat(1001)]}, {review:true, multiple:true},
  ]) {
    const modified = structuredClone(frame)
    const options = modified.messages[1].updateComponents.components.find(c => c.id === 'options')
    Object.assign(options,patch)
    assert.throws(() => decode(modified), /INVALID_COMPONENT/)
  }
})
