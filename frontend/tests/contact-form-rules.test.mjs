import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// The contact form checks its fields (utils/contactFormRules.ts) before the
// CMS does (validateContact in backend/src/utils/contact-submission.ts). The
// CMS trims each field first; when the form did not, a message that was long
// enough only with the spaces around it passed the form and was refused by
// the CMS. These tests run both on the same values.

const require = createRequire(import.meta.url)

function load(file, context) {
  const exports = {}
  runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, ...context })
  return exports
}

const cms = load('../../backend/src/utils/contact-submission.ts', { require, URL, process, Date, Map, Set, Buffer })
const { contactFormRules } = load('../utils/contactFormRules.ts', {})

const valid = { name: 'Alex Example', email: 'alex@example.com', message: 'I would like to ask about a new website.' }

// The first complaint of a field's rules, or null when the field passes.
function complaint(field, value) {
  for (const rule of contactFormRules[field]) {
    const result = rule(value)
    if (result !== true) return result
  }
  return null
}
const formAccepts = data => Object.keys(contactFormRules).every(field => complaint(field, data[field]) === null)
function cmsAccepts(data) {
  try {
    cms.validateContact({ ...data, lastName: '' })
    return true
  }
  catch {
    return false
  }
}

test('a message that is long enough only with the spaces around it is stopped by the form', () => {
  const padded = `Call me back please${' '.repeat(12)}\n\n`
  assert.equal(padded.trim().length, 19)
  assert.equal(cmsAccepts({ ...valid, message: padded }), false)
  assert.equal(
    complaint('message', padded),
    'Message must be more than 20 characters, not counting spaces at the start or end',
  )
  assert.equal(complaint('message', 'Call me back please'), 'Message must be more than 20 characters')
  assert.equal(complaint('message', ' \n '.repeat(10)), 'Message is required')
  assert.equal(complaint('name', '   '), 'Name is required')
  assert.equal(complaint('email', '  '), 'Email is required')
})

test('the form accepts exactly what the CMS accepts', () => {
  const fields = {
    name: ['', ' ', '\t\n', 'A', ' Alex ', 'x'.repeat(100), 'x'.repeat(101), `${'x'.repeat(99)}  `, undefined, null],
    email: [
      '', ' ', 'alex', 'alex@example', 'alex@example.com', ' alex@example.com ', 'Alex@Example.COM',
      'alex @example.com', 'alex@exam ple.com', 'a@b@example.com', '@example.com', 'alex@.com', 'a@b.c',
      `${'a'.repeat(242)}@example.com`, `${'a'.repeat(243)}@example.com`, undefined, null,
    ],
    message: [
      '', ' '.repeat(30), 'x'.repeat(20), 'x'.repeat(21), `${'x'.repeat(20)} `, ` ${'x'.repeat(20)}\n`,
      `  ${'x'.repeat(21)}  `, 'x'.repeat(500), 'x'.repeat(501), `${'x'.repeat(480)}${' '.repeat(21)}`,
      `${'x'.repeat(10)}\n\n${'x'.repeat(10)}`, undefined, null,
    ],
  }
  assert.equal(formAccepts(valid), true)
  assert.equal(cmsAccepts(valid), true)
  let refused = 0
  for (const [field, values] of Object.entries(fields)) {
    for (const value of values) {
      const data = { ...valid, [field]: value }
      assert.equal(formAccepts(data), cmsAccepts(data), `${field}: ${JSON.stringify(value)}`)
      if (!formAccepts(data)) refused++
    }
  }
  // The values above exercise both answers.
  assert(refused >= 20 && refused <= 30, `refused ${refused}`)
})

test('the contact form uses these rules for its three fields', () => {
  const component = readFileSync(new URL('../components/F/ContactForm.vue', import.meta.url), 'utf8')
  for (const field of ['name', 'email', 'message']) {
    assert.match(component, new RegExp(`v-model="formData\\.${field}"[^>]*:rules="contactFormRules\\.${field}"`))
  }
  assert.equal((component.match(/:rules=/g) ?? []).length, 3)
})
