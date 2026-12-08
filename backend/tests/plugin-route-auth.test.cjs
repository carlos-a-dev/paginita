const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const transpile = (path) =>
  ts.transpileModule(readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;

const utils = {};
runInNewContext(transpile('../src/utils/plugin-route-auth.ts'), { exports: utils, Error, Array, Object, JSON });
const { lockAdminRoute, lockPluginAdminRoutes, requireAdminLogin } = utils;

const ACTIONS = ['plugin::example.access'];
const LOGIN = 'admin::isAuthenticatedAdmin';
const PERMISSION = { name: 'admin::hasPermissions', config: { actions: ACTIONS } };
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A route is locked when Strapi will authenticate it and both policies come first. */
const assertLocked = (route, actions = ACTIONS) => {
  const label = `${route.method} ${route.path}`;
  assert.ok(route.config && typeof route.config === 'object', `${label}: has a config`);
  assert.equal('auth' in route.config, false, `${label}: no auth setting left`);
  const policies = plain(route.config.policies);
  assert.equal(policies[0], LOGIN, `${label}: login policy first`);
  assert.deepEqual(policies[1], { name: 'admin::hasPermissions', config: { actions } }, `${label}: permission policy second`);
};

/** The plugin as installed: a fresh copy of its route table on every call. */
const designerRoutes = () => {
  const id = require.resolve('strapi-plugin-email-designer-v5/strapi-server');
  delete require.cache[id];
  return require(id).routes;
};

test('route lock: removes auth: false and requires an admin login and the permission', () => {
  const route = { method: 'POST', path: '/templates/:id', handler: 'designer.save', config: { policies: [], auth: false } };
  assert.equal(lockAdminRoute(route, ACTIONS), route);
  assertLocked(route);
  assert.equal(route.config.policies.length, 2);
  assert.equal(route.handler, 'designer.save');
});

test('route lock: removes any other auth setting too', () => {
  for (const auth of [null, 0, '', 'none', { strategies: [] }, { strategies: [{ name: 'open', authenticate: () => ({ authenticated: true }) }] }]) {
    assertLocked(lockAdminRoute({ method: 'GET', path: '/x', config: { auth } }, ACTIONS));
  }
});

test('route lock: works on a route without config or policies', () => {
  assertLocked(lockAdminRoute({ method: 'GET', path: '/a' }, ACTIONS));
  assertLocked(lockAdminRoute({ method: 'GET', path: '/b', config: null }, ACTIONS));
  assertLocked(lockAdminRoute({ method: 'GET', path: '/c', config: { policies: 'broken' } }, ACTIONS));
});

test('route lock: keeps the plugin\'s own policies and other settings, after the required ones', () => {
  const own = { name: 'plugin::example.isOwner', config: { strict: true } };
  const route = lockAdminRoute(
    { method: 'GET', path: '/x', config: { auth: false, policies: ['plugin::example.rateLimit', own], middlewares: ['plugin::example.audit'] } },
    ACTIONS
  );
  assertLocked(route);
  assert.deepEqual(plain(route.config.policies.slice(2)), ['plugin::example.rateLimit', own]);
  assert.deepEqual(plain(route.config.middlewares), ['plugin::example.audit']);
});

test('route lock: applying it twice does not stack the required policies', () => {
  const route = { method: 'GET', path: '/x', config: { auth: false, policies: [{ name: LOGIN, config: {} }, 'plugin::example.rateLimit'] } };
  lockAdminRoute(route, ACTIONS);
  lockAdminRoute(route, ACTIONS);
  assert.deepEqual(plain(route.config.policies), [LOGIN, PERMISSION, 'plugin::example.rateLimit']);
});

test('route lock: a permission policy the plugin declares itself still has to pass', () => {
  const stricter = { name: 'admin::hasPermissions', config: { actions: ['plugin::example.templates.delete'] } };
  const route = lockAdminRoute({ method: 'DELETE', path: '/x', config: { policies: [stricter] } }, ACTIONS);
  assertLocked(route);
  assert.deepEqual(plain(route.config.policies), [LOGIN, PERMISSION, stricter]);
  lockAdminRoute(route, ACTIONS);
  assert.deepEqual(plain(route.config.policies), [LOGIN, PERMISSION, stricter]);
});

test('route lock: the caller\'s action list is copied, not shared', () => {
  const actions = ['plugin::example.access'];
  const route = lockAdminRoute({ method: 'GET', path: '/x' }, actions);
  actions.push('changed-later');
  assertLocked(route);
});

test('plugin routes: a plain array is all admin routes', () => {
  const routes = [
    { method: 'GET', path: '/a', config: { auth: false } },
    { method: 'POST', path: '/b' }
  ];
  assert.deepEqual(plain(lockPluginAdminRoutes(routes, ACTIONS)), { routes: 2, factories: 0 });
  routes.forEach((route) => assertLocked(route));
});

test('plugin routes: every router except a content API one is locked', () => {
  const contentApi = { type: 'content-api', routes: [{ method: 'GET', path: '/public', handler: 'x.find', config: { auth: false } }] };
  const before = plain(contentApi);
  const routes = {
    admin: { type: 'admin', routes: [{ method: 'GET', path: '/a', config: { auth: false } }] },
    untyped: { routes: [{ method: 'DELETE', path: '/b', config: { auth: false, policies: [] } }] },
    blank: { type: '', routes: [{ method: 'GET', path: '/c', config: { auth: false } }] },
    unknown: { type: 'internal', routes: [{ method: 'GET', path: '/d', config: { auth: false } }] },
    'content-api': contentApi,
    empty: { type: 'admin' }
  };
  assert.deepEqual(plain(lockPluginAdminRoutes(routes, ACTIONS)), { routes: 4, factories: 0 });
  for (const name of ['admin', 'untyped', 'blank', 'unknown']) assertLocked(routes[name].routes[0]);
  assert.deepEqual(plain(contentApi), before);
});

test('plugin routes: a router factory is locked when Strapi builds it', () => {
  const seen = [];
  const routes = {
    admin: (args) => {
      seen.push(args);
      return { type: 'admin', routes: [{ method: 'GET', path: '/a', config: { auth: false } }] };
    },
    api: () => ({ type: 'content-api', routes: [{ method: 'GET', path: '/b', config: { auth: false } }] })
  };
  assert.deepEqual(plain(lockPluginAdminRoutes(routes, ACTIONS)), { routes: 0, factories: 2 });
  const context = { strapi: {} };
  const admin = routes.admin(context);
  assert.equal(seen[0], context);
  assertLocked(admin.routes[0]);
  assert.equal(routes.api(context).routes[0].config.auth, false);
});

test('plugin routes: nothing to lock in a missing or odd value', () => {
  for (const value of [undefined, null, 'routes', 7]) {
    assert.deepEqual(plain(lockPluginAdminRoutes(value, ACTIONS)), { routes: 0, factories: 0 });
  }
});

const recorder = () => {
  const warnings = [];
  return { warnings, warn: (message) => warnings.push(message) };
};

test('requireAdminLogin: locks the plugin it is given and returns it', () => {
  const plugin = { routes: { admin: { type: 'admin', routes: [{ method: 'GET', path: '/a', config: { auth: false } }] } } };
  const log = recorder();
  assert.equal(requireAdminLogin(plugin, 'example', ACTIONS, log), plugin);
  assertLocked(plugin.routes.admin.routes[0]);
  assert.deepEqual(log.warnings, []);
});

test('requireAdminLogin: warns when the plugin has no admin routes to lock', () => {
  const log = recorder();
  for (const plugin of [{ routes: { 'content-api': { type: 'content-api', routes: [{ method: 'GET', path: '/a' }] } } }, {}]) {
    assert.equal(requireAdminLogin(plugin, 'example', ACTIONS, log), plugin);
  }
  assert.equal(log.warnings.length, 2);
  assert.match(log.warnings[0], /"example".*no admin routes/);
});

test('requireAdminLogin: refuses an empty permission list (it would let every admin role in)', () => {
  const plugin = { routes: [{ method: 'GET', path: '/a', config: { auth: false } }] };
  assert.throws(() => requireAdminLogin(plugin, 'example', [], recorder()), /at least one permission/);
  assert.equal(plugin.routes[0].config.auth, false);
});

test('installed email designer: it still declares open admin routes, which is why the lock exists', () => {
  const { admin } = designerRoutes();
  assert.equal(admin.type, 'admin');
  assert.ok(admin.routes.length >= 10, 'ten admin routes or more');
  // If this fails after a plugin upgrade, the plugin may have fixed its routes: keep the lock, update this test.
  assert.ok(admin.routes.some((route) => route.config && route.config.auth === false));
});

test('installed email designer: every admin route is locked, the content API routes are unchanged', () => {
  const routes = designerRoutes();
  const contentApiBefore = plain(routes['content-api']);
  const count = lockPluginAdminRoutes(routes, ['plugin::email-designer-v5.menu-link']);
  assert.equal(count.routes, routes.admin.routes.length);
  assert.equal(count.factories, 0);
  for (const route of routes.admin.routes) assertLocked(route, ['plugin::email-designer-v5.menu-link']);
  // Every router of the plugin is either the locked admin one or a content API one.
  for (const [name, router] of Object.entries(routes)) {
    assert.ok(name === 'admin' || router.type === 'content-api', `unexpected router "${name}"`);
  }
  assert.deepEqual(plain(routes['content-api']), contentApiBefore);
  const writes = routes.admin.routes.filter((route) => route.method !== 'GET').map((route) => `${route.method} ${route.path}`);
  assert.deepEqual(writes.sort(), [
    'DELETE /templates/:templateId',
    'POST /core/:coreEmailType',
    'POST /templates/:templateId',
    'POST /templates/duplicate/:sourceTemplateId'
  ]);
});

test('installed email designer: it registers the permission the lock asks for', async () => {
  const id = require.resolve('strapi-plugin-email-designer-v5/strapi-server');
  const registered = [];
  const strapi = { admin: { services: { permission: { actionProvider: { registerMany: async (actions) => registered.push(...actions) } } } } };
  await require(id).bootstrap({ strapi });
  // Strapi names a plugin action "plugin::<pluginName>.<uid>". If the plugin renames it, nobody passes the lock.
  assert.deepEqual(
    registered.filter((action) => action.section === 'plugins').map((action) => `plugin::${action.pluginName}.${action.uid}`),
    ['plugin::email-designer-v5.menu-link']
  );
});

// Strapi applies src/extensions/<plugin name>/strapi-server to the plugin of that name while loading it.
const EXTENSION = '../src/extensions/email-designer-v5/strapi-server.ts';

test('email designer extension: its folder is named after the plugin, and the plugin is enabled', () => {
  const name = require('strapi-plugin-email-designer-v5/package.json').strapi.name;
  assert.equal(name, 'email-designer-v5');
  assert.ok(existsSync(require.resolve(EXTENSION).replace('email-designer-v5', name)));
  const config = {};
  runInNewContext(transpile('../config/plugins.ts'), { exports: config });
  const env = Object.assign((key, fallback) => fallback, { int: (key, fallback) => fallback, bool: (key, fallback) => fallback });
  assert.equal(config.default({ env })[name].enabled, true);
});

test('email designer extension: locks the installed plugin with its own access permission and returns it', () => {
  const plugin = { routes: designerRoutes(), services: {} };
  const log = recorder();
  const extension = {};
  runInNewContext(transpile(EXTENSION), {
    exports: extension,
    strapi: { log },
    require: (name) => {
      if (name === '../../utils/plugin-route-auth') return utils;
      throw new Error(`unexpected import ${name}`);
    }
  });
  assert.equal(extension.default(plugin), plugin);
  assert.ok(plugin.routes.admin.routes.length >= 10);
  for (const route of plugin.routes.admin.routes) assertLocked(route, ['plugin::email-designer-v5.menu-link']);
  assert.deepEqual(log.warnings, []);
});
