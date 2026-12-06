import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { after, before, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import * as serverRenderer from 'vue/server-renderer'

// What the contact form tells the visitor after pressing Send. The form's own
// send logic (components/F/ContactForm.vue) runs here with the real Strapi
// client and the real fetch library against a local stand-in for the CMS, so
// each failure reaches it in the shape it has on a real site: the CMS's JSON
// refusal, a proxy's HTML error page, a dropped connection, no answer at all.
// No message is created and nothing leaves this machine.

const require = createRequire(import.meta.url)
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const toCommonJs = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText
function load(source, context = {}) {
  const module = { exports: {} }
  runInNewContext(toCommonJs(source), { module, exports: module.exports, ...context })
  return module.exports
}
// Plain copies: objects made inside the vm context have other prototypes.
const plain = value => JSON.parse(JSON.stringify(value))

const feedback = load(read('../utils/contactFormFeedback.ts'))
const cms = load(read('../../backend/src/utils/contact-submission.ts'), { require, URL, process, Date, Map, Set, Buffer })
const controller = read('../../backend/src/api/contact-message/controllers/contact-message.ts')
const formSource = read('../components/F/ContactForm.vue')

const UNCONFIRMED = 'Sorry, something went wrong and your message may not have been sent. Please try again in a few minutes.'
const TOO_MANY = 'This form can only take one message every few minutes, so this one was not accepted. Please wait a few minutes and try again.'
const EXPIRED = 'This form has expired, so your message was not sent. Please try again in a few minutes. If that does not help, copy your message and reload the page.'
const OFFLINE = 'You seem to be offline. Check your connection and send your message again.'
const RECEIVED = 'Your message has been received. Thank you for getting in touch!'

// --- The CMS's own wording, taken from the backend so the two cannot drift apart ---

const expiredMessage = controller.match(/ctx\.badRequest\(\s*'([^']*expired[^']*)'/)?.[1]
const tooManyMessage = controller.match(/ctx\.tooManyRequests\(\s*'([^']+)'/)?.[1]
const refusalOf = (input) => {
  try {
    cms.validateContact(input)
  }
  catch (error) {
    return error.message
  }
  return assert.fail('the CMS accepts what this test expects it to refuse')
}
const VALID = { name: 'Jane Doe', email: 'jane@business.example', message: 'We would like a quote for a new website, please.' }
// What the CMS says about each field of the form a visitor can correct ...
const fieldMessages = [
  refusalOf({ ...VALID, name: '   ' }),
  refusalOf({ ...VALID, name: 'x'.repeat(101) }),
  refusalOf({ ...VALID, email: 'jane' }),
  refusalOf({ ...VALID, email: 'jane.business.example' }),
  refusalOf({ ...VALID, message: 'Too short.' }),
  refusalOf({ ...VALID, message: 'x'.repeat(501) }),
]
const fieldMessage = fieldMessages[4]
// ... and its refusals a visitor can do nothing about.
const otherRefusals = [
  refusalOf({ ...VALID, lastName: 'Bot' }),
  refusalOf({ ...VALID, phone: 'x'.repeat(51) }),
  ...[...controller.matchAll(/ctx\.badRequest\(\s*'([^']+)'/g)].map(match => match[1]).filter(message => !/expired/.test(message)),
]

// --- A stand-in for the CMS: answers the form's POST the way `answer` says ---

const strapiError = (status, name, message) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ data: null, error: { status, name, message, details: {} } }))
}
const json = (status, body) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
// What nginx sends while the CMS is restarting or too slow.
const proxyErrorPage = (status, title) => (req, res) => {
  res.writeHead(status, { 'content-type': 'text/html' })
  res.end(`<html>\r\n<head><title>${status} ${title}</title></head>\r\n<body>\r\n<center><h1>${status} ${title}</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n`)
}
const page = (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end('<html><body>Sign in to this network</body></html>')
}
const dropConnection = req => req.socket.destroy()
const neverAnswer = () => {}

let answer = neverAnswer
let posts = []
const server = createServer((req, res) => {
  let body = ''
  req.on('data', chunk => body += chunk)
  req.on('end', () => {
    posts.push({ method: req.method, url: req.url, body })
    answer(req, res)
  })
})
let cmsUrl
before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  cmsUrl = `http://127.0.0.1:${server.address().port}/api`
})
after(() => {
  server.closeAllConnections()
  server.close()
})

// --- The real Strapi client (@nuxtjs/strapi) on the real fetch library (ofetch) ---

const { $fetch } = createRequire(require.resolve('nuxt/package.json'))('ofetch')
function strapiClient() {
  const imports = {
    '../utils/stringify.js': { stringify: () => '' },
    './useStrapiUrl.js': { useStrapiUrl: () => cmsUrl },
    './useStrapiVersion.js': { useStrapiVersion: () => 'v5' },
    './useStrapiToken.js': { useStrapiToken: () => ({ value: null }) },
    '#imports': { useNuxtApp: () => ({ hooks: { callHook() {} } }) },
  }
  const { useStrapiClient } = load(read('../node_modules/@nuxtjs/strapi/dist/runtime/composables/useStrapiClient.js'), {
    require: name => imports[name] ?? assert.fail(`the Strapi client imports something new: ${name}`),
    $fetch,
  })
  return useStrapiClient()
}

// --- The form: the component's own <script setup>, with stand-ins for the page around it ---

const MESSAGE = { name: 'Jane Doe', email: 'jane@business.example', message: 'We would like a quote for a new website, please.' }

// Stand-ins for the components the form's template uses.
const tag = (name, pick = () => ({})) => ({
  inheritAttrs: false,
  render() {
    return vue.h(name, pick(this.$attrs), this.$slots.default?.())
  },
})
const templateComponents = {
  AppSection: tag('section'),
  AppHighlights: tag('div'),
  QForm: tag('form'),
  QInput: tag('input', attrs => ({ name: attrs.name })),
  QBtn: tag('button', attrs => ({ 'type': attrs.type, 'data-loading': String(attrs.loading), 'disabled': attrs.disable ? '' : undefined })),
  QIcon: tag('i', attrs => ({ 'class': 'q-icon', 'aria-hidden': attrs['aria-hidden'] })),
  NuxtLink: tag('a', attrs => ({ href: attrs.to })),
}

function openForm(options = {}) {
  const { client, online = true, valid = true, reducedMotion = false } = options
  // Where the answer area is on a screen 800 high; by default just below its bottom edge.
  const region = options.region ?? { top: 790, bottom: 880 }
  const email = 'email' in options ? options.email : 'hello@business.example'
  const { descriptor } = parse(formSource)
  const compiled = compileScript(descriptor, { id: 'contact-form', inlineTemplate: false })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename: 'ContactForm.vue',
    id: 'contact-form',
    ssr: true,
    ssrCssVars: [],
    compilerOptions: { bindingMetadata: compiled.bindings },
  })
  const { ssrRender } = load(template.code, {
    require: name => ({ 'vue': vue, 'vue/server-renderer': serverRenderer })[name] ?? assert.fail(`the template imports something new: ${name}`),
  })
  const events = []
  const logged = []
  const scrolls = []
  const sent = []
  const mounted = []
  // Timers that do not keep the test process alive.
  const timer = (fn, ms) => setTimeout(fn, ms).unref()
  const utils = {
    '~/utils/umami': { trackUmamiEvent: name => events.push(name) },
  }
  const component = load(compiled.content, {
    require: (name) => {
      if (name === 'vue') return vue
      if (name.startsWith('~/utils/')) return utils[name] ??= load(read(`..${name.slice(1)}.ts`))
      return assert.fail(`the form imports something new: ${name}`)
    },
    // What Nuxt imports automatically.
    ...vue,
    ...feedback,
    ...load(read('../utils/contactFormToken.ts'), { Date, Promise, setTimeout: timer }),
    onMounted: hook => mounted.push(hook),
    onBeforeUnmount: () => {},
    useCmsHtml: () => value => value ?? '',
    usePrivacyPolicy: () => '/privacy-policy',
    useGlobalSettings: () => ({ globalSettings: vue.ref({ organization: { email } }) }),
    useStrapiClient: () => (url, options) => {
      sent.push({ url, options })
      return client(url, options)
    },
    $fetch: async () => ({ token: 'form-token' }),
    navigator: { onLine: online },
    window: { innerHeight: 800, matchMedia: () => ({ matches: reducedMotion }) },
    // The margins the style sheet gives the answer area: header above, 16px (or the floating navigation) below.
    getComputedStyle: () => ({ scrollMarginTop: '96px', scrollMarginBottom: '16px' }),
    document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
    console: { error: (...args) => logged.push(args) },
  }).default

  const form = component.setup({ data: {} }, { expose() {} })
  form.contactForm.value = { validate: async () => valid, reset: () => form.onReset() }
  // Is the page up to date with the answer at the moment it is scrolled to?
  let stale = false
  vue.watch(form.feedback, () => {
    stale = true
  }, { flush: 'sync' })
  vue.watch(form.feedback, () => {
    stale = false
  }, { flush: 'post' })
  form.feedbackRegion.value = {
    getBoundingClientRect: () => region,
    scrollIntoView: options => scrolls.push({ ...options, pageUpToDate: !stale }),
  }
  for (const hook of mounted) hook()

  return {
    form,
    events,
    logged,
    scrolls,
    sent,
    fill(values = MESSAGE) {
      Object.assign(form.formData.value, values)
    },
    get typed() {
      const { name, email, message } = form.formData.value
      return { name, email, message }
    },
    get shown() {
      return form.feedback.value && plain(form.feedback.value)
    },
    // The answer area as the form's own template renders it now: markup without
    // the renderer's comments, white space collapsed.
    async answerArea() {
      const app = vue.createSSRApp({ props: ['data'], setup: () => form, ssrRender }, { data: {} })
      for (const [name, component] of Object.entries(templateComponents)) app.component(name, component)
      const html = (await serverRenderer.renderToString(app)).replace(/<!--.*?-->/gs, '').replace(/\s+/g, ' ')
      const area = html.match(/<\/button><\/div>(<div class="contact-feedback".*)<\/form>/)
      assert(area, 'the answer area follows the button, inside the form')
      return area[1]
    },
    // Presses "Send" and waits for the answer.
    async send() {
      await new Promise(resolve => setImmediate(resolve))
      await form.submitForm()
    },
  }
}

// --- Every answer the CMS, a proxy or the network can give ---

const failures = [
  {
    name: 'the limit on messages (429 from the CMS)',
    answer: () => strapiError(429, 'TooManyRequestsError', tooManyMessage),
    text: TOO_MANY,
    offerEmail: true,
  },
  {
    name: 'an expired form token (400 from the CMS)',
    answer: () => strapiError(400, 'BadRequestError', expiredMessage),
    text: EXPIRED,
    offerEmail: true,
  },
  {
    name: 'a field the CMS refuses (400 from the CMS)',
    answer: () => strapiError(400, 'BadRequestError', fieldMessage),
    text: () => `Your message was not sent. ${fieldMessage.charAt(0).toUpperCase()}${fieldMessage.slice(1)}`,
    offerEmail: false,
  },
  {
    name: 'a refusal the visitor can do nothing about (400 from the CMS, proxy setting)',
    answer: () => strapiError(400, 'BadRequestError', 'Unable to determine client address.'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a message refused without a reason for the sender (400 ApplicationError)',
    answer: () => strapiError(400, 'ApplicationError', 'Something went wrong'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a body the content type refuses (400 ValidationError)',
    answer: () => strapiError(400, 'ValidationError', 'Invalid key phone2'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the public role may not create messages (403 from the CMS)',
    answer: () => strapiError(403, 'ForbiddenError', 'Forbidden'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a failure inside the CMS (500)',
    answer: () => strapiError(500, 'InternalServerError', 'Internal Server Error'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the CMS is restarting (502 page from the proxy)',
    answer: () => proxyErrorPage(502, 'Bad Gateway'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the proxy turns the request away (503 page)',
    answer: () => proxyErrorPage(503, 'Service Temporarily Unavailable'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the proxy has its own limit (429 page, no JSON)',
    answer: () => proxyErrorPage(429, 'Too Many Requests'),
    // The Strapi client hands over the page only, without the status.
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the CMS is too slow for the proxy (504 page)',
    answer: () => proxyErrorPage(504, 'Gateway Time-out'),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'an error answer without a body (500, empty)',
    answer: () => (req, res) => res.writeHead(500).end(),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'the connection is cut',
    answer: () => dropConnection,
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'no answer at all (the request is given up)',
    answer: () => neverAnswer,
    timeout: 100,
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a page instead of the confirmation (200, HTML)',
    answer: () => page,
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a success status without the confirmation (200, other JSON)',
    answer: () => json(200, { ok: true }),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a success status with an empty answer (200, data: null)',
    answer: () => json(200, { data: null, meta: {} }),
    text: UNCONFIRMED,
    offerEmail: true,
  },
  {
    name: 'a success status with nothing in it (204)',
    answer: () => (req, res) => res.writeHead(204).end(),
    text: UNCONFIRMED,
    offerEmail: true,
  },
]

test('the wording the form relies on is still what the CMS sends', () => {
  assert.equal(typeof expiredMessage, 'string', 'the "form has expired" refusal is in the contact controller')
  assert.equal(typeof tooManyMessage, 'string', 'the "too many" refusal is in the contact controller')
  assert.match(fieldMessage, /\d/, 'the CMS explains a refused field')
  assert(otherRefusals.length >= 4, 'the CMS\'s other refusals were found')
})

for (const failure of failures) {
  test(`a send that fails tells the visitor what to do: ${failure.name}`, async () => {
    answer = failure.answer()
    posts = []
    const real = strapiClient()
    const page = openForm({
      client: (url, options) => real(url, failure.timeout ? { ...options, timeout: failure.timeout } : options),
    })
    page.fill()
    await page.send()

    assert.equal(posts.length, 1, 'the message was posted once')
    const expected = typeof failure.text === 'function' ? failure.text() : failure.text
    assert.deepEqual(page.shown, { kind: 'error', text: expected, offerEmail: failure.offerEmail })
    // Nothing technical: no error names, addresses, markup or placeholders.
    assert.doesNotMatch(page.shown.text, /Error|\[POST\]|https?:|[<>{}[\]]|undefined|null|fetch|nginx/)
    // No status codes either (the CMS's own explanation of a field may hold numbers).
    if (typeof failure.text === 'string') assert.doesNotMatch(page.shown.text, /\d/)
    assert.deepEqual(page.typed, MESSAGE, 'what the visitor typed is still in the form')
    assert.equal(page.form.submitting.value, false, 'the button is usable again')
    assert.deepEqual(page.events, [], 'no "sent" event is counted')
    assert.deepEqual(page.scrolls, [{ block: 'end', behavior: 'smooth', pageUpToDate: true }], 'the answer is brought into view once it is on the page')
    assert.equal(page.logged.length, 1, 'the cause is in the browser console for whoever looks into it')

    // On the page: in the alert region only, as text, with the icon hidden from screen readers.
    const mail = failure.offerEmail ? ' You can also email us at <a href="mailto:hello@business.example">hello@business.example</a>. ' : ' '
    assert.equal(await page.answerArea(), '<div class="contact-feedback"><div role="status"></div><div role="alert">'
    + '<p class="contact-feedback-message contact-feedback-error"><i class="q-icon" aria-hidden="true"></i>'
    + `<span>${expected}${mail}</span></p></div></div>`)
  })
}

test('a message the CMS confirms is reported as received and the form is cleared', async () => {
  for (const confirmation of [
    { data: { id: 7, documentId: 'abc', name: MESSAGE.name }, meta: {} },
    // What the CMS answers when it drops a message as spam.
    { data: { accepted: true } },
  ]) {
    answer = json(201, confirmation)
    posts = []
    const page = openForm({ client: strapiClient() })
    page.fill()
    await page.send()

    assert.deepEqual(page.shown, { kind: 'success', text: RECEIVED, offerEmail: false })
    assert.deepEqual(page.typed, { name: '', email: '', message: '' })
    assert.deepEqual(page.events, ['contact-form-sent'])
    assert.equal(page.form.submitting.value, false)
    assert.deepEqual(page.scrolls, [{ block: 'end', behavior: 'smooth', pageUpToDate: true }])
    assert.deepEqual(page.logged, [])
    // On the page: in the status region only.
    assert.equal(await page.answerArea(), '<div class="contact-feedback"><div role="status">'
    + '<p class="contact-feedback-message contact-feedback-success"><i class="q-icon" aria-hidden="true"></i>'
    + `<span>${RECEIVED}</span></p></div><div role="alert"></div></div>`)

    assert.equal(posts.length, 1)
    assert.equal(posts[0].method, 'POST')
    assert.equal(posts[0].url, '/api/contact-messages')
    assert.deepEqual(JSON.parse(posts[0].body), {
      data: { ...MESSAGE, phone: '', lastName: '', formToken: 'form-token' },
    })
  }
})

test('before anything is sent both regions are on the page, empty', async () => {
  const page = openForm({ client: () => assert.fail('nothing may be posted') })
  assert.equal(await page.answerArea(), '<div class="contact-feedback"><div role="status"></div><div role="alert"></div></div>')
  // The form scrolls to this element, so the name in the template must be the one the script uses.
  assert.match(formSource, /<div\s+ref="feedbackRegion"\s+class="contact-feedback"\s*>/)
  assert.match(formSource, /const region = feedbackRegion\.value\b/)
})

test('the CMS\'s explanation is passed on for the fields of the form, and only for those', () => {
  const told = message => plain(feedback.contactSendFailure({ error: { status: 400, name: 'BadRequestError', message } }))
  for (const message of fieldMessages) {
    assert.deepEqual(told(message), { kind: 'error', text: `Your message was not sent. ${message.charAt(0).toUpperCase()}${message.slice(1)}`, offerEmail: false })
  }
  // Faults a visitor cannot correct get the general message and the email address.
  for (const message of otherRefusals) {
    assert.deepEqual(told(message), { kind: 'error', text: UNCONFIRMED, offerEmail: true }, message)
  }
})

test('the answer is scrolled clear of the header and the bottom of the screen, and left alone when it already is', async () => {
  const scrollsFor = async (region) => {
    const page = openForm({ region, client: async () => ({ data: { accepted: true } }) })
    page.fill()
    await page.send()
    return page.scrolls.map(scroll => scroll.block)
  }
  // The screen is 800 high; the header needs 96 at the top, 16 are kept free at the bottom.
  assert.deepEqual(await scrollsFor({ top: 300, bottom: 400 }), [], 'in plain view: the page does not move')
  assert.deepEqual(await scrollsFor({ top: 96, bottom: 784 }), [], 'exactly inside the free area')
  assert.deepEqual(await scrollsFor({ top: 700, bottom: 785 }), ['end'], 'too close to the bottom edge')
  assert.deepEqual(await scrollsFor({ top: 900, bottom: 990 }), ['end'], 'below the screen')
  assert.deepEqual(await scrollsFor({ top: 40, bottom: 130 }), ['start'], 'inside the screen but under the header')
  assert.deepEqual(await scrollsFor({ top: -300, bottom: -210 }), ['start'], 'above the screen')
  // Margins a browser cannot give as pixels count as none.
  assert.equal(feedback.answerScrollBlock({ top: 0, bottom: 800 }, { top: 0, bottom: 0 }, 800), null)
})

test('a visitor who prefers less motion gets the answer without a gliding scroll', async () => {
  const page = openForm({ reducedMotion: true, client: async () => ({ data: { accepted: true } }) })
  page.fill()
  await page.send()
  assert.deepEqual(page.scrolls, [{ block: 'end', behavior: 'auto', pageUpToDate: true }])
})

test('a slip while clearing the form after a confirmed send does not take the confirmation away', async () => {
  const page = openForm({ client: async () => ({ data: { accepted: true } }) })
  page.form.contactForm.value.reset = () => {
    throw new Error('reset failed')
  }
  page.fill()
  await assert.rejects(page.send(), /reset failed/)
  assert.deepEqual(page.shown, { kind: 'success', text: RECEIVED, offerEmail: false })
  assert.equal(page.form.submitting.value, false)
})

test('a send is given up after half a minute instead of leaving the button spinning', async () => {
  const page = openForm({ client: async () => ({ data: { accepted: true } }) })
  page.fill()
  await page.send()
  assert.equal(feedback.CONTACT_SEND_TIMEOUT_MS, 30 * 1000)
  assert.equal(page.sent[0].options.timeout, feedback.CONTACT_SEND_TIMEOUT_MS)
})

test('a visitor who is offline is told so, whatever the failure looks like', async () => {
  const page = openForm({
    online: false,
    client: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  page.fill()
  await page.send()
  assert.deepEqual(page.shown, { kind: 'error', text: OFFLINE, offerEmail: false })
  assert.deepEqual(page.typed, MESSAGE)
})

test('the answer to the last send goes away when the visitor sends again', async () => {
  let release
  const answers = [
    () => Promise.reject({ error: { status: 500, name: 'InternalServerError', message: 'Internal Server Error' } }),
    () => new Promise((resolve) => {
      release = () => resolve({ data: { accepted: true } })
    }),
  ]
  const page = openForm({ client: () => answers.shift()() })
  page.fill()
  await page.send()
  assert.equal(page.shown.kind, 'error')

  // Second try: while it is under way the old answer is gone and a third press does nothing.
  const second = page.send()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(page.shown, null)
  assert.equal(page.form.submitting.value, true)
  await page.form.submitForm()
  assert.equal(page.sent.length, 2, 'a press while sending does not post again')

  release()
  await second
  assert.equal(page.shown.kind, 'success')
  assert.equal(page.form.submitting.value, false)
})

test('pressing Send again on the form a sent message left empty keeps the confirmation', async () => {
  const page = openForm({ client: async () => ({ data: { accepted: true } }) })
  page.fill()
  await page.send()
  assert.equal(page.shown.kind, 'success')

  // The fields are empty now, so the form's own checks stop this press.
  page.form.contactForm.value.validate = async () => false
  await page.send()
  assert.deepEqual(page.shown, { kind: 'success', text: RECEIVED, offerEmail: false })
  assert.equal(page.sent.length, 1)
})

test('a form with a field to correct posts nothing and shows no answer', async () => {
  const page = openForm({ valid: false, client: () => assert.fail('nothing may be posted') })
  page.fill({ ...MESSAGE, message: '' })
  await page.send()
  assert.equal(page.shown, null)
  assert.equal(page.sent.length, 0)
  assert.equal(page.form.submitting.value, false)
})

test('a filled hidden field (a bot) posts nothing and gets no answer', async () => {
  const page = openForm({ client: () => assert.fail('nothing may be posted') })
  page.fill()
  page.form.lastName.value = 'Bot'
  await page.send()
  assert.equal(page.shown, null)
  assert.equal(page.sent.length, 0)
  assert.deepEqual(page.events, [])
})

test('the organization email is offered only when it is a usable address', () => {
  assert.equal(openForm({ email: ' hello@business.example ' }).form.contactEmail.value, 'hello@business.example')
  assert.equal(openForm({ email: 'o\'brien+web@mail.business.example' }).form.contactEmail.value, 'o\'brien+web@mail.business.example')
  for (const email of [undefined, null, '', '   ', 'not an address', 'hello@business', 'a@b.example?subject=x', 'a@b.example, c@d.example',
    'hello@business.example\nbcc: x@y.example', '<hello@business.example>', 'mailto:hello@business.example', 42]) {
    assert.equal(openForm({ email }).form.contactEmail.value, '', `${JSON.stringify(email)} is not offered`)
  }
})

test('the CMS\'s explanation is shown as one tidy sentence, or not at all', () => {
  const shown = message => feedback.contactSendFailure({ error: { status: 400, name: 'BadRequestError', message } }).text
  assert.equal(shown('enter a valid email address'), 'Your message was not sent. Enter a valid email address.')
  assert.equal(shown('  message must\ncontain\t21   characters!  '), 'Your message was not sent. Message must contain 21 characters!')
  const long = `message must ${'x'.repeat(187)}`
  assert.equal(shown(long), `Your message was not sent. M${long.slice(1)}.`, '200 characters are shown')
  for (const message of ['', '   ', undefined, 42, `${long}x`, 'Something else went wrong.']) assert.equal(shown(message), UNCONFIRMED)
  // The same words from anything but the contact endpoint's own refusal are not passed on.
  assert.equal(feedback.contactSendFailure({ error: { status: 400, name: 'ValidationError', message: fieldMessage } }).text, UNCONFIRMED)
  assert.equal(feedback.contactSendFailure({ error: { status: 422, name: 'BadRequestError', message: fieldMessage } }).text, UNCONFIRMED)
  assert.equal(feedback.contactSendFailure({ error: { status: 400, name: 'BadRequestError', message: 'This form has not expiredly done anything.' } }).text, UNCONFIRMED)
})

test('whatever is thrown, the visitor gets a sentence', () => {
  for (const thrown of [undefined, null, '', 0, 42, 'Bad Gateway', new Error('boom'), new TypeError('Failed to fetch'), {}, [],
    { error: null }, { error: 'UnknownError' }, { error: {} }, { error: { status: '429' } }, { data: null }, { data: { error: {} } },
    { status: 418 }, Object.create(null)]) {
    assert.deepEqual(plain(feedback.contactSendFailure(thrown)), { kind: 'error', text: UNCONFIRMED, offerEmail: true })
  }
  // A fetch error that still carries the response is read as well.
  assert.equal(feedback.contactSendFailure({ statusCode: 429, data: '<html></html>' }).text, TOO_MANY)
  assert.equal(feedback.contactSendFailure({ status: 400, data: { error: { name: 'BadRequestError', message: expiredMessage } } }).text, EXPIRED)
  // Only `false` means offline: an unknown state must not hide the real cause.
  assert.equal(feedback.contactSendFailure({ error: { status: 429 } }, { online: undefined }).text, TOO_MANY)
  assert.equal(feedback.contactSendFailure({ error: { status: 429 } }, { online: true }).text, TOO_MANY)
})

test('the answer is on the page for everyone: lasting, announced, never a fading notice', () => {
  const template = parse(formSource).descriptor.template.content
  // Both regions exist before anything is shown, so screen readers announce what appears in them.
  assert.match(template, /<div role="status">\s*<p\s+v-if="feedback\?\.kind === 'success'"/)
  assert.match(template, /<div role="alert">\s*<p\s+v-if="feedback\?\.kind === 'error'"/)
  assert.match(template, /v-if="feedback\.offerEmail && contactEmail"/)
  assert.match(template, /<a :href="`mailto:\$\{contactEmail\}`">\{\{ contactEmail \}\}<\/a>/)
  assert.doesNotMatch(template, /v-html="feedback/)
  // Busy, not disabled, while sending: a disabled button would drop the keyboard focus.
  const button = template.match(/<q-btn[^>]*type="submit"[^>]*>/)[0]
  assert.match(button, /:loading="submitting"/)
  assert.doesNotMatch(button, /disable/)
  assert.doesNotMatch(formSource, /notify|useQuasar/i)
})
