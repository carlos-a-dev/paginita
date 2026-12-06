# Unpublished content and the public API

The site reads its pages from the CMS's content API (`/api/...`), which anyone
can call. Visitors must never get a page that is saved but not yet published.

## The rule

A request to the content API always gets **published** content, whatever its
query string says. `backend/src/utils/published-only.ts` enforces this for
every content type, for all reads made through Strapi's document service
(`strapi.documents()`), which is what the built-in API routes use.

Strapi alone does not: its content API takes `status` from the query string,
so `GET /api/pages?status=draft` returns the draft of every page to anyone who
may read pages, and an unknown value such as `status=x` does the same.

Drafts stay readable for:

- the admin panel (admin routes called with an administrator's login);
- code that runs outside a web request: scripts, content migrations, cron jobs;
- content API requests sent with an API token (Strapi admin, Settings, API
  Tokens). Use one for a preview feature. A token's own permissions still apply.

A visitor logged in through the users-permissions plugin is a visitor: they get
published content only.

The guard also drops the `publicationFilter` and `hasPublishedVersion` query
parameters for visitors, because they would tell which pages have unpublished
changes.

## For developers

- A controller that reads with `strapi.documents(...)` while answering a
  content API request gets published content, even when it asks for
  `status: 'draft'`. To read a draft there, require an API token.
- The guard does not see reads made with `strapi.db.query()`. Don't use it to
  read pages or other draft-and-publish content for a visitor; if you must,
  filter on `publishedAt` yourself.
- A request that Strapi does not mark as admin or content API (a route added
  straight to the server) is treated as a visitor's. So is an admin route
  declared without authentication (`auth: false`).
- The tests in `backend/tests/published-only.test.cjs` use a stand-in for
  Strapi. After a Strapi upgrade, check the real thing once, against a local
  CMS that has a page with unpublished changes:

  ```bash
  curl -g 'http://localhost:1337/api/pages?status=draft&fields[0]=slug&fields[1]=publishedAt'
  ```

  Every row must have a `publishedAt` date, and a page that was never
  published must be missing. Then open that page in the admin panel: the
  draft must still be there.
