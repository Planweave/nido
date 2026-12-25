// M1 acceptance: one click connects a stub Magpie; a stub preset service goes preset → key → pick → done.
// No real network: Magpie is a local HTTP stub, the preset host is answered in-process, the keychain is a page stub.
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {listen} from '../../../dist/connect/app/daemon/http.js'
import {Service} from '../../../dist/connect/app/daemon/service.js'
import {discover} from '../../../dist/connect/app/daemon/discovery.js'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || '../../../dist/connect/browser/node_modules/playwright/index.mjs')

let failCatalog=false
const magpieSeen=[]
const magpie=createServer((req,res)=>{
  magpieSeen.push({url:req.url,identified:req.headers.authorization==='Bearer '+'magpie-hive'})
  res.setHeader('Content-Type','application/json')
  if(req.url==='/api/hello')return res.end(JSON.stringify({name:'magpie',version:'stub'}))
  if(req.url==='/v1/models' && failCatalog==='unsupported')return res.end(JSON.stringify({data:[{id:'no-tools',tool_call:false}]}))
  if(req.url==='/v1/models' && failCatalog)return res.writeHead(503).end('{}')
  if(req.url==='/v1/models')return res.end(JSON.stringify({object:'list',data:[
    {id:'gpt-stub',display_name:'GPT Stub',owned_by:'stub',tool_call:true,context_window:200000},
    {id:'claude-opus-5.5',display_name:'Claude Opus 5.5 (CoreCode)',owned_by:'corecode',tool_call:true,reasoning_levels:['low','high'],context_window:1000000},
    {id:'embed-stub',display_name:'Embedding',owned_by:'stub',tool_call:false},
  ]}))
  res.writeHead(404).end('{}')
})
magpie.listen(0,'127.0.0.1');await once(magpie,'listening')
const port=magpie.address().port

const home=mkdtempSync(join(tmpdir(),'hive-ai-settings-'))
const fakeHome=join(home,'user');mkdirSync(join(fakeHome,'.config/magpie'),{recursive:true})
writeFileSync(join(fakeHome,'.config/magpie/settings.json'),JSON.stringify({port}))
const external=[],saved=new Set()
const send=async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='127.0.0.1')return fetch(url,init)
  external.push({url:String(url),auth:new Headers(init?.headers).get('authorization')})
  if(String(url)==='https://api.deepseek.com/models')return new Response(JSON.stringify({object:'list',data:[{id:'deepseek-v4-pro',owned_by:'deepseek'},{id:'deepseek-flash',owned_by:'deepseek'},{id:'deepseek-unlisted',owned_by:'deepseek'}]}),{headers:{'Content-Type':'application/json'}})
  throw TypeError('fetch failed')
}
const service=new Service(home,async()=>{throw Error('No model call expected')},'离线验证',false,{
  send,
  discover:()=>discover({home:fakeHome,products:['magpie']}),
  secrets:async p=>saved.has(p.id)?'fixture-not-a-secret':'',
  credentialStatus:async p=>saved.has(p.id)?'saved':'missing',
})
const host=await listen(service)
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try{
  const page=await browser.newPage({viewport:{width:1100,height:900}})
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6000)
  // The Mac keychain prompt, reduced to "the user typed a key for this provider".
  await page.exposeFunction('__hiveKeychain',id=>{saved.add(id)})
  await page.addInitScript(()=>{window.webkit={messageHandlers:{hive:{postMessage:async m=>{if(m?.type==='credential')await window.__hiveKeychain(m.id)}}}}})
  await page.goto(host.url+'#'+host.token)
  const one=s=>page.locator(s).first(),click=s=>one(s).click()
  const panelText=()=>one('#aiSettings').innerText()
  await click('[data-drawer=settings]')

  // §3.1 block 1: detected, one click.
  await one('[data-op=useLocal]').waitFor()
  assert.match(await panelText(),/Magpie · 本机网关 · 3 个模型/)
  for(const word of ['待保存','保存模型设置'])assert.ok(!(await panelText()).includes(word),word)
  // The list becomes unavailable between discovery and registration. Save nothing.
  failCatalog=true
  const before=service.router.snapshot()
  await click('[data-op=useLocal]')
  await one('#aiSettings [role=alert][data-code=PROVIDER_UNAVAILABLE]').waitFor()
  assert.deepEqual(service.router.snapshot(),before)
  failCatalog='unsupported'
  await click('#aiSettings [data-fix=retry]')
  await one('#aiSettings [role=alert]').filter({hasText:'没有支持工具的模型'}).waitFor()
  assert.deepEqual(service.router.snapshot(),before)
  failCatalog=false
  await click('#aiSettings [data-fix=retry]')
  await page.getByText('已接通 · 默认 Claude Opus 5.5 (CoreCode)').first().waitFor()
  assert.match(await panelText(),/支持工具和推理、上下文最长/)
  let s=service.router.snapshot()
  assert.equal(s.revision,1,'provider, models and default should be saved together')
  const mp=s.providers.find(p=>p.kind==='magpie')
  assert.equal(mp.endpoint,`http://127.0.0.1:${port}/v1`)
  assert.equal(mp.protocol,'openai-chat')
  assert.deepEqual(s.models.filter(m=>m.providerId===mp.id).map(m=>m.remoteId).sort(),['claude-opus-5.5','gpt-stub'])
  assert.equal(s.models.find(m=>m.id===s.routes.default).remoteId,'claude-opus-5.5')
  assert.equal(s.models.find(m=>m.remoteId==='claude-opus-5.5').meta.contextWindow,1000000)
  assert.ok(magpieSeen.filter(r=>r.url==='/v1/models').every(r=>r.identified))
  assert.equal(external.length,0)

  // STALE_SETTINGS: someone else saves first; the next step is re-read and redone without a message.
  const other=service.router.snapshot()
  service.router.update({requestId:'outside-change',expectedRevision:other.revision,providers:other.providers,models:other.models,routes:{...other.routes,review:other.models.find(m=>m.remoteId==='gpt-stub').id}})
  await click(`[data-op=makeDefault]`)
  await page.getByText('已接通 · 默认 GPT Stub').first().waitFor()
  s=service.router.snapshot()
  assert.equal(s.models.find(m=>m.id===s.routes.review).remoteId,'gpt-stub')
  assert.equal(await page.locator('#aiSettings [role=alert]').count(),0)

  // §3.1 block 2: preset → key → connect → pick → done.
  await click('[data-op=showAdd]')
  await one('[data-input=query]').fill('深度')
  assert.equal(await page.locator('#aiSettings [data-op=preset]').count(),1)
  await click('[data-op=preset][data-id=deepseek]')
  assert.equal(await page.locator('#aiSettings [data-input=endpoint]').count(),0)
  assert.equal(external.length,0)
  await click('[data-op=keychain]')
  await one('[data-op=connect]').waitFor()
  assert.match(await panelText(),/将请求 api\.deepseek\.com\/models，不发送项目内容/)
  await click('[data-op=connect]')
  await one('[data-check=deepseek-unlisted]').waitFor()
  assert.deepEqual(external.map(r=>r.url),['https://api.deepseek.com/models'])
  assert.ok(external.every(r=>r.auth==='Bearer fixture-not-a-secret'))
  assert.ok(await one('[data-check=deepseek-v4-pro]').isChecked())
  assert.ok(!(await one('[data-check=deepseek-unlisted]').isChecked()))
  await one('[data-check=deepseek-flash]').uncheck()
  await click('[data-op=finish]')
  await page.getByText('已添加').first().waitFor()
  s=service.router.snapshot()
  const ds=s.providers.find(p=>p.presetId==='deepseek')
  assert.equal(ds.kind,'preset');assert.equal(ds.endpoint,'https://api.deepseek.com')
  assert.deepEqual(s.models.filter(m=>m.providerId===ds.id).map(m=>m.remoteId),['deepseek-v4-pro'])
  assert.equal(s.models.find(m=>m.id===s.routes.default).remoteId,'gpt-stub','existing default is kept')
  for(const word of ['待保存','保存模型设置'])assert.ok(!(await panelText()).includes(word),word)

  // §3.3: Magpie stops → human words and a fix button.
  magpie.close();magpie.closeAllConnections?.()
  await click(`[data-op=select][data-id="${mp.id}"]`)
  await click(`[data-op=refresh][data-id="${mp.id}"]`)
  await one('#aiSettings [role=alert][data-code=PROVIDER_UNAVAILABLE]').waitFor()
  assert.match(await panelText(),/Magpie 没在运行/)
  assert.equal(await page.locator('#aiSettings [role=alert] [data-fix=retry]').count(),1)

  // Narrow window and dark theme still render the two columns as one.
  await page.setViewportSize({width:420,height:900});await page.emulateMedia({colorScheme:'dark'})
  await one('#aiSettings .ai-cols').waitFor()
  if(process.env.SHOTS)await page.screenshot({path:join(process.env.SHOTS,'ai-settings-narrow-dark.png'),fullPage:true})
  assert.ok(external.every(r=>r.url.startsWith('https://api.deepseek.com/')))
  assert.equal(service.store.db.prepare('SELECT count(*) AS n FROM ai_calls').get().n,0)
  assert.deepEqual(errors,[])
  console.log('PASS one-click Magpie, STALE retry, preset → key → pick → done, error with fix, no pending-save wording, zero model calls')
}finally{await browser.close();host.close();service.close();magpie.close();rmSync(home,{recursive:true,force:true})}
