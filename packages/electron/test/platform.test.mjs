import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { startHost } from '../shell/host.mjs'

test('disabled execution is explicitly reported and preview cannot invoke git',async()=>{
  const home=mkdtempSync(join(tmpdir(),'nido-no-code-'))
  const old=process.env.HIVE_DISABLE_CODE
  process.env.HIVE_DISABLE_CODE='1'
  const host=startHost({home,isolated:true,node:process.execPath,entry:resolve('dist/connect/app/daemon/main.js')})
  if(old===undefined) delete process.env.HIVE_DISABLE_CODE; else process.env.HIVE_DISABLE_CODE=old
  try {
    const {origin,hash}=new URL(await host.ready)
    const post=async path=>(await fetch(origin+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',authorization:'Bearer '+hash.slice(1)},body:'{"meta":{}}'})).json()
    assert.equal((await post('info')).codeAvailable,false)
    assert.match((await post('codePreview')).error,/未启用/)
    assert.match((await post('codeStart')).error,/未启用/)
  } finally {await host.stop();rmSync(home,{recursive:true,force:true})}
})
