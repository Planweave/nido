import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mkdtempSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { killChildren } from './children.js'
import { listen } from './http.js'
import { Service } from './service.js'
import { check } from './store.js'

process.umask(0o077)
const args = process.argv.slice(2)
// The desktop app starts the host with `--home <folder> <port>` for real use.
const desktop = args.length === 3 && args[0] === '--home'
check(desktop || !args.length || (args.length === 1 && args[0] === '--isolated'), '启动参数无效')
const root = desktop ? resolve(args[1]!) : resolve(import.meta.dirname, '../../../..')
const directory = desktop
  ? join(root, 'data')
  : args.length
    ? mkdtempSync(join(tmpdir(), 'hive-simulation-'))
    : join(root, '.hive-simulation')
mkdirSync(directory, { recursive: true, mode: 0o700 })
const info = lstatSync(directory)
// Windows inherits the private profile ACL; POSIX mode and UID are not meaningful there.
check(info.isDirectory() && (process.platform === 'win32' ||
  (info.uid === process.getuid?.() && !(info.mode & 0o077))), '数据目录须为本人专用')
const pending = new Map<string,(value:string)=>void>()
if (desktop) createInterface({input:process.stdin}).on('line',line=>{
  try {
    const {requestId,value,type}=JSON.parse(line)
    if (type === 'lifecycle' && typeof requestId === 'string') {
      console.log('HIVE_LIFECYCLE ' + JSON.stringify({requestId,warn:needsWarning()}))
      return
    }
    pending.get(requestId)?.(typeof value==='string'?value:'')
  } catch { /* Ignore incomplete bridge replies. */ }
})
const source = desktop ? 'Nido · 本机' : '【模拟】隔离空间 · 离线演示'
// Ask the app over its pipe. HIVE_SECRET returns the key for one send; HIVE_CREDENTIAL_STATUS only says whether one exists.
const ask = (kind:'HIVE_SECRET'|'HIVE_CREDENTIAL_STATUS', p:{id:string;endpoint:string}, wait:number) => new Promise<string>(resolve=>{
  const requestId=randomUUID()
  const timer=setTimeout(()=>{pending.delete(requestId);resolve('')},wait)
  pending.set(requestId,value=>{clearTimeout(timer);pending.delete(requestId);resolve(value)})
  console.log(kind+' '+JSON.stringify({requestId,id:p.id,endpoint:p.endpoint}))
})
const bridged = desktop && !process.env.HIVE_HOME
const service = new Service(directory, async()=>{throw Error('MODEL_REQUIRED')}, source, false, {
  simulation: !desktop,
  secrets: async p=>bridged ? ask('HIVE_SECRET',p,15000) : '',
  ...(bridged && {credentialStatus: async (p:{id:string;endpoint:string})=>{
    const value=await ask('HIVE_CREDENTIAL_STATUS',p,3000)
    if(value!=='saved'&&value!=='missing')throw Error('CREDENTIAL_STATUS_UNAVAILABLE')
    return value
  }}),
})
const { url, token, close, needsWarning } = await listen(service, undefined, desktop ? Number(args[2]) : 0)
const file = join(directory, 'daemon.json')
const tmp = file + '.' + process.pid
writeFileSync(tmp, JSON.stringify({ url, token }), { mode: 0o600, flag: 'wx' })
renameSync(tmp, file)
console.log(
  (desktop ? '数据目录 ' : '模拟目录 ') + directory + '\n' + source + '\n仅本人使用，勿分享带口令的本机链接。\n' + url + '/#' + token,
)
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  rmSync(file, { force: true })
  // Refuse new model calls first, then end the ones in flight.
  close()
  killChildren()
  // Let the planner record the interrupted calls and remove their temporary files.
  for (const end = Date.now() + 2000; service.isBusy() && Date.now() < end; ) await delay(20)
  process.exit()
}
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop)
// The app holds this pipe open. It closes even if the app crashes.
if (desktop) process.stdin.on('end', stop).resume()
