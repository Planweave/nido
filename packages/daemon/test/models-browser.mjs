import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {listen} from '../../../dist/connect/app/daemon/http.js'
import {Service} from '../../../dist/connect/app/daemon/service.js'
const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE || '../../../dist/connect/browser/node_modules/playwright/index.mjs')
const home=mkdtempSync(join(tmpdir(),'hive-settings-ui-'))
const service=new Service(home,async()=>{throw Error('No provider expected')},'离线验证',false,{discover:async()=>[],secrets:async()=>{throw Error('No credentials expected')}})
const host=await listen(service)
const browser=process.env.WEBKIT?await webkit.launch():await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try{
  const page=await browser.newPage({viewport:{width:900,height:780}})
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5000)
  await page.goto(host.url+'#'+host.token)
  const one=s=>page.locator(s).first(),click=s=>one(s).click()
  await click('[data-drawer=settings]')
  // Custom service, then a hand-typed model ID. Every step saves at once; nothing reaches the network.
  await click('[data-op=custom]')
  await one('[data-input=label]').fill('离线供应商')
  await one('[data-input=endpoint]').fill('https://offline.invalid/v1')
  await click('[data-op=customNext]');await click('[data-op=cancelAdd]')
  await one('[data-input=manual]').fill('fixture');await click('[data-op=manual]')
  await click('[data-tools-model]')
  await page.getByText('已接通 · 默认 fixture').first().waitFor()
  assert.equal(service.router.snapshot().resolved.find(r=>r.purpose==='review').model.remoteId,'fixture')
  await click('[data-a=closeDrawer]');await click('#create')
  await click('[data-code] summary');await one('[data-repo]').waitFor()
  await click('[data-code] summary')
  await one('#createInput').fill('离线测试');await click('[data-chat] button')
  const approval=one('[data-permission-slot] .permission-card')
  await approval.waitFor()
  assert.match(await approval.innerText(),/对话与澄清[\s\S]*离线供应商[\s\S]*fixture[\s\S]*offline.invalid[\s\S]*不发送附件[\s\S]*费用未知/)
  assert.equal(await page.locator('[data-a2ui] .permission-card').count(),0)
  assert.equal(await page.locator('body > dialog').count(),0)
  await page.locator('[data-permission-slot] button[value=cancel]').click()
  assert.equal(service.store.db.prepare('SELECT count(*) AS n FROM ai_calls').get().n,0)
  // Substitute only the model call. Exercise the real surface, event and native input paths.
  let calls=0
  service.router.model=async()=>({value:++calls===1?{answer:'选择时间',choices:['周五','周六'],multiple:true}:{answer:'<b>纯文字回答</b>',choices:[],multiple:false}})
  await page.setViewportSize({width:390,height:800})
  await page.emulateMedia({colorScheme:'dark'})
  await click('[data-chat] button');await click('[data-permission-slot] button[value=ok]')
  const options=page.locator('[data-widget=HiveOptions] input')
  await options.first().focus();await page.keyboard.press('Space');await options.last().check()
  await one('[data-widget=HiveOptions] textarea').fill('下午')
  await click('[data-widget=HiveOptions] button')
  await page.waitForFunction(()=>document.querySelector('#hive').shadowRoot.querySelector('#createInput').value.endsWith('周五、周六\n下午'))
  assert.equal(calls,1)
  await click('[data-chat] button');await click('[data-permission-slot] button[value=ok]')
  await one('[data-chat] [data-a2ui-id=summary]').waitFor()
  assert.equal(await one('[data-chat] [data-a2ui-id=summary]').textContent(),'<b>纯文字回答</b>')
  assert.equal(await page.locator('[data-chat] b').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS settings, inherited route, code entry, cancel chat, zero external requests, narrow keyboard multi-select and safe text')
}finally{await browser.close();host.close();service.close();rmSync(home,{recursive:true,force:true})}
