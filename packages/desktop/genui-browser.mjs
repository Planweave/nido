// Standalone real-browser verification of milestone UI and A2UI Generative UI loop (no model calls).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, meta, mock, v1Node } from '../daemon/test/fixture.mjs'

const toolsDir = new URL('../electron/tools/package.json', import.meta.url).pathname
const { chromium } = createRequire(toolsDir)('playwright')
const dest = 'dist/connect/genui-evidence'
mkdirSync(dest, { recursive: true })
const dir = mkdtempSync(join(tmpdir(), 'nido-genui-browser-'))
const f = await fixture(mock([
  v1Node('确定形式', [], '探索', ['读书会', '散步']),
  v1Node('准备邀请函', [1]),
]), undefined, dir)
const browser = await chromium.launch({ channel: 'chrome' })
const oldAuth = f.service.router.authorize, oldModel = f.service.router.model
try {
  const d = await f.ui.plan('【模拟】筹备读书会', meta())
  await f.ui.confirm(d, meta())
  await f.wait(p => p.cards.some(c => c.kind === 'decision'))
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(f.url + '/#' + f.token)
  await page.waitForFunction(() => window.__hiveDesktop?.getState().initialLoaded)

  await page.locator('main .pf-ms-ask').first().waitFor()
  const sub = await page.locator('main .pf-subline').first().innerText()
  assert.match(sub, /拍板：确定形式/)
  await page.screenshot({ path: `${dest}/home-decision.png` })
  await page.locator('main .pf-inline-action[data-card-kind="decision"]').first().click()
  await page.locator('#drawer[open]').waitFor()
  await page.locator('#submitDecisionBtn').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#drawer[open]').waitFor({ state: 'hidden' })

  // Real server /api/chat producing Generative UI blocks (model stubbed in-process, real HTTP & A2UI transport)
  f.service.router.authorize = () => {}
  f.service.router.model = async () => ({ value: {
    answer: '去掉纸质印刷可提前 2 天，请选择下一步：', choices: [], multiple: false,
    blocks: [
      { kind: 'timeline', title: '时间影响', items: [{ label: '电子版', start: 0, end: 45, value: '1月4日' }, { label: '纸质版', start: 0, end: 80, value: '1月6日' }] },
      { kind: 'decision', title: '用哪种形式？', items: [{ label: '只用电子版', note: '1月4日交付' }, { label: '纸质版', note: '1月6日交付' }] },
      { kind: 'form', title: '补充条件', fields: [{ id: 'count', label: '人数', required: true }] },
      { kind: 'compare', title: '对比', items: [{ label: '追问', before: 3.2, after: 1.4 }] },
    ],
  } })

  await page.evaluate(async () => {
    window.__captured = []
    const m = await import('/a2ui.js')
    const frame = await window.hiveService.chat({ text: '去掉印刷能提前几天？', revision: 1 })
    const host = document.createElement('div')
    host.id = 'genui-test-mount'
    host.style.cssText = 'position:absolute;left:40px;top:120px;width:740px;max-height:800px;overflow:auto;background:var(--paper);z-index:999;padding:20px 24px;border:1px solid var(--line);border-radius:10px'
    document.querySelector('#hive').shadowRoot.querySelector('.hive-app').appendChild(host)
    const state = m.decode(frame)
    m.renderFrame(host, state, async (c, context) => {
      const result = await window.hiveService.surfaceAction({
        requestId: crypto.randomUUID(), revision: state.revision,
        message: m.actionMessage(state.surfaceId, c.id, 'select', context),
      })
      window.__captured.push(result)
    })
  })
  await page.evaluate(() => { document.querySelector('#hive').shadowRoot.querySelector('.hive-app').style.position = 'relative'; document.querySelector('#hive').shadowRoot.querySelector('main.pf-page').style.visibility = 'hidden' })
  await page.locator('#genui-test-mount [data-widget=NidoTimeline]').waitFor()
  await page.locator('#genui-test-mount [data-widget=NidoCompare]').waitFor()
  await page.locator('#genui-test-mount [data-widget=NidoForm] input[data-nf="count"]').fill('12 人')
  await page.locator('#genui-test-mount [data-widget=NidoForm] button').click()
  await page.waitForFunction(() => window.__captured.length === 1)
  await page.locator('#genui-test-mount [data-widget=NidoDecision] input.nc-opt-radio').first().check()
  await page.locator('#genui-test-mount [data-widget=NidoDecision] button').click()
  await page.waitForFunction(() => window.__captured.length === 2)
  const captured = await page.evaluate(() => window.__captured)
  assert.deepEqual(captured[0], { kind: 'fill', value: '人数：12 人' })
  assert.deepEqual(captured[1], { kind: 'fill', value: '只用电子版' })
  await page.screenshot({ path: `${dest}/genui-components-live.png` })

  // Draft NidoDraft card action -> returns draft intent over HTTP, never deletes directly
  const d2 = await f.ui.plan('【模拟】一份草稿', meta())
  await page.evaluate(async (draft) => {
    const m = await import('/a2ui.js')
    const frame = await window.hiveService.surface({ planId: draft.id })
    // Render interactive variant of the same draftCard to exercise its button click over HTTP surfaceAction.
    for (const m of frame.messages) for (const c of m.updateComponents?.components || []) if (c.id === 'draftCard') c.readonly = false
    const host = document.createElement('div')

    const prevOverlay = document.querySelector('#hive').shadowRoot.getElementById('genui-test-mount')
    if (prevOverlay) prevOverlay.style.display = 'none'
    host.id = 'draft-test-mount'
    host.style.cssText = 'position:absolute;left:40px;top:120px;width:740px;max-height:760px;overflow:auto;background:var(--paper);z-index:999;padding:20px 24px;border:1px solid var(--line);border-radius:10px'
    document.querySelector('#hive').shadowRoot.querySelector('.hive-app').appendChild(host)
    m.renderFrame(host, m.decode(frame), async (c, context) => {
      const r = await window.hiveService.surfaceAction({
        requestId: crypto.randomUUID(), revision: frame.revision,
        message: m.actionMessage(frame.surfaceId, c.id, 'select', context),
      })
      window.__captured.push(r)
    })
  }, d2)
  await page.locator('#draft-test-mount [data-widget=NidoDraft]').waitFor()
  await page.locator('#draft-test-mount [data-widget=NidoDraft] .nc-danger').click()
  await page.waitForFunction(() => window.__captured.some(r => r && r.kind === 'draft'))
  const lastDraft = await page.evaluate(() => window.__captured.at(-1))
  assert.equal(lastDraft.kind, 'draft')
  assert.equal(lastDraft.op, 'delete')
  assert.equal((await f.ui.drafts()).some(x => x.id === d2.id), true, '组件点击只发意图，不直接删除')
  assert.deepEqual(errors, [])
  console.log('PASS real browser: milestone diamond & prompt, native decision drawer, live A2UI NidoTimeline/Decision/Form/Compare HTTP loop, NidoDraft safe intent')
} finally {
  f.service.router.authorize = oldAuth
  f.service.router.model = oldModel
  await browser.close()
  f.close()
  rmSync(dir, { recursive: true, force: true })
}
