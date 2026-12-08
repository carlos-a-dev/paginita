import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const transpile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

const originsExports = {}
runInNewContext(transpile('../server/utils/cspOrigins.ts'), { exports: originsExports, URL, Set })
const exports = {}
runInNewContext(transpile('../utils/cspOriginSettings.ts'), {
  exports, Object, Error,
  require: (name) => {
    if (name === '../server/utils/cspOrigins') return originsExports
    throw new Error(`unexpected require ${name}`)
  },
})
const { cspOriginSettings } = exports
const plain = value => JSON.parse(JSON.stringify(value))

test('CSP origins default to Google Fonts for styles and fonts, nothing else', () => {
  assert.deepEqual(plain(cspOriginSettings({})), {
    styleOrigins: 'https://fonts.googleapis.com',
    fontOrigins: 'https://fonts.gstatic.com',
    imageOrigins: '',
    connectOrigins: '',
  })
})

test('CSP origins come from the NUXT_SECURITY_*_ORIGINS variables when set, even empty', () => {
  assert.deepEqual(plain(cspOriginSettings({
    NUXT_SECURITY_STYLE_ORIGINS: 'https://styles.example.test',
    NUXT_SECURITY_FONT_ORIGINS: '',
    NUXT_SECURITY_IMAGE_ORIGINS: 'https://images.example.test, https://cdn.example.test',
    NUXT_SECURITY_CONNECT_ORIGINS: 'https://api.example.test',
  })), {
    styleOrigins: 'https://styles.example.test',
    fontOrigins: '',
    imageOrigins: 'https://images.example.test, https://cdn.example.test',
    connectOrigins: 'https://api.example.test',
  })
})

test('an invalid CSP origin stops the build and names the variable', () => {
  for (const value of ['*', 'javascript:alert(1)', 'https://user:pass@example.test', 'not a url', 'https://example.test; script-src *']) {
    assert.throws(() => cspOriginSettings({ NUXT_SECURITY_CONNECT_ORIGINS: value }), /NUXT_SECURITY_CONNECT_ORIGINS must be/)
  }
})

test('nuxt.config.ts reads the CSP origins from process.env at build time', () => {
  // PM2 does not load frontend/.env at runtime, so the values must be baked in at build time.
  const config = readFileSync(new URL('../nuxt.config.ts', import.meta.url), 'utf8')
  assert.match(config, /security: \{[^}]*\.\.\.cspOriginSettings\(process\.env\)/)
  assert.doesNotMatch(config, /styleOrigins:|fontOrigins:|imageOrigins:|connectOrigins:/)
})
