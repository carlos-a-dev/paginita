const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies = {}, runtime = {}) {
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: (name) => {
      if (name in dependencies) return dependencies[name];
      throw new Error(`unexpected import ${name}`);
    },
    Date,
    Error,
    String,
    RegExp,
    ...runtime
  });
  return exports;
}

const blacklist = load('utils/contact-blacklist.ts');
const message = {
  name: 'Jane Doe',
  email: 'jane@example.com',
  message: 'Hello, I would like a quote for a new website.',
  ip: '192.0.2.10'
};

function logger() {
  const warnings = [];
  return { warnings, warn: (text) => warnings.push(text) };
}

test('a matching rule is returned, other rules are ignored', () => {
  const log = logger();
  const rules = [
    { id: 1, field: 'email', rule: '@spam\\.example$' },
    { id: 2, field: 'message', rule: 'quote' }
  ];
  assert.equal(blacklist.findBlacklistMatch(rules, message, log).id, 2);
  assert.equal(blacklist.findBlacklistMatch(rules.slice(0, 1), message, log), null);
  assert.equal(blacklist.findBlacklistMatch([], message, log), null);
  assert.equal(blacklist.findBlacklistMatch(null, message, log), null);
  assert.deepEqual(log.warnings, []);
});

test('an invalid or blank rule is logged and skipped, the others still apply', () => {
  const log = logger();
  const rules = [
    { id: 7, field: 'message', rule: '(foo' },
    { id: 8, field: 'name', rule: '' },
    { id: 9, field: 'message', rule: null },
    { id: 10, field: 'ip', rule: '^192\\.0\\.2\\.' }
  ];
  assert.equal(blacklist.findBlacklistMatch(rules, message, log).id, 10);
  assert.equal(log.warnings.length, 3);
  assert.match(log.warnings[0], /rule 7 \(field message\) is not a valid regular expression and is skipped/);
  assert.match(log.warnings[1], /rule 8 is incomplete/);
  assert.match(log.warnings[2], /rule 9 is incomplete/);
  assert.equal(blacklist.findBlacklistMatch(rules.slice(0, 3), message, logger()), null);
});

// beforeCreate of the contact-message lifecycle with a fake Strapi.
function lifecycleWith(rules) {
  class ApplicationError extends Error {}
  const log = logger();
  const { default: lifecycles } = load(
    'api/contact-message/content-types/contact-message/lifecycles.ts',
    {
      '@strapi/utils': { errors: { ApplicationError } },
      '../../../../utils/contact-blacklist': blacklist,
      '../../../../utils/contact-email': { deliverContactEmail: async () => {} },
      '../../../../utils/contact-submission': { SUBMISSION_TIMEFRAME_MS: 120000 }
    },
    {
      strapi: {
        log,
        documents: () => ({ findFirst: async () => null }),
        db: { query: () => ({ findOne: async () => ({ blacklist: rules }) }) }
      }
    }
  );
  return { run: () => lifecycles.beforeCreate({ params: { data: { ...message } } }), log, ApplicationError };
}

test('a malformed rule in Contact settings no longer makes submissions fail', async () => {
  const { run, log } = lifecycleWith([{ id: 3, field: 'message', rule: '(foo' }]);
  await run();
  assert.equal(log.warnings.length, 1);
  assert.match(log.warnings[0], /rule 3 .*skipped/);
});

test('a valid rule still blocks the message next to a malformed one', async () => {
  const { run, log, ApplicationError } = lifecycleWith([
    { id: 3, field: 'message', rule: '(foo' },
    { id: 4, field: 'email', rule: 'example\\.com$' }
  ]);
  await assert.rejects(run(), ApplicationError);
  assert.match(log.warnings.at(-1), /Contact message blocked\. Rule: 4 \| Field: email\./);
});
