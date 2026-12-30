import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile,rename,writeFile,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { parseAction,storageReady } from './policy.mjs'

// Match the existing Swift app's service and account, using stdin rather than argv.
function keychain(action,account,secret) {
  return new Promise((resolve,reject)=>{
    const child=execFile(join(import.meta.dirname,'keychain'),[],{timeout:20000},(err,stdout)=>{
      if(err) return reject(Error('无法访问系统钥匙串'))
      resolve(stdout)
    })
    child.stdin.on('error',()=>{}).end(JSON.stringify({action,account,secret}))
  })
}

export function createVault({home,platform,safeStorage,isolated}) {
  function accountFor({id,endpoint}) {
    if (isolated) throw Error('隔离模式不访问凭据')
    parseAction({type:'credential',id,endpoint})
    if (platform!=='darwin' && !storageReady(safeStorage,platform)) throw Error('系统安全存储不可用，请启用系统密钥环后重试')
    return `${id}@${endpoint}`
  }
  const file=account=>join(home,createHash('sha256').update(account).digest('hex')+'.enc')
  return {
    async lookup(provider,statusOnly) {
      const account=accountFor(provider)
      if(platform==='darwin') return keychain(statusOnly?'status':'get',account)
      const path=file(account)
      if(!existsSync(path)) return statusOnly?'missing':''
      if(statusOnly) return 'saved'
      return safeStorage.decryptString(await readFile(path))
    },
    async save(provider,secret) {
      const account=accountFor(provider)
      if(typeof secret!=='string'||!secret.trim()||secret.length>16384) throw Error('密钥格式无效')
      if(platform==='darwin') return keychain('save',account,secret)
      const path=file(account), tmp=path+'.'+randomUUID()
      try {
        await writeFile(tmp,safeStorage.encryptString(secret),{flag:'wx',mode:0o600})
        await rename(tmp,path)
      } finally { await rm(tmp,{force:true}) }
    },
  }
}
