const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const transpile = (path) =>
  ts.transpileModule(readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;

const utils = {};
runInNewContext(transpile('../src/utils/csp-hosts.ts'), { exports: utils, Error, JSON, String, Array, Set });
const { parseCspHosts } = utils;

const middlewares = (value) => {
  const configExports = {};
  runInNewContext(transpile('../config/middlewares.ts'), {
    exports: configExports,
    require: () => utils
  });
  const env = (name, fallback) => (name === 'CSP_EXTRA_HOSTS' && value !== undefined ? value : fallback);
  const list = configExports.default({ env });
  return list.find((entry) => entry && entry.name === 'strapi::security').config.contentSecurityPolicy.directives;
};

test('CSP extra hosts: unset or blank adds nothing', () => {
  for (const value of [undefined, null, '', '  ', ' , ,']) assert.deepEqual(Array.from(parseCspHosts(value)), []);
});

test('CSP extra hosts: comma-separated, trimmed and de-duplicated', () => {
  assert.deepEqual(
    Array.from(parseCspHosts(' cms.example.com,https://cdn.example.com:8443/assets/ ,*.example.org,cms.example.com')),
    ['cms.example.com', 'https://cdn.example.com:8443/assets/', '*.example.org']
  );
});

test('CSP extra hosts: rejects values that could inject directives or keywords', () => {
  for (const value of [
    'cms.example.com; script-src *',
    "'unsafe-inline'",
    'cms.example.com other.example.com',
    '*',
    'data:',
    'javascript:alert(1)'
  ]) {
    assert.throws(() => parseCspHosts(value), /CSP_EXTRA_HOSTS/, value);
  }
});

test('admin CSP lists the extra hosts only when configured', () => {
  const unset = middlewares(undefined);
  assert.deepEqual(Array.from(unset['script-src']), ["'self'", 'editor.unlayer.com']);
  assert.deepEqual(Array.from(unset['frame-src']), ["'self'", 'editor.unlayer.com']);

  const set = middlewares('cms.example.com');
  assert.deepEqual(Array.from(set['script-src']), ["'self'", 'editor.unlayer.com', 'cms.example.com']);
  assert.deepEqual(Array.from(set['frame-src']), ["'self'", 'editor.unlayer.com', 'cms.example.com']);
  assert.equal(set.upgradeInsecureRequests, null);
});
