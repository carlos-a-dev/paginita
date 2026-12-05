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
    require: (name) => dependencies[name] ?? require(name),
    URL,
    process,
    Date,
    Map,
    Set,
    ...runtime
  });
  return exports;
}
const helpers = load('utils/contact-submission.ts', {}, { Buffer, setTimeout });
const valid = {
  name: ' Alice ',
  email: 'Alice@Example.com',
  message: 'A valid message with enough characters.'
};

// The contact-message controller with a stand-in for Strapi: `rows` are the
// messages the database holds from the last minutes, `create` is the save.
function makeController({ rows = [], create, env = {}, submission = helpers } = {}) {
  const state = { writes: 0, warnings: [], queries: [] };
  const controller = load(
    'api/contact-message/controllers/contact-message.ts',
    {
      '@strapi/strapi': {
        factories: {
          createCoreController: (_uid, factory) =>
            Object.setPrototypeOf(
              factory({
                strapi: {
                  documents: () => ({
                    findMany: async (options) => {
                      state.queries.push(options);
                      return typeof rows === 'function' ? rows() : rows;
                    }
                  }),
                  log: { warn: (message) => state.warnings.push(message) }
                }
              }),
              {
                create: async (ctx) => {
                  state.writes++;
                  return create ? create(ctx) : ctx.request.body;
                }
              }
            )
        }
      },
      '../../../utils/contact-submission': submission
    },
    { process: { env } }
  ).default;
  return Object.assign(state, { controller });
}

// A request from `ip` with the valid message, changed by `patch`.
function post(ip, patch = {}) {
  const headers = {};
  return {
    headers,
    req: { socket: { remoteAddress: ip } },
    request: { body: { data: { ...valid, ...patch } } },
    get: () => '',
    set: (name, value) => {
      headers[name] = value;
    },
    badRequest: () => 400,
    tooManyRequests: () => 429
  };
}
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

test('untrusted clients cannot spoof their IP via forwarded headers', () => {
  assert.equal(helpers.getClientIP('192.0.2.1', '198.51.100.1', []), '192.0.2.1');
  assert.equal(helpers.getClientIP('192.0.2.1', '198.51.100.1', ['127.0.0.1']), '192.0.2.1');
});
test('trusted proxy chain stops at the actual untrusted peer', () => {
  assert.equal(
    helpers.getClientIP('::ffff:127.0.0.1', '203.0.113.99, 198.51.100.1', ['127.0.0.1']),
    '198.51.100.1'
  );
  assert.equal(
    helpers.getClientIP('127.0.0.1', '198.51.100.1, ::1', ['127.0.0.1', '::1']),
    '198.51.100.1'
  );
  assert.equal(helpers.getClientIP('127.0.0.1', 'invalid', ['127.0.0.1']), '127.0.0.1');
  assert.equal(helpers.normalizeIP('2001:0db8:0000:0000:0000:0000:0000:0001'), '2001:db8::1');
});
test('contact validation enforces bounds and excludes server-controlled fields', () => {
  const result = helpers.validateContact({ ...valid, ip: 'spoof', sent: true });
  assert.equal(result.name, 'Alice');
  assert.equal(result.email, 'alice@example.com');
  assert.equal(result.ip, undefined);
  assert.equal(result.sent, undefined);
  for (const patch of [
    { message: 'x'.repeat(20) },
    { message: 'x'.repeat(501) },
    { name: ' ' },
    { name: 'x'.repeat(101) },
    { email: 'bad' },
    { phone: {} }
  ]) {
    assert.throws(() => helpers.validateContact({ ...valid, ...patch }));
  }
  assert.doesNotThrow(() => helpers.validateContact({ ...valid, message: 'x'.repeat(500) }));
});
test('IPv4 reached over IPv6 is the same client in any notation; zoned addresses are refused', () => {
  for (const ip of ['::ffff:192.0.2.1', '::FFFF:192.0.2.1', '::ffff:c000:201', '0:0:0:0:0:ffff:c000:0201'])
    assert.equal(helpers.normalizeIP(ip), '192.0.2.1', ip);
  assert.equal(helpers.normalizeIP('fe80::1%eth0'), '');
  assert.equal(helpers.normalizeIP('not an address'), '');
  assert.equal(helpers.normalizeIP('2001:db8::ffff:c000:201'), '2001:db8::ffff:c000:201');
});
test('the limits count an IPv6 /64 network as one client and an IPv4 address as one', () => {
  const key = helpers.clientKey('2001:db8:1:2::1');
  for (const ip of ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:0db8:0001:0002:0000:0000:0000:0002', '2001:db8:1:2::'])
    assert.equal(helpers.clientKey(ip), key, ip);
  for (const ip of ['2001:db8:1:3::1', '2001:db8:1::2:0:0:0:1', '2001:db8::1:2:0:0:1', '::1'])
    assert.notEqual(helpers.clientKey(ip), key, ip);
  // The same network however its zero groups are shortened.
  assert.equal(helpers.clientKey('2001:db8::1'), helpers.clientKey('2001:db8:0:0:1:2:3:4'));
  assert.notEqual(helpers.clientKey('2001:db8::1'), helpers.clientKey('2001:db8:0:1:2:3:4:5'));
  assert.equal(helpers.clientKey('192.0.2.1'), '192.0.2.1');
  assert.notEqual(helpers.clientKey('192.0.2.1'), helpers.clientKey('192.0.2.2'));
  assert.equal(helpers.clientKey('::ffff:192.0.2.1'), '192.0.2.1');
});
test('limiter blocks repeat clients without reserving unverified email addresses', () => {
  const limiter = helpers.createSubmissionLimiter();
  assert.equal(limiter.waitFor('192.0.2.1', 1000), 0);
  assert.equal(limiter.take('192.0.2.1', { save: true }, 1000).retryAfter, 0);
  const again = limiter.take('192.0.2.1', { save: true }, 1000);
  assert.equal(again.retryAfter, 120);
  assert.equal(again.limit, 'client');
  assert.equal(limiter.waitFor('192.0.2.1', 61000), 60);
  assert.equal(limiter.take('192.0.2.2', { save: true }, 1000).retryAfter, 0);
  assert.equal(limiter.take('192.0.2.2', { save: true }, 1000).retryAfter, 120);
  assert.equal(limiter.waitFor('192.0.2.1', 121000), 0);
  assert.equal(limiter.take('192.0.2.1', { save: true }, 121000).retryAfter, 0);
});

test('looking up the wait takes nothing, and a released slot is free again', () => {
  const limiter = helpers.createSubmissionLimiter();
  for (let i = 0; i < 5; i++) assert.equal(limiter.waitFor('192.0.2.1', 1000), 0);
  const slot = limiter.take('192.0.2.1', { save: true }, 1000);
  assert.equal(limiter.waitFor('192.0.2.1', 2000), 119);
  slot.release();
  assert.equal(limiter.waitFor('192.0.2.1', 2000), 0);
  // Releasing an old slot again must not free the slot taken after it.
  const next = limiter.take('192.0.2.1', { save: true }, 2000);
  slot.release();
  assert.equal(limiter.waitFor('192.0.2.1', 3000), 119);
  next.release();
  assert.equal(limiter.waitFor('192.0.2.1', 3000), 0);
});

test('controller overwrites spoofed fields and returns 429 before a concurrent create', async () => {
  const site = makeController();
  const spoofed = () => {
    const ctx = post('192.0.2.50', { ip: '198.51.100.99', sent: true });
    ctx.get = () => '198.51.100.99';
    return ctx;
  };
  const [first, second] = await Promise.all([
    site.controller.create(spoofed()),
    site.controller.create(spoofed())
  ]);
  assert.equal(first.data.ip, '192.0.2.50');
  assert.equal(first.data.sent, false);
  assert.equal(second, 429);
  assert.equal(site.writes, 1);
  assert.equal(await site.controller.create(post('192.0.2.52', { message: 'short' })), 400);
});

test('a refused post (400) takes no slot: the corrected one is accepted at once', async () => {
  const secret = 'test-secret';
  const site = makeController({ env: { CONTACT_FORM_SECRET: secret } });
  const formToken = helpers.createFormToken(secret, Date.now() - 10 * 1000);
  const expired = helpers.createFormToken(secret, Date.now() - helpers.FORM_TOKEN_MAX_AGE_MS - 1000);
  const refused = [
    // Long enough only because of the spaces and line breaks around it.
    { formToken, message: `Too short to accept ${' '.repeat(10)}\n\n` },
    { formToken, message: 'short' },
    { formToken, name: '   ' },
    { formToken, email: 'not-an-address' },
    { formToken, lastName: 'filled honeypot' },
    { formToken: expired },
    { formToken: 'not-a-token' },
    {}
  ];
  for (const patch of refused) {
    assert.equal(await site.controller.create(post('192.0.2.60', patch)), 400, JSON.stringify(patch));
  }
  const missing = post('192.0.2.60');
  missing.request.body = {};
  assert.equal(await site.controller.create(missing), 400);
  assert.equal(site.writes, 0);
  assert.deepEqual(site.warnings, []);

  const accepted = await site.controller.create(post('192.0.2.60', { formToken }));
  assert.equal(accepted.data.email, 'alice@example.com');
  assert.equal(site.writes, 1);
  // Accepted posts are still limited.
  const again = post('192.0.2.60', { formToken });
  assert.equal(await site.controller.create(again), 429);
  assert.equal(again.headers['Retry-After'], '120');
  // ...whatever the next post contains.
  assert.equal(await site.controller.create(post('192.0.2.60', { message: 'short' })), 429);
});

test('a post dropped as spam is answered like a saved one, and so is the post after it', async () => {
  const secret = 'test-secret';
  const site = makeController({ env: { CONTACT_FORM_SECRET: secret } });
  const formToken = helpers.createFormToken(secret, Date.now() - 10 * 1000);
  const tooFast = helpers.createFormToken(secret, Date.now());
  const cases = [
    ['192.0.2.61', { formToken, message: 'Cheap links http://a.example and https://b.example today' }],
    ['192.0.2.62', { formToken: tooFast }]
  ];
  for (const [ip, patch] of cases) {
    const ctx = post(ip, patch);
    assert.equal(await site.controller.create(ctx), undefined);
    assert.equal(ctx.status, 201);
    assert.equal(JSON.stringify(ctx.body), '{"data":{"accepted":true}}');
    const next = post(ip, { formToken });
    assert.equal(await site.controller.create(next), 429);
    assert.equal(next.headers['Retry-After'], '120');
  }
  assert.equal(site.writes, 0);
  assert.equal(site.queries.length, 0);
  assert.deepEqual(site.warnings.slice(0, 2), [
    'Contact message dropped as spam: two or more links.',
    'Contact message refused (429): the sender has to wait before sending another message.'
  ]);
  assert(site.warnings.includes('Contact message dropped as spam: sent too soon after the form loaded.'));
});

test('addresses of one IPv6 /64 network share a slot; another network has its own', async () => {
  const site = makeController();
  assert.equal((await site.controller.create(post('2001:db8:1:2::1'))).data.ip, '2001:db8:1:2::1');
  assert.equal(await site.controller.create(post('2001:db8:1:2:aaaa:bbbb:cccc:dddd')), 429);
  assert.equal(await site.controller.create(post('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')), 429);
  assert.equal((await site.controller.create(post('2001:db8:1:3::1'))).data.ip, '2001:db8:1:3::1');
  assert.equal(site.writes, 2);
});

test('a failed save gives the slot back; a message refused by the content type keeps it', async () => {
  let failure = Object.assign(new Error('database is locked'), { name: 'Error' });
  const site = makeController({
    create: (ctx) => {
      if (failure) throw failure;
      return ctx.request.body;
    }
  });
  await assert.rejects(site.controller.create(post('192.0.2.63')), /database is locked/);
  failure = Object.assign(new Error('email must be a valid email'), { name: 'ValidationError' });
  await assert.rejects(site.controller.create(post('192.0.2.63')), /valid email/);
  failure = null;
  assert.equal((await site.controller.create(post('192.0.2.63'))).data.name, 'Alice');

  // What the lifecycles throw for a blacklist rule or a duplicate.
  failure = Object.assign(new Error('Something went wrong'), { name: 'ApplicationError' });
  await assert.rejects(site.controller.create(post('192.0.2.64')), /Something went wrong/);
  failure = null;
  assert.equal(await site.controller.create(post('192.0.2.64')), 429);

  // A failing database read gives the slot back as well.
  let broken = true;
  const flaky = makeController({
    rows: () => {
      if (broken) throw new Error('database is locked');
      return [];
    }
  });
  await assert.rejects(flaky.controller.create(post('192.0.2.65')), /database is locked/);
  broken = false;
  assert.equal((await flaky.controller.create(post('192.0.2.65'))).data.name, 'Alice');
});

test('database cooldown survives limiter restart and supplies Retry-After', async () => {
  const site = makeController({
    rows: [{ ip: '192.0.2.51', createdAt: minutesAgo(0.5) }],
    create: () => {
      throw new Error('Must not create');
    }
  });
  const ctx = post('192.0.2.51');
  assert.equal(await site.controller.create(ctx), 429);
  assert(Number(ctx.headers['Retry-After']) >= 89 && Number(ctx.headers['Retry-After']) <= 90);
  assert.equal(site.warnings.length, 1);
  // From then on memory answers, with the time left of that message's two minutes
  // (not a new two minutes), and without asking the database again.
  const next = post('192.0.2.51');
  assert.equal(await site.controller.create(next), 429);
  assert(Number(next.headers['Retry-After']) >= 89 && Number(next.headers['Retry-After']) <= 90);
  assert.equal(site.queries.length, 1);
  // One query for messages of the last two minutes, reading only what the limits need.
  assert.deepEqual(Array.from(site.queries[0].fields), ['ip', 'createdAt']);
  const since = Date.now() - new Date(site.queries[0].filters.createdAt.$gte).getTime();
  assert(since >= helpers.SUBMISSION_TIMEFRAME_MS && since < helpers.SUBMISSION_TIMEFRAME_MS + 5000);
});

test('database cooldown counts a saved message from the same IPv6 /64, not from elsewhere', async () => {
  const rows = [
    { ip: '2001:db8:1:2::1', createdAt: minutesAgo(1) },
    { ip: '198.51.100.7', createdAt: minutesAgo(1) },
    { ip: null, createdAt: minutesAgo(1) }
  ];
  const site = makeController({ rows });
  assert.equal(await site.controller.create(post('2001:db8:1:2:aaaa::9')), 429);
  assert.equal((await site.controller.create(post('2001:db8:1:3::9'))).data.ip, '2001:db8:1:3::9');
  assert.equal((await site.controller.create(post('198.51.100.8'))).data.ip, '198.51.100.8');
  assert.equal(site.writes, 2);
});

test('server rejects filled or malformed honeypots and discards an empty honeypot', () => {
  for (const lastName of ['bot', ' ', null, {}])
    assert.throws(() => helpers.validateContact({ ...valid, lastName }));
  assert.equal(helpers.validateContact({ ...valid, lastName: '' }).lastName, undefined);
});

test('endpoint ceiling limits distributed submissions and recovers after the window', () => {
  const limiter = helpers.createSubmissionLimiter();
  for (let i = 0; i < helpers.GLOBAL_SUBMISSION_LIMIT; i++)
    assert.equal(limiter.take(`ip-${i}`, { save: true }, 1000).retryAfter, 0);
  const refused = limiter.take('another-ip', { save: true }, 1000);
  assert.equal(refused.retryAfter, 60);
  assert.equal(refused.limit, 'endpoint');
  // Refused by the ceiling: the client's own slot stays free.
  assert.equal(limiter.waitFor('another-ip', 1000), 0);
  assert.equal(limiter.take('another-ip', { save: true }, 61000).retryAfter, 0);
});

test('only posts about to be saved count towards the endpoint ceiling', async () => {
  const configured = load(
    'utils/contact-submission.ts',
    {},
    { Buffer, setTimeout, process: { env: { CONTACT_GLOBAL_SUBMISSION_LIMIT: '2' } } }
  );
  const limiter = configured.createSubmissionLimiter();
  for (let i = 0; i < 10; i++) assert.equal(limiter.take(`spam-${i}`, { save: false }, 1000).retryAfter, 0);
  assert.equal(limiter.take('one', { save: true }, 1000).retryAfter, 0);
  const two = limiter.take('two', { save: true }, 1000);
  assert.equal(two.retryAfter, 0);
  assert.equal(limiter.take('three', { save: true }, 1000).limit, 'endpoint');
  // A released place is free for the next message.
  two.release();
  assert.equal(limiter.take('three', { save: true }, 1000).retryAfter, 0);

  // Through the controller: refused and spam posts from many clients leave the ceiling alone.
  const site = makeController({ submission: configured });
  for (let i = 0; i < 10; i++) {
    assert.equal(await site.controller.create(post(`198.51.100.${i}`, { message: 'short' })), 400);
    const spam = post(`203.0.113.${i}`, { message: 'Cheap links http://a.example and https://b.example today' });
    await site.controller.create(spam);
    assert.equal(spam.status, 201);
  }
  assert.equal((await site.controller.create(post('192.0.2.70'))).data.name, 'Alice');
  assert.equal((await site.controller.create(post('192.0.2.71'))).data.name, 'Alice');
  const third = post('192.0.2.72');
  assert.equal(await site.controller.create(third), 429);
  assert.equal(third.headers['Retry-After'], '60');
  assert.equal(site.writes, 2);
  assert.equal(
    site.warnings.at(-1),
    'Contact message refused (429): the limit of 2 messages a minute for the whole form is reached.'
  );
});

test('database endpoint ceiling survives a process restart', async () => {
  const rows = Array.from({ length: helpers.GLOBAL_SUBMISSION_LIMIT }, (_, i) => ({
    ip: `198.51.${Math.floor(i / 250)}.${i % 250}`,
    createdAt: minutesAgo(0.5)
  }));
  const site = makeController({
    rows,
    create: () => {
      throw new Error('Must not create');
    }
  });
  const ctx = post('192.0.2.53');
  assert.equal(await site.controller.create(ctx), 429);
  assert.equal(ctx.headers['Retry-After'], '60');
  assert.equal(site.queries[0].limit, 2 * helpers.GLOBAL_SUBMISSION_LIMIT);

  // Messages older than the one-minute window do not count, and the visitor
  // refused by the ceiling is not made to wait two minutes on top.
  const older = makeController({ rows: rows.map((row) => ({ ...row, createdAt: minutesAgo(1.5) })) });
  assert.equal((await older.controller.create(post('192.0.2.53'))).data.name, 'Alice');
  let full = true;
  const recovering = makeController({ rows: () => (full ? rows : []) });
  assert.equal(await recovering.controller.create(post('192.0.2.53')), 429);
  full = false;
  assert.equal((await recovering.controller.create(post('192.0.2.53'))).data.name, 'Alice');
});

test('one person cannot block another IP by submitting their email address', async () => {
  const site = makeController();
  for (const ip of ['192.0.2.54', '192.0.2.55']) {
    assert.equal((await site.controller.create(post(ip))).data.email, 'alice@example.com');
  }
  for (const query of site.queries) {
    assert.deepEqual(Object.keys(query.filters), ['createdAt']);
  }
});

test('refusals are logged at once, then summed up once a minute, without addresses', () => {
  const lines = [];
  const timers = [];
  const log = helpers.createRefusalLog(
    (line) => lines.push(line),
    60 * 1000,
    (callback, ms) => timers.push({ callback, ms })
  );
  const tick = () => timers.shift().callback();

  log('client');
  assert.deepEqual(lines, ['Contact message refused (429): the sender has to wait before sending another message.']);
  assert.equal(timers[0].ms, 60 * 1000);
  for (let i = 0; i < 500; i++) log('client');
  assert.equal(lines.length, 1);
  tick();
  assert.equal(
    lines[1],
    '500 more contact messages refused (429) in the last 60 seconds: the sender has to wait before sending another message.'
  );
  // The other limit has its own line and count.
  log('endpoint');
  assert.match(lines[2], /^Contact message refused \(429\): the limit of \d+ messages a minute for the whole form is reached\.$/);
  log('client');
  tick();
  tick();
  assert.match(lines[3], /^1 more contact message refused \(429\) in the last 60 seconds: the sender/);
  assert.equal(lines.length, 4);
  // A quiet minute ends the burst: nothing is written, and the next refusal is logged at once.
  tick();
  assert.equal(timers.length, 0);
  assert.equal(lines.length, 4);
  log('client');
  assert.equal(lines.length, 5);
  assert.match(lines[4], /^Contact message refused \(429\)/);
});

test('different site installations can choose independent endpoint ceilings', () => {
  const configured = load(
    'utils/contact-submission.ts',
    {},
    { process: { env: { CONTACT_GLOBAL_SUBMISSION_LIMIT: '2' } } }
  );
  assert.equal(configured.GLOBAL_SUBMISSION_LIMIT, 2);
  const limiter = configured.createSubmissionLimiter();
  assert.equal(limiter.take('one', { save: true }, 1000).retryAfter, 0);
  assert.equal(limiter.take('two', { save: true }, 1000).retryAfter, 0);
  assert.equal(limiter.take('three', { save: true }, 1000).retryAfter, 60);
  for (const value of ['0', '-1', '1.5', '1001', 'invalid']) {
    assert.throws(() =>
      load(
        'utils/contact-submission.ts',
        {},
        { process: { env: { CONTACT_GLOBAL_SUBMISSION_LIMIT: value } } }
      )
    );
  }
});

test('spam checks block the patterns seen in real spam', () => {
  const spam = [
    { name: 'MbiXMuXHJcVfosjDkfYVHGPI', email: 'someone@example.com', message: 'tKkRENbizAfXplvjRwrkdtf' },
    { name: 'Real Name', email: 'ja.ne.do.e0.1.2@gmail.com', message: 'Hello, I would like to know more about your services.' },
    { name: 'CmRCbPTIRPlOauvzBax', email: 'x@example.com', message: 'This message has words but the name is noise.' },
    { name: 'Seller', email: 'seller@example.com', message: 'Cheap links http://a.example and https://b.example today' },
  ];
  for (const data of spam) assert.notEqual(helpers.spamReason(data), null, JSON.stringify(data));
  assert.equal(helpers.spamReason(spam[0]), 'message has fewer than 3 words');
  assert.equal(helpers.spamReason(spam[1]), 'dot-padded Gmail address');
});

test('spam checks let ordinary messages through', () => {
  const ok = [
    { name: 'Jane Doe', email: 'jane.doe@gmail.com', message: 'this is a test. asd asd fdg dfg dfg' },
    { name: 'Mary McDonald', email: 'mary@example.com', message: 'Please call me back about a website for my bakery.' },
    { name: 'José Pérez', email: 'jose@example.com', message: 'Necesito ayuda con mi tienda en línea, gracias.' },
    { name: 'Ann', email: 'ann@example.com', message: 'Our site is https://ann.example, can you improve the SEO?' },
  ];
  for (const data of ok) assert.equal(helpers.spamReason(data), null, JSON.stringify(data));
});

test('form tokens require a valid signature and a human-plausible age', () => {
  const secret = 'test-secret';
  const loaded = 1_800_000_000_000;
  const token = helpers.createFormToken(secret, loaded);
  assert.equal(helpers.checkFormToken(token, secret, loaded + 10_000), 'ok');
  assert.equal(helpers.checkFormToken(token, secret, loaded + 1_000), 'too-fast');
  assert.equal(helpers.checkFormToken(token, secret, loaded + helpers.FORM_TOKEN_MAX_AGE_MS + 1), 'expired');
  assert.equal(helpers.checkFormToken(token, 'other-secret', loaded + 10_000), 'invalid');
  assert.equal(helpers.checkFormToken(`${loaded + 5}.${token.split('.')[1]}`, secret, loaded + 10_000), 'invalid');
  assert.equal(helpers.checkFormToken(undefined, secret, loaded), 'missing');
  assert.equal(helpers.checkFormToken('garbage', secret, loaded), 'invalid');
});
