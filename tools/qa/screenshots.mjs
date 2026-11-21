// Full-page screenshots of every page: desktop and mobile in light mode, and
// desktop in dark mode. Fixed headers and the mobile menu bar are unpinned so
// they don't repeat over the content.
import { mkdirSync } from 'node:fs'
import { BASE, OUT, VIEWPORTS, launch, openContext, pagesToTest } from './lib.mjs'

const pages = await pagesToTest()
mkdirSync(OUT, { recursive: true })
const browser = await launch()
for (const [label, viewport, scheme] of [['desktop', VIEWPORTS.desktop, 'light'], ['mobile', VIEWPORTS.mobile, 'light'], ['desktop-dark', VIEWPORTS.desktop, 'dark']]) {
  const context = await openContext(browser, viewport, scheme)
  const page = await context.newPage()
  for (const path of pages) {
    await page.goto(BASE + path, { waitUntil: 'networkidle' })
    await page.evaluate(() => document.querySelectorAll('.site-header, .mobile-navigation').forEach((e) => { e.style.position = 'absolute' }))
    await page.waitForTimeout(300)
    const file = `${OUT}/${(path.replace(/^\/|\/$/g, '') || 'home').replace(/\//g, '_')}-${label}.png`
    await page.screenshot({ path: file, fullPage: true })
    console.log(file)
  }
  await context.close()
}
await browser.close()
