// Run with the desktop Playwright checks' NODE_PATH. No server or real model calls.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="host"></div>' })
    if (!/^\/(preferences\.js|ai-settings\.js|desktop\.css|preferences\.css|providers\.json)$/.test(pathname)) return route.abort()
    return route.fulfill({ path: fileURLToPath(new URL('.' + pathname, import.meta.url)) })
  })
  async function open(initial = 'home') {
    await page.goto('https://preferences.test/')
    await page.evaluate(async initial => {
      const { mountPreferences, preferences, applyPreferences } = await import('./preferences.js')
      const root = document.querySelector('#host').attachShadow({ mode: 'open' })
      root.innerHTML = `<link rel="stylesheet" href="desktop.css"><link rel="stylesheet" href="preferences.css">
        <div class="hive-app"><div class="p-bar solid-live"><span class="p-meter"><i></i></span></div>
          <dialog class="drawer" aria-labelledby="panelTitle"></dialog></div>`
      const shell = root.querySelector('.hive-app'), dialog = root.querySelector('dialog')
      const ai = {
        revision: 1, activeCalls: 0, routes: {}, resolved: [],
        providers: [{ id: 'local', kind: 'local', label: '测试服务', enabled: true, endpoint: 'http://localhost:8080' }],
        models: [{ id: 'm', providerId: 'local', remoteId: '测试模型', capabilities: ['json'], enabled: true }],
      }
      window.readPreferences = preferences
      window.changes = []
      applyPreferences(shell, 'auto')
      const cleanup = mountPreferences(dialog, {
        getAISettings: async () => structuredClone(ai),
        updateAISettings: async settings => { ai.routes = settings.routes; ai.revision++ },
      }, {
        initial, advanced: '<button data-a="saveLimit">保存设置</button>',
        onChange: key => window.changes.push({ key, ...preferences() }),
        onModel: () => { window.defaultModel = ai.routes.default },
      })
      dialog.addEventListener('click', event => {
        const action = event.target.closest('[data-a]')?.dataset.a
        if (action === 'saveLimit') window.saved = true
        if (action === 'closeDrawer') { cleanup?.(); dialog.close() }
      })
      dialog.showModal()
    }, initial)
  }
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const select = (name, label) => page.getByRole('combobox', { name, exact: true }).selectOption({ label })
  const background = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor)
  const read = () => page.evaluate(() => window.readPreferences())

  await open()
  assert.equal((await read()).expand, 2)
  await select('每个长计划下的短计划', '不展开')
  await click('规划')
  assert.equal(await page.getByRole('combobox').count(), 1)
  await select('最多追问几轮', '直接出草案')
  assert.deepEqual(await page.evaluate(() => window.changes.map(x => [x.key, x.expand, x.limit])), [['expand', 0, 2], ['limit', 0, 0]])
  await click('外观')
  const light = await background('.hive-app'), gray = await background('.p-meter i')
  for (const [name, color] of [['新茶绿', '#b8c69c'], ['藕荷灰粉', '#ccb4ba'], ['麦芽黄', '#e5c687'], ['雨青灰', '#a6bfc1']]) {
    const choice = page.getByRole('radio', { name })
    await choice.check()
    assert.ok(await choice.isChecked())
    assert.equal(await page.locator('.hive-app').evaluate(el => getComputedStyle(el).getPropertyValue('--nido-accent').trim().toLowerCase()), color)
    assert.equal(await background('.p-meter i'), gray)
  }
  await select('上色范围', '也点亮进度条')
  assert.notEqual(await background('.p-meter i'), gray)
  await select('界面外观', '深色')
  const dark = await background('.hive-app')
  assert.notEqual(dark, light)
  const nav = await page.getByRole('navigation', { name: '设置分类' }).boundingBox()
  const content = await page.getByRole('radio', { name: '麦芽黄' }).boundingBox()
  assert.ok(nav.x + nav.width <= content.x)
  await click('完成')
  assert.ok(!await page.locator('dialog').isVisible())
  assert.equal(await page.locator('dialog [aria-current]').count(), 0, 'closed settings must not retain a stale initial category')

  await open('ai')
  assert.ok(await page.getByRole('button', { name: 'AI 模型' }).evaluate(el => el.matches(':focus')), 'open directly on the requested category')
  assert.equal(await background('.hive-app'), dark)
  assert.deepEqual(await read(), { expand: 0, limit: 0, palette: 'rain', amount: 'bars', appearance: 'dark' })
  await select('默认模型', '测试模型')
  await page.waitForFunction(() => window.defaultModel === 'm')
  await click('高级')
  await click('保存设置')
  assert.ok(await page.evaluate(() => window.saved))
  await click('首页')
  await select('每个长计划下的短计划', '全部展开')
  await open('appearance')
  assert.equal((await read()).expand, 'all')
  assert.ok(await page.getByRole('radio', { name: '雨青灰' }).isChecked())
  await page.evaluate(() => localStorage.setItem(localStorage.key(0), JSON.stringify({ limit: -1, expand: '0', palette: '__proto__', appearance: 'invalid', amount: [] })))
  await open()
  assert.deepEqual(await read(), { expand: 2, limit: 2, palette: 'malt', amount: 'accent', appearance: 'light' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await open('appearance')
  assert.equal(await background('.hive-app'), dark, 'respect the old system theme until an explicit choice')
  await select('界面外观', '浅色')
  await open()
  assert.equal(await background('.hive-app'), light)
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('quota exceeded') } })
  await select('每个长计划下的短计划', '不展开')
  assert.equal((await read()).expand, 0)
  assert.match(await page.getByRole('status').innerText(), /仅本次/)
  assert.deepEqual(errors, [])
  console.log('preferences: split navigation, desktop colors, persistence, AI and advanced event paths passed')
} finally {
  await browser.close()
}
