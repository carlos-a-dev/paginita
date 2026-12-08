import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'

const transpile = (path, replacements = {}) => {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const [from, to] of Object.entries(replacements)) source = source.replaceAll(from, to)
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
}

// Plain JSON copies: objects made inside the vm context have other prototypes.
const plain = value => JSON.parse(JSON.stringify(value))

function loadUmami(globals = {}) {
  const context = createContext({ exports: {}, URL, String, ...globals })
  runInContext(transpile('../utils/umami.ts'), context)
  return { umami: context.exports, context }
}

const { umami } = loadUmami()
const src = 'https://stats.example.test/script.js'
const websiteId = 'B59E9C65-AE32-47F1-8400-119FCF4861C4'

test('analytics stays off unless both the script URL and the website ID are set', () => {
  for (const [scriptUrl, id] of [[undefined, undefined], ['', ''], [src, ''], ['', websiteId], [src, undefined], [undefined, websiteId], ['  ', websiteId], [src, '  ']]) {
    assert.equal(umami.umamiSettings(scriptUrl, id), null)
    assert.equal(umami.safeUmamiSettings(scriptUrl, id), null)
  }
})

test('valid settings are normalized and expose the origin for the CSP', () => {
  assert.deepEqual(plain(umami.umamiSettings(` ${src} `, websiteId)), {
    src, websiteId: websiteId.toLowerCase(), origin: 'https://stats.example.test',
  })
  assert.equal(umami.umamiSettings('https://stats.example.test:8443/u/tracker', websiteId).origin, 'https://stats.example.test:8443')
  assert.equal(umami.umamiSettings('http://localhost:3100/script.js', websiteId).origin, 'http://localhost:3100')
})

test('unusable settings stop the build but only turn analytics off at runtime', () => {
  for (const scriptUrl of ['script.js', '/script.js', 'javascript:alert(1)', 'data:text/javascript,1', 'ftp://stats.example.test/script.js',
    'http://stats.example.test/script.js', 'https://user:pass@stats.example.test/script.js', 'https://stats.example.test/script.js#x',
    'https://*.example.test/script.js']) {
    assert.throws(() => umami.umamiSettings(scriptUrl, websiteId), /NUXT_PUBLIC_UMAMI_SRC/, scriptUrl)
    assert.equal(umami.safeUmamiSettings(scriptUrl, websiteId), null)
  }
  for (const id of ['abc', `${websiteId}" onload="x`, 'b59e9c65ae3247f18400119fcf4861c4', `${websiteId}0`]) {
    assert.throws(() => umami.umamiSettings(src, id), /NUXT_PUBLIC_UMAMI_WEBSITE_ID/, id)
    assert.equal(umami.safeUmamiSettings(src, id), null)
  }
})

test('outbound links report the destination host only', () => {
  const page = 'https://www.site.test/contact?x=1'
  assert.equal(umami.outboundHost('https://Partner.example.test/path?email=a@b.test#frag', page), 'partner.example.test')
  assert.equal(umami.outboundHost('http://other.test:8080/x', page), 'other.test')
  for (const href of ['/about', 'about', '#main-content', 'https://site.test/about', 'https://www.site.test/', 'mailto:a@b.test', 'tel:+15550100', 'javascript:void(0)', '', null, undefined, 'http://[bad']) {
    assert.equal(umami.outboundHost(href, page), null, String(href))
  }
})

test('data-domains covers the site host with and without www, and nothing for local sites', () => {
  assert.equal(umami.umamiDomains('https://www.Site.test/'), 'site.test,www.site.test')
  assert.equal(umami.umamiDomains('https://site.test'), 'site.test,www.site.test')
  for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000', '', null, undefined, 'not a url']) {
    assert.equal(umami.umamiDomains(url), '', String(url))
  }
})

test('clicks become CTA and outbound-link events without other page data', () => {
  const page = 'https://site.test/'
  assert.deepEqual(plain(umami.umamiClickEvents({ href: 'https://site.test/contact', cta: '  Book a\n  call ' }, page)), [['cta-click', { label: 'Book a call' }]])
  assert.deepEqual(plain(umami.umamiClickEvents({ href: 'https://maps.example.test/place/123', cta: null }, page)), [['outbound-link', { host: 'maps.example.test' }]])
  assert.deepEqual(plain(umami.umamiClickEvents({ href: 'https://shop.example.test/x', cta: 'Visit shop' }, page)), [
    ['cta-click', { label: 'Visit shop' }], ['outbound-link', { host: 'shop.example.test' }],
  ])
  assert.deepEqual(plain(umami.umamiClickEvents({ href: '/about', cta: null }, page)), [])
  assert.deepEqual(plain(umami.umamiClickEvents({ href: null, cta: '   ' }, page)), [])
  assert.equal(umami.umamiClickEvents({ cta: 'x'.repeat(300) }, page)[0][1].label.length, 100)
})

test('tracking is a no-op when Umami is absent, blocked or failing', async () => {
  for (const scope of [undefined, null, {}, { umami: null }, { umami: {} }, { umami: { track: 'x' } }]) {
    assert.doesNotThrow(() => umami.trackUmamiEvent('contact-form-sent', undefined, scope))
  }
  assert.doesNotThrow(() => umami.trackUmamiEvent('x', undefined, { umami: { track: () => {
    throw new Error('blocked')
  } } }))
  let unhandled = false
  const onUnhandled = () => {
    unhandled = true
  }
  process.on('unhandledRejection', onUnhandled)
  umami.trackUmamiEvent('x', undefined, { umami: { track: () => Promise.reject(new Error('offline')) } })
  await new Promise(resolve => setTimeout(resolve, 10))
  process.off('unhandledRejection', onUnhandled)
  assert.equal(unhandled, false)

  const calls = []
  const scope = { umami: { track: (...args) => calls.push(args) } }
  umami.trackUmamiEvent('contact-form-sent', undefined, scope)
  umami.trackUmamiEvent('cta-click', { label: 'Book a call' }, scope)
  assert.deepEqual(plain(calls), [['contact-form-sent'], ['cta-click', { label: 'Book a call' }]])
})

// Runs plugins/umami.ts with Nuxt stubs; returns the head scripts, click handlers and tracked calls.
function runPlugin(publicConfig, { client = false } = {}) {
  const heads = []
  const listeners = {}
  const calls = []
  class Element {
    constructor(attributes = {}, parent = null) {
      this.attributes = attributes
      this.parent = parent
    }

    getAttribute(name) {
      return this.attributes[name] ?? null
    }

    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (selector.split(',').some(part => node.matches(part.trim()))) return node
      }
      return null
    }

    matches(selector) {
      if (selector === 'a[href]') return this instanceof HTMLAnchorElement && !!this.attributes.href
      if (selector === '[data-cta]') return 'data-cta' in this.attributes
      throw new Error(`unexpected selector ${selector}`)
    }
  }
  class HTMLAnchorElement extends Element {
    get href() {
      return new URL(this.attributes.href, 'https://site.test/page').href
    }
  }
  const { umami: utils, context } = loadUmami({
    umami: { track: (...args) => calls.push(args) },
  })
  Object.assign(context, {
    exports: {},
    Element,
    HTMLAnchorElement,
    window: { location: { href: 'https://site.test/page' } },
    document: { addEventListener: (type, handler, options) => {
      listeners[type] = { handler, options }
    } },
    require: (name) => {
      if (name === '~/utils/umami') return utils
      throw new Error(`unexpected import ${name}`)
    },
    defineNuxtPlugin: plugin => plugin(),
    useRuntimeConfig: () => ({ public: publicConfig }),
    useHead: head => heads.push(head),
  })
  runInContext(transpile('../plugins/umami.ts', { 'import.meta.client': String(client) }), context)
  return { heads: plain(heads), listeners, calls, Element, HTMLAnchorElement }
}

test('no script and no listeners when analytics is not configured', () => {
  for (const config of [{ umamiSrc: '', umamiWebsiteId: '' }, { umamiSrc: src, umamiWebsiteId: '' }, { umamiSrc: 'javascript:alert(1)', umamiWebsiteId: websiteId }]) {
    const { heads, listeners } = runPlugin({ siteUrl: 'https://site.test', ...config }, { client: true })
    assert.deepEqual(heads, [])
    assert.deepEqual(Object.keys(listeners), [])
  }
})

test('the tracker script is deferred, cookieless and respects Do Not Track', () => {
  const { heads, listeners } = runPlugin({ siteUrl: 'https://www.site.test', umamiSrc: src, umamiWebsiteId: websiteId })
  assert.deepEqual(heads, [{ script: [{
    'key': 'umami',
    'src': src,
    'defer': true,
    'data-website-id': websiteId.toLowerCase(),
    'data-do-not-track': 'true',
    'data-exclude-hash': 'true',
    'data-domains': 'site.test,www.site.test',
  }] }])
  // Umami's default fetch credentials are 'omit'; no attribute may switch them on.
  assert(!JSON.stringify(heads).includes('credentials'))
  assert.deepEqual(Object.keys(listeners), [])
})

test('clicks on CTAs and outbound links are tracked without blocking navigation', () => {
  const { listeners, calls, Element, HTMLAnchorElement } = runPlugin({ siteUrl: 'https://site.test', umamiSrc: src, umamiWebsiteId: websiteId }, { client: true })
  assert.deepEqual(Object.keys(listeners).sort(), ['auxclick', 'click'])
  for (const { options } of Object.values(listeners)) assert.deepEqual(plain(options), { capture: true, passive: true })
  const click = (target, type = 'click', button = 0) => listeners[type].handler({ type, button, target })

  const cta = new HTMLAnchorElement({ 'href': '/contact', 'data-cta': 'Book a call' })
  click(new Element({}, cta))
  click(new HTMLAnchorElement({ href: 'https://partner.example.test/a?b=c' }))
  click(new HTMLAnchorElement({ href: '/about' }))
  click(new HTMLAnchorElement({ href: 'mailto:someone@example.test' }))
  click(new Element({}))
  click({ notAnElement: true })
  click(new HTMLAnchorElement({ href: 'https://partner.example.test/' }), 'auxclick', 1)
  click(new HTMLAnchorElement({ href: 'https://partner.example.test/' }), 'auxclick', 2)
  assert.deepEqual(plain(calls), [
    ['cta-click', { label: 'Book a call' }],
    ['outbound-link', { host: 'partner.example.test' }],
    ['outbound-link', { host: 'partner.example.test' }],
  ])
})

test('the contact form reports only that a message was sent, after the CMS accepted it', () => {
  const source = readFileSync(new URL('../components/F/ContactForm.vue', import.meta.url), 'utf8')
  const calls = source.match(/trackUmamiEvent\([^)]*\)/g)
  assert.deepEqual(calls, ['trackUmamiEvent(\'contact-form-sent\')'])
  // Only inside the branch for a send the CMS confirmed (tests/contact-form-feedback.test.mjs
  // runs the form and checks that no failed send is counted).
  assert.match(source, /if \(result\.kind === 'success'\) \{\s+\/\/[^\n]*\n\s+trackUmamiEvent\('contact-form-sent'\)/)
  assert.match(source, /if \(!isContactAccepted\(answer\)\) throw answer\s+return CONTACT_SENT/)
})
