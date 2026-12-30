import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import {fixture,meta} from '../../daemon/test/fixture.mjs'

test('standalone chat requires confirmation until the last model response settles', {timeout:6000},async()=>{
  const sent=Promise.withResolvers(), response=Promise.withResolvers()
  const f=await fixture(undefined,'隔离',undefined,{
    secrets:async()=> 'fixture',credentialStatus:async()=>'saved',
    send:async()=>{sent.resolve();return response.promise},
  })
  try {
    await f.ui.updateAISettings({...meta(),expectedRevision:0,
      providers:[{id:'p',label:'隔离',enabled:true,protocol:'chat',endpoint:'https://fixture.invalid/v1'}],
      models:[{id:'model',remoteId:'test',providerId:'p',enabled:true,capabilities:['json']}],routes:{default:'model'}})
    const answer=f.ui.chat({text:'测试',revision:1})
    await Promise.race([answer,sent.promise])
    const active=f.needsWarning()
    response.resolve(Response.json({choices:[{message:{content:JSON.stringify({answer:'完成',choices:[],multiple:false})}}]}))
    await answer
    assert.equal(f.needsWarning(),false)
    assert.equal(active,true)
  } finally {f.close();rmSync(f.dir,{recursive:true,force:true})}
})
