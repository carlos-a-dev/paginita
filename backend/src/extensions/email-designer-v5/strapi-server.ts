import { requireAdminLogin } from '../../utils/plugin-route-auth';

// The email designer declares every one of its admin routes with `auth: false`:
// without this, anyone who can reach the CMS could read, change or delete the
// email templates without logging in. Strapi runs this file when it loads the
// plugin (the folder name must be the plugin's name), before any route is built.
// The routes then need an administrator's login and the plugin's own
// "Access Email Designer" permission. See docs/admin-plugin-routes.md.
export default (plugin) =>
  requireAdminLogin(plugin, 'email-designer-v5', ['plugin::email-designer-v5.menu-link'], strapi.log);
