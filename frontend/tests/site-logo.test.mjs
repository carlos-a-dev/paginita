import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// The header and footer logo is sent resized instead of as uploaded
// (utils/siteLogo.ts), but only for files where resizing cannot break it.

const exports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../utils/siteLogo.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports })
const { isResizableLogo, logoSrcset, LOGO_BOX, LOGO_DENSITIES } = exports

test('PNG and JPEG logos uploaded to the CMS are resized', () => {
  for (const src of [
    '/strapi/uploads/logo_2b793d0e79.png',
    '/strapi/uploads/Logo_Big.PNG',
    '/strapi/uploads/logo.jpg',
    '/strapi/uploads/logo.jpeg',
    '/strapi/uploads/brand/2026/logo.final.png',
  ]) assert.equal(isResizableLogo(src), true, src)
})

test('vector, possibly animated, off-site and missing logos are left as uploaded', () => {
  for (const src of [
    '/strapi/uploads/logo.svg',
    '/strapi/uploads/logo.gif',
    '/strapi/uploads/logo.webp',
    '/strapi/uploads/logo.avif',
    '/strapi/uploads/logo.png.svg',
    '/strapi/uploads/logo',
    '/strapi/uploads/logo.png?updatedAt=1',
    '/strapi/uploads/logo.png#x',
    // A file kept on a storage service: globalSettings prefixes its full address.
    '/strapihttps://cdn.example.com/uploads/logo.png',
    'https://cdn.example.com/uploads/logo.png',
    '/uploads/logo.png',
    '/strapi/other/logo.png',
    '',
    null,
    undefined,
  ]) assert.equal(isResizableLogo(src), false, String(src))
})

test('the resized logo is offered once per screen density, sized to the box it is drawn in', () => {
  assert.equal(LOGO_BOX, 60)
  assert.deepEqual(Array.from(LOGO_DENSITIES), [1, 2, 3])
  assert.equal(
    logoSrcset(box => `/_ipx/s_${box}x${box}/strapi/uploads/logo.png`),
    '/_ipx/s_60x60/strapi/uploads/logo.png 1x, /_ipx/s_120x120/strapi/uploads/logo.png 2x, /_ipx/s_180x180/strapi/uploads/logo.png 3x',
  )
})

test('the logo component keeps the image shape and falls back to the uploaded file', () => {
  const component = readFileSync(new URL('../components/App/Logo.vue', import.meta.url), 'utf8')
  // "inside" keeps the logo's proportions; without it a wide logo would be cropped to a square.
  assert.match(component, /fit: 'inside'/)
  // WebP: a resized PNG would be several times larger.
  assert.match(component, /fit: 'inside', format: 'webp', quality: \d+/)
  assert.match(component, /if \(!isResizableLogo\(uploaded\)\) \{\s*return \{ src: useStrapiMedia\(/)
  assert.match(component, /:width="LOGO_BOX"\s+:height="LOGO_BOX"/)
})
