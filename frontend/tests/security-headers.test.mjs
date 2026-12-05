import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const originsExports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../server/utils/cspOrigins.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: originsExports, URL, Set })

const umamiExports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../utils/umami.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: umamiExports, URL, String })

const baseConfig = {
  public: { strapi: { url: 'https://cms.example.test/path' } },
  security: { styleOrigins: 'https://styles.example.test', fontOrigins: 'https://fonts.example.test', imageOrigins: 'https://images.example.test', connectOrigins: 'https://api.example.test' },
}

// Runs the security plugin's render hook with the given runtime config; returns the CSP header.
function renderPolicy(config = baseConfig, html = { head: [], bodyPrepend: [], bodyAppend: [], body: [] }) {
  let hook
  const exports = {}
  const require = createRequire(import.meta.url)
  const source = readFileSync(new URL('../server/plugins/security.ts', import.meta.url), 'utf8').replaceAll('import.meta.dev', 'false')
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
    exports, URL, Set,
    defineNitroPlugin: plugin => plugin({ hooks: { hook: (_name, callback) => { hook = callback } } }),
    require: (name) => {
      if (name === '../utils/cspOrigins') return originsExports
      if (name === '../../utils/umami') return umamiExports
      if (name === 'nuxt/server') return { useRuntimeConfig: () => config }
      return require(name)
    },
  })
  let policy
  hook(html, { event: { node: { res: { setHeader: (_key, value) => {
    policy = value
  } } } } })
  return policy
}

test('CSP authorizes framework scripts but never hashes CMS body scripts', () => {
  const policy = renderPolicy(baseConfig, { head: ['<script>window.nuxt=true</script>'], bodyPrepend: [], bodyAppend: [], body: ['<script>window.evil=true</script>'] })
  const hash = value => createHash('sha256').update(value).digest('base64')
  assert(policy.includes(hash('window.nuxt=true')))
  assert(!policy.includes(hash('window.evil=true')))
  assert(!policy.split(';')[1].includes('unsafe-inline'))
  assert(policy.includes('script-src-attr \'none\''))
  assert(policy.includes('frame-ancestors \'none\''))
  assert(policy.includes('connect-src \'self\' https://cms.example.test https://api.example.test'))
  assert(policy.includes('style-src \'self\' \'unsafe-inline\' https://styles.example.test'))
  assert(policy.includes('font-src \'self\' https://fonts.example.test'))
  assert(policy.includes('img-src \'self\' data: blob: https://cms.example.test https://images.example.test'))
})

test('CSP origin configuration rejects executable schemes and directive injection', () => {
  const { cspOrigins } = originsExports
  assert.equal(cspOrigins('https://cms.example.test/path, https://cms.example.test').join(' '), 'https://cms.example.test')
  assert.equal(cspOrigins('').length, 0)
  for (const origin of ['javascript:alert(1)', '*', 'https://site.test;script-src', 'https://user:pass@site.test']) {
    assert.throws(() => cspOrigins(origin))
  }
})

test('CSP allows the Umami origin for scripts and events only when analytics is configured', () => {
  const html = { head: ['<script>window.nuxt=true</script>'], bodyPrepend: [], bodyAppend: [], body: [] }
  const withAnalytics = (umamiSrc, umamiWebsiteId) => ({ ...baseConfig, public: { ...baseConfig.public, umamiSrc, umamiWebsiteId } })
  const off = renderPolicy(baseConfig, html)
  // The exact header the site sent before analytics existed.
  const nuxtHash = `'sha256-${createHash('sha256').update('window.nuxt=true').digest('base64')}'`
  assert.equal(off, [
    'default-src \'self\'',
    `script-src 'self' ${nuxtHash}`,
    'script-src-attr \'none\'',
    'style-src \'self\' \'unsafe-inline\' https://styles.example.test',
    'font-src \'self\' https://fonts.example.test',
    'img-src \'self\' data: blob: https://cms.example.test https://images.example.test',
    'connect-src \'self\' https://cms.example.test https://api.example.test',
    'frame-ancestors \'none\'',
    'object-src \'none\'',
    'base-uri \'self\'',
    'form-action \'self\'',
  ].join('; '))
  for (const [src, id] of [['', ''], ['https://stats.example.test/script.js', ''], ['', 'b59e9c65-ae32-47f1-8400-119fcf4861c4'], ['javascript:alert(1)', 'b59e9c65-ae32-47f1-8400-119fcf4861c4']]) {
    assert.equal(renderPolicy(withAnalytics(src, id), html), off)
  }
  const on = renderPolicy(withAnalytics('https://stats.example.test/u/script.js', 'b59e9c65-ae32-47f1-8400-119fcf4861c4'), html)
  const directive = name => on.split('; ').find(part => part.startsWith(`${name} `))
  assert(directive('script-src').startsWith('script-src \'self\' https://stats.example.test \'sha256-'))
  assert(directive('connect-src').endsWith(' https://stats.example.test'))
  assert.equal(on.split('stats.example.test').length - 1, 2)
  assert(!on.includes('/u/script.js'))
})
