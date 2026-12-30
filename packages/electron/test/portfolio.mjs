// Run after connect:build. Real Electron window and local HTTP store, isolated temp home.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, meta, mock, v1Node } from '../../daemon/test/fixture.mjs'

const tools = createRequire(new URL('../tools/package.json', import.meta.url))
const { _electron } = tools('playwright')
const home = mkdtempSync(join(tmpdir(), 'nido-portfolio-'))
const dest = process.env.HIVE_BROWSER_EVIDENCE || 'dist/connect/portfolio-evidence'
mkdirSync(dest, { recursive: true })
const f = await fixture(mock([v1Node('整理候选书目'), v1Node('核对引用', [1])]), undefined, home)
let app
try {
  const draft = await f.ui.plan('【模拟】Hive 规划核心优化', { ...meta(), project: { id: 'book-club', goal: '【模拟】冬季读书会', round: 1 } })
  // Give the lone draft a distinct title via revise so lone-group flatten is also tested separately.
  const main = join(home, 'window.cjs')
  writeFileSync(main, `const { app,BrowserWindow }=require('electron');app.whenReady().then(()=>{
    global.win=new BrowserWindow({width:1280,height:800,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true}})
    win.loadURL(process.env.TEST_URL)
  })`)
  const env = { ...process.env, TEST_URL: f.url + '/#' + f.token, HIVE_HOME: home }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: tools('electron'), args: ['--user-data-dir=' + join(home, 'profile'), main], env, timeout: 20000 })
  const page = await app.firstWindow(), errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(7000)
  const q = s => page.locator(s)
  const shot = name => page.screenshot({ path: join(dest, name + '.png') })
  const draftRow = () => q('main .pf-row[data-row-id="' + draft.id + '"]')

  await draftRow().waitFor()
  await shot('01-tree-lone-draft')
  const bodyText = await q('main').innerText()
  assert(!bodyText.includes('未排期'), '首页不再出现「未排期」分区')

  // Symmetric 16px inset on a row with ···
  const insets = await draftRow().evaluate(el => {
    const r = el.getBoundingClientRect(), t = el.querySelector('.pf-name-btn').getBoundingClientRect(), m = el.querySelector('.pf-manage').getBoundingClientRect()
    return { left: Math.round(t.left - r.left), right: Math.round(r.right - m.right) }
  })
  assert(Math.abs(insets.left - insets.right) <= 1, `左右内边距不对称: ${JSON.stringify(insets)}`)
  assert.equal(insets.left, 16)

  // Row menu -> cancel keeps draft
  await draftRow().locator('[data-a=manageDraft]').click()
  await q('[data-a=draftAskDelete]').click()
  await q('[data-a=confirmDeleteDraft]').waitFor()
  await shot('02-delete-confirm')
  await page.keyboard.press('Escape')
  assert.equal((await f.ui.drafts()).length, 1)

  // Detail page delete -> undo restores
  await draftRow().locator('[data-a=openDraft]').click()
  await q('.pf-back-all').waitFor()
  assert.match(await q('.pf-crumb-row').innerText(), /返回全部计划/)
  await shot('03-draft-detail')
  await q('[data-a=deleteDraftDirect]').first().click()
  await q('[data-a=confirmDeleteDraft]').click()
  await q('.pf-undo [data-a=undoDeleteDraft]').waitFor()
  assert.deepEqual(await f.ui.drafts(), [])
  await q('.pf-undo [data-a=undoDeleteDraft]').click()
  await draftRow().waitFor()
  assert.deepEqual(await f.ui.drafts(), [draft])

  // Row menu delete -> reload persists deletion
  await draftRow().locator('[data-a=manageDraft]').click()
  await q('[data-a=draftAskDelete]').click()
  await q('[data-a=confirmDeleteDraft]').click()
  await q('[data-a=undoDeleteDraft]').waitFor()
  await page.reload()
  await page.waitForFunction(() => window.__hiveDesktop?.getState().initialLoaded === true)
  await page.waitForFunction(() => window.__hiveDesktop.getState().drafts.length === 0)
  assert.equal(await page.evaluate(() => window.__hiveDesktop.getState().route.page), 'create')
  await page.waitForFunction(() => window.__hiveDesktop.getState().drafts.length === 0)
  assert.deepEqual(await f.ui.drafts(), [])
  assert.deepEqual(await f.ui.projects(), [])
  assert.deepEqual(await f.ui.list(), [])
  await shot('04-persisted-delete')
  assert.deepEqual(errors, [])

  // Second workspace flow: a long-term project with a confirmed round and a pending round-2 draft
  await f.ui.plan('【模拟】第一期书单', { ...meta(), project: { id: 'club-2', goal: '【模拟】读书会二期', round: 1 } }).then(d => f.ui.confirm(d, meta()))
  const secondDraft = await f.ui.plan('【模拟】第二期扩展阅读', { ...meta(), project: { id: 'club-2', goal: '【模拟】读书会二期', round: 2 } })
  await page.reload()
  await page.waitForFunction(() => window.__hiveDesktop?.getState().initialLoaded === true && window.__hiveDesktop.getState().route.page === 'home')
  const checkHierarchy = (draftId) => {
    const rows = [...document.querySelector('#hive').shadowRoot.querySelectorAll('main .pf-row')]
    const draftIdx = rows.findIndex(r => r.getAttribute('data-row-id') === draftId)
    if (draftIdx < 0 || !rows[draftIdx].classList.contains('pf-child')) return false
    let gi = draftIdx - 1
    while (gi >= 0 && !rows[gi].classList.contains('pf-parent')) {
      if (!rows[gi].classList.contains('pf-child')) return false
      gi--
    }
    if (gi < 0) return false
    const children = rows.slice(gi + 1, draftIdx + 1)
    return children.every(r => r.classList.contains('pf-child')) && children.some(r => !!r.querySelector('[data-a=openPlan]'))
  }
  await page.waitForFunction(checkHierarchy, secondDraft.id)
  assert.equal(await page.evaluate(checkHierarchy, secondDraft.id), true)
  await shot('05-draft-grouped-with-confirmed-sibling')
  await q('main .pf-parent .pf-name-btn').first().click()
  await q('.pf-back-all').waitFor()
  await q('.pf-back-all').click()
  await q('main .pf-board').waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS Electron: tree placement, 16px symmetry, cancel, detail delete, undo, row delete, reload persistence, grouped child draft, breadcrumbs')
} finally {
  await app?.close()
  f.close()
  rmSync(home, { recursive: true, force: true })
}
