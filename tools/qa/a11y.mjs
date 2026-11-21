// Runs axe-core (WCAG 2.0/2.1 A and AA + best practices) on every page,
// desktop and mobile, light and dark. Prints each page's H1s and a grouped
// list of violations; exits 1 when there are any.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { BASE, SCHEMES, VIEWPORTS, launch, openContext, pagesToTest } from './lib.mjs'

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const pages = await pagesToTest()
const browser = await launch()
const found = new Map()

for (const [vpName, viewport] of Object.entries(VIEWPORTS)) {
  for (const scheme of SCHEMES) {
    const context = await openContext(browser, viewport, scheme)
    const page = await context.newPage()
    for (const path of pages) {
      await page.goto(BASE + path, { waitUntil: 'networkidle' })
      await page.addScriptTag({ content: axeSource })
      const result = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }))
      if (vpName === 'desktop' && scheme === 'light') {
        console.log(`${path}: H1 = ${JSON.stringify(await page.$$eval('h1', els => els.map(e => e.textContent.trim())))}`)
      }
      for (const v of result.violations) {
        const key = `${v.impact} | ${v.id} | ${v.help}`
        if (!found.has(key)) found.set(key, { views: new Set(), examples: new Map() })
        found.get(key).views.add(`${path} (${vpName}, ${scheme})`)
        for (const node of v.nodes.slice(0, 3)) found.get(key).examples.set(node.target.join(' '), (node.failureSummary || '').split('\n')[1]?.trim().slice(0, 200) || '')
      }
    }
    await context.close()
  }
}
await browser.close()

console.log(`\n${found.size} distinct issues on ${pages.length} pages`)
for (const [key, { views, examples }] of found) {
  console.log(`\n[${key}] on ${views.size} page views, e.g. ${[...views].slice(0, 3).join(', ')}`)
  for (const [target, summary] of examples) console.log(`  - ${target} :: ${summary}`)
}
process.exit(found.size ? 1 : 0)
