// Shared setup for the QA scripts.
//   BASE   site to test (default http://localhost:3000)
//   PAGES  comma-separated paths, e.g. ",about,contact" ("" = home);
//          default: every URL in BASE/sitemap.xml, else just the home page
//   OUT    screenshot folder (default ./output)
import { chromium } from 'playwright'

export const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '')
export const OUT = process.env.OUT || new URL('./output', import.meta.url).pathname

export const VIEWPORTS = {
  desktop: { width: 1280, height: 900 },
  mobile: { width: 390, height: 844 },
}
export const SCHEMES = ['light', 'dark']

export async function pagesToTest() {
  if (process.env.PAGES !== undefined) return process.env.PAGES.split(',').map(p => `/${p.trim().replace(/^\//, '')}`)
  try {
    const xml = await (await fetch(`${BASE}/sitemap.xml`)).text()
    const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1].replace(/&amp;/g, '&')).pathname)
    if (paths.length) return [...new Set(paths)]
  }
  catch { /* fall through */ }
  return ['/']
}

// A browser context for one viewport and colour scheme. The site keeps the
// theme in a "dark-mode" cookie; bypassCSP lets axe's injected script run.
export async function openContext(browser, viewport, scheme) {
  const context = await browser.newContext({ viewport, colorScheme: scheme, bypassCSP: true })
  await context.addCookies([{ name: 'dark-mode', value: String(scheme === 'dark'), url: BASE }])
  return context
}

export const launch = () => chromium.launch()
