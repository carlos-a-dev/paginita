const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

// config/plugins.ts with the given environment, read the way Strapi's `env` helper does.
function emailConfig(values) {
  const configExports = {};
  runInNewContext(
    ts.transpileModule(readFileSync(require.resolve('../config/plugins.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
    }).outputText,
    { exports: configExports }
  );
  const has = (name) => Object.prototype.hasOwnProperty.call(values, name);
  const env = (name, fallback) => (has(name) ? values[name] : fallback);
  env.int = (name, fallback) => (has(name) ? parseInt(values[name], 10) : fallback);
  env.bool = (name, fallback) => (has(name) ? values[name] === 'true' : fallback);
  return configExports.default({ env }).email.config;
}
const smtp = { EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.com', SMTP_USERNAME: 'site@example.com', SMTP_PASSWORD: 'example' };
const timeouts = ({ connectionTimeout, greetingTimeout, socketTimeout, dnsTimeout }) =>
  [connectionTimeout, greetingTimeout, socketTimeout, dnsTimeout];

test('SMTP gives up on a silent mail server after 20 seconds instead of nodemailer\'s minutes', () => {
  const config = emailConfig(smtp);
  assert.equal(config.provider, 'nodemailer');
  assert.deepEqual(timeouts(config.providerOptions), [20000, 20000, 20000, 20000]);
  // The rest of the connection settings are untouched.
  assert.equal(config.providerOptions.host, 'smtp.example.com');
  assert.equal(config.providerOptions.port, 465);
  assert.equal(config.providerOptions.secure, true);
  assert.equal(config.providerOptions.auth.user, 'site@example.com');
});

test('SMTP_TIMEOUT_SECONDS changes the timeouts; blank or unusable values keep the default', () => {
  assert.deepEqual(timeouts(emailConfig({ ...smtp, SMTP_TIMEOUT_SECONDS: '45' }).providerOptions), [45000, 45000, 45000, 45000]);
  // Far beyond what a timer can hold: capped, instead of timing out at once.
  assert.deepEqual(timeouts(emailConfig({ ...smtp, SMTP_TIMEOUT_SECONDS: '99999999' }).providerOptions), [600000, 600000, 600000, 600000]);
  for (const value of ['', '0', '-5', 'soon']) {
    assert.deepEqual(
      timeouts(emailConfig({ ...smtp, SMTP_TIMEOUT_SECONDS: value }).providerOptions),
      [20000, 20000, 20000, 20000],
      JSON.stringify(value)
    );
  }
});

test('the SendGrid settings carry no SMTP options', () => {
  const config = emailConfig({ SENDGRID_API_KEY: 'example' });
  assert.equal(config.provider, 'sendgrid');
  assert.deepEqual(Object.keys(config.providerOptions), ['apiKey']);
});
