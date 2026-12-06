const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

// config/plugins.ts gives uploaded files a cache lifetime (env UPLOADS_CACHE_MAX_AGE, in
// seconds). These tests read the lifetime the upload plugin is handed for a given env value.

const source = ts.transpileModule(readFileSync(require.resolve('../config/plugins.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS }
}).outputText;

// What the config file reported with console.warn.
const warnings = [];

const uploadConfig = (value) => {
  const configExports = {};
  runInNewContext(source, { exports: configExports, JSON, String, Number, Math, console: { warn: (message) => warnings.push(message) } });
  const env = (name, fallback) => (name === 'UPLOADS_CACHE_MAX_AGE' && value !== undefined ? value : fallback);
  env.int = (name, fallback) => fallback;
  env.bool = (name, fallback) => fallback;
  return configExports.default({ env }).upload;
};
// Milliseconds, as the upload plugin's file server (koa-static "maxage") counts.
const maxAgeMs = (value) => uploadConfig(value).config.providerOptions.localServer.maxage;

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

test('uploads cache lifetime: the upload plugin gets it as its file server maxage', () => {
  // Strapi reads plugin::upload.providerOptions.localServer and passes it to koa-static.
  assert.deepEqual(JSON.parse(JSON.stringify(uploadConfig(undefined))), {
    config: { providerOptions: { localServer: { maxage: DAY } } }
  });
});

test('uploads cache lifetime: one day unless set', () => {
  for (const value of [undefined, null, '', '   ']) assert.equal(maxAgeMs(value), DAY, String(value));
});

test('uploads cache lifetime: seconds in, milliseconds out', () => {
  assert.equal(maxAgeMs('3600'), 3600 * SECOND);
  assert.equal(maxAgeMs(' 604800 '), 7 * DAY);
  assert.equal(maxAgeMs(600), 600 * SECOND);
  assert.equal(maxAgeMs('1'), SECOND);
});

test('uploads cache lifetime: 0 turns caching off', () => {
  assert.equal(maxAgeMs('0'), 0);
  assert.equal(maxAgeMs(0), 0);
});

test('uploads cache lifetime: never longer than a year', () => {
  assert.equal(maxAgeMs('31536000'), 365 * DAY);
  assert.equal(maxAgeMs('31536001'), 365 * DAY);
  assert.equal(maxAgeMs('999999999'), 365 * DAY);
});

test('uploads cache lifetime: anything but a whole number of seconds is reported and one day is used', () => {
  // A typing mistake here must not keep the CMS from starting.
  for (const value of ['-1', '1.5', '1d', 'one day', '1e3', '0x10', '86400s', '1 000', 'NaN', 'Infinity', '9999999999']) {
    warnings.length = 0;
    assert.equal(maxAgeMs(value), DAY, value);
    assert.equal(warnings.length, 1, value);
    assert.match(warnings[0], /UPLOADS_CACHE_MAX_AGE must be a whole number of seconds/);
    assert.ok(warnings[0].includes(JSON.stringify(value)), 'the message shows the value that was set');
  }
});

test('uploads cache lifetime: usable values are not reported', () => {
  warnings.length = 0;
  for (const value of [undefined, '', '0', '3600', ' 86400 ', '999999999']) maxAgeMs(value);
  assert.deepEqual(warnings, []);
});

test('the email and other plugin settings are still there', () => {
  const configExports = {};
  runInNewContext(source, { exports: configExports, JSON, String, Number, Math, console: { warn: (message) => warnings.push(message) } });
  const env = (name, fallback) => fallback;
  env.int = (name, fallback) => fallback;
  env.bool = (name, fallback) => fallback;
  const config = configExports.default({ env });
  assert.deepEqual(Object.keys(config), ['material-symbols', 'email', 'email-designer-v5', 'seo', 'upload']);
  assert.equal(config.email.config.provider, 'sendgrid');
});
