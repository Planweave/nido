import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

export function hostEnvironment(env, platform) {
  const next = {...env}
  if (platform !== 'darwin') next.HIVE_DISABLE_CODE = '1'
  delete next.NODE_OPTIONS
  delete next.ELECTRON_RUN_AS_NODE
  return next
}

// Keep the private stdin pipe open while the app (not the window) is alive.
export function startHost({home,node,entry,isolated,vault}) {
  const env = hostEnvironment(process.env, process.platform)
  if (isolated) env.HIVE_HOME = home
  const child = spawn(node, [entry,'--home',home,isolated?'0':'47615'], {
    windowsHide:true, env, stdio:['pipe','pipe','pipe'],
  })
  const {promise:ready, resolve,reject} = Promise.withResolvers()
  let locked = false, stopping, warning
  const exited = once(child,'close').catch(()=>[])
  const timeout = setTimeout(()=>reject(Error('本机服务启动超时')),30000)
  child.stdin.on('error',()=>{}) // EPIPE while a keychain reply is in flight
  child.stderr.setEncoding('utf8').on('data',chunk=>{ if(chunk.includes('已有写入进程')) locked=true })
  function reply(data) {
    if(child.stdin.writable) child.stdin.write(JSON.stringify(data)+'\n')
  }
  createInterface({input:child.stdout}).on('line',async line=>{
    if (/^http:\/\/127\.0\.0\.1:\d+\/#\w{64}$/.test(line)) {
      clearTimeout(timeout); resolve(line); return
    }
    const kind = line.split(' ',1)[0]
    if(!['HIVE_LIFECYCLE','HIVE_SECRET','HIVE_CREDENTIAL_STATUS'].includes(kind)) return
    let req
    try { req=JSON.parse(line.slice(kind.length+1)) } catch { return }
    if(kind==='HIVE_LIFECYCLE') {
      if(warning && req.requestId===warning.id) warning.done(req.warn !== false)
      return
    }
    let value = ''
    if (!isolated && vault) {
      try { value = await vault.lookup(req,kind==='HIVE_CREDENTIAL_STATUS') } catch { /* fail closed */ }
    }
    reply({requestId:req.requestId,value})
  })
  exited.then(()=>{
    clearTimeout(timeout); warning?.done(true)
    reject(Error(locked?'计划库已被占用，请先退出另一版本的 Nido。':'本机服务启动失败，请检查运行环境及数据目录权限。'))
  })
  function needsWarning() {
    if (!child.stdin.writable || warning) return Promise.resolve(true)
    return new Promise(done=>{
      const id=randomUUID()
      const timer=setTimeout(()=>warning?.done(true),1500)
      warning={id,done(value){ clearTimeout(timer);warning=undefined;done(value) }}
      reply({type:'lifecycle',requestId:id})
    })
  }
  function stop() {
    if (!stopping) {
      child.stdin.end()
      const timer=setTimeout(()=>child.kill('SIGKILL'),6000)
      stopping=exited.finally(()=>clearTimeout(timer))
    }
    return stopping
  }
  return {ready,exited,stop,needsWarning}
}
