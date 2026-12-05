import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

function load(file, modules = {}) {
  const exports = {}
  runInNewContext(ts.transpileModule(readFileSync(new URL(`../utils/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, URL, require: name => modules[name] })
  return exports
}
const seo = load('seo.ts')
const { robotsTxt } = load('aiCrawlers.ts')
const { llmsTxt } = load('llms.ts', { '~/utils/seo': seo })

test('robots.txt blocks AI training crawlers only when asked, and never search crawlers', () => {
  const open = robotsTxt({ siteUrl: 'https://example.com/' })
  assert(!open.includes('GPTBot'))
  assert.match(open, /User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/example\.com\/sitemap\.xml\n$/)
  const blocked = robotsTxt({ siteUrl: 'https://example.com/', blockAiTraining: true })
  for (const agent of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot']) assert(blocked.includes(`User-agent: ${agent}\n`))
  for (const agent of ['OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'Googlebot']) assert(!blocked.includes(agent))
  assert.match(blocked, /User-agent: Bytespider\nDisallow: \/\n\nUser-agent: \*\nAllow: \//)
  assert.equal(robotsTxt({ siteUrl: 'http://localhost:3000/', blockAiTraining: true }), 'User-agent: *\nDisallow: /\n')
})

test('FAQ markup lists only complete questions', () => {
  const schema = JSON.parse(JSON.stringify(seo.faqSchema({ pageUrl: 'https://example.com/', items: [
    { question: ' What do you do? ', answer: 'Systems.' }, { question: 'No answer', answer: ' ' },
  ] })))
  assert.equal(schema['@type'], 'FAQPage')
  assert.deepEqual(schema.mainEntity, [{ '@type': 'Question', 'name': 'What do you do?', 'acceptedAnswer': { '@type': 'Answer', 'text': 'Systems.' } }])
  assert.equal(seo.faqSchema({ pageUrl: 'https://example.com/', items: [] }), undefined)
})

test('llms.txt summarizes the business from CMS data', () => {
  const text = llmsTxt({
    siteName: 'Example Studio', siteDescription: 'Helps small\nbusinesses.',
    organization: { legalName: 'Example Studio LLC', email: 'info@example.com', addressLocality: 'Springfield', addressRegion: 'OR', addressCountry: 'US', areaServed: 'Oregon\nUnited States' },
    contactUrl: 'https://example.com/contact',
    services: [{ title: '🎨 Web Design', description: 'Sites [that] sell.' }, { title: ' ' }],
    pages: [{ title: 'Home', url: 'https://example.com/' }, { title: 'About', url: 'https://example.com/about', description: 'Who we are' }],
  })
  assert.equal(text, [
    '# Example Studio', '', '> Helps small businesses.', '',
    '- Legal name: Example Studio LLC', '- Based in: Springfield, OR, US', '- Serves: Oregon, United States', '- Email: info@example.com', '- Contact form: https://example.com/contact', '',
    '## Services', '', '- Web Design: Sites that sell.', '',
    '## Pages', '', '- [Home](https://example.com/)', '- [About](https://example.com/about): Who we are', '',
  ].join('\n'))
})

test('IndexNow keys follow the protocol format', () => {
  const { indexNowKey } = load('indexNow.ts')
  assert.equal(indexNowKey(' 0123456789abcdef0123456789abcdef '), '0123456789abcdef0123456789abcdef')
  for (const bad of [undefined, '', 'short', 'has space inside', 'a/b/c/d/e/f', 'x'.repeat(129)]) assert.equal(indexNowKey(bad), '')
})
