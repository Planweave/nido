import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createVault} from '../shell/vault.mjs'

const provider={id:'test',endpoint:'https://example.invalid/api'}
test('vault binds to provider AND endpoint, status never decrypts; isolation blocks writes',async t=>{
  const home=mkdtempSync(join(tmpdir(),'nido-vault-'));t.after(()=>rmSync(home,{recursive:true,force:true}))
  let reads=0
  const safeStorage={isEncryptionAvailable:()=>true, encryptString:s=>Buffer.from(s,'utf16le'),decryptString:b=>{reads++;return b.toString('utf16le')}}
  const options={home,platform:'win32',safeStorage}
  const vault=createVault(options)
  assert.equal(await vault.lookup(provider,true),'missing')
  await vault.save(provider,'test-value')
  assert.equal(await vault.lookup(provider,true),'saved');assert.equal(reads,0)
  assert.equal(await vault.lookup({...provider,endpoint:'https://other.invalid'},true),'missing')
  assert.equal(await vault.lookup({...provider,id:'other'},false),'')
  assert.equal(await vault.lookup(provider,false),'test-value')
  const isolated=createVault({...options,isolated:true})
  await assert.rejects(isolated.save(provider,'not-saved'))
  await assert.rejects(isolated.lookup(provider,false))
  const linux=createVault({...options,platform:'linux',safeStorage:{...safeStorage,getSelectedStorageBackend:()=>'basic_text'}})
  await assert.rejects(linux.save(provider,'not-saved'))
  assert.equal(readdirSync(home).length,1)
  assert.ok(!readFileSync(join(home,readdirSync(home)[0])).includes('test-value'))
})
