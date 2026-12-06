const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const transpile = (path) =>
  ts.transpileModule(readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;

const guard = {};
runInNewContext(transpile('../src/utils/published-only.ts'), { exports: guard, Object, Array });
const { mayReadDrafts, publishedOnly, registerPublishedOnly } = guard;

const plain = (value) => JSON.parse(JSON.stringify(value));

// The web request Strapi is answering, as `strapi.requestContext.get()` returns it.
const request = (type, strategy) => ({
  state: {
    route: type === undefined ? undefined : { info: { type } },
    auth: strategy === undefined ? undefined : { strategy: { name: strategy } }
  }
});
const visitor = request('content-api');
const loggedInVisitor = request('content-api', 'users-permissions');
const apiToken = request('content-api', 'content-api-token');
const adminPanel = request('admin', 'admin');

/** A stand-in for Strapi that keeps the registered middleware and the current request. */
const makeStrapi = () => {
  const strapi = {
    current: undefined,
    middlewares: [],
    documents: { use: (middleware) => strapi.middlewares.push(middleware) },
    requestContext: { get: () => strapi.current }
  };
  registerPublishedOnly(strapi);
  return strapi;
};

/** Runs one document-service call through the middleware; returns the params the database layer gets. */
const read = async (strapi, action, params, current) => {
  strapi.current = current;
  const context = { uid: 'api::page.page', action, params };
  const result = await strapi.middlewares[0](context, async () => 'rows');
  assert.equal(result, 'rows', 'the middleware returns what the call returns');
  return plain(context.params);
};

test('drafts: allowed outside a web request, for the admin panel and for API tokens only', () => {
  assert.equal(mayReadDrafts(undefined), true, 'scripts, cron jobs, bootstrap');
  assert.equal(mayReadDrafts(null), true);
  assert.equal(mayReadDrafts(adminPanel), true);
  assert.equal(mayReadDrafts(request('admin', 'admin-token')), true);
  assert.equal(mayReadDrafts(apiToken), true);
  assert.equal(mayReadDrafts(request('content-api', 'api-token')), true, 'name used by older Strapi releases');

  assert.equal(mayReadDrafts(visitor), false);
  assert.equal(mayReadDrafts(loggedInVisitor), false);
  assert.equal(mayReadDrafts(request('content-api', 'admin')), false);
  assert.equal(mayReadDrafts(request('content-api', 'admin-token')), false);
  assert.equal(mayReadDrafts(request('content-api', '')), false);
});

test('drafts: an admin route without an administrator\'s login is a visitor\'s', () => {
  // Plugins can declare admin routes that need no login; Strapi then sets no `auth`.
  assert.equal(mayReadDrafts(request('admin')), false);
  assert.equal(mayReadDrafts(request('admin', '')), false);
  assert.equal(mayReadDrafts(request('admin', 'content-api-token')), false);
  assert.equal(mayReadDrafts(request('admin', 'users-permissions')), false);
  assert.equal(mayReadDrafts(request('admin', 'data-transfer')), false);
});

test('drafts: a web request of an unknown kind is treated as a visitor', () => {
  assert.equal(mayReadDrafts({}), false);
  assert.equal(mayReadDrafts({ state: {} }), false);
  assert.equal(mayReadDrafts(request(undefined, 'content-api-token')), false);
  assert.equal(mayReadDrafts(request('api')), false);
  assert.equal(mayReadDrafts(request('api', 'content-api-token')), false);
});

test('publishedOnly forces the published status and drops the draft filters', () => {
  assert.deepEqual(plain(publishedOnly(undefined)), { status: 'published' });
  assert.deepEqual(plain(publishedOnly(null)), { status: 'published' });
  for (const status of ['draft', 'published', 'foo', 'Draft', '', null, ['draft'], { $eq: 'draft' }]) {
    assert.deepEqual(plain(publishedOnly({ status })), { status: 'published' }, JSON.stringify(status));
  }

  const asked = {
    status: 'draft',
    publicationFilter: 'never-published',
    hasPublishedVersion: false,
    filters: { slug: { $eq: 'about' } },
    populate: { seo: true },
    documentId: 'abc'
  };
  const copy = plain(asked);
  assert.deepEqual(plain(publishedOnly(asked)), {
    status: 'published',
    filters: { slug: { $eq: 'about' } },
    populate: { seo: true },
    documentId: 'abc'
  });
  assert.deepEqual(asked, copy, 'the caller\'s object is left as it was');
});

test('a visitor reads published content whatever the request asks for', async () => {
  const strapi = makeStrapi();
  assert.equal(strapi.middlewares.length, 1);

  for (const who of [visitor, loggedInVisitor, request('admin'), {}]) {
    for (const action of ['findMany', 'findFirst', 'findOne', 'count']) {
      assert.deepEqual(await read(strapi, action, { status: 'draft', documentId: 'abc' }, who), {
        status: 'published',
        documentId: 'abc'
      });
      assert.deepEqual(await read(strapi, action, { status: 'anything', publicationFilter: 'modified' }, who), {
        status: 'published'
      });
      // The document service itself defaults to drafts, so "no status" must be set too.
      assert.deepEqual(await read(strapi, action, {}, who), { status: 'published' });
      assert.deepEqual(await read(strapi, action, undefined, who), { status: 'published' });
    }
  }
});

test('the admin panel, API tokens and code outside a request get what they ask for', async () => {
  const strapi = makeStrapi();
  const asked = { status: 'draft', publicationFilter: 'modified', filters: { slug: 'about' } };

  for (const who of [adminPanel, request('admin', 'admin-token'), apiToken, undefined]) {
    for (const action of ['findMany', 'findFirst', 'findOne', 'count']) {
      assert.deepEqual(await read(strapi, action, plain(asked), who), asked);
      assert.deepEqual(await read(strapi, action, {}, who), {});
    }
  }
});

test('writes are left alone, also for visitors', async () => {
  const strapi = makeStrapi();
  for (const action of ['create', 'update', 'delete', 'clone', 'publish', 'unpublish', 'discardDraft']) {
    const asked = { status: 'draft', documentId: 'abc', data: { slug: 'x' } };
    assert.deepEqual(await read(strapi, action, plain(asked), visitor), asked, action);
  }
});

test('the application registers the guard at startup', () => {
  const app = {};
  const registered = [];
  runInNewContext(transpile('../src/index.ts'), {
    exports: app,
    require: (name) => {
      if (name === './utils/published-only') return { registerPublishedOnly: () => registered.push('published-only') };
      if (name === './utils/contact-delivery-route') return { registerContactDeliveryRoute: () => {} };
      throw new Error(`unexpected import ${name}`);
    }
  });
  app.default.register({ strapi: {} });
  assert.deepEqual(registered, ['published-only']);
});
