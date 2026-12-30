import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync,existsSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { startHost,hostEnvironment } from '../shell/host.mjs'

test('unsupported platforms disable unverified code execution before starting daemon',()=>{
  for(const os of ['win32','linux'])assert.equal(hostEnvironment({},os).HIVE_DISABLE_CODE,'1')
  assert.equal(hostEnvironment({HIVE_DISABLE_CODE:'1'},'darwin').HIVE_DISABLE_CODE,'1')
})
test('separate host holds one writer lock, reports idle and shuts down on pipe EOF', {timeout:25000},async t=>{
  const home=mkdtempSync(join(tmpdir(),'nido-host-'))
  const launch=()=>startHost({home,node:process.execPath,entry:resolve('dist/connect/app/daemon/main.js'),isolated:true})
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const a=launch();t.after(()=>a.stop());const url=await a.ready
  assert.equal(new URL(url).hostname,'127.0.0.1')
  assert.equal(await a.needsWarning(),false)
  const b=launch();t.after(()=>b.stop());await assert.rejects(b.ready,/占用|运行/)
  assert.ok(existsSync(join(home,'data/daemon.json')))
  await a.stop();assert.equal(existsSync(join(home,'data/daemon.json')),false)
  const c=launch();t.after(()=>c.stop());await c.ready;await c.stop()
})
