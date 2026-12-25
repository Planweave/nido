// M2 acceptance (§6): the AI SDK speaks four protocols through Hive's own fetch guard.
// Every service here is an in-process fake; nothing leaves the machine and no model is billed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Router } from '../../../dist/connect/app/daemon/model-router.js'

const schema = {type:'object',additionalProperties:false,required:['ok'],properties:{ok:{type:'boolean'}}}
const sse = (events, type = 'text/event-stream') =>
  new Response(events.map(([event, data]) => (event ? `event: ${event}\n` : '') + 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + '\n\n').join(''), {headers:{'content-type':type}})

const replies = {
  'openai-chat': () => sse([
    [null,{id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{role:'assistant',content:'{"ok":'}}]}],
    [null,{id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{content:'true}'},finish_reason:'stop'}]}],
    [null,{id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[],usage:{prompt_tokens:10,completion_tokens:4,prompt_tokens_details:{cached_tokens:3}}}],
    [null,'[DONE]'],
  ]),
  'openai-responses': () => sse([
    ['response.created',{type:'response.created',sequence_number:0,response:{id:'r',object:'response',created_at:1,model:'m',status:'in_progress',output:[]}}],
    ['response.output_item.added',{type:'response.output_item.added',sequence_number:1,output_index:0,item:{type:'message',id:'msg',role:'assistant',status:'in_progress',content:[]}}],
    ['response.output_text.delta',{type:'response.output_text.delta',sequence_number:2,item_id:'msg',output_index:0,content_index:0,delta:'{"ok":true}',logprobs:[]}],
    ['response.output_item.done',{type:'response.output_item.done',sequence_number:3,output_index:0,item:{type:'message',id:'msg',role:'assistant',status:'completed',content:[{type:'output_text',text:'{"ok":true}',annotations:[]}]}}],
    ['response.completed',{type:'response.completed',sequence_number:4,response:{id:'r',object:'response',created_at:1,model:'m',status:'completed',output:[],usage:{input_tokens:10,output_tokens:4,input_tokens_details:{cached_tokens:3},output_tokens_details:{reasoning_tokens:0}}}}],
  ]),
  anthropic: () => sse([
    ['message_start',{type:'message_start',message:{id:'a',type:'message',role:'assistant',model:'m',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:7,cache_read_input_tokens:3,output_tokens:0}}}],
    ['content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}}],
    ['content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'{"ok":true}'}}],
    ['content_block_stop',{type:'content_block_stop',index:0}],
    ['message_delta',{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}}],
    ['message_stop',{type:'message_stop'}],
  ]),
  google: () => sse([
    [null,{candidates:[{content:{role:'model',parts:[{text:'{"ok":true}'}]},finishReason:'STOP',index:0}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,totalTokenCount:14,cachedContentTokenCount:3}}],
  ]),
}
const landing = {
  'openai-chat': ['https://fake.invalid/v1/chat/completions','authorization',b=>b.response_format?.type==='json_schema'],
  'openai-responses': ['https://fake.invalid/v1/responses','authorization',b=>b.text?.format?.type==='json_schema'],
  anthropic: ['https://fake.invalid/v1/messages','x-api-key',b=>b.output_config?.format?.type==='json_schema'||Array.isArray(b.tools)],
  google: ['https://fake.invalid/v1/models/remote:streamGenerateContent?alt=sse','x-goog-api-key',b=>b.generationConfig?.responseMimeType==='application/json'],
}

function setup(protocol, send, kind = 'custom') {
  const db = new DatabaseSync(':memory:')
  const router = new Router(db, async () => 'fixture-key', send)
  const endpoint = kind === 'magpie' ? 'http://127.0.0.1:3425/v1' : 'https://fake.invalid/v1'
  router.update({requestId:randomUUID(),expectedRevision:0,providers:[{id:'p',label:'fake',protocol,endpoint,enabled:true,kind,presetId:null}],models:[{id:'m',providerId:'p',remoteId:'remote',enabled:true,capabilities:['json'],meta:null}],routes:{default:'m'}})
  const ask = (extra = {}) => {router.authorize('k',router.revision);return router.model('hi',schema,'cheap',extra.note,{key:'k',callId:extra.callId??randomUUID(),purpose:'plan',planId:extra.planId})}
  return {db, router, ask}
}
const headerNames = init => Object.keys(Object.fromEntries(new Headers(init.headers)))

for (const protocol of Object.keys(replies)) {
  test(`${protocol}: request lands on the protocol path with structured output, JSON and usage come back`, async () => {
    const sent = []
    const {db, ask} = setup(protocol, async (url, init) => {sent.push([String(url), init]);return replies[protocol]()})
    const notes = []
    const result = await ask({note:n=>notes.push(n)})
    assert.deepEqual(result.value, {ok:true})
    assert.equal(result.model, 'remote')
    assert.equal(sent.length, 1)
    const [url, init] = sent[0], [path, auth, structured] = landing[protocol]
    assert.equal(url, path)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.ok(headerNames(init).includes(auth), headerNames(init).join())
    assert.ok(structured(JSON.parse(init.body)), init.body.slice(0,400))
    assert.ok(!JSON.stringify(result).includes('fixture-key'))
    assert.equal(result.usage.output_tokens, 4)
    assert.ok(result.usage.input_tokens >= 7)
    assert.equal(result.usage.cached_input_tokens, 3)
    assert.ok(notes.includes('已连接，正在接收回复'))
    const row = db.prepare('SELECT state,usage,errorCode FROM ai_calls').get()
    assert.equal(row.state, 'done')
    db.close()
  })
}

test('Magpie gets its fixed key and the plan as session; nothing else about the task in headers', async () => {
  let seen
  const {db, ask} = setup('openai-chat', async (url, init) => {
    if(String(url).endsWith('/api/hello'))return Response.json({name:'magpie'})
    seen = [String(url), new Headers(init.headers)];return replies['openai-chat']()
  }, 'magpie')
  await ask({planId:'plan-1'})
  assert.equal(seen[0], 'http://127.0.0.1:3425/v1/chat/completions')
  assert.ok(seen[1].get('authorization') === 'Bearer '+'magpie-hive')
  assert.equal(seen[1].get('x-magpie-session'), 'plan-1')
  db.close()
})

test('changed Magpie identity blocks both catalog and prompt requests',async()=>{
  const urls=[]
  const {db,router,ask}=setup('openai-chat',async (url,init)=>{
    urls.push(String(url));assert.equal(init.body,undefined)
    assert(!headerNames(init).includes('authorization'))
    return Response.json({name:'different'})
  },'magpie')
  await assert.rejects(router.list({providerId:'p',revision:router.revision}),/PROVIDER_UNAVAILABLE/)
  await assert.rejects(ask(),/PROVIDER_UNAVAILABLE/)
  assert.deepEqual(urls,Array(2).fill('http://127.0.0.1:3425/api/hello'))
  db.close()
})

const failures = {
  'stream closed after JSON without finish reason': [async()=>sse([[null,{id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{content:'{"ok":true}'}}]}]]),'STREAM_INTERRUPTED'],
  'HTTP 401': [async () => new Response('{"error":{"message":"private"}}',{status:401,headers:{'content-type':'application/json'}}), 'CREDENTIAL_REQUIRED'],
  'HTTP 429': [async () => new Response('{"error":{"message":"private"}}',{status:429,headers:{'content-type':'application/json'}}), 'RATE_LIMITED'],
  'HTTP 500': [async () => new Response('{}',{status:500,headers:{'content-type':'application/json'}}), 'PROVIDER_ERROR'],
  'network error': [async () => {throw new TypeError('fetch failed')}, 'PROVIDER_UNAVAILABLE'],
  'stream cut mid-JSON': [async () => new Response('data: '+JSON.stringify({id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{content:'{"ok":'}}]})+'\n\n',{headers:{'content-type':'text/event-stream'}}), 'STREAM_INTERRUPTED'],
  'not JSON at all': [async () => sse([[null,{id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{content:'hello'},finish_reason:'stop'}]}],[null,'[DONE]']]), 'INVALID_RESPONSE'],
  'oversized stream': [async () => new Response(new ReadableStream({start(c){const chunk=new TextEncoder().encode('data: '+JSON.stringify({id:'c',object:'chat.completion.chunk',created:1,model:'m',choices:[{index:0,delta:{content:'x'.repeat(65536)}}]})+'\n\n');for(let i=0;i<80;i++)c.enqueue(chunk);c.close()}}),{headers:{'content-type':'text/event-stream'}}), 'RESPONSE_TOO_LARGE'],
}
for (const [name, [send, code]] of Object.entries(failures)) {
  test(`${name} maps to ${code}, is recorded once and never retried`, async () => {
    let calls = 0
    const {db, ask} = setup('openai-chat', async (...a) => {calls++;return send(...a)})
    await assert.rejects(ask(), e => e.message === code)
    assert.equal(calls, 1)
    const row = db.prepare('SELECT state,errorCode FROM ai_calls').get()
    assert.deepEqual({...row}, {state:'failed', errorCode:code})
    db.close()
  })
}

test('stopCall aborts a streaming call mid-reply as CALL_INTERRUPTED', async () => {
  let opened
  const {db, router, ask} = setup('anthropic', async (url, {signal}) => new Response(new ReadableStream({start(c){
    c.enqueue(new TextEncoder().encode('event: message_start\ndata: '+JSON.stringify({type:'message_start',message:{id:'a',type:'message',role:'assistant',model:'m',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:0}}})+'\n\n'))
    opened()
    signal.addEventListener('abort',()=>c.error(signal.reason))
  }}),{headers:{'content-type':'text/event-stream'}}))
  const started = new Promise(r => opened = r)
  const call = ask({callId:'call-x'})
  await started
  assert.deepEqual(router.callsFor('k'), ['call-x'])
  router.stopCall('k','call-x')
  await assert.rejects(call, /CALL_INTERRUPTED/)
  assert.deepEqual(router.callsFor('k'), [])
  db.close()
})

test('a settings change mid-call interrupts it; the late reply cannot land', async () => {
  let release
  const {db, router, ask} = setup('google', async (url, {signal}) => {
    await new Promise(r => {release = r; signal.addEventListener('abort', r)})
    if (signal.aborted) throw signal.reason
    return replies.google()
  })
  const call = ask()
  await new Promise(r => setImmediate(r))
  const s = router.snapshot()
  router.update({requestId:randomUUID(),expectedRevision:s.revision,providers:s.providers,models:s.models,routes:s.routes})
  release()
  await assert.rejects(call, /CALL_INTERRUPTED/)
  db.close()
})

test('the bundled SDK is self-contained and leaves the Vercel gateway, OIDC and process spawning out', async () => {
  const { readFileSync } = await import('node:fs')
  const bundle = readFileSync(new URL('../../../dist/connect/app/daemon/vendor/ai.js', import.meta.url), 'utf8')
  for (const word of ['child_process', '@vercel/oidc', 'VERCEL_OIDC', 'cross-spawn']) assert.equal(bundle.includes(word), false, word)
  assert.equal(/\bfrom\s*["'](?!node:)[^"'./][^"']*["']/.test(bundle), false, 'bare package import left in bundle')
})
