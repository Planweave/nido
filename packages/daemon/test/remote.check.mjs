import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture,mock,v1Node as node,meta} from './fixture.mjs'
import {randomBytes} from 'node:crypto'
import {rmSync} from 'node:fs'

async function setup(t) {
  const f=await fixture(mock([node('选主题',[],'探索',['读书会','散步']),node('成文',[1])]))
  t.after(()=>{f.close();rmSync(f.dir,{recursive:true,force:true})})
  const admin=(action,params={})=>f.post('remote',{meta:{action,...params}})
  assert.equal((await admin('status')).enabled,false)
  const {endpoint}=await admin('start',{address:'127.0.0.1',port:0})
  const {Device}=await import('../../../dist/connect/app/daemon/remote-wire.js')
  return {f,admin,endpoint,Device}
}
async function pair(ctx,write=true) {
  const {admin,Device}=ctx
  const {invite}=await admin('invite')
  const d=await Device.join(invite,'隔离手机')
  const {pending}=await admin('status')
  assert.equal(pending.id,d.id)
  await assert.rejects(Device.join(invite,'重复配对'))
  await assert.rejects(d.read())
  await admin('approve',{id:d.id,write})
  return d
}
test('isolated endpoint, single-use invitation, scoped identity, revision, return, sign and revoke',async t=>{
  const ctx=await setup(t),{admin,f,endpoint}=ctx
  assert.equal((await fetch(endpoint+'/api/list',{method:'POST',headers:f.headers})).status,404)
  await assert.rejects(admin('start',{address:'0.0.0.0',port:0}))
  const readOnly=await pair(ctx,false),d=await pair(ctx)
  await f.ui.confirm(await f.ui.plan('【模拟】邀请函',meta()),meta())
  const before=await d.read()
  assert.equal(before.plans.length,1)
  assert.doesNotMatch(JSON.stringify(before),/planningCall|artifacts|approval|usage|runId|packet/)
  const decision=before.plans[0].items[0]
  assert.deepEqual(decision.choices,['读书会','散步'])
  const choose={...decision.ref,action:'choose',choice:'读书会'}
  await assert.rejects(readOnly.act(choose),/DENIED/)
  await assert.rejects(d.act({...choose,action:'delete'}))
  await assert.rejects(d.act({...choose,revision:0}))
  await d.act(choose)
  await assert.rejects(d.act(choose))
  await f.wait(p=>p.cards.some(c=>c.kind==='signoff'))
  const item=(await d.read()).plans[0].items[0]
  assert.match(item.preview,/结果/)
  await assert.rejects(d.act({...item.ref,previewHash:'wrong',action:'sign'}))
  await d.act({...item.ref,action:'return',note:'补上地点'})
  await f.wait(p=>p.cards.some(c=>c.kind==='signoff'))
  await assert.rejects(d.act({...item.ref,action:'sign'}))
  await d.act({...(await d.read()).plans[0].items[0].ref,action:'sign'})
  assert.equal((await f.read()).stage,'signed')
  await admin('revoke',{id:d.id})
  await assert.rejects(d.read())
  await admin('stop')
  await assert.rejects(readOnly.read())
})
test('expired invitations, wrong host, reconnect, duplicate packets and SSH rollback',async t=>{
  const ctx=await setup(t),other=await setup(t),{admin,Device,endpoint}=ctx
  const invite=(await admin('invite')).invite
  t.mock.timers.enable({apis:['Date'],now:Date.now()});t.mock.timers.tick(301000)
  await assert.rejects(Device.join(invite,'过期'))
  t.mock.timers.reset()
  const d=await pair(ctx)
  await assert.rejects(d.switchTo('ssh',other.endpoint))
  assert.equal(d.endpoint,endpoint)
  const frames=[],original=globalThis.fetch
  t.mock.method(globalThis,'fetch',async (url,opts)=>{frames.push(opts.body);return original(url,opts)})
  await d.read()
  const res=await original(endpoint+'/exchange',{method:'POST',body:frames.at(-1)})
  assert.equal(res.ok,false)
  await admin('stop');await admin('start',{address:'127.0.0.1',port:Number(new URL(endpoint).port)})
  assert.deepEqual((await d.read()).plans,[])
})
test('relay accepts only encrypted frames; host connects outbound',async t=>{
  const ctx=await setup(t),{admin,f}=ctx
  const {relay}=await import('../remote/relay.mjs')
  const key=randomBytes(32).toString('hex'),seen=[]
  const server=await relay(key,0)
  server.on('request',req=>req.on('data',b=>seen.push(b.toString())))
  t.after(()=>{server.close();server.closeAllConnections()})
  const url='http://127.0.0.1:'+server.address().port
  assert.equal((await fetch(url+'/exchange',{method:'POST',body:'plain text'})).ok,false)
  await admin('relay',{url,key})
  const {invite}=await admin('invite',{mode:'relay'})
  const mobile=await ctx.Device.join(invite,'隔离手机')
  await admin('approve',{id:mobile.id,write:false})
  assert.equal((await mobile.read()).write,false)
  const d=await pair(ctx)
  await f.ui.confirm(await f.ui.plan('【模拟】邀请函',meta()),meta())
  await d.switchTo('relay',url)
  const item=(await d.read()).plans[0].items[0]
  await d.act({...item.ref,action:'choose',choice:'读书会'})
  assert.equal((await f.read()).nodes[0].phase==='waiting_human',false)
  assert.doesNotMatch(seen.join(''),/邀请函|读书会|隔离手机|plans|revision|choice/)
  await admin('unrelay');await assert.rejects(d.read())
  await d.restore();assert.equal((await d.read()).plans.length,1)
})
