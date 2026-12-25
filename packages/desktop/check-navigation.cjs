// Shared Playwright navigation for the standalone desktop and the HTTP fixture.
const assert = require('node:assert/strict')

async function openPlan(page) {
  const row = page.locator('main [data-a=openPlan]').first()
  const detail = page.locator('[data-a=planView]').first()
  await row.or(detail).first().waitFor()
  if (await row.isVisible()) await row.click()
  await detail.waitFor()
}

async function closeDrawer(page) {
  const drawer = page.locator('#drawer[open]')
  if (await drawer.count()) {
    await drawer.locator('[data-a=closeDrawer]').first().click()
    await drawer.waitFor({state:'hidden'})
  }
}

async function review(page, kind) {
  await openPlan(page)
  const target = kind ? `[data-a=openCard][data-card-kind=${kind}]` : '.review'
  await page.locator(target).first().click()
  await page.locator('#drawer[open]').waitFor()
}

async function assertPending(page, expected) {
  assert.equal(await page.evaluate(() => window.__hiveDesktop.getState().pendingRead), expected)
  if (expected) assert(await page.locator('[data-a=replanCurrent]').first().isDisabled())
}

async function policyTitles(page) {
  const tip = page.locator('main .strategy .tip').first()
  await tip.waitFor()
  return tip.locator('.stack > .row').evaluateAll(rows => rows.flatMap(row => [
    row.querySelector('b').textContent,
    ...Array.from(row.querySelectorAll('.small'), node => node.textContent.split(' · ')[0]),
  ]))
}

module.exports = {openPlan, closeDrawer, review, assertPending, policyTitles}
