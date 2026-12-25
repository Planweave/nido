import assert from 'node:assert/strict'
import {join} from 'node:path'

// Keep the rendered page and host in control. Tab through the real Shadow DOM order.
export async function tabTo(page, target) {
  await target.waitFor()
  for (let i=0;i<100;i++) {
    if(await target.evaluate(x=>x.getRootNode().activeElement===x)) return
    await page.keyboard.press('Tab')
  }
  assert.fail(`Not in keyboard order: ${target}`)
}

export async function narrowCard(page, name, card) {
  const viewport=page.viewportSize()
  const theme=await page.locator('.hive-app').getAttribute('data-theme')
  await page.setViewportSize({width:390,height:1360})
  if(process.env.SHOTS)await page.locator('#notice:not(:empty)').waitFor({state:'hidden'})
  try {
    for(const colorScheme of ['light','dark']) {
      await page.emulateMedia({colorScheme})
      await page.locator(`.hive-app[data-theme=${colorScheme}]`).waitFor()
      await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      const bounds=await card.evaluate(el=>{
        const r=el.getBoundingClientRect()
        return {left:r.left,right:r.right,overflow:el.scrollWidth-el.clientWidth}
      })
      assert(bounds.left>=-1 && bounds.right<=391 && bounds.overflow<=1,`${name} ${colorScheme}: ${JSON.stringify(bounds)}`)
      if(process.env.SHOTS)await card.screenshot({animations:'disabled',path:join(process.env.SHOTS,`narrow-${name}-${colorScheme}.png`)})
    }
  } finally {
    await page.emulateMedia({colorScheme:theme})
    await page.setViewportSize(viewport)
    await page.locator(`.hive-app[data-theme=${theme}]`).waitFor()
  }
}

// Simulate one stale response at the HTTP boundary, then use the real host on retry.
export async function staleAction(page, button) {
  await page.route('**/api/surfaceAction',r=>r.fulfill({status:409,json:{error:'STALE_SURFACE'}}),{times:1})
  await button.press('Enter')
  await page.locator('[data-surface-error]').filter({hasText:'内容已更新'}).waitFor()
  assert.equal(await page.locator('#drawer[open],#previewDlg[open],.permission-card').count(),0)
}
