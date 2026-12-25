import {execFileSync,spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,lstatSync,readdirSync,realpathSync,rmSync,chmodSync,existsSync} from 'node:fs'
import {dirname,join,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import type {DatabaseSync} from 'node:sqlite'

type Start={repo:string;base:string;task:string;paths:string[];requestId:string;budget:number;revision:number;confirmed:boolean}
type Review={action:'return'|'accept'|'reverify'|'stop';runId:string;version:number;digest:string;requestId:string;feedback?:string;confirmed:boolean;revision:number;reviewedTests?:boolean}
type File={path:string;content:string;mode?:number}
type Edit=(input:Run,files:File[],signal:AbortSignal)=>Promise<{files:File[];usage:number|null}>
type Run=Start & {runId:string;planId:string;attempt:number;version:number;directory:string;state:string;digest:string;changes:string[];checks:string;usage:number|null;diff:string;testsChanged:boolean;verifyOnly:boolean}
function check(ok:unknown,code='INVALID_CODE_REQUEST'):asserts ok{if(!ok)throw Error(code)}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const active=['queued','editing','verifying']
const allowed=(path:string)=>path.length<=240 && !/[\x00-\x1f\\]/.test(path) && path.split('/').every(p=>p && !['.','..','.git','node_modules'].includes(p.toLowerCase())&&!/^(\.env|\.npmrc|\.netrc|id_rsa|credentials|secrets?)|\.(pem|key|p12|pfx)$/i.test(p))
const git=(repo:string,...args:string[])=>execFileSync('/usr/bin/git',['-c','core.fsmonitor=false','-C',repo,...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''},stdio:'pipe',timeout:5000,maxBuffer:8*1024*1024})
function text(data:Buffer){check(data.length<=512000&&!data.includes(0)&&Buffer.from(data.toString()).equals(data),'UNSUPPORTED_FILE');return data.toString()}
function baseline(repo:string,base:string){
  check(isAbsolute(repo)&&realpathSync(repo)===git(repo,'rev-parse','--show-toplevel').toString().trim(),'INVALID_REPOSITORY')
  check(/^[a-f0-9]{40,64}$/.test(base)&&git(repo,'rev-parse','HEAD').toString().trim()===base,'HEAD_CHANGED')
  const entries=git(repo,'ls-tree','-rz','-l',base).toString().split('\0').filter(Boolean)
  check(entries.length<=1000,'REPOSITORY_TOO_LARGE')
  let total=0
  const ids=entries.map(row=>{
    const match=/^(100644|100755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(row)
    check(match&&allowed(match[4]!),'UNSUPPORTED_FILE')
    const size=Number(match[3]);total+=size;check(size<=512000&&total<=6000000,'REPOSITORY_TOO_LARGE')
    return {path:match[4]!,mode:match[1]==='100755'?0o755:0o644,oid:match[2]!}
  })
  // Read committed blobs only. No checkout hooks, side effects on the original index or branch.
  return ids.map(({path,mode,oid})=>({path,mode,content:text(git(repo,'cat-file','blob',oid))}))
}
function copy(root:string,files:File[]){
  for(const f of files){check(allowed(f.path));const dest=join(root,f.path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,f.content,{flag:'wx'});chmodSync(dest,f.mode??0o644)}
}
function capture(root:string){
  const files:File[]=[];let size=0
  function walk(prefix:string){
    check(prefix.length<=240&&lstatSync(join(root,prefix)).isDirectory(),'UNSUPPORTED_FILE')
    for(const name of readdirSync(join(root,prefix)).sort()){
      const path=prefix+name;check(allowed(path),'UNSUPPORTED_FILE');const dest=join(root,path),st=lstatSync(dest)
      if(st.isDirectory())walk(path+'/')
      else {size+=st.size;check(st.isFile()&&st.nlink===1&&st.size<=512000&&size<=6500000&&files.length<1100,'UNSUPPORTED_FILE');files.push({path,mode:st.mode&511,content:text(readFileSync(dest))})}
    }
  }
  walk('');return files
}
const digest=(base:string,files:File[])=>hash([base,files.slice().sort((a,b)=>a.path<b.path?-1:1).map(f=>[f.path,f.mode,f.content])])

// Only an immutable copy of the captured files is visible to the verifier.
async function verify(files:File[],signal:AbortSignal,base:File[]){
  if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec'))return 'UNVERIFIED'
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'hive-verify-'))),root=join(dir,'src'),temp=join(dir,'tmp')
  mkdirSync(root);mkdirSync(temp)
  try{
    copy(root,files)
    const node=realpathSync(process.execPath), compiler=realpathSync(join(import.meta.dirname,'../compiler'))
    const typecheck=(rows:File[])=>JSON.parse(rows.find(f=>f.path==='package.json')?.content??'{}').scripts?.typecheck
    const required=typecheck(base) || typecheck(files)
    const profile=`(version 1)(deny default)(import "bsd.sb")(deny network*)(allow file-map-executable (literal ${JSON.stringify(node)}) (subpath "/System") (subpath "/usr/lib"))(allow process-fork)(allow process-exec (literal ${JSON.stringify(node)}))
      (allow sysctl-read)(allow mach-lookup (global-name "com.apple.system.logger"))
      (allow file-read-metadata)(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/null") (literal "/dev/urandom") (literal ${JSON.stringify(node)}) (subpath ${JSON.stringify(dir)}) (subpath ${JSON.stringify(compiler)}))
      (allow file-write* (literal "/dev/null") (subpath ${JSON.stringify(temp)}))`
    const run=(ts:boolean)=>new Promise<string>(resolve=>{
      if(signal.aborted)return resolve('CANCELLED')
      const args=ts?[join(compiler,'tsc.js'),'--noEmit']:['--test','--test-reporter=tap']
      const child=spawn('/usr/bin/sandbox-exec',['-p',profile,node,...args],{cwd:root,env:{HOME:temp,TMPDIR:temp,PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],detached:true})
      let output='',reason=''
      const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}}
      const stop=()=>{reason='CANCELLED';kill()};signal.addEventListener('abort',stop,{once:true})
      const timer=setTimeout(()=>{reason='TIMEOUT';kill()},30000)
      child.stdout.on('data',chunk=>{output+=chunk;if(output.length>512000){reason='OUTPUT_LIMIT';kill()}})
      child.stderr.resume()
      child.on('error',()=>{reason='UNVERIFIED'})
      child.on('close',code=>{
        clearTimeout(timer);signal.removeEventListener('abort',stop);kill()
        if(ts)return resolve(reason||(code===0?'TYPECHECK_PASS':'TYPECHECK_FAILED'))
        const count=Number(/^# pass (\d+)$/m.exec(output)?.[1])
        resolve(reason||(!/^# tests \d+$/m.test(output)?'UNVERIFIED':code!==0?'TEST_FAILED':!count?'NO_TESTS':`PASS ${count}`))
      })
    })
    const result=await run(false)
    if(result.startsWith('PASS')&&required){
      if(required!=='tsc --noEmit'||typecheck(files)!==required)return 'TYPECHECK_UNAVAILABLE'
      const types=await run(true)
      return types==='TYPECHECK_PASS'?result+' · '+types:types
    }
    return result
  }finally{rmSync(dir,{recursive:true,force:true})}
}

export class CodeRuns {
  private active=new Map<string,AbortController>()
  private queue:string[]=[]
  constructor(private db:DatabaseSync,private home:string,private edit:Edit,private capacity:()=>boolean,private wake:()=>void){
    db.exec(`CREATE TABLE IF NOT EXISTS code_runs(runId TEXT PRIMARY KEY,planId TEXT,nodeId TEXT,attempt INTEGER,base TEXT,worktreeRef TEXT,state TEXT,version INTEGER,data TEXT,UNIQUE(planId,nodeId,attempt));
      CREATE TABLE IF NOT EXISTS code_evidence(runId TEXT,digest TEXT,manifest TEXT,checks TEXT,createdAt TEXT);
      CREATE TABLE IF NOT EXISTS code_requests(id TEXT PRIMARY KEY,hash TEXT,runId TEXT);`)
    for(const r of db.prepare("SELECT data FROM code_runs WHERE state IN ('queued','editing','verifying')").all())this.save(JSON.parse(String(r.data)),'interrupted')
  }
  get busy(){return this.active.size}
  list(){return this.db.prepare('SELECT data FROM code_runs ORDER BY rowid DESC LIMIT 40').all().map(row=>{const r:Run=JSON.parse(String(row.data));return {runId:r.runId,state:r.state,task:r.task,attempt:r.attempt}})}
  get(id:string):Run{const row=this.db.prepare('SELECT data FROM code_runs WHERE runId=?').get(id);check(row,'UNKNOWN_RUN');return JSON.parse(String(row.data))}
  private save(r:Run,state:string){
    r.state=state;r.version++
    this.db.prepare(`INSERT INTO code_runs VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(runId) DO UPDATE SET state=excluded.state,version=excluded.version,data=excluded.data`).run(r.runId,r.planId,'edit',r.attempt,r.base,r.directory,state,r.version,JSON.stringify(r));return r
  }
  preview(repo:string){const base=git(repo,'rev-parse','HEAD').toString().trim();const files=baseline(repo,base);return {base,paths:files.map(f=>f.path)}}
  private prior(input:Start|Review){
    check(typeof input.requestId==='string'&&input.requestId.length>0&&input.requestId.length<=128)
    const old=this.db.prepare('SELECT * FROM code_requests WHERE id=?').get(input.requestId)
    if(old){check(old.hash===hash(input),'REQUEST_COLLISION');return this.get(String(old.runId))}
    return undefined
  }
  private record(input:Start|Review,r:Run,state:string,previous?:Run){
    this.db.exec('BEGIN IMMEDIATE')
    try{if(previous)this.save(previous,'returned');this.db.prepare('INSERT INTO code_requests VALUES(?,?,?)').run(input.requestId,hash(input),r.runId);this.save(r,state);this.db.exec('COMMIT')}catch(e){this.db.exec('ROLLBACK');throw e}
    if(state==='queued'){this.queue.push(r.runId);queueMicrotask(()=>this.pump())}
    return r
  }
  start(input:Start){
    const prior=this.prior(input);if(prior)return prior
    check(process.env.HIVE_DISABLE_CODE!=='1'&&input.confirmed===true&&typeof input.task==='string'&&input.task.trim()&&input.task.length<=8000&&Number.isSafeInteger(input.budget)&&input.budget>0&&input.budget<=300000)
    check(Array.isArray(input.paths)&&input.paths.length>0&&input.paths.length<=20&&input.paths.every(p=>typeof p==='string'&&allowed(p)))
    check(Object.keys(input).every(k=>['requestId','repo','task','paths','budget','base','revision','confirmed'].includes(k))&&Number.isSafeInteger(input.revision))
    const files=baseline(input.repo,input.base),directory=mkdtempSync(join(this.home,'code-'))
    copy(directory,files)
    return this.record(input,{...input,runId:randomUUID(),planId:randomUUID(),attempt:1,version:0,directory,state:'queued',digest:digest(input.base,files),changes:[],checks:'',diff:'',usage:null,testsChanged:false,verifyOnly:false},'queued')
  }
  review(input:Review):Run{
    const prior=this.prior(input);if(prior)return prior
    const r=this.get(input.runId)
    check(r.version===input.version&&r.digest===input.digest,'STALE_RUN')
    if(input.action==='stop'&&active.includes(r.state)){this.active.get(r.runId)?.abort();return this.record(input,r,'cancelled')}
    check(input.confirmed===true&&!active.includes(r.state)&&!['accepted','returned'].includes(r.state),'NOT_REVIEWABLE')
    if(digest(r.base,capture(r.directory))!==r.digest){this.save(r,'drift');throw Error('DRIFT')}
    if(input.action==='accept'){
      check(r.state==='ready'&&(!r.testsChanged||input.reviewedTests===true),'NOT_VERIFIED');return this.record(input,r,'accepted')
    }
    check(process.env.HIVE_DISABLE_CODE!=='1','CODE_DISABLED')
    if(input.action==='reverify'){
      check(r.changes.length&&r.diff&&['failed','ready','unverified'].includes(r.state));r.verifyOnly=true;return this.record(input,r,'queued')
    }
    check(input.action==='return'&&typeof input.feedback==='string'&&input.feedback.trim()&&input.feedback.length<=2000&&r.task.length+input.feedback.length<8000)
    const next={...r,task:r.task+'\n'+input.feedback,revision:input.revision,attempt:r.attempt+1,runId:randomUUID(),version:0,verifyOnly:false,checks:'',usage:null}
    return this.record(input,next,'queued',r)
  }
  pump(){
    while(this.queue.length&&this.capacity()){
      const r=this.get(this.queue.shift()!);if(r.state!=='queued')continue
      const c=new AbortController();this.active.set(r.runId,c)
      void this.run(r,c.signal).catch(e=>{if(!c.signal.aborted){r.checks=/^[A-Z_]+$/.test(e?.message)?e.message:'UNVERIFIED';this.save(r,'unverified')}}).finally(()=>{this.active.delete(r.runId);this.wake();this.pump()})
    }
  }
  close(){this.queue=[];for(const c of this.active.values())c.abort()}
  private async run(r:Run,signal:AbortSignal){
    check(process.env.HIVE_DISABLE_CODE!=='1','CODE_DISABLED')
    const base=baseline(r.repo,r.base),before=capture(r.directory)
    check(digest(r.base,before)===r.digest,'DRIFT')
    if(!r.verifyOnly){
      r.diff='';r.changes=[]
      this.save(r,'editing')
      const selected=before.filter(f=>r.paths.includes(f.path));check(JSON.stringify(selected).length<=120000,'INPUT_TOO_LARGE')
      const result=await this.edit(r,selected,signal);if(signal.aborted)return
      r.usage=result.usage
      check(r.usage!==null&&Number.isSafeInteger(r.usage)&&r.usage>=0&&r.usage<=r.budget,'BUDGET_REQUIRED')
      check(Array.isArray(result.files)&&result.files.length<=r.paths.length&&result.files.every(f=>r.paths.includes(f.path)&&typeof f.content==='string'&&!f.content.includes('\0')&&f.content.length<=120000),'INVALID_EDIT')
      check(digest(r.base,capture(r.directory))===r.digest,'DRIFT')
      for(const f of result.files){const dest=join(r.directory,f.path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,f.content,{flag:existsSync(dest)?'w':'wx',mode:0o644});if(!before.some(x=>x.path===f.path))chmodSync(dest,0o644)}
    }
    const files=capture(r.directory);r.digest=digest(r.base,files)
    const old=new Map(base.map(f=>[f.path,f])),actual=new Map(files.map(f=>[f.path,f]))
    r.changes=[...new Set([...old.keys(),...actual.keys()])].filter(path=>old.get(path)?.content!==actual.get(path)?.content||old.get(path)?.mode!==actual.get(path)?.mode)
    check(r.changes.every(path=>r.paths.includes(path)),'OUT_OF_SCOPE')
    if(!r.changes.length){this.save(r,'unchanged');return}
    r.testsChanged=r.changes.some(p=>['package.json','tsconfig.json'].includes(p)||/(^|\/)test(s)?\/|\.(test|spec)\./.test(p))
    r.diff=r.changes.map(p=>`--- ${p}\n${(old.get(p)?.content??'').split('\n').map(l=>'- '+l).join('\n')}\n+++ ${p}\n${(actual.get(p)?.content??'').split('\n').map(l=>'+ '+l).join('\n')}`).join('\n')
    if(r.diff.length>160000){r.diff='';throw Error('DIFF_LIMIT')}
    this.save(r,'verifying');const outcome=await verify(files,signal,base);if(signal.aborted)return
    r.checks=outcome
    this.db.prepare('INSERT INTO code_evidence VALUES(?,?,?,?,?)').run(r.runId,r.digest,JSON.stringify(r.changes),outcome,new Date().toISOString())
    this.save(r,outcome.startsWith('PASS')?'ready':['TEST_FAILED','TYPECHECK_FAILED'].includes(outcome)?'failed':'unverified')
  }
}
