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

const redirectExports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../server/utils/wwwRedirect.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: redirectExports, URL })

// Runs the security middleware (production mode) for a request; returns its response or null.
function runMiddleware(host, url, siteUrl = 'https://example.com') {
  let handler
  const exports = {}
  const source = readFileSync(new URL('../server/middleware/security.ts', import.meta.url), 'utf8').replaceAll('import.meta.dev', 'false')
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
    exports, URL, Response, String,
    require: (name) => {
      if (name === '../utils/wwwRedirect') return redirectExports
      if (name === 'nuxt/server') {
        return {
          defineEventHandler: (fn) => {
            handler = fn
          },
          useRuntimeConfig: () => ({ public: { siteUrl }, security: {} }),
        }
      }
      throw new Error(`unexpected import ${name}`)
    },
  })
  const headers = new Headers()
  const response = handler({ req: { url, headers: new Headers({ host }) }, res: { headers } })
  return { response, headers }
}

test('www redirect keeps the path and query on the site', () => {
  const { response } = runMiddleware('www.example.com', 'https://www.example.com/about?x=1')
  assert.equal(response.status, 301)
  assert.equal(response.headers.get('location'), 'https://example.com/about?x=1')
  assert.equal(runMiddleware('WWW.Example.com', 'https://www.example.com/').response.headers.get('location'), 'https://example.com/')
})

test('www redirect never leaves the site for protocol-relative or backslash paths', () => {
  for (const url of [
    'https://www.example.com//evil.example/x?a=1',
    'https://www.example.com/\\evil.example/x',
    'https://www.example.com/\\/evil.example',
    'https://www.example.com///evil.example',
    'https://www.example.com//evil.example:8080/x?q',
  ]) {
    const location = runMiddleware('www.example.com', url).response.headers.get('location')
    assert.equal(new URL(location).origin, 'https://example.com', `${url} -> ${location}`)
  }
  assert.equal(redirectExports.wwwRedirectLocation('https://example.com', 'www.example.com', 'https://www.example.com//evil.example/x'), 'https://example.com//evil.example/x')
})

test('other hosts are not redirected and get the security headers', () => {
  for (const host of ['example.com', 'evil.example', 'www.evil.example', 'www.www.example.com', '']) {
    const { response, headers } = runMiddleware(host, `https://${host || 'example.com'}//evil.example/x`)
    assert.equal(response, undefined, host)
    assert.equal(headers.get('x-frame-options'), 'DENY')
    assert.equal(headers.get('strict-transport-security'), 'max-age=31536000')
  }
  assert.equal(redirectExports.wwwRedirectLocation('https://example.com', 'example.com', 'https://example.com/'), null)
})
