import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Router } from '../../../dist/connect/app/daemon/model-router.js'

test('route actual requests, fail closed and invalidate authorization on change', async () => {
  const db = new DatabaseSync(':memory:')
  const sent = []
  const router = new Router(db, async () => 'private-value', async (url, options) => {
    sent.push([url, JSON.parse(options.body).model])
    return Response.json({choices:[{message:{content:'{"ok":true}'}}], usage:{prompt_tokens:8, completion_tokens:3,prompt_tokens_details:{cached_tokens:2}}})
  })
  const providers = ['a','b'].map(id => ({id,label:id,endpoint:`https://${id}.example/v1`,protocol:'chat',enabled:true}))
  const models = providers.map(({id}) => ({id,providerId:id,remoteId:'same',enabled:true,capabilities:['json']}))
  const change = {requestId:randomUUID(),expectedRevision:0,providers,models,routes:{default:'a',review:'b'}}
  const saved = router.update(change)
  assert.deepEqual(router.update(change),saved)
  assert.throws(()=>router.update({...change,routes:{}}),/COLLISION/)
  assert.throws(()=>router.update({...change,requestId:randomUUID()}),/STALE_SETTINGS/)
  const call = purpose => router.model('hi',{},'cheap',undefined,{key:'k',callId:randomUUID(),purpose})
  await assert.rejects(call('plan'),/AUTHORIZATION/)
  assert.equal(sent.length,0)
  router.authorize('k',1)
  const [a,b] = await Promise.all([call('plan'),call('review')])
  assert.deepEqual(sent,[['https://a.example/v1/chat/completions','same'],['https://b.example/v1/chat/completions','same']])
  assert.equal(a.usage.cached_input_tokens,2)
  assert.equal(b.usage.input_tokens,8)
  assert.equal(JSON.stringify(router.snapshot()).includes('private-value'),false)
  providers[1].enabled=false
  router.update({...change,requestId:randomUUID(),expectedRevision:1})
  await assert.rejects(call('plan'),/AUTHORIZATION/)
  router.authorize('k',2)
  await assert.rejects(call('review'),/DISABLED/)
  await assert.rejects(new Router(db,async()=> 'x').model('hi',{},'cheap',undefined,{key:'k',callId:randomUUID(),purpose:'plan'}),/AUTHORIZATION/)
  assert.equal(sent.length,2)
  db.close()
})

test('streaming chat combines complete JSON, captures usage and never retries a failed provider',async()=>{
  const db=new DatabaseSync(':memory:');let calls=0
  const router=new Router(db,async()=> 'fixture',async()=>{
    if(++calls===2)return new Response('private-error',{status:429})
    const parts=[{choices:[{delta:{content:'{"ok":'}}]},{choices:[{delta:{content:'true}'}}]},{choices:[],usage:{prompt_tokens:10,completion_tokens:4}}]
    return new Response(parts.map(x=>'data: '+JSON.stringify(x)+'\r\n\r\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
  })
  router.update({requestId:randomUUID(),expectedRevision:0,providers:[{id:'p',protocol:'chat',label:'test',enabled:true,endpoint:'https://fixture.invalid'}],models:[{id:'m',providerId:'p',enabled:true,remoteId:'test',capabilities:['json']}],routes:{default:'m'}})
  router.authorize('chat',1)
  const ask=()=>router.model('x',{},'cheap',undefined,{key:'chat',callId:randomUUID(),purpose:'chat'})
  const response=await ask();assert.deepEqual(response.value,{ok:true});assert.equal(response.usage.output_tokens,4)
  router.authorize('chat',1)
  await assert.rejects(ask(),/RATE_LIMITED/);assert.equal(calls,2);db.close()
})

test('native stop only cancels the displayed call on its own planner key',async()=>{
  const db=new DatabaseSync(':memory:')
  const router=new Router(db,async()=> 'fixture',async(url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')))))
  assert.equal(typeof router.stopCall,'function')
  router.update({requestId:randomUUID(),expectedRevision:0,providers:[{id:'p',protocol:'chat',label:'test',enabled:true,endpoint:'https://fixture.invalid'}],models:[{id:'m',providerId:'p',enabled:true,remoteId:'test',capabilities:['json']}],routes:{default:'m'}})
  const call=key=>{router.authorize(key,1);return router.model('hi',{},'cheap',undefined,{key,purpose:'plan',callId:'call-'+key})}
  const first=call('a'),second=call('b');await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(router.callsFor('a'),['call-a'])
  assert.throws(()=>router.stopCall('a','call-b'),/STALE/)
  router.stopCall('a','call-a');await assert.rejects(first,/INTERRUPTED/)
  assert.deepEqual(router.callsFor('b'),['call-b'])
  assert.throws(()=>router.stopCall('a','call-a'),/STALE/)
  router.stopCall('b','call-b');await assert.rejects(second,/INTERRUPTED/)
  db.close()
})
