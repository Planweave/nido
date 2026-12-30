import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {CodeRuns} from '../../../dist/connect/app/daemon/code-runs.js'

// CodeRuns verifies in a macOS seatbelt sandbox; elsewhere it reports UNVERIFIED by design.
test('offline editor must pass independent tests; returning, rechecking and drift never accept stale evidence',{skip:process.platform!=='darwin'},async t=>{
  const home=mkdtempSync(join(tmpdir(),'hive-code-test-'))
  const repo=join(home,'source'); mkdirSync(repo)
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim()
  git('init','-q');writeFileSync(join(repo,'value.cjs'),'module.exports=0')
  writeFileSync(join(repo,'value.test.cjs'),`const test=require('node:test'); test('value',()=>require('node:assert/strict').equal(require('./value.cjs'),2))`)
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{typecheck:'tsc --noEmit'}}))
  writeFileSync(join(repo,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true},include:['*.ts']}))
  writeFileSync(join(repo,'example.ts'),'const answer:number=42')
  git('add','value.cjs','value.test.cjs','package.json','tsconfig.json','example.ts');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture')
  const base=git('rev-parse','HEAD');writeFileSync(join(repo,'value.cjs'),'local changes')
  const db=new DatabaseSync(':memory:'); t.after(()=>{db.close();rmSync(home,{recursive:true,force:true})})
  let calls=0
  const runs=new CodeRuns(db,home,async()=>({files:[{path:'value.cjs',content:`module.exports=${Math.min(++calls,2)}`}],usage:10}),()=>true,()=>{})
  const request={repo,base,task:'fix value',paths:['value.cjs'],requestId:randomUUID(),budget:5000,revision:1,confirmed:true}
  const first=runs.start(request)
  assert.equal(runs.start(request).runId,first.runId)
  const wait=async id=>{for(let i=0;i<300;i++){const r=runs.get(id);if(!['queued','editing','verifying'].includes(r.state))return r;await delay(50)}throw Error('timed out')}
  const review=(r,action)=>runs.review({action,runId:r.runId,version:r.version,digest:r.digest,requestId:randomUUID(),feedback:'actual value should be 2',confirmed:true,revision:1})
  const failed=await wait(first.runId)
  assert.equal(failed.state,'failed',JSON.stringify(failed))
  assert.throws(()=>review(failed,'accept'))
  const next=await wait(review(failed,'return').runId)
  assert.equal(next.state,'ready',JSON.stringify(next))
  const checked=await wait(review(next,'reverify').runId)
  assert.match(checked.checks,/TYPECHECK_PASS/);assert.equal(checked.state,'ready');assert.equal(calls,2)
  assert.throws(()=>review(next,'accept'))
  writeFileSync(join(checked.directory,'value.cjs'),'drift')
  assert.throws(()=>review(checked,'accept'),/DRIFT/)
  const good=await wait(runs.start({...request,requestId:randomUUID()}).runId)
  assert.equal(good.state,'ready');assert.equal(review(good,'accept').state,'accepted')
  const noop=new CodeRuns(db,home,async()=>({files:[],usage:1}),()=>true,()=>{})
  assert.equal((await wait(noop.start({...request,requestId:randomUUID()}).runId)).state,'unchanged')
  const stopped=new CodeRuns(db,home,async()=>{throw Error('not dispatched')},()=>false,()=>{})
  const queued=stopped.start({...request,requestId:randomUUID()})
  assert.equal(review(queued,'stop').state,'cancelled')
  const interrupted=stopped.start({...request,requestId:randomUUID()})
  stopped.close()
  const restored=new CodeRuns(db,home,async()=>{throw Error('must not resume')},()=>true,()=>{})
  assert.equal(restored.get(interrupted.runId).state,'interrupted')
  assert.throws(()=>review(restored.get(interrupted.runId),'accept'))
  assert.equal(readFileSync(join(repo,'value.cjs'),'utf8'),'local changes')
  assert.equal(git('rev-parse','HEAD'),base);assert.equal(git('diff','--cached'),'')
})
