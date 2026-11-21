// Tabs through every page (desktop and mobile, light and dark) and reports
// focus stops that are invisible, inside aria-hidden, unnamed, or without a
// visible focus indicator (compared pixel by pixel with and without focus).
// Exits 1 when there are problems.
import { BASE, SCHEMES, VIEWPORTS, launch, openContext, pagesToTest } from './lib.mjs'

const pages = await pagesToTest()
const browser = await launch()
const problems = new Set()

for (const [vpName, viewport] of Object.entries(VIEWPORTS)) {
  for (const scheme of SCHEMES) {
    const context = await openContext(browser, viewport, scheme)
    const page = await context.newPage()
    for (const path of pages) {
      await page.goto(BASE + path, { waitUntil: 'networkidle' })
      await page.evaluate(() => document.activeElement?.blur())
      const seen = new Set()
      for (let i = 1; i <= 100; i++) {
        await page.keyboard.press('Tab')
        const info = await page.evaluate(() => {
          const e = document.activeElement
          if (!e || e === document.body) return null
          const r = e.getBoundingClientRect()
          const cs = getComputedStyle(e)
          const imageAlt = [...e.querySelectorAll('img[alt]')].map(img => img.alt).join(' ')
          const name = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || imageAlt || e.value || '').trim().replace(/\s+/g, ' ').slice(0, 40)
          e.setAttribute('data-qa-focus', '1')
          return {
            id: e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? `.${e.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''),
            name,
            visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0',
            hidden: !!e.closest('[aria-hidden="true"]'),
            key: `${e.tagName}|${name}|${Math.round(r.top + scrollY)}|${Math.round(r.left)}`,
          }
        })
        if (!info || seen.has(info.key)) break
        seen.add(info.key)
        const where = `${path} ${vpName}/${scheme} stop ${i} ${info.id} "${info.name}"`
        const focused = page.locator('[data-qa-focus="1"]')
        if (!info.visible) problems.add(`focus on an invisible element: ${where}`)
        else {
          if (info.hidden) problems.add(`focusable inside aria-hidden: ${where}`)
          if (!info.name) problems.add(`no accessible name: ${where}`)
          await focused.scrollIntoViewIfNeeded().catch(() => {})
          const box = await focused.boundingBox()
          if (box) {
            const x = Math.max(0, box.x - 6)
            const clip = { x, y: Math.max(0, box.y - 6), width: Math.min(box.width + 12, viewport.width - x), height: box.height + 12 }
            const withFocus = await page.screenshot({ clip })
            await focused.evaluate(e => e.blur())
            await page.mouse.move(0, 0)
            const withoutFocus = await page.screenshot({ clip })
            if (withFocus.equals(withoutFocus)) problems.add(`no visible focus indicator: ${where}`)
            await focused.focus()
          }
        }
        await focused.evaluate(e => e.removeAttribute('data-qa-focus')).catch(() => {})
      }
      if (vpName === 'desktop' && scheme === 'light') console.log(`${path}: ${seen.size} tab stops`)
    }
    await context.close()
  }
}
await browser.close()

console.log(`\n${problems.size} problems`)
for (const problem of problems) console.log(` - ${problem}`)
process.exit(problems.size ? 1 : 0)
