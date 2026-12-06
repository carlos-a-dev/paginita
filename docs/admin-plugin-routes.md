# Plugin admin routes need a login

A Strapi plugin can declare an admin route with `auth: false`. Strapi then
skips authentication for that route: it answers anyone who can reach the CMS,
logged in or not, even though the admin panel only shows the plugin's pages to
administrators.

The email designer plugin (`strapi-plugin-email-designer-v5`, 0.1.6) declares
all of its admin routes that way: listing, reading, saving, duplicating,
deleting and downloading email templates, and reading and rewriting the
reset-password and address-confirmation emails.

## What the backend does about it

`backend/src/extensions/email-designer-v5/strapi-server.ts` is the plugin's
extension file: Strapi runs it while it loads the plugin, before it builds any
route, however the backend is started. It calls `requireAdminLogin`
(`backend/src/utils/plugin-route-auth.ts`), which changes every admin route of
the plugin:

- the route's `auth` setting is removed, so Strapi's admin authentication runs;
- two policies are added in front of the plugin's own: a logged-in
  administrator, and the plugin's permission "Access Email Designer"
  (`plugin::email-designer-v5.menu-link`).

| Caller | Answer |
|---|---|
| No login, a visitor's login, any API token | 401 |
| Administrator without "Access Email Designer" | 403 |
| Administrator with it (super admins always have it) | works as before |

Grant the permission to another role under Settings > Roles > (role), on the
Plugins tab. An administrator without it does not see the
menu entry; opening the designer's address by hand shows an empty page.

Not affected:

- Sending email. The contact notification uses the plugin's services on the
  server, not these routes.
- The plugin's three read-only content API routes
  (`/api/email-designer-v5/templates`, `/templates/:id`, `/download/:id`).
  Like any content API route they answer only a role that was granted them
  under Users & Permissions (none by default), or a full-access or matching
  custom API token.

## Check after an upgrade

After upgrading Strapi or the plugin, with the backend running and without
logging in:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://cms.example.com/email-designer-v5/templates
```

It must print `401`. Then open Email Designer in the admin panel and check the
template list loads. `backend/tests/plugin-route-auth.test.cjs` runs against
the installed plugin's own route table and fails if the plugin changes its
routes or its permission in a way the lock does not cover.

## Adding a plugin

Before enabling a plugin, look for `auth: false` in its server routes
(`node_modules/<plugin>/dist/server`). Admin routes that carry it and are not
meant to be public (a login or a health route would be) need the same lock:
add `backend/src/extensions/<plugin name>/strapi-server.ts`, where the folder
is the name Strapi knows the plugin by (its key in `backend/config/plugins.ts`),
with a permission action the plugin registers:

```ts
import { requireAdminLogin } from '../../utils/plugin-route-auth';

export default (plugin) =>
  requireAdminLogin(plugin, 'plugin-name', ['plugin::plugin-name.some-action'], strapi.log);
```

Then check without logging in that the plugin's routes answer 401.
