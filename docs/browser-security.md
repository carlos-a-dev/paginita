# Browser security headers

The production Nuxt server sends a Content Security Policy that permits its
own scripts and hashes of framework-generated inline scripts. CMS page content
is excluded from hash generation. Inline event handlers, frames, objects, and
cross-origin form submissions are blocked. The configured Strapi origin is allowed for CMS images and API calls.
Additional origins are configured independently for each deployment. Development skips CSP
to allow hot reload; verify a production build.

The Google Fonts stylesheet uses a normal stylesheet link because inline
`onload` attributes are blocked. Quasar needs inline styles, so `style-src`
permits those while script execution remains restricted.

Responses also carry framing protection, MIME sniffing protection, a referrer
policy, and restrictions on camera, microphone, and geolocation. HSTS
(`max-age=31536000`, one year) is enabled for production when
`NUXT_PUBLIC_SITE_URL` starts with `https://`. By default it does not include
subdomains. `NUXT_SECURITY_HSTS_INCLUDE_SUBDOMAINS=true` adds
`includeSubDomains`; set it only when every subdomain of the site serves HTTPS,
because browsers that have seen the header refuse plain HTTP to all of them for
a year. Only the exact value `true` turns it on. It is read when the frontend is
built, so changing it needs a rebuild and deploy, not just a restart. The header
never includes `preload`; that requires a separate hosting decision.

Nginx must preserve the application headers. Its independently served static
assets should also carry `X-Content-Type-Options: nosniff`. If streaming rendering
or a new external integration is introduced, revalidate the CSP before release.

After deployment, inspect headers on `/`, `/contact`, and `/privacy-policy`;
check the browser console for CSP violations; navigate between pages and switch
the color theme. Never submit a live contact form just to test these headers.

## Per-site CSP configuration

Set NUXT_PUBLIC_SITE_URL and NUXT_PUBLIC_STRAPI_URL for each installation.
NUXT_SECURITY_STYLE_ORIGINS, NUXT_SECURITY_FONT_ORIGINS,
NUXT_SECURITY_IMAGE_ORIGINS, and NUXT_SECURITY_CONNECT_ORIGINS accept
comma-separated HTTP(S) origins. The first two default to the Google Fonts
services already used by the shared frontend; the others default to empty.
For different fonts, change the stylesheet in nuxt.config.ts and configure its
style and font origins together. Values are normalized to origins; executable
schemes, credentials, wildcards, and directive injection are rejected.

These four are read when the frontend is built (PM2 does not load
`frontend/.env` at runtime), so changing one needs a rebuild and deploy, not
just a restart. An unset variable keeps its default; one set to an empty value
allows no extra origin. An invalid value stops the build with the variable's
name instead of breaking every page at runtime.

These settings are installation-wide. Run separate backend/frontend instances
for different sites; this configuration does not introduce tenant isolation
within a shared database or process.

## Strapi admin panel CSP

The backend has its own policy, set by `strapi::security` in
`backend/config/middlewares.ts`. It sets `script-src` and `frame-src` to
`'self'` and `editor.unlayer.com` (the email template editor), plus any hosts in
the optional backend variable `CSP_EXTRA_HOSTS`. The other directives are
Strapi's defaults. The same header is sent on the backend's API responses.
Outside production mode (`NODE_ENV` unset or `development`), Strapi also adds
`'unsafe-inline'` to the admin panel's `script-src`.

`CSP_EXTRA_HOSTS` is a comma-separated list of host sources, added to both
directives. It typically holds the CMS's own public host:

```bash
# backend/.env
CSP_EXTRA_HOSTS=cms.example.com
```

Separate several with commas, e.g. `cms.example.com,https://assets.example.com`.
A scheme, a leading `*.` wildcard, a port and a path are allowed. Unset or empty
adds nothing. List only hosts, not CSP keywords: `'self'` is already included.

An entry that is not a single host source (for example one containing spaces or a
semicolon, a bare `*`, or `data:`) stops Strapi at startup, and `pnpm build`
too, with `CSP_EXTRA_HOSTS has an invalid host source` and the entry. This
checks syntax only, so a misspelled host name is accepted.

Strapi reads the value from `backend/.env` at startup: restart the backend to
apply a change; no rebuild is needed. Then check the `Content-Security-Policy`
header on `/admin` and the browser console.

The backend also sends its own HSTS header, with `includeSubDomains` (Strapi's
default), which covers subdomains of the CMS host. The `NUXT_` settings above do
not affect it.
