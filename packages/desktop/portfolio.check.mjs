// Standalone Playwright check, like review-check.cjs. No server, user profile or model needed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({channel:'chrome'})
try {
  const page = await browser.newPage({ viewport:{width:1340,height:900} })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  await page.route('**/*', route=>{
    const {pathname} = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({contentType:'text/html',body:'<div id="hive" data-hive-auto-mount="true"></div><script type="module" src="/desktop.js"></script>'})
    if (pathname==='/nido.png') return route.fulfill({path:fileURLToPath(new URL('../daemon/web/nido.png',import.meta.url))})
    if (!/^\/(timeline\/|vendor\/)?[\w.-]+\.(js|css|json)$/.test(pathname)) return route.abort()
    if (pathname==='/remote-settings.css') return route.fulfill({contentType:'text/css',body:''})
    return route.fulfill({path:fileURLToPath(new URL('.'+pathname, import.meta.url))})
  })
  await page.addInitScript(()=>{
    window.calls=[]
    window.readyModel=false
    window.rows = location.search ? Array.from({length:18},(_,i)=>({
      id:'p'+i, name:'任务'+i, revision:3, stage:'active', goal:'整理第'+i+'组内容',
      ...(i<4 && {parentId:'g',parentTitle:'系列活动'}),
      ...(i===17 ? {parentId:'unscheduled',parentTitle:'未定日期系列'} : {startAt:'2026-12-01',endAt:'2026-12-03'}),
      nodes:[{id:'a',title:'选择形式',policy:'结果',instruction:'决定活动形式',status:i?'planned':'waiting',kind:'decision',phase:i?'planned':'waiting_human',choices:['共读','分享'],capability:'human.choose',dependsOn:[]}],
      cards:i?[]:[{kind:'decision',id:'d',version:7,nodeId:'a',targets:[]}],
    })) : []
    window.hiveService={
      source:'独立自测', list:async()=>window.rows,
      info:async()=>({hermesAvailable:window.readyModel}),
      getAISettings:async()=>({providers:[],models:[],revision:1}),
      async strategy(body){
        calls.push(body)
        return body.skip ? {kind:'short',reason:'一次交付',assumptions:['未确认印刷'],planText:'只需电子版'} : {kind:'ask',question:'是否印刷？',assumptions:[]}
      },
      async plan(text,meta){calls.push({text,meta});return {id:'draft',revision:1,validation:{status:'ok',canConfirm:true},goal:text,name:'规划草稿',nodes:[{id:'a',title:'整理',policy:'交付',dependsOn:[]}] }},
      async revise(){},async confirm(){},
      async lifecycle(body){calls.push(body);rows=rows.filter(p=>p.id!==body.id)},
      async decide(id,{command},meta){
        calls.push({id,command,meta})
        const p=rows.find(x=>x.id===id)
        p.cards=[];Object.assign(p.nodes[0],{status:'done',answer:command.note})
        return {planId:id,revision:++p.revision,requestId:meta.requestId}
      },
    }
  })
  const q=s=>page.locator(s)
  const click=s=>q(s).first().click()
  const calls=()=>page.evaluate(()=>window.calls)
  const open=async path=>{
    await page.goto('https://localhost/'+path)
    await page.waitForFunction(()=>Boolean(window.__hiveDesktop))
    await page.evaluate(()=>window.__hiveDesktop.ready)
    assert.deepEqual(errors,[])
  }
  await open('')
  await click('[data-a=example]')
  assert(await q('#createInput').inputValue())
  await q('#createInput').fill('手册\n活动介绍')
  assert.equal(await q('dialog[open]').count(),0)
  await click('#submitGoalBtn')
  await q('#drawer[open]').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await q('#createInput').inputValue(),'手册\n活动介绍')
  assert.deepEqual(await calls(),[])
  await page.evaluate(()=>{window.readyModel=true})
  await q('#localFileInput').setInputFiles({name:'素材.txt',mimeType:'text/plain',buffer:Buffer.from('电子版')})
  await click('#submitGoalBtn')
  await q('[data-a=skipQuestion]').waitFor()
  assert(await q('#submitGoalBtn').isDisabled())
  await click('[data-a=skipQuestion]')
  await q('[data-a=acceptStrategy]').waitFor()
  assert.equal((await calls()).length,2)
  await click('[data-a=acceptStrategy]')
  const submitted=(await calls()).at(-1)
  assert.equal(submitted.text,'只需电子版')
  assert.equal(submitted.meta.strategy.kind,'short')
  assert.equal(submitted.meta.materials[0].content,'电子版')

  await open('?plans')
  assert.equal(await q('#createInput').count(),0)
  assert.equal(await q('main [data-a=openPlan][data-plan-id=p0]').count(),1)
  assert.equal(await q('main [data-a=openPlan][data-plan-id=p2]').count(),0)
  await click('[data-a=toggleGroup]')
  await click('[data-drawer=settings]')
  await click('[data-section=appearance]')
  await q('[data-pref=appearance]').selectOption('dark')
  await page.keyboard.press('Escape')
  assert.equal(await q('.hive-app').getAttribute('data-theme'),'dark')
  assert.equal(await q('[data-a=openPlan][data-plan-id=p0]').count(),0)
  const quick='main [data-a=quickCard][data-plan-id=p0]'
  await click(quick)
  assert(await q('#submitDecisionBtn').isDisabled())
  await page.getByText('稍后决定',{exact:true}).click()
  assert.deepEqual(await calls(),[])
  await click(quick)
  await click('[data-a=pickChoice]')
  await click('#submitDecisionBtn')
  await q(quick).waitFor({state:'detached'})
  const [decision]=await calls()
  assert.equal(decision.meta.revision,3)
  assert.equal(decision.command.version,7)
  assert.equal(await page.evaluate(()=>__hiveDesktop.getState().route.page),'home')
  await click('[data-a=openGroup]')
  await click('[data-a=homeView][data-view=list]')
  await click('[data-a=openPlan][data-plan-id=p1]')
  await q('[data-execution]').waitFor()
  await click('[data-a=backLevel]')
  await q('main [data-a=openPlan][data-plan-id=p1]').waitFor()
  await click('[data-a=backLevel]')
  assert.equal(await q('[data-a=openPlan][data-plan-id=p1]').count(),0)
  assert.equal(await q('[data-a=homeView][data-view=list]').count(),1)
  await click('[data-a=dock]')
  await q('#talkInput').fill('当前进度')
  await click('[data-a=dockNew]')
  await q('#createInput').fill('下一次安排')
  await page.keyboard.press('Escape')
  await click('[data-a=dock]')
  assert.equal(await q('#talkInput').inputValue(),'当前进度')
  await click('[data-a=dockNew]')
  assert.equal(await q('#createInput').inputValue(),'下一次安排')
  await page.keyboard.press('Escape')
  await click('main [data-a=managePlan][data-plan-id=p5]')
  await click('[data-a=lifecycle][data-operation=delete]')
  assert.equal((await calls()).length,1)
  await click('[data-a=confirmLifecycle]')
  await q('main [data-a=openPlan][data-plan-id=p5]').waitFor({state:'detached'})
  assert.deepEqual((await calls()).at(-1),{id:'p5',revision:3,action:'delete',confirm:true})
  await page.evaluate(async()=>{
    const text='本期邀请函', path='邀请函.md', version=2, runId='run-2'
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
    const sha256=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')
    for (const p of rows.filter(row=>['p6','p7'].includes(row.id))) {
      p.cards=[{kind:'signoff',id:'sign',targets:['deliver'],version:4,manifest:[{nodeId:'deliver',runId,version,path,sha256}]}]
      p.nodes=[{id:'deliver',title:'邀请函',status:'done',policy:'交付',dependsOn:[],current:runId,version,outputs:[{version,runId,artifacts:[{text,path,sha256}]}]}]
    }
    hiveService.decide=async (id,{command},meta)=>{
      calls.push({id,command,meta})
      const p=rows.find(p=>p.id===id)
      p.cards=[]
      if (command.approve) {
        p.stage='signed'
        p.signed=[{cardId:'sign',version:4,manifest:command.previewed,previewed:command.previewed,outputs:[p.nodes[0].outputs[0]]}]
      } else Object.assign(p.nodes[0],{status:'planned',feedback:command.note})
      return {planId:id,revision:++p.revision,requestId:meta.requestId}
    }
    await __hiveDesktop.refresh()
  })
  await click('main [data-a=quickCard][data-plan-id=p6]')
  assert(await q('#submitSignoffBtn').isDisabled())
  await click('[data-a=previewManifest]')
  await q('#previewDlg[open]').waitFor()
  await page.keyboard.press('Escape')
  await click('#submitSignoffBtn')
  await q('#drawer[open]').waitFor({state:'hidden'})
  assert.equal((await calls()).at(-1).command.previewed[0].runId,'run-2')
  await click('main [data-a=quickCard][data-plan-id=p7]')
  await q('#rejectNoteInput').fill('调整活动时间')
  await click('#submitRejectBtn')
  await q('#drawer[open]').waitFor({state:'hidden'})
  assert.equal((await calls()).at(-1).command.note,'调整活动时间')
  await page.evaluate(()=>{hiveService.lifecycle=async()=>{throw Error('PLAN_BUSY')}})
  await click('main [data-a=managePlan][data-plan-id=p8]')
  await click('[data-a=lifecycle][data-operation=archive]')
  await click('[data-a=confirmLifecycle]')
  await q('[role=alert]').filter({hasText:'正在运行'}).first().waitFor()
  await page.evaluate(()=>{
    window.hiveService.lifecycle=async body=>{
      const p=rows.find(p=>p.id===body.id)
      calls.push(body)
      p.archived=p.readOnly=body.action==='archive'
      return {id:p.id,revision:++p.revision,archived:p.archived,deleted:false}
    }
  })
  await click('main [data-a=managePlan][data-plan-id=p8]')
  await click('[data-a=lifecycle][data-operation=archive]')
  await click('[data-a=confirmLifecycle]')
  await q('main [data-a=openPlan][data-plan-id=p8]').waitFor({state:'detached'})
  await q('#pfFilter').selectOption('archive')
  await click('main [data-a=managePlan][data-plan-id=p8]')
  await click('[data-a=lifecycle][data-operation=restore]')
  await click('[data-a=confirmLifecycle]')
  await q('main [data-a=openPlan][data-plan-id=p8]').waitFor({state:'detached'})
  assert.deepEqual((await calls()).at(-1),{id:'p8',revision:4,action:'restore',confirm:true})
  await q('#pfFilter').selectOption('all')
  await click('main [data-a=openPlan][data-plan-id=p8]')
  await page.reload()
  await q('main [data-a=openPlan][data-plan-id=p8]').waitFor()
  // Existing embedded clients can still plan without the optional strategy endpoint.
  await open('')
  await page.evaluate(()=>{window.readyModel=true; delete hiveService.strategy})
  await q('#createInput').fill('旧客户端的目标')
  await click('#submitGoalBtn')
  await q('#confirm').waitFor()
  const [legacy]=await calls()
  assert.equal(legacy.text,'旧客户端的目标')
  assert(!Object.hasOwn(legacy.meta,'strategy'))
  assert.deepEqual(errors,[])
  console.log('PASS: empty, settings, strategy, files, folded decisions, navigation, dock, sign-off, return, delete, archive, restore, relaunch, legacy client')
} finally {await browser.close()}
