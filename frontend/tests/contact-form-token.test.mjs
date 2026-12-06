import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// The contact form's token passes through three files: the site issues it
// (server/api/contact-token.get.ts), the form keeps it (utils/contactFormToken.ts)
// and the CMS checks it (backend/src/utils/contact-submission.ts). These tests
// run the three together on a simulated clock, because the CMS drops a message
// whose token is too young while telling the sender it arrived.

const SECRET = 'test-secret'
const START = 1_800_000_000_000
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const require = createRequire(import.meta.url)

function load(file, context) {
  const exports = {}
  runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, ...context })
  return exports
}

const cms = load('../../backend/src/utils/contact-submission.ts', { require, URL, process, Date, Map, Set, Buffer })
const form = load('../utils/contactFormToken.ts', { Date, Promise, setTimeout })

// A page with the form, on a clock the test moves by hand.
function openForm({ secret = SECRET } = {}) {
  let time = START
  let timers = []
  // online: requests succeed. latency: ms a token takes to arrive. stalled: requests never answer.
  const page = { online: true, latency: 0, stalled: false, requests: 0 }
  const wait = ms => new Promise(resolve => timers.push({ due: time + ms, resolve }))

  const tokenRoute = load('../server/api/contact-token.get.ts', {
    Date: { now: () => time },
    require: name => name === 'nuxt/server'
      ? {
          defineEventHandler: handler => handler,
          useRuntimeConfig: () => ({ contactFormSecret: secret }),
          createError: ({ statusCode }) => Object.assign(new Error('Not found'), { statusCode }),
        }
      : require(name),
  }).default

  const token = form.createContactFormToken({
    fetchToken: async () => {
      page.requests++
      if (page.stalled) return new Promise(() => {})
      if (!page.online) throw new Error('offline')
      const { token } = tokenRoute({ res: { headers: { set() {} } } })
      if (page.latency) await wait(page.latency)
      return token
    },
    now: () => time,
    wait,
  })

  const settle = () => new Promise(resolve => setImmediate(resolve))
  return Object.assign(page, {
    token,
    async advance(ms) {
      time += ms
      for (const timer of timers.filter(timer => timer.due <= time)) timer.resolve()
      timers = timers.filter(timer => timer.due > time)
      await settle()
    },
    // What the CMS answers to a token posted at this moment.
    cmsVerdict: value => cms.checkFormToken(value, SECRET, time),
    // Presses "Send": resolves with the token once the form would post it.
    async send() {
      const sent = { done: false, token: undefined, verdict: undefined }
      token.forSubmit().then((value) => {
        Object.assign(sent, { done: true, token: value, verdict: cms.checkFormToken(value, SECRET, time) })
      })
      await settle()
      return sent
    },
  })
}

test('a message sent a while after the form appeared is posted at once', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(30 * 1000)
  const sent = await page.send()
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
  assert.equal(page.requests, 1)
})

test('a page open for over an hour renews the token and waits until the CMS accepts it', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(HOUR + MINUTE)

  const sent = await page.send()
  assert.equal(page.requests, 2, 'the old token is renewed')
  assert.equal(sent.done, false, 'the new token is not posted right away')

  // Posting now is what used to lose the message: the CMS answers "accepted" and drops it.
  assert.equal(page.cmsVerdict(cms.createFormToken(SECRET, START + HOUR + MINUTE)), 'too-fast')
  await page.advance(cms.FORM_TOKEN_MIN_AGE_MS - 1)
  assert.equal(sent.done, false)

  await page.advance(form.FORM_TOKEN_SEND_AGE_MS)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
})

test('a form whose first token request failed still sends an accepted token', async () => {
  const page = openForm()
  page.online = false
  await page.token.formShown()
  page.online = true
  await page.advance(5 * MINUTE)

  const sent = await page.send()
  assert.equal(sent.done, false)
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
})

test('a message sent within seconds of the form appearing is still caught by the CMS', async () => {
  // Nobody types a message that fast. The form does not hold it back, so the
  // CMS keeps treating it as automated.
  const page = openForm()
  await page.token.formShown()
  await page.advance(1000)
  const sent = await page.send()
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'too-fast')

  // The same without a token at first: it is fetched and posted at once.
  const other = openForm()
  other.online = false
  await other.token.formShown()
  other.online = true
  await other.advance(1000)
  const second = await other.send()
  assert.equal(second.done, true)
  assert.equal(second.verdict, 'too-fast')
})

test('a long-open page shown again renews the token before the visitor sends', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(3 * HOUR)
  await page.token.refreshIfStale() // the page becomes visible again
  assert.equal(page.requests, 2)

  // Sent a second later: only the rest of the token's minimum age is left to wait.
  await page.advance(1000)
  const sent = await page.send()
  assert.equal(sent.done, false)
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS - 1000)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
  assert.equal(page.requests, 2)

  // Sent later still: no wait at all.
  await page.advance(10 * 1000)
  const again = await page.send()
  assert.equal(again.done, true)
  assert.equal(again.verdict, 'ok')
})

test('the wait counts from when the token arrives, on a slow connection too', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(HOUR + MINUTE)
  page.latency = 2000

  const sent = await page.send()
  await page.advance(2000) // the renewed token arrives
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS - 1)
  assert.equal(sent.done, false)
  await page.advance(1)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
})

test('a token request that never answers does not block sending', async () => {
  // Stalled when the form appears: sending later starts a new request.
  const page = openForm()
  page.stalled = true
  page.token.formShown()
  await page.advance(MINUTE)
  page.stalled = false
  const sent = await page.send()
  assert.equal(page.requests, 2)
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')

  // Stalled when sending: the visitor is not left waiting for ever.
  const other = openForm()
  await other.token.formShown()
  await other.advance(2 * HOUR)
  other.stalled = true
  const second = await other.send()
  assert.equal(second.done, false)
  await other.advance(form.FORM_TOKEN_FETCH_TIMEOUT_MS)
  assert.equal(second.done, true)
  assert.equal(second.verdict, 'ok', 'the previous token is still accepted')

  // Stalled from the start: the message goes without a token, which the CMS refuses openly.
  const third = openForm()
  third.stalled = true
  third.token.formShown()
  await third.advance(MINUTE)
  const last = await third.send()
  await third.advance(form.FORM_TOKEN_FETCH_TIMEOUT_MS)
  assert.equal(last.done, true)
  assert.equal(last.token, null)
  assert.equal(last.verdict, 'missing')
})

test('a failed renewal keeps the token the CMS still accepts', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(2 * HOUR)
  page.online = false

  const sent = await page.send()
  assert.equal(page.requests, 2, 'a renewal was tried')
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')

  // Back online, the next attempt renews it.
  page.online = true
  await page.token.refreshIfStale()
  assert.equal(page.requests, 3)
})

test('a clock set back does not leave the form with a token of unknown age', async () => {
  const page = openForm()
  await page.token.formShown()
  await page.advance(10 * 1000)
  await page.advance(-2 * HOUR)
  const sent = await page.send()
  assert.equal(page.requests, 2)
  assert.equal(sent.done, false)
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
})

test('overlapping requests for a token share one fetch', async () => {
  const page = openForm()
  const shown = page.token.formShown()
  const visible = page.token.refreshIfStale()
  const sent = await page.send()
  await Promise.all([shown, visible])
  assert.equal(page.requests, 1)
  assert.equal(sent.done, true)
  assert.equal(typeof sent.token, 'string')
})

test('a form that never said it appeared holds a new token back, to be safe', async () => {
  const page = openForm()
  const sent = await page.send()
  assert.equal(sent.done, false)
  await page.advance(form.FORM_TOKEN_SEND_AGE_MS)
  assert.equal(sent.done, true)
  assert.equal(sent.verdict, 'ok')
})

test('without a token secret the form sends with no token and does not hang', async () => {
  const page = openForm({ secret: '' })
  await page.token.formShown()
  await page.advance(MINUTE)
  const sent = await page.send()
  assert.equal(sent.done, true)
  assert.equal(sent.token, null)
  // Each attempt asks again, so a secret configured later is picked up.
  assert.equal(page.requests, 2)
})

test('the token route answers 404 without a secret and forbids caching', () => {
  const context = secret => ({
    Date,
    require: name => name === 'nuxt/server'
      ? {
          defineEventHandler: handler => handler,
          useRuntimeConfig: () => ({ contactFormSecret: secret }),
          createError: ({ statusCode }) => Object.assign(new Error('Not found'), { statusCode }),
        }
      : require(name),
  })
  assert.throws(
    () => load('../server/api/contact-token.get.ts', context('  ')).default({}),
    error => error.statusCode === 404,
  )
  const headers = {}
  const { token } = load('../server/api/contact-token.get.ts', context(SECRET)).default({
    res: { headers: { set: (name, value) => { headers[name] = value } } },
  })
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(cms.checkFormToken(token, SECRET, Date.now() + 10 * 1000), 'ok')
})

test('the form\'s timings stay inside what the CMS accepts', () => {
  assert(form.FORM_TOKEN_SEND_AGE_MS >= cms.FORM_TOKEN_MIN_AGE_MS + 500, 'margin over the CMS minimum age')
  assert(form.FORM_TOKEN_SEND_AGE_MS <= 10 * 1000, 'a visitor is not kept waiting long')
  assert(form.FORM_TOKEN_REFRESH_AGE_MS <= cms.FORM_TOKEN_MAX_AGE_MS / 2, 'renewed well before the CMS refuses it')
  assert(form.FORM_TOKEN_FETCH_TIMEOUT_MS <= 15 * 1000, 'a stalled token request is given up soon')
})

test('the contact form posts only the token the keeper hands out', () => {
  const source = readFileSync(new URL('../components/F/ContactForm.vue', import.meta.url), 'utf8')
  assert.match(source, /const token = await formToken\.forSubmit\(\)\s+const answer = await useStrapiClient\(\)\('\/contact-messages'/)
  assert.match(source, /formToken: token \?\? undefined/)
  assert.equal(source.match(/\/api\/contact-token/g).length, 1, 'the token is fetched in one place')
})
