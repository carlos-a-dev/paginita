// A plugin can declare an admin route with `auth: false`. Strapi then skips
// authentication for it, so the route answers anyone who can reach the CMS,
// logged in or not. The email designer plugin does this for every one of its
// admin routes (list, read, save, delete templates; rewrite the reset-password
// and confirmation emails). `requireAdminLogin` puts a plugin's admin routes
// back behind an administrator's login and a permission; it is called from the
// plugin's extension file under src/extensions/.

type RouteConfig = { auth?: unknown; policies?: unknown[]; [key: string]: unknown };
type Route = { method?: string; path?: string; config?: RouteConfig; [key: string]: unknown };
type Router = { type?: string; routes?: Route[]; [key: string]: unknown };
type RouterFactory = (...args: unknown[]) => Router;

const LOGIN_POLICY = 'admin::isAuthenticatedAdmin';
const PERMISSION_POLICY = 'admin::hasPermissions';

const isLoginPolicy = (policy: unknown): boolean =>
  policy === LOGIN_POLICY || (!!policy && typeof policy === 'object' && (policy as { name?: unknown }).name === LOGIN_POLICY);

/**
 * Makes one admin route require an administrator who holds every given
 * permission action. Two independent checks:
 *  - the route's own `auth` setting is removed, so Strapi's admin authentication
 *    runs and an anonymous request is answered 401;
 *  - the login and permission policies refuse the request (403) even if
 *    authentication were skipped again some other way.
 * Policies the plugin declared itself are kept and still have to pass, its own
 * permission policies included: the lock only ever adds requirements.
 */
export function lockAdminRoute(route: Route, actions: string[]): Route {
  const config: RouteConfig = route.config && typeof route.config === 'object' ? route.config : {};
  // Dropping the setting (not only `false`) leaves Strapi's standard admin
  // authentication in charge, whatever the plugin asked for.
  delete config.auth;
  const declared = Array.isArray(config.policies) ? config.policies : [];
  const permission = { name: PERMISSION_POLICY, config: { actions: actions.slice() } };
  const same = (policy: unknown) => isLoginPolicy(policy) || JSON.stringify(policy) === JSON.stringify(permission);
  const required: unknown[] = [LOGIN_POLICY, permission];
  // Skipping exact copies of the two keeps a second call from stacking them.
  config.policies = required.concat(declared.filter((policy) => !same(policy)));
  route.config = config;
  return route;
}

const lockRouter = (router: Router, actions: string[]): number => {
  // Strapi knows two router types. Anything that is not a content API router
  // (admin, no type, an unknown value) is served without the content API's
  // role checks, so it is locked.
  if (!router || typeof router !== 'object' || router.type === 'content-api') return 0;
  const routes = Array.isArray(router.routes) ? router.routes : [];
  routes.forEach((route) => lockAdminRoute(route, actions));
  return routes.length;
};

/**
 * Locks every admin route in a plugin's `routes`, in each shape Strapi accepts:
 * a plain array (all admin routes), or named routers that are objects or
 * factory functions (wrapped, so the routes are locked when Strapi builds them).
 * Content API routers (`type: 'content-api'`, served under /api) are left
 * alone: those are governed by role permissions and API tokens.
 * Returns how many routes it locked and how many factories it wrapped.
 */
export function lockPluginAdminRoutes(routes: unknown, actions: string[]): { routes: number; factories: number } {
  const count = { routes: 0, factories: 0 };
  if (Array.isArray(routes)) {
    routes.forEach((route: Route) => lockAdminRoute(route, actions));
    count.routes = routes.length;
    return count;
  }
  if (!routes || typeof routes !== 'object') return count;
  const routers = routes as Record<string, Router | RouterFactory>;
  Object.keys(routers).forEach((key) => {
    const router = routers[key];
    if (typeof router === 'function') {
      routers[key] = (...args: unknown[]) => {
        const built = router(...args);
        lockRouter(built, actions);
        return built;
      };
      count.factories += 1;
    } else {
      count.routes += lockRouter(router, actions);
    }
  });
  return count;
}

/**
 * Call from the plugin's extension file, `src/extensions/<plugin>/strapi-server.ts`:
 * Strapi runs it while loading the plugin, before it builds any route, however
 * the backend is started. Returns the plugin, as an extension must.
 * `actions` are admin permission actions (for example the plugin's own
 * "access" permission); super admins hold all of them, other roles only when
 * granted under Settings > Roles > Plugins.
 */
export function requireAdminLogin<T extends { routes?: unknown }>(
  plugin: T,
  pluginName: string,
  actions: string[],
  log: { warn: (message: string) => unknown }
): T {
  if (!actions.length) throw new Error(`requireAdminLogin(${pluginName}): give at least one permission action`);
  const covered = lockPluginAdminRoutes(plugin.routes, actions);
  if (!covered.routes && !covered.factories) {
    log.warn(
      `Plugin "${pluginName}" has no admin routes to put behind a login. If it was upgraded, check that its routes still require one.`
    );
  }
  return plugin;
}
