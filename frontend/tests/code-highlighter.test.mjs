import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import MarkdownIt from 'markdown-it'
import attrs from 'markdown-it-attrs'
import fullHighlightPlugin from 'markdown-it-highlightjs'
import realHighlightJs from 'highlight.js'

// highlight.js is kept out of the page's own scripts and fetched only when a
// page shows code (utils/codeHighlighter.ts). These tests check that the
// stand-in shows safe plain code until it arrives, that the result afterwards
// is exactly what the site rendered when highlight.js was always there, and
// that the build does not hint browsers to fetch it on every page.

const require = createRequire(import.meta.url)

function load(file, context = {}) {
  const exports = {}
  runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, { exports, ...context })
  return exports
}

const { createCodeHighlighter, escapeCode, dropHighlighterPrefetch, HIGHLIGHT_JS_MODULE } = load('../utils/codeHighlighter.ts', { Promise, Object })
const { sanitizeCmsHtml } = load('../utils/sanitizeCmsHtml.ts', { require })

// A highlighter whose download the test controls.
function setup({ fail = false } = {}) {
  const holder = { value: null }
  const state = { requests: 0, uses: 0, fail }
  const highlighter = createCodeHighlighter({
    holder,
    onUse: () => state.uses++,
    load: async () => {
      state.requests++
      if (state.fail) throw new Error('offline')
      return realHighlightJs
    },
  })
  return { holder, state, highlighter }
}

// The site's Markdown renderer (composables/useMarkdown.ts) with this highlighter.
function siteMarkdown(highlighter) {
  const { useMarkdown } = load('../composables/useMarkdown.ts', {
    useCodeHighlighter: () => highlighter,
    require: (name) => {
      if (name === '~/composables/useResponsiveImage') return { useResponsiveImage: src => ({ src }) }
      if (name === '~/utils/sanitizeCmsHtml') return { sanitizeCmsHtml }
      return require(name)
    },
  })
  return useMarkdown()
}

const SAMPLE = [
  '## Code',
  '',
  'Inline `const answer = 42` and tagged `SELECT * FROM pages`{.sql} and `<b>` here.',
  '',
  '```js',
  'const greet = (name) => `Hello, ${name}! <b>&amp;</b>`',
  '```',
  '',
  '```dockerfile',
  'FROM node:24-alpine',
  '```',
  '',
  '```',
  'def fib(n):',
  '    return n if n < 2 else fib(n - 1) + fib(n - 2)',
  '```',
  '',
  // Not valid JSON: coloured as far as possible only because illegal input is tolerated.
  '```json',
  '{ key: undefined, }',
  '```',
  '',
  '```nosuchlanguage',
  '<script>alert("x")</script>',
  '```',
  '',
  '    indented <code> block',
  '',
  'Text {.text-primary}',
].join('\n')

test('plain code is escaped like markdown-it escapes it', () => {
  const md = new MarkdownIt()
  for (const code of ['<script>alert("x")</script>', 'a && b < c > d', '&amp; "quoted" \'single\'', '', 'plain']) {
    assert.equal(escapeCode(code), md.utils.escapeHtml(code))
  }
})

test('until highlight.js arrives, code is shown as escaped plain text and one download is started', async () => {
  const { highlighter, state, holder } = setup()
  assert.equal(highlighter.isLoaded(), false)

  const code = '<script>alert("x")</script>'
  assert.equal(highlighter.hljs.highlight(code, { language: 'js', ignoreIllegals: true }).value, escapeCode(code))
  assert.equal(highlighter.hljs.highlightAuto(code).value, escapeCode(code))
  assert.equal(highlighter.hljs.highlight('x', { language: 'nosuchlanguage' }).value, 'x')

  // Rendering asked for it: one request, however many pieces of code there were.
  assert.equal(await highlighter.ensureLoaded(), true)
  assert.equal(state.requests, 1)
  assert.equal(holder.value, realHighlightJs)
  assert.equal(highlighter.isLoaded(), true)
})

test('once it has arrived the stand-in answers exactly like highlight.js', async () => {
  const { highlighter, state } = setup()
  assert.equal(await highlighter.ensureLoaded(), true)

  const code = 'const answer = 42 // <b>'
  assert.equal(
    highlighter.hljs.highlight(code, { language: 'js', ignoreIllegals: true }).value,
    realHighlightJs.highlight(code, { language: 'js', ignoreIllegals: true }).value,
  )
  assert.equal(highlighter.hljs.highlightAuto(code).value, realHighlightJs.highlightAuto(code).value)
  assert.match(highlighter.hljs.highlight(code, { language: 'js' }).value, /hljs-keyword/)
  // An unknown language is highlight.js's error to raise, as before.
  assert.throws(() => highlighter.hljs.highlight(code, { language: 'nosuchlanguage' }))

  await highlighter.ensureLoaded()
  highlighter.hljs.highlightAuto(code)
  assert.equal(state.requests, 1, 'it is downloaded once')
})

test('a failed download leaves plain code and is tried again later', async () => {
  const { highlighter, state } = setup({ fail: true })

  assert.equal(highlighter.hljs.highlightAuto('<b>').value, '&lt;b&gt;')
  assert.equal(await highlighter.ensureLoaded(), false)
  assert.equal(state.requests, 1)
  assert.equal(highlighter.isLoaded(), false)
  assert.equal(highlighter.hljs.highlightAuto('<b>').value, '&lt;b&gt;')
  assert.equal(await highlighter.ensureLoaded(), false)
  assert.equal(state.requests, 2, 'rendering code again asks again')

  state.fail = false
  assert.equal(await highlighter.ensureLoaded(), true)
  assert.equal(state.requests, 3)
  assert.match(highlighter.hljs.highlight('const a = 1', { language: 'js' }).value, /hljs-keyword/)
})

test('a download that throws at once is handled like one that fails later', async () => {
  const holder = { value: null }
  const highlighter = createCodeHighlighter({
    holder,
    load: () => {
      throw new Error('no dynamic import here')
    },
  })
  assert.equal(highlighter.hljs.highlightAuto('<b>').value, '&lt;b&gt;')
  assert.equal(await highlighter.ensureLoaded(), false)
})

test('the site renders the same HTML as when highlight.js was part of every page', async () => {
  const { highlighter } = setup()
  await highlighter.ensureLoaded()

  // What useMarkdown.ts did before: the plugin's full entry, which imports all of highlight.js.
  const before = new MarkdownIt().use(attrs, { allowedAttributes: ['class', 'id'] }).use(fullHighlightPlugin, { inline: true })
  before.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrJoin('class', `text-${tokens[idx].tag}`)
    return self.renderToken(tokens, idx, options)
  }

  const html = siteMarkdown(highlighter).render(SAMPLE)
  assert.equal(html, sanitizeCmsHtml(before.render(SAMPLE)))
  assert.match(html, /<code class="hljs language-js"><span class="hljs-keyword">const<\/span>/)
  assert.match(html, /<code class="hljs language-dockerfile"><span class="hljs-keyword">FROM<\/span>/)
  // Inline code: markdown-it-attrs turns {.sql} into a class, and the language is guessed.
  assert.match(html, /<code class="hljs sql"><span class="hljs-[a-z-]+">SELECT<\/span>/)
})

test('before highlight.js arrives the site renders the same page with plain, escaped code', async () => {
  const { highlighter, state } = setup()
  const plain = siteMarkdown(highlighter).render(SAMPLE)

  assert.doesNotMatch(plain, /hljs-/, 'no colours yet')
  assert.doesNotMatch(plain, /<script|<b>/, 'code is still escaped')
  assert.match(plain, /&lt;script&gt;alert\("x"\)&lt;\/script&gt;/)
  assert.match(plain, /<pre><code class="hljs language-js">const greet/)
  assert.match(plain, /<code class="hljs sql">SELECT \* FROM pages<\/code>/)

  // Same page, same structure: only the colour spans are missing.
  await highlighter.ensureLoaded()
  assert.equal(state.requests, 1)
  const coloured = siteMarkdown(highlighter).render(SAMPLE)
  assert.match(coloured, /hljs-keyword/)
  assert.equal(coloured.replace(/<span class="hljs-[^"]*">|<\/span>/g, ''), plain.replace(/<\/?span[^>]*>/g, ''))
})

test('text without code never asks for highlight.js', async () => {
  const { highlighter, state } = setup()
  const html = siteMarkdown(highlighter).render('## Title\n\nA paragraph with **bold** text, a [link](/contact) and a list:\n\n- one\n- two\n')
  assert.match(html, /<h2 class="text-h2">Title<\/h2>/)
  await Promise.resolve()
  assert.equal(state.requests, 0)
  assert.equal(state.uses, 0)
})

test('every piece of rendered code is reported, so the server can have the page preload highlight.js', async () => {
  const { highlighter, state } = setup()
  siteMarkdown(highlighter).render('```js\nconst a = 1\n```\n\nand `inline`')
  assert.equal(state.uses, 2, 'reported while highlight.js is still on its way')
  await highlighter.ensureLoaded()
  siteMarkdown(highlighter).render('```js\nconst a = 1\n```')
  assert.equal(state.uses, 3, 'and when it is there')
  // Code that is not passed to highlight.js (an indented block) needs no download.
  siteMarkdown(highlighter).render('    indented block')
  assert.equal(state.uses, 3)
})

test('the build marks highlight.js, and nothing else, as not to be prefetched', () => {
  const manifest = {
    // The app's wrapper module, which is what the build lists the file under.
    'utils/lazy/highlightJs.ts': { file: 'a.js', prefetch: true, isDynamicEntry: true },
    'utils\\lazy\\highlightJs.ts': { file: 'a.js', prefetch: true, isDynamicEntry: true },
    // The library itself, should a build keep it in a file apart from the wrapper.
    '../node_modules/.pnpm/highlight.js@11.12.0/node_modules/highlight.js/es/index.js': { file: 'b.js', prefetch: true },
    '..\\node_modules\\highlight.js\\es\\index.js': { file: 'b.js', prefetch: true },
    '../node_modules/.pnpm/markdown-it-highlightjs@4.3.0/node_modules/markdown-it-highlightjs/dist/core.js': { file: 'c.js', prefetch: true },
    'components/F/Content.vue': { file: 'd.js', prefetch: true },
    'pages/highlight.js.vue': { file: 'e.js', prefetch: true },
    'other/utils/lazy/highlightJs.ts': { file: 'f.js', prefetch: true },
    'utils/codeHighlighter.ts': { file: 'g.js', prefetch: true },
    'node_modules/nuxt/dist/app/entry.js': { file: 'h.js', isEntry: true },
  }
  assert.equal(dropHighlighterPrefetch(manifest), 4)
  assert.deepEqual(Object.values(manifest).map(file => file.prefetch), [false, false, false, false, true, true, true, true, true, undefined])
  // Nothing to mark: the caller warns in a production build.
  assert.equal(dropHighlighterPrefetch(manifest), 0)
  assert.equal(dropHighlighterPrefetch({}), 0)
})

// Every source file of the app that the browser may run.
function appSources(folder = new URL('../', import.meta.url)) {
  const files = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'tests', 'public'].includes(entry.name)) continue
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), folder)
    if (entry.isDirectory()) files.push(...appSources(url))
    else if (/\.(?:ts|vue|mjs|js)$/.test(entry.name)) files.push(url)
  }
  return files
}

test('highlight.js is only ever imported on demand, through the wrapper module', () => {
  const importers = { library: [], wrapper: [], wrapperOnDemand: [], fullPlugin: [] }
  const root = new URL('../', import.meta.url).href
  for (const url of appSources()) {
    const source = readFileSync(url, 'utf8').replace(/^\s*\/\/.*$/gm, '')
    const name = url.href.slice(root.length)
    if (/from\s+'highlight\.js(?:\/[^']*)?'|import\(\s*'highlight\.js/.test(source) && !/^import type [^\n]*'highlight\.js'$/m.test(source)) importers.library.push(name)
    if (/from\s+'[^']*\/highlightJs'/.test(source)) importers.wrapper.push(name)
    if (/import\(\s*'[^']*\/highlightJs'\s*\)/.test(source)) importers.wrapperOnDemand.push(name)
    // The plugin's full entry imports all of highlight.js itself.
    if (/from\s+'markdown-it-highlightjs'/.test(source)) importers.fullPlugin.push(name)
  }
  assert.deepEqual(importers, {
    library: ['utils/lazy/highlightJs.ts'],
    wrapper: [],
    wrapperOnDemand: ['composables/useCodeHighlighter.ts'],
    fullPlugin: [],
  })

  // The wrapper's path is the name the server reports and the build marks.
  assert.equal(HIGHLIGHT_JS_MODULE, 'utils/lazy/highlightJs.ts')
  const composable = readFileSync(new URL('../composables/useCodeHighlighter.ts', import.meta.url), 'utf8')
  assert.match(composable, /import\('~\/utils\/lazy\/highlightJs'\)/)
  assert.match(composable, /ssrContext\.modules \?\?= new Set\(\)\)\.add\(HIGHLIGHT_JS_MODULE\)/)
})

test('the wrapper cannot be used by name: Nuxt does not auto-import it', () => {
  // Nuxt auto-imports what sits directly in utils/ (and utils/<folder>/index); a wrapper there
  // would be a global, and using that global is a static import of the whole library.
  assert.match(HIGHLIGHT_JS_MODULE, /^utils\/[^/]+\/(?!index\.)[^/]+\.ts$/)
  assert.doesNotThrow(() => readFileSync(new URL(`../${HIGHLIGHT_JS_MODULE}`, import.meta.url)))
  assert.throws(() => readFileSync(new URL('../utils/highlightJs.ts', import.meta.url)))

  // And nothing refers to it other than by its path in an import.
  const root = new URL('../', import.meta.url).href
  const users = []
  for (const url of appSources()) {
    const code = readFileSync(url, 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
      .replace(/'[^'\n]*'|"[^"\n]*"/g, '\'\'')
    if (/\bhighlightJs\b/.test(code)) users.push(url.href.slice(root.length))
  }
  assert.deepEqual(users, [])
})

test('code is rendered again when highlight.js arrives: Markdown is rendered in a computed, never once', () => {
  // The holder must be reactive, or nothing notices the library's arrival.
  const composable = readFileSync(new URL('../composables/useCodeHighlighter.ts', import.meta.url), 'utf8')
  assert.match(composable, /holder: shallowRef<Highlighter \| null>\(null\)/)

  const root = new URL('../', import.meta.url).href
  const renderers = []
  for (const url of appSources()) {
    const name = url.href.slice(root.length)
    const source = readFileSync(url, 'utf8')
    if (!name.endsWith('.vue') || !/useCmsHtml\(\)|useMarkdown\(\)/.test(source)) continue
    renderers.push(name)
    // v-once keeps the first render for ever: after an in-site link that is the plain one.
    assert.doesNotMatch(source, /v-once/, `${name} renders Markdown and must not use v-once`)
    // Every render call sits inside a computed, which Vue runs again when the holder changes.
    const calls = Array.from(source.matchAll(/(?<![\w.])render\(|\.md\.render\(/g))
    assert.ok(calls.length > 0, `${name}: no render call found`)
    for (const call of calls) {
      const before = source.slice(Math.max(0, call.index - 120), call.index)
      assert.match(before, /computed\(\(\) => (?:\{\s*(?:let|const) \w+ = (?:useMarkdown\(\))?)?$/, `${name}: render call outside a computed`)
    }
  }
  assert.deepEqual(renderers.sort(), ['components/F/ContactForm.vue', 'components/F/Content.vue', 'components/F/Faq.vue', 'components/F/Split.vue'])
})

// The page setup (plugins/codeHighlighter.ts), run as the server or as a browser.
async function runPlugin({ server, pageHasCode = false, loadTakesMs = 0 }) {
  const calls = { load: 0, selector: null }
  let time = 0
  const timers = []
  const wait = ms => new Promise(resolve => timers.push({ due: time + ms, resolve }))
  const source = readFileSync(new URL('../plugins/codeHighlighter.ts', import.meta.url), 'utf8').replaceAll('import.meta.server', 'IS_SERVER')
  const exports = {}
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
    exports,
    IS_SERVER: server,
    Promise,
    defineNuxtPlugin: setup => setup,
    useCodeHighlighter: () => ({
      ensureLoaded: () => {
        calls.load++
        return loadTakesMs ? wait(loadTakesMs).then(() => true) : Promise.resolve(true)
      },
    }),
    setTimeout: (resolve, ms) => timers.push({ due: time + ms, resolve }),
    document: server
      ? undefined
      : {
          querySelector: (selector) => {
            calls.selector = selector
            return pageHasCode ? {} : null
          },
        },
  })
  let done = false
  const finished = exports.default().then(() => {
    done = true
  })
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  // Moves the clock; reports when the setup finished.
  const advance = async (ms) => {
    time += ms
    for (const timer of timers.splice(0).filter(t => t.due <= time || (timers.push(t), false))) timer.resolve()
    await settle()
    return done
  }
  await settle()
  return { calls, advance, finished, isDone: () => done }
}

test('page setup: the server always loads highlight.js before rendering', async () => {
  const { calls, isDone } = await runPlugin({ server: true })
  assert.equal(calls.load, 1)
  assert.equal(isDone(), true)

  // And waits for it, however long it takes: pages are served coloured.
  const slow = await runPlugin({ server: true, loadTakesMs: 60_000 })
  assert.equal(await slow.advance(59_000), false)
  assert.equal(await slow.advance(1_000), true)
})

test('page setup: a browser loads it before starting only when the served page has code', async () => {
  const without = await runPlugin({ server: false, pageHasCode: false })
  assert.equal(without.calls.selector, 'code')
  assert.equal(without.calls.load, 0)
  assert.equal(without.isDone(), true)

  const withCode = await runPlugin({ server: false, pageHasCode: true, loadTakesMs: 400 })
  assert.equal(withCode.calls.load, 1)
  assert.equal(withCode.isDone(), false, 'waits, so the first render matches the served HTML')
  assert.equal(await withCode.advance(400), true)
})

test('page setup: a browser does not wait more than 3 seconds for it', async () => {
  const slow = await runPlugin({ server: false, pageHasCode: true, loadTakesMs: 60_000 })
  assert.equal(await slow.advance(2_900), false)
  assert.equal(await slow.advance(100), true, 'the page starts; code is coloured when the file arrives')
})

test('a Nuxt module applies the no-prefetch mark at build time', () => {
  // modules/ is where Nuxt picks up local modules without a line in nuxt.config.ts.
  const module = readFileSync(new URL('../modules/codeHighlighter.ts', import.meta.url), 'utf8')
  assert.match(module, /nuxt\.hook\('build:manifest', \(manifest\) => \{\s*(?:\/\/[^\n]*\s*)*if \(!dropHighlighterPrefetch\(manifest\)/)
})
