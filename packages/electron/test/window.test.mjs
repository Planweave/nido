import test from 'node:test'
import assert from 'node:assert/strict'
import { lifecycle, fitBounds, isBoard, parseAction, storageReady } from '../shell/policy.mjs'

function scenario({tray=true, busy=true,answers=[]}={}) {
  const events=[]
  const controller=lifecycle({
    canHide:()=>tray, needsWarning:async()=>busy,
    prompt:async kind=>{events.push(kind);return answers.shift()},
    background:hide=>events.push(hide?'hide':'minimize'),
    show:()=>events.push('focus'), stop:async()=>events.push('stop'),
  })
  return {events,controller}
}

test('first close can be cancelled; only a confirmed close acknowledges background use',async()=>{
  const {controller:c,events}=scenario({answers:['cancel','background']})
  await c.close(); await c.close(); c.open(); await c.close()
  assert.deepEqual(events,['close','close','hide','focus','hide'])
})
test('tray unavailable: keep a way back via taskbar',async()=>{
  const {controller:c,events}=scenario({tray:false,answers:['background']})
  await c.close();c.open();assert.deepEqual(events,['minimize','focus'])
})
test('concurrent quits and close while prompting cannot stop twice',async()=>{
  const {controller:c,events}=scenario({answers:['quit']})
  await Promise.all([c.quit(),c.quit(),c.close()]);c.open();await c.quit()
  assert.deepEqual(events,['quit','stop'])
})
test('close -> quit can still cancel; background from quit is not approval to stop',async()=>{
  const {controller:c,events}=scenario({answers:['quit','cancel','background']})
  await c.close();await c.quit();assert.deepEqual(events,['close','quit','quit','hide'])
})
test('idle quit stops directly, status lookup failure requires confirmation',async()=>{
  const a=scenario({busy:false});await a.controller.quit();assert.deepEqual(a.events,['stop'])
  const b=scenario({busy:Promise.reject(new Error('offline')),answers:['cancel']});await b.controller.quit();assert.deepEqual(b.events,['quit'])
})
test('a missing display cannot leave the titlebar unreachable; secondary display placement is retained',()=>{
  const d=[{x:0,y:25,width:1280,height:735},{x:-1600,y:0,width:1600,height:900}]
  const normal={x:-1500,y:50,width:1000,height:700}
  assert.deepEqual(fitBounds(normal,d),normal)
  assert.deepEqual(fitBounds({x:4000,y:-200,width:1800,height:950},d),{x:0,y:25,width:1280,height:735})
  assert.deepEqual(fitBounds(null,d),{x:0,y:25,width:1280,height:735})
})
test('bridge only accepts the exact daemon board and narrowly typed actions',()=>{
  const base='http://127.0.0.1:40101'
  assert.ok(isBoard(base+'/#abc',base))
  for(const bad of [base+'/other',base+'/?page=2','file:///','http://localhost:40101/','not a url'])assert.equal(isBoard(bad,base),false)
  assert.deepEqual(parseAction({type:'folder'}),{type:'folder'})
  assert.equal(parseAction({type:'save',name:'笔记.md',text:'abc'}).name,'笔记.md')
  for(const req of [null,{type:'read'},{type:'folder',path:'/tmp'},{type:'save',name:'../note',text:''},{type:'save',name:'C:\\file',text:'x'},{type:'credential',id:'p',endpoint:'http://example.org'}])assert.throws(()=>parseAction(req))
})
test('Linux without a keyring cannot save using plaintext fallback',()=>{
  const api={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'basic_text'}
  assert.equal(storageReady(api,'linux'),false)
  assert.equal(storageReady({...api,getSelectedStorageBackend:()=>'gnome_libsecret'},'linux'),true)
  assert.equal(storageReady({isEncryptionAvailable:()=>false},'win32'),false)
})
