import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture,mock,v1Node,meta} from './fixture.mjs'
import {rmSync} from 'node:fs'

test('planning status separates configuration, key availability and confirmed responses without automatic probes',async t=>{
  let status='missing',requests=0
  const f=await fixture(mock([v1Node('测试')]),'【模拟】',undefined,{
    secrets:async()=> 'fixture',credentialStatus:async()=>status,
    send:async()=>{requests++;return Response.json({choices:[{message:{content:'{"ok":true}'}}]})},
  })
  t.after(()=>{f.close();rmSync(f.dir,{recursive:true,force:true})})
  assert.equal((await f.ui.info()).planningStatus,'未配置')
  await f.ui.updateAISettings({...meta(),expectedRevision:0,providers:[{id:'p',label:'隔离',enabled:true,protocol:'chat',endpoint:'https://fixture.invalid/v1'}],models:[{id:'model',remoteId:'local-test',providerId:'p',enabled:true,capabilities:['json']}],routes:{default:'model'}})
  assert.equal((await f.ui.info()).planningStatus,'不可用')
  status='saved'
  assert.equal((await f.ui.info()).planningStatus,'已配置，尚未验证')
  assert.equal(requests,0)
  const router=f.service.router
  router.authorize('fixture',1)
  await router.model('test',{},'cheap',undefined,{key:'fixture',callId:crypto.randomUUID(),purpose:'plan'})
  assert.equal((await f.ui.info()).planningStatus,'上次已接通')
  assert.equal(requests,1)
})
