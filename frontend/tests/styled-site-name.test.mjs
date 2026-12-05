import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import MarkdownIt from 'markdown-it'

const exports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../utils/styledSiteName.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports })
const { styleSiteName } = exports

const name = 'Example Site'
const styled = '<span class="text-primary">Example</span> <span class="text-secondary">Site</span>'

test('the site name is styled in text, including inside links and emphasis', () => {
  const html = new MarkdownIt().render('Welcome to Example Site. **Example Site** is [Example Site](/about).')
  assert.equal(styleSiteName(html, name, styled),
    `<p>Welcome to ${styled}. <strong>${styled}</strong> is <a href="/about">${styled}</a>.</p>\n`)
})

test('the site name is left alone inside tags and attributes', () => {
  const html = new MarkdownIt().render('![Logo of Example Site](/logo.png "Example Site logo") and [link](/x "About Example Site") Example Site')
  const result = styleSiteName(html, name, styled)
  assert(result.includes('alt="Logo of Example Site"'))
  assert(result.includes('title="Example Site logo"'))
  assert(result.includes('title="About Example Site"'))
  assert(result.endsWith(`</a> ${styled}</p>\n`))
  // Quoted attribute values containing ">" and comments are skipped whole.
  assert.equal(styleSiteName('<abbr title="a > Example Site">Example Site</abbr><!-- Example Site -->', name, 'X'),
    '<abbr title="a > Example Site">X</abbr><!-- Example Site -->')
  assert.equal(styleSiteName('<img alt=\'Example Site\'>', name, 'X'), '<img alt=\'Example Site\'>')
})

test('a site name with characters markdown escapes still matches its text', () => {
  const html = new MarkdownIt().render('Ask "Example & Sons" about Example & Sons.')
  assert.equal(styleSiteName(html, 'Example & Sons', '<b>E&amp;S</b>'), '<p>Ask &quot;<b>E&amp;S</b>&quot; about <b>E&amp;S</b>.</p>\n')
})

test('nothing changes without a site name or a match', () => {
  assert.equal(styleSiteName('<p>Example Site</p>', '', 'X'), '<p>Example Site</p>')
  assert.equal(styleSiteName('<p>Other text</p>', name, 'X'), '<p>Other text</p>')
})
