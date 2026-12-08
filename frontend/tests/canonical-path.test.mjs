import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { createMemoryHistory, createRouter } from 'vue-router'

const transpile = path => ts.transpileModule(
  readFileSync(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
).outputText

function load(path, globals = {}) {
  const context = createContext({ exports: {}, ...globals })
  runInContext(transpile(path), context)
  return context.exports
}

const { canonicalPagePath } = load('../utils/canonicalPath.ts')

// The middleware with Nuxt's helpers replaced: `navigateTo` records its call
// and, as Nuxt does in the browser, hands the target back for the router to
// follow (marked `replace` when asked to).
function loadMiddleware() {
  const calls = []
  const middleware = load('../middleware/canonicalPath.global.ts', {
    require: (id) => {
      assert.equal(id, '~/utils/canonicalPath')
      return { canonicalPagePath }
    },
    defineNuxtRouteMiddleware: handler => handler,
    navigateTo: (to, options) => {
      calls.push({ to, options })
      return options?.replace ? { ...to, replace: true } : to
    },
  }).default
  return { middleware, calls }
}

// A router with the same catch-all route as pages/[...slug].vue.
function createSiteRouter() {
  const { middleware, calls } = loadMiddleware()
  const seen = []
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:slug(.*)*', component: {} }],
  })
  router.beforeEach((to) => {
    seen.push(to.fullPath)
    return middleware(to)
  })
  return { router, seen, calls }
}

async function visit(url) {
  const { router, seen, calls } = createSiteRouter()
  const warn = console.warn
  console.warn = () => {} // vue-router warns about addresses starting with "//"
  try {
    await router.push(url)
  }
  finally {
    console.warn = warn
  }
  return { route: router.currentRoute.value, seen, calls }
}

test('a trailing slash is dropped and /index is the home page', () => {
  for (const [path, expected] of [
    ['/about/', '/about'],
    ['/about//', '/about'],
    ['/privacy-policy/', '/privacy-policy'],
    ['/About/', '/About'],
    ['/about/team/', '/about/team'],
    ['/about%2F/', '/about%2F'],
    ['/caf%C3%A9/', '/caf%C3%A9'],
    ['/index', '/'],
    ['/index/', '/'],
    ['/index//', '/'],
  ]) {
    assert.equal(canonicalPagePath(path), expected, path)
  }
})

test('addresses that are already the canonical one are left alone', () => {
  for (const path of ['/', '/about', '/privacy-policy', '/about/team', '/about%2F', '/index.html', '/indexes', '/Index', '/about/index', '/index/about']) {
    assert.equal(canonicalPagePath(path), null, path)
  }
})

test('a path that could be read as another site is never turned into a redirect', () => {
  for (const path of [
    '//',
    '///',
    '//about',
    '//about/',
    '//index',
    '//evil.example/',
    '//evil.example//',
    '///evil.example/',
    '//evil.example/index/',
    '/\\evil.example/',
    '/\\/evil.example/',
    '\\\\evil.example/',
    '/about\\/',
    '/\t/evil.example/',
    '/\n/evil.example/',
    '/\r/evil.example/',
    '/\u0000/evil.example/',
    '/a//b/',
    '/about//team/',
    'about/',
    'https://evil.example/',
    '',
  ]) {
    assert.equal(canonicalPagePath(path), null, JSON.stringify(path))
  }
})

test('every redirect target starts with exactly one slash and needs no second redirect', () => {
  const pieces = ['/', '//', 'a', 'index', '\\', '%2F', '.', ' ', '\t', 'evil.example', '@', ':', '?', '#']
  let redirects = 0
  const check = (path) => {
    const target = canonicalPagePath(path)
    if (target === null) return
    redirects++
    assert.match(target, /^\/(?![/\\])/, JSON.stringify(path))
    assert.doesNotMatch(target, /[\\\t\n\r]|\/\//, JSON.stringify(path))
    assert.equal(canonicalPagePath(target), null, JSON.stringify(path))
    assert.equal(new URL(target, 'https://site.example').origin, 'https://site.example', JSON.stringify(path))
  }
  for (const a of pieces) {
    for (const b of pieces) {
      for (const c of pieces) {
        for (const d of pieces) check(a + b + c + d)
      }
    }
  }
  assert.ok(redirects > 100)
})

test('the middleware redirects permanently and keeps query and fragment', () => {
  const { middleware, calls } = loadMiddleware()
  const query = { x: '1', y: null }
  const result = middleware({ path: '/about/', fullPath: '/about/?x=1&y#team', query, hash: '#team' })
  assert.equal(calls.length, 1)
  assert.deepEqual(Object.keys(calls[0].to), ['path', 'query', 'hash'])
  assert.equal(calls[0].to.path, '/about')
  assert.equal(calls[0].to.query, query)
  assert.equal(calls[0].to.hash, '#team')
  assert.deepEqual({ ...calls[0].options }, { redirectCode: 301 })
  assert.equal(result, calls[0].to)
})

test('the middleware does nothing for canonical and for unsafe addresses', () => {
  const { middleware, calls } = loadMiddleware()
  for (const path of ['/', '/about', '/about/team', '//evil.example/', '/\\evil.example/']) {
    assert.equal(middleware({ path, fullPath: path, query: {}, hash: '' }), undefined, path)
  }
  assert.equal(calls.length, 0)
})

test('with the real router: one redirect, then the address the page is served at', async () => {
  for (const [url, expected] of [
    ['/about/', '/about'],
    ['/about//', '/about'],
    // The router writes the query string its own way: same values, `+` for a space.
    ['/about/?x=1&y=two%20words&z#team', '/about?x=1&y=two+words&z#team'],
    ['/index?next=//evil.example/', '/?next=//evil.example/'],
    ['/index', '/'],
    ['/index/?utm_source=mail', '/?utm_source=mail'],
    ['/about/team/', '/about/team'],
  ]) {
    const { route, seen, calls } = await visit(url)
    assert.equal(route.fullPath, expected, url)
    assert.deepEqual(seen, [url, expected], url)
    assert.equal(calls.length, 1, url)
  }
  // What pages/[...slug].vue gets after the redirect: a single slug again.
  assert.deepEqual((await visit('/about/')).route.params.slug, ['about'])
  assert.equal((await visit('/index')).route.params.slug, undefined)
})

test('with the real router: canonical and unsafe addresses are not redirected', async () => {
  for (const url of ['/', '/about', '/about?x=1#team', '/about/team', '/about%2F', '//evil.example/', '/\\evil.example/', '/a//b/']) {
    const { route, seen, calls } = await visit(url)
    assert.equal(route.fullPath, url, url)
    assert.deepEqual(seen, [url], url)
    assert.equal(calls.length, 0, url)
  }
})

test('following a link inside the site adds one history entry: Back returns to the page before', async () => {
  const { router } = createSiteRouter()
  const settled = () => new Promise(resolve => setTimeout(resolve, 0))
  await router.push('/')
  await router.push('/contact')
  await router.push('/about/')
  assert.equal(router.currentRoute.value.fullPath, '/about')
  await router.push('/index')
  assert.equal(router.currentRoute.value.fullPath, '/')
  const back = []
  for (let i = 0; i < 3; i++) {
    router.back()
    await settled()
    back.push(router.currentRoute.value.fullPath)
  }
  assert.deepEqual(back, ['/about', '/contact', '/'])
})
