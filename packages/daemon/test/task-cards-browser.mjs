// Run after connect:build. The only transport below the actual SDK is an in-memory fixture.
import assert from 'node:assert/strict'
import {rmSync} from 'node:fs'
import {join} from 'node:path'
import {narrowCard, staleAction, tabTo} from './card-browser-helpers.mjs'
import {fixture, mock, node, v1Node} from './fixture.mjs'

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || '../../../dist/connect/browser/node_modules/playwright/index.mjs')
const questions=[
  {question:'邀请谁？',choices:['同事','读书会成员'],multiple:false,recommended:1},
  {question:'需要哪些版本？',choices:['邮件','短信'],multiple:true,recommended:0},
]
const browser=await chromium.launch({channel:'chrome'})
async function run(remoteId, skip) {
  const calls=[], errors=[]
  let executionSignal
  const f=await fixture(()=>assert.fail('expected SDK routing'),undefined,undefined,{
    secrets:async()=>assert.fail('local fixture must not request credentials'),
    send:async(url,init)=>{
      assert.equal(String(url),'http://127.0.0.1:19876/v1/chat/completions')
      const {model,response_format}=JSON.parse(init.body)
      assert.equal(model,remoteId)
      const schema=response_format.json_schema.schema
      if(schema.properties.text){
        calls.push('compose')
        executionSignal=init.signal
        return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}))
      }
      const repair=!!schema.properties.patches
      if (!repair) assert(schema.properties.nodes)
      const value=repair ? {ambiguous:true,questions,question:questions[0].question,choices:questions[0].choices,patches:[],suggestions:[],reason:'确认收件人与版本'} :
        (await mock([calls.length ? v1Node('邀请函') : node('邀请函')])('',schema)).value
      calls.push(repair?'repair':'plan')
      return Response.json({model,choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}]})
    },
  })
  const page=await browser.newPage({viewport:{width:390,height:844},colorScheme:skip?'light':'dark'})
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  const get=sel=>page.locator(sel).first()
  const shot=async(name,el=page)=>{if(process.env.SHOTS)await el.screenshot({path:join(process.env.SHOTS,`${name}.png`)})}
  const focused=el=>el.evaluate(x=>x.getRootNode().activeElement===x)
  const fits=el=>el.evaluate(x=>x.scrollWidth<=x.clientWidth+1 && x.getBoundingClientRect().right<=innerWidth+1)
  try {
    f.service.router.update({requestId:crypto.randomUUID(),expectedRevision:0,providers:[{id:'local',label:'模拟服务',protocol:'openai-chat',endpoint:'http://127.0.0.1:19876/v1',enabled:true,kind:'local',presetId:null}],models:[{id:'m',providerId:'local',remoteId,enabled:true,capabilities:['json'],meta:null}],routes:{default:'m'}})
    await page.goto(f.url+'#'+f.token)
    await get('#create').click()
    await get('#createInput').fill('为周五的读书会写邀请函')
    const card=get('.permission-card')
    await page.route('**/api/previewRoute',r=>r.fulfill({json:{routed:true,revision:1,resolved:[]}}),{times:1})
    await get('#submitGoalBtn').click()
    await page.locator('main').getByText('无法授权，请检查各阶段的模型设置').first().waitFor()
    assert.equal(await card.count(),0)
    assert.equal(await get('#pendingPlan').count(),0,'a missing route cannot leave a pending generation')
    assert.deepEqual(calls,[])
    await get('#submitGoalBtn').click()
    await card.waitFor()
    assert(await focused(card.locator('[value=cancel]')))
    assert(await get('#app').evaluate(el=>el.inert))
    assert((await card.innerText()).includes(remoteId))
    assert(await fits(card))
    assert.match(await card.innerText(),/未选择附件/)
    if(!skip)await narrowCard(page,'permission',card)
    await shot(`permission-${remoteId}`,card)
    await page.keyboard.press('Tab')
    assert(await focused(card.locator('[value=ok]')))
    await page.keyboard.press('Escape')
    await card.waitFor({state:'hidden'})
    await get('#submitGoalBtn').waitFor()
    assert.equal(await get('#pendingPlan').count(),0,'declining before send must preserve input without a pending generation')
    assert.equal(await get('#createInput').inputValue(),'为周五的读书会写邀请函')
    assert.deepEqual(calls,[])
    await get('#submitGoalBtn').click()
    const approve=card.locator('[value=ok]')
    if(skip){
      // The host completed the request, but the page lost the response. Declining
      // a later retry must keep that request ID until the draft can be read back.
      const ids=[]
      page.on('request',req=>{if(new URL(req.url()).pathname==='/api/plan')ids.push(req.postDataJSON().meta.requestId)})
      await page.route('**/api/plan',async r=>{await r.fetch();await r.abort('failed')},{times:1})
      await approve.press('Enter')
      await get('#pendingPlan').waitFor()
      assert.deepEqual(calls,['plan','repair'])
      await get('#submitGoalBtn').click()
      await card.locator('[value=cancel]').press('Enter')
      await get('#pendingPlan').waitFor()
      await get('#submitGoalBtn').click()
      await approve.press('Enter')
      await get('.surface-questions').waitFor()
      assert.equal(ids.length,2)
      assert.ok(ids[0] && ids[0]===ids[1])
    }else await approve.press('Enter')
    const group=get('.surface-questions')
    await group.waitFor()
    assert.deepEqual(calls,['plan','repair'])
    assert.equal(await group.locator('fieldset').count(),2)
    assert.equal(await group.locator('.pill').count(),2)
    assert((await get('[data-widget=HiveTask]').innerText()).includes(remoteId))
    await shot(`questions-${remoteId}`,group)
    assert(await fits(group))
    const shape=await page.locator('[data-a2ui] [data-a2ui-id]').evaluateAll(els=>els.map(e=>[e.dataset.a2uiId,e.tagName]))
    const refine=get('#refineInput')
    if(!skip)await narrowCard(page,'questions',group)
    await group.getByText('提交回答').press('Enter')
    assert(await focused(group.getByRole('radio').first()))
    assert.equal(await refine.inputValue(),'')
    if(skip) await group.getByText('跳过，按你的判断').press('Enter')
    else {
      const radios=group.getByRole('radio'),boxes=group.getByRole('checkbox')
      await radios.first().press('ArrowDown')
      assert(await radios.nth(1).isChecked())
      await page.keyboard.press('Tab')
      assert(await focused(boxes.first()))
      await page.keyboard.press('Space')
      await page.keyboard.press('ArrowDown')
      assert(await focused(boxes.nth(1)))
      await page.keyboard.press('Space')
      await boxes.last().press('Space')
      const other=group.locator('textarea:visible')
      assert(await focused(other))
      await group.getByText('提交回答').press('Enter')
      assert(await focused(other))
      assert.equal(await refine.inputValue(),'')
      await other.fill('海报')
      await staleAction(page,group.getByText('提交回答'))
      assert.equal(await other.inputValue(),'海报')
      await other.focus()
      await page.setViewportSize({width:420,height:844})
      await page.waitForFunction(()=>innerWidth===420)
      assert(await focused(other))
      await boxes.first().press('Enter')
    }
    await get('.surface-answer').waitFor()
    assert.match(await refine.inputValue(),skip?/跳过/:/读书会成员[\s\S]*邮件、短信[\s\S]*海报/)
    assert(await focused(refine))
    const add=get('.surface-add')
    await add.locator('summary').click()
    await add.locator('textarea').fill('检查错字')
    await add.locator('button').evaluate(b=>{b.click();b.click()})
    await add.locator('[role=status]').waitFor()
    assert.equal((await refine.inputValue()).split('检查错字').length,2)
    const step=get('[data-widget=HiveTask]')
    await step.locator('summary').click()
    await step.getByText('删除这一步').click()
    await step.locator('[role=status]').waitFor()
    assert.match(await refine.inputValue(),/删除.*邀请函/)
    assert.deepEqual(calls,['plan','repair'])
    if(skip){
      await refine.fill('')
      await group.waitFor()
      assert.equal(await page.locator('.surface-pending,.surface-add [role=status]').count(),0)
    }else{
      await get('#reviseBtn').click()
      await approve.click()
      await get('#confirmTop:enabled').waitFor()
      assert.deepEqual(calls,['plan','repair','plan'])
      await get('#confirmTop').click()
      await card.waitFor()
      assert.equal(await card.locator('.permission-route').count(),3)
      await card.locator('[value=cancel]').click()
      assert.deepEqual(calls,['plan','repair','plan'])
      await get('#confirmTop:enabled').press('Enter')
      await approve.press('Enter')
      const stop=get('[data-native-stops] button')
      await stop.waitFor()
      assert.equal(await page.locator('[data-a2ui] [data-native-stops]').count(),0)
      assert.deepEqual(calls,['plan','repair','plan','compose'])
      await narrowCard(page,'running',get('.task-surface'))
      await tabTo(page,stop)
      await page.keyboard.press('Enter')
      await card.getByText(/只停止/).waitFor()
      await page.keyboard.press('Escape')
      assert.equal(executionSignal.aborted,false)
      await stop.press('Enter')
      const stopped=page.waitForResponse('**/api/stopModelCall')
      await approve.press('Enter')
      assert.equal((await stopped).status(),200)
      await stop.waitFor({state:'hidden'})
      assert.equal(executionSignal.aborted,true)
      const row=f.service.store.db.prepare("SELECT state,errorCode FROM ai_calls WHERE purpose='compose'").get()
      assert.deepEqual({...row},{state:'failed',errorCode:'CALL_INTERRUPTED'})
      assert.equal((await f.read()).signed.length,0)
      assert.deepEqual(calls,['plan','repair','plan','compose'])
    }
    assert.deepEqual(errors,[])
    return shape
  } catch(e) {
    await shot('cards-failure')
    console.error(calls,errors,await get('#app').innerText().then(t=>t.slice(-650)).catch(()=>''))
    throw e
  } finally {
    f.service.router.cancel()
    await page.close();await f.close();rmSync(f.dir,{recursive:true,force:true})
  }
}
try {
  const first=await run('model-a',false)
  assert.deepEqual(await run('model-b',true),first)
  console.log('PASS identical two-model structure, inline grants, grouped repair, keyboard, narrow layout, proposals, skip, revision and native stop')
} finally {await browser.close()}
