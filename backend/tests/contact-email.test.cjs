const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/utils/contact-email.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText, { exports: exportsObject });
const { deliverContactEmail, deliverContactEmailNow, deliveryError } = exportsObject;

function harness({ reject = false, template = true, enabled = true } = {}) {
  const sends = [], updates = [], errors = [], queries = [];
  const strapi = {
    db: { query: uid => ({
      findOne: async options => {
        queries.push([uid, options]);
        if (uid.includes('contact-setting')) return { sendContactMessages: enabled, emailTemplateId: 2, to: [{ email: 'owner@example.com' }], cc: [], bcc: [{ email: 'archive@example.com' }] };
        return template ? { id: 2 } : null;
      },
      update: async options => updates.push(options)
    }) },
    plugin: () => ({ service: () => ({ sendTemplatedEmail: async (...args) => {
      sends.push(args);
      if (reject) throw { code: 401, message: 'Unauthorized', response: { body: { errors: [{ message: 'Maximum credits exceeded' }] } } };
      // The SendGrid provider resolves undefined on successful acceptance.
      return undefined;
    } }) }),
    log: { error: (...args) => errors.push(args) }
  };
  return { strapi, sends, updates, errors, queries };
}
const message = { id: 25, name: 'Visitor', email: 'visitor@example.com', phone: '', message: 'An enquiry with sufficient content.' };

test('quota failure preserves unsent state and logs the provider reason', async () => {
  const h = harness({ reject: true });
  await deliverContactEmailNow(h.strapi, message);
  assert.equal(h.updates.length, 0);
  assert.equal(h.errors[0][1].status, 401);
  assert.equal(h.errors[0][1].reason, 'Maximum credits exceeded');
  assert.equal(h.errors[0][1].messageId, 25);
});
test('successful provider acceptance marks sent and includes configured BCC', async () => {
  const h = harness();
  await deliverContactEmailNow(h.strapi, message);
  assert.equal(h.updates[0].data.sent, true);
  assert.equal(h.updates[0].where.id, 25);
  assert.equal(h.sends[0][0].bcc[0], 'archive@example.com');
  assert(h.queries[0][1].populate.includes('bcc'));
});
test('missing template never falsely marks the message sent', async () => {
  const h = harness({ template: false });
  await deliverContactEmailNow(h.strapi, message);
  assert.equal(h.sends.length, 0);
  assert.equal(h.updates.length, 0);
  assert(h.errors[0][1].reason.includes('template does not exist'));
});
test('disabled forwarding still preserves the message without sending', async () => {
  const h = harness({ enabled: false });
  await deliverContactEmailNow(h.strapi, message);
  assert.equal(h.sends.length, 0);
  assert.equal(h.updates.length, 0);
});
test('delivery diagnostics exclude email addresses and provider tokens', () => {
  const summary = deliveryError({ message: 'Bad address visitor@example.com using SG.secret.token\nfailed' });
  assert(!summary.reason.includes('visitor@example.com'));
  assert(!summary.reason.includes('SG.secret.token'));
  assert(!summary.reason.includes('\n'));
});

// Strapi's transaction as the code sees it: `onCommit` callbacks run once the
// surrounding save is committed, and are dropped when it is rolled back.
function saving(h, { hold = false, broken = false } = {}) {
  const callbacks = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  h.strapi.db.transaction = async (run) => {
    if (broken) throw new Error('Unable to start a transaction');
    await run({ onCommit: callback => callbacks.push(callback) });
  };
  if (hold) {
    const send = h.strapi.plugin().service().sendTemplatedEmail;
    h.strapi.plugin = () => ({ service: () => ({ sendTemplatedEmail: async (...args) => {
      await held;
      return send(...args);
    } }) });
  }
  return {
    commit: () => callbacks.splice(0).forEach(callback => callback()),
    rollback: () => callbacks.splice(0),
    mailServerAnswers: release
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
// Fails, instead of hanging the test run, when the call waits for the mail server.
async function withoutWaiting(call) {
  let timer;
  const outcome = await Promise.race([
    call.then(() => 'returned'),
    new Promise(resolve => { timer = setTimeout(() => resolve('waited for the mail server'), 1000); })
  ]);
  clearTimeout(timer);
  assert.equal(outcome, 'returned');
}

test('the saved message does not wait for the mail server, and is marked sent when it answers', async () => {
  const h = harness();
  const save = saving(h, { hold: true });
  // Returns although the mail server has not answered.
  await withoutWaiting(deliverContactEmail(h.strapi, message));
  await settle();
  // Nothing is sent from inside the transaction that saves the message.
  assert.equal(h.queries.length, 0);
  assert.equal(h.sends.length, 0);
  save.commit();
  await settle();
  // Delivery has started, and waits for the mail server on its own.
  assert(h.queries.length > 0);
  assert.equal(h.updates.length, 0);
  save.mailServerAnswers();
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.updates[0].data.sent, true);
  assert.equal(h.updates[0].where.id, 25);
  assert.equal(h.errors.length, 0);
});
test('a message whose save is rolled back sends no email', async () => {
  const h = harness();
  const save = saving(h);
  await deliverContactEmail(h.strapi, message);
  save.rollback();
  save.commit();
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.updates.length, 0);
});
test('a delivery that fails after the answer is logged and leaves the message unsent', async () => {
  const h = harness({ reject: true });
  const save = saving(h);
  await deliverContactEmail(h.strapi, message);
  save.commit();
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.updates.length, 0);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0][0], 'Contact email delivery failed');
  assert.equal(h.errors[0][1].messageId, 25);
  assert.equal(h.errors[0][1].reason, 'Maximum credits exceeded');
});
test('a notification that cannot be queued does not fail the saved message', async () => {
  const h = harness();
  saving(h, { broken: true });
  await deliverContactEmail(h.strapi, message);
  await settle();
  assert.equal(h.sends.length, 0);
  assert.equal(h.errors[0][0], 'Contact email could not be queued');
  assert.equal(h.errors[0][1].messageId, 25);
});
test('a delivery nobody waits for never rejects, even when logging fails', async () => {
  const h = harness({ reject: true });
  h.strapi.log.error = () => { throw new Error('log stream closed'); };
  await deliverContactEmailNow(h.strapi, message);
});
test('saving a contact message queues its email instead of waiting for it', async () => {
  const h = harness();
  const save = saving(h, { hold: true });
  const lifecycleExports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/api/contact-message/content-types/contact-message/lifecycles.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText, {
    exports: lifecycleExports,
    strapi: h.strapi,
    require: name => (name.endsWith('/contact-email') ? exportsObject : {})
  });
  await withoutWaiting(lifecycleExports.default.afterCreate({ result: message }));
  assert.equal(h.sends.length, 0);
  save.commit();
  save.mailServerAnswers();
  await settle();
  assert.equal(h.sends.length, 1);
  assert.equal(h.updates[0].data.sent, true);
});
