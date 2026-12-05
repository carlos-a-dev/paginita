import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const exports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../utils/errorPage.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports })
const { errorPageText } = exports
const plain = value => JSON.parse(JSON.stringify(value))

test('404: "Page not found" heading and title, without repeating Nuxt\'s message', () => {
  assert.deepEqual(plain(errorPageText({ statusCode: 404, statusMessage: 'Page not found', message: 'Page not found' })), {
    statusCode: 404,
    notFound: true,
    heading: 'Page not found',
    title: 'Error 404 - Page Not Found',
    message: 'Oops! The page you are looking for could not be found.',
  })
})

test('other errors are not called "Page Not Found"', () => {
  const server = errorPageText({ statusCode: 500, message: 'Database unavailable' })
  assert.equal(server.heading, 'Something went wrong')
  assert.equal(server.title, 'Error 500 - Something Went Wrong')
  assert.equal(server.notFound, false)
  assert.equal(server.message, 'Database unavailable')
  for (const statusCode of [400, 403, 502, 503]) {
    const text = errorPageText({ statusCode })
    assert.equal(text.title, `Error ${statusCode} - Something Went Wrong`)
    assert(!/not found/i.test(text.title + text.heading))
  }
})

test('a default sentence when the error has none, or only repeats the heading', () => {
  assert.equal(errorPageText({ statusCode: 503 }).message, 'Sorry, something went wrong on our end. We are looking into it.')
  assert.equal(errorPageText({ statusCode: 500, statusMessage: 'Something went wrong' }).message, 'Sorry, something went wrong on our end. We are looking into it.')
  assert.equal(errorPageText({ statusCode: 403 }).message, 'An unexpected error occurred.')
  assert.equal(errorPageText({ statusCode: 403, statusMessage: 'Forbidden' }).message, 'Forbidden')
})

test('a missing or odd status is shown as 500', () => {
  for (const error of [undefined, null, {}, { statusCode: 'abc' }, { statusCode: 200 }, { statusCode: 42.5 }]) {
    const text = errorPageText(error)
    assert.equal(text.statusCode, 500)
    assert.equal(text.title, 'Error 500 - Something Went Wrong')
  }
  assert.equal(errorPageText({ statusCode: '404' }).notFound, true)
})

test('error.vue has one H1 from this wording and a real button for the details', () => {
  const page = readFileSync(new URL('../error.vue', import.meta.url), 'utf8')
  assert.equal(page.match(/<h1\b/g)?.length, 1)
  assert.match(page, /<h1\b[^>]*>\s*\{\{ text\.heading \}\}\s*<\/h1>/)
  assert.match(page, /title: \(\) => text\.value\.title/)
  assert(!/href="#"/.test(page), 'no placeholder links')
  assert.match(page, /<button\s+type="button"[^>]*aria-controls="error-details"[^>]*:aria-expanded=/)
})
