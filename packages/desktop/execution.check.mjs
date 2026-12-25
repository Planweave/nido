// Standalone, isolated Chrome check. Supports NODE_PATH or the daemon's PLAYWRIGHT_MODULE.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const source = readFileSync(new URL('./execution.js', import.meta.url), 'utf8')
const { chromium } = process.env.PLAYWRIGHT_MODULE
  ? await import(process.env.PLAYWRIGHT_MODULE)
  : createRequire(import.meta.url)('playwright')

function sample() {
  const scopes = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, title: `工作组 ${i + 1}` }))
  const nodes = Array.from({ length: 48 }, (_, i) => {
    const step = i % 6
    const startedAt = `2026-12-01T10:${step}0:00Z`
    const endedAt = `2026-12-01T10:${step}5:00Z`
    const done = step < 3
    const running = step === 3
    const deps = step ? [`n${i - 1}`] : []
    return {
      id: `n${i}`, title: `核验第 ${i + 1} 项`, scopeId: scopes[Math.floor(i / 6)].id,
      dependsOn: deps, blockedBy: step > 3 ? deps : [], kind: 'ai', policy: '结果', why: '核对来源', gate: '依据齐备',
      instruction: '核验', capability: 'ai.compose', version: 2, minutes: step === 1 ? 20 : 10,
      modelTier: 'medium', rounds: 1, phase: done ? 'done' : running ? 'running' : 'pending',
      status: done ? 'done' : running ? 'running' : 'planned', executor: 'ai', saving: false,
      startedAt: done || running ? startedAt : undefined, endedAt: done ? endedAt : undefined,
      runs: done || running ? [{ id: `r${i}`, version: 2, start: startedAt, end: done ? endedAt : undefined }] : [],
      current: done ? `r${i}` : undefined,
      outputs: done ? [{ runId: `r${i}`, version: 2, at: endedAt, summary: `核验记录 ${i + 1}`, artifacts: [] }] : [],
    }
  })
  Object.assign(nodes[4], { dependsOn: ['n3', 'n9'], blockedBy: ['n3', 'n9'], toolId: '对照工具' })
  Object.assign(nodes[5], { minutes: undefined, startedAt: 'invalid', kind: 'signoff', capability: 'human.signoff' })
  Object.assign(nodes[47], { kind: 'decision', phase: 'waiting_human', status: 'waiting', blockedBy: [], title: '选定 <img> 范围' })
  nodes[0].outputs.push({ runId: 'retired', version: 1, summary: '作废结果', artifacts: [] })
  return { id: 'test', name: '隔离测试', stage: 'active', revision: 3, nodes, scopes, cards: [] }
}

test('execution analysis in isolated desktop Chrome', async t => {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(3500)
  await page.setContent('<div class="hive-app" style="padding:34px;--nido-accent:#e5c687"><div id="view"></div></div>')
  for (const file of ['desktop.css', 'execution.css']) {
    await page.addStyleTag({ content: readFileSync(new URL(file, import.meta.url), 'utf8') })
  }
  await page.evaluate(async code => {
    const { mountExecution } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
    window.refresh = raw => { window.cleanup = mountExecution(document.querySelector('#view'), raw) }
  }, source)
  const mount = plan => page.evaluate(raw => window.refresh(raw), plan)
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const action = (n, scope) => button(new RegExp(`核验第 ${n} 项`), scope)
  const side = page.getByRole('complementary', { name: '动作详情' })
  const heading = () => side.getByRole('heading', { level: 2 }).innerText()
  const plot = () => page.getByRole('region', { name: /火焰图|时间泳道|工作量|依赖路径|明细/ })
  const plan = sample()
  await mount(plan)
  assert.equal(await side.count(), 0)
  assert.match(await page.locator('#view').innerText(), /550 分|9 时 10 分/)
  assert.match(await page.locator('#view').innerText(), /未估时|暂无估时/)
  const ratio = async () => (await action(2).boundingBox()).width / (await action(1).boundingBox()).width
  assert.ok(Math.abs(await ratio() - 2) < 0.15)
  await button(/^工作组 1 ·/).click()
  assert.equal(await action(10).count(), 0)
  assert.match(await page.locator('#view').innerText(), /6 \/ 48 个动作/)
  await page.keyboard.press('Escape')
  assert.equal(await action(10).count(), 1)
  await action(5).click()
  assert.match(await side.innerText(), /对照工具/)
  assert.match(await side.innerText(), /核验第 4 项.*核验第 10 项/s)
  const width = (await side.boundingBox()).width
  await button('加宽详情').click()
  assert.ok((await side.boundingBox()).width > width)
  await action(10, side).click()
  assert.equal(await heading(), '核验第 10 项')
  await button('返回上个动作').click()
  assert.equal(await heading(), '核验第 5 项')
  await button('依赖路径').click()
  await button('聚焦路径').click()
  assert.equal(await action(41, plot()).count(), 0)
  assert.equal(await action(10, plot()).count(), 1)
  await button('显示全部').click()
  await action(44, plot()).click()
  assert.equal(await heading(), '核验第 44 项')
  const before = await plot().evaluate(el => [el.scrollLeft, el.scrollTop])
  assert.ok(before.some(x => x > 0))
  plan.nodes[43].outputs[0].summary = '新核验记录'
  await mount(plan)
  assert.match(await side.innerText(), /新核验记录/)
  assert.equal(await button('依赖路径').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await plot().evaluate(el => [el.scrollLeft, el.scrollTop]), before)
  await page.keyboard.press('Escape')
  assert.equal(await side.count(), 0)
  await button('时间泳道').click()
  // The whole row is clickable. Check the painted time interval within each row.
  const interval = n => action(n).locator('.ex-bar').boundingBox()
  const first = await interval(1)
  const parallel = await interval(7)
  assert.equal(first.x, parallel.x)
  assert.notEqual(first.y, parallel.y)
  assert.ok(Math.abs((await interval(2)).x - first.x - 2 * first.width) < 1)
  assert.match(await plot().innerText(), /暂无时间|无时间记录/)
  await button('工作量').click()
  const area = async n => { const box = await action(n).boundingBox(); return box.width * box.height }
  assert.ok(Math.abs(await area(2) / await area(1) - 2) < 0.15)
  await button('明细').click()
  assert.equal(await page.getByRole('row').count(), 49)
  assert.doesNotMatch(await plot().innerText(), /作废结果|NaN|Invalid Date/)
  await button('待决定').click()
  assert.equal(await page.getByRole('row').count(), 2)
  await button(/选定 <img> 范围/).click()
  assert.equal(await page.locator('img').count(), 0)
  await button('关闭详情').click()
  await button('全部').click()
  await page.getByRole('searchbox').fill('对照')
  await mount(plan)
  await page.keyboard.type('test')
  assert.equal(await page.getByRole('searchbox').inputValue(), '对照test')
  await page.getByRole('searchbox').fill('对照工具')
  assert.equal(await page.getByRole('row').count(), 2)
  await action(5).click()
  await page.evaluate(() => window.cleanup())
  await mount(plan)
  assert.equal(await heading(), '核验第 5 项')
  assert.equal(await page.getByRole('searchbox').inputValue(), '对照工具')
  await page.setViewportSize({ width: 1180, height: 760 })
  await page.locator('.hive-app').evaluate(el => { el.dataset.theme = 'dark' })
  await action(4, side).click()
  assert.equal(await heading(), '核验第 4 项')
  assert.equal(await page.getByRole('searchbox').inputValue(), '')
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  assert.equal(await page.locator('td').first().evaluate(e => getComputedStyle(e).color),
    await page.locator('#view').evaluate(e => getComputedStyle(e).color))
  await mount({ ...plan, nodes: plan.nodes.filter(n => n.id !== 'n3') })
  assert.equal(await side.count(), 0)
  const sparse = { id: 'sparse', nodes: [{ ...plan.nodes[0], version: 3, minutes: 0, startedAt: undefined, endedAt: undefined, runs: [] }] }
  await mount(sparse)
  await action(1).click()
  assert.doesNotMatch(await side.innerText(), /核验记录|作废结果|0 分/)
  await button('时间泳道').click()
  assert.match(await plot().innerText(), /暂无时间|无时间记录/)
  await mount({ id: 'empty', nodes: [] })
  assert.match(await page.locator('#view').innerText(), /暂无.*动作/)
  assert.deepEqual(errors, [])
})
