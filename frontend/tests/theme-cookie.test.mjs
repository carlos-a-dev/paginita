import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, ref } from 'vue'

const source = ts.transpileModule(readFileSync(new URL('../composables/useTheme.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

// Runs useTheme with a stand-in useCookie holding the given cookie value.
function loadTheme(initial) {
  const calls = []
  const cookie = ref(initial)
  const exports = {}
  runInNewContext(source, {
    exports, computed, Object,
    useCookie: (name, options) => {
      calls.push({ name, options })
      return cookie
    },
    useGlobalSettings: () => ({ globalSettings: ref({}) }),
  })
  return { theme: exports.default(), cookie, calls }
}

test('the dark-mode cookie has no default, so a first visit does not write it', () => {
  const { theme, cookie, calls } = loadTheme(undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'dark-mode')
  // No default, expiry or max age: a session cookie written only on change.
  assert.equal(calls[0].options, undefined)
  assert.equal(theme.darkMode.value, false)
  assert.equal(cookie.value, undefined)
})

test('toggling the theme stores true or false in the cookie', () => {
  const { theme, cookie } = loadTheme(undefined)
  theme.darkMode.value = !theme.darkMode.value
  assert.equal(cookie.value, true)
  assert.equal(theme.darkMode.value, true)
  theme.darkMode.value = !theme.darkMode.value
  assert.equal(cookie.value, false)
  assert.equal(theme.darkMode.value, false)
})

test('a stored choice is read back after a reload', () => {
  assert.equal(loadTheme(true).theme.darkMode.value, true)
  assert.equal(loadTheme(false).theme.darkMode.value, false)
})
