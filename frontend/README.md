# Paginita frontend

The frontend uses Nuxt 4.6.0, Vue 3.5, Vue Router 5, Quasar 2.35, and the
current Nuxt Quasar, Image, Strapi, and ESLint modules. The existing pages,
components, layouts, and composables remain in the frontend root through
`srcDir: '.'`.

Use Node 24.21.0 from the repository's `.nvmrc` and pnpm 10.12.1. Install from
the repository root with `pnpm install --frozen-lockfile`. The frontend uses
Nuxt 4's TypeScript project references; run `pnpm --dir frontend typecheck`
from the root to check app, server, shared, and configuration code.

The Strapi module's single-type requests pass an empty document ID before
query parameters. Complex page/global population queries use `useStrapiClient`
with typed response data. Nuxt Image's custom `xs`/`xxl` screens are retained,
and responsive image helpers set WebP format and quality through modifiers.

TypeScript stays on 5.9.3 to support the compiler API used by Vue tooling and
the regression harness. The unused direct `qs` dependency was removed.

The shared SQLite driver was updated to 12.11.1 for Node 24 compatibility.
Strapi upgrade validation continues to use a separate local database with
email delivery disabled.

## CMS page URLs

The catch-all route in `pages/[...slug].vue` resolves CMS pages by a single
Strapi `slug`. Use one path segment when creating navigation links.

| URL | CMS lookup or response |
| --- | --- |
| `/` | Loads the page with slug `index`. |
| `/about` | Loads the page with slug `about`. |
| `/privacy-policy` | Loads the page with slug `privacy-policy`. |
| `/about/team` | Returns HTTP 404 before querying the CMS. |
| `/about%2Fteam` | Returns HTTP 404 when the route parameter contains a decoded slash. |
| `/about/`, `/about/?utm_source=mail` | HTTP 301 to `/about` (query string kept). |
| `/index` | HTTP 301 to `/`: `index` is the home page's slug, not a second home page. |

Single-segment URLs whose slug does not match a CMS page also return HTTP 404.
Nested paths never fall back to their first or last segment, even if the parent
page has already been loaded and cached. This applies to CMS pages handled by
the catch-all route; explicit Nuxt routes such as `/demo` use their own page.

Every page has one address, without a trailing slash. The global route
middleware `middleware/canonicalPath.global.ts` (rule in
`utils/canonicalPath.ts`) redirects the other spellings before the page's own
middleware runs, so nothing is fetched from the CMS for the old address: with
HTTP 301 on the server, and inside the browser when a link within the site is
followed (one history entry, so the Back button returns to the page before).
The redirect keeps the query string (the router may write it differently, `+`
for `%20`: same values) and the fragment. When the page it would lead to does
not exist, the answer is a plain 404 instead of a redirect to one. Addresses
that a browser could read as another site (`//host/`, a backslash, an empty
segment in the middle) are never redirected. Routes answered by the server
itself, such as `/sitemap.xml`, are not affected.

Run the routing regression tests from the repository root:

```bash
node --test frontend/tests/page-routing.test.mjs frontend/tests/canonical-path.test.mjs
```

The tests cover the homepage, complete single-segment slugs, nested paths,
decoded slashes, rejection of nested paths after a parent page is cached, and
the redirects above (also with the real router, and that no redirect can
leave the site).

## Development

From the repository root, select the pinned Node runtime and install dependencies:

```bash
nvm install
nvm use
pnpm install --frozen-lockfile
```

Start Strapi and Nuxt together with `./paginita_dev.sh`, or run the frontend
with `pnpm --dir frontend dev`. It serves `http://localhost:3000` and expects
Strapi at `NUXT_PUBLIC_STRAPI_URL` (by default `http://localhost:1337`).

## Validation

From the repository root:

```bash
pnpm --dir frontend lint
pnpm --dir frontend typecheck
node frontend/tests/page-routing.test.mjs
pnpm --dir frontend build
```

## Production

Build with `pnpm --dir frontend build` and start with
`pnpm --dir frontend start`. The generated Node server stays at
`frontend/.output/server/index.mjs`, matching the PM2 configuration.

Install and select Node 24.21.0 before deploying; both the build process and
PM2's frontend process must use a supported runtime. Set `NUXT_PUBLIC_SITE_URL`
and `NUXT_PUBLIC_STRAPI_URL` to the production URLs.

Quasar Extras v2 uses the `fontawesome-v7` font package. The custom Sass module
forwards Quasar variables so the existing styles remain available under the
Quasar module's `@use` pipeline.

## SEO integration

CMS page SEO is required for new pages. Set a distinct title and description
and use the page's own URL for canonical and Open Graph fields. Global SEO
provides defaults; global canonical/OG URLs do not override other pages.

`useSeo()` updates metadata reactively, supplies absolute sharing images and
safe JSON-LD, and removes tracking parameters from generated canonicals.
`/sitemap.xml` lists published, indexable pages; `/robots.txt` advertises its
URL. Demo and error pages are marked `noindex`.

To audit or bulk-correct page SEO (titles, descriptions, canonical and Open
Graph URLs, the global description) in a SQLite database, write a JSON plan for
your site, keep it outside this repository, and run from the repository root:

```bash
python3 backend/scripts/optimize-seo.py --plan /path/to/seo-plan.json --database backend/.tmp/data.db
```

It only reports differences; add `--apply` with the backend stopped to write
them (it first saves a `.before-seo-TIMESTAMP` copy beside the database and is
safe to re-run). `--help` shows the plan format.

`ops/nginx-seo-cache.patch` is an example nginx change that serves rendered
HTML with `Cache-Control: private, no-cache` (so updated metadata shows after a
deploy) while hashed `/_nuxt/` assets stay cached for a year. It was written
against one server's configuration; adapt it to yours.

## Page weight

highlight.js is downloaded only by pages that show code, the logo is sent
resized, and uploaded files are cached by browsers. How it works, the
`UPLOADS_CACHE_MAX_AGE` setting and what to keep in mind when changing it:
[`docs/page-weight.md`](../docs/page-weight.md).

## Analytics (optional Umami)

The site can report visits to a self-hosted [Umami](https://umami.is) instance.
It is off unless both settings are present in `frontend/.env` when the site is
built (PM2 does not load that file at runtime, so changes need a rebuild and
deploy):

```bash
NUXT_PUBLIC_UMAMI_SRC=https://stats.example.com/script.js
NUXT_PUBLIC_UMAMI_WEBSITE_ID=00000000-0000-4000-8000-000000000000
```

`NUXT_PUBLIC_UMAMI_SRC` is the tracker script URL (`https://`; `http://` only
for `localhost`), and the website ID is the UUID Umami shows for the site.
With either one empty, the page gets no script and the Content Security Policy
is unchanged (the build prints a warning if only one is set). When both are
set, an invalid value stops the build.

When enabled:

- The script loads deferred with `data-website-id`, `data-do-not-track="true"`
  (visitors whose browser sends Do Not Track are not counted),
  `data-exclude-hash="true"` (in-page `#anchors` are not page views) and
  `data-domains` set to the host of `NUXT_PUBLIC_SITE_URL` with and without
  `www.`, so copies of the site on other hosts are not counted (left out when
  the site URL is `localhost`). Umami sets no cookies and sends its requests
  without credentials.
- The CSP adds the script's origin to `script-src` and `connect-src`. The
  tracker posts events to `api/send` beside the script (for example
  `https://stats.example.com/api/send`); an Umami server built with a
  different `COLLECT_API_HOST` is not supported by this CSP.
- Umami records the page URL including its query string (so UTM campaign
  parameters work), the page title and the referrer.
- Page views are counted by Umami itself, including client-side navigation.
- Custom events, sent with `window.umami.track` (every call is a no-op when the
  tracker is missing, blocked or failing):
  - `contact-form-sent`: the CMS accepted a contact form message. No form
    content, name or email is sent.
  - `cta-click` with `label`: a click on a call-to-action link (hero buttons,
    CTA blocks, the header button). Components mark these with
    `data-cta="<button label>"`.
  - `outbound-link` with `host`: a click (or middle-click) on a link to another
    site; only the destination host is sent, never the path or query.

Before enabling it, update the site's privacy policy to describe the analytics.
The code is in `utils/umami.ts` and `plugins/umami.ts`; tests in
`tests/umami.test.mjs` and `tests/security-headers.test.mjs`.
