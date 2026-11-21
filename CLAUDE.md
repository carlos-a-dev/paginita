# Paginita

A small CMS for business websites: **Nuxt 4 + Quasar frontend** (`frontend/`)
rendering pages built in a **Strapi 5 backend** (`backend/`, SQLite). One
checkout serves one site; production runs both apps under PM2 behind nginx.
Site-specific operating notes (servers, credentials locations, open tasks) are
in `CLAUDE.local.md` when present: it is git-ignored, read it first.

This repository is public. Never commit secrets, `.env` files, server
addresses, database files, or personal data from contact messages.

## Commands

Use the Node in `.nvmrc` (24.21.0) and pnpm 10.12.1. If `node -v` shows an
older system Node, prepend it: `export PATH=$HOME/.nvm/versions/node/v24.21.0/bin:$PATH`.

| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` (root) |
| Dev, both apps | `./paginita_dev.sh` (Strapi on :1337, Nuxt on :3000) |
| Frontend tests | `cd frontend && node --test tests/*.test.mjs` |
| Frontend lint / types | `cd frontend && npx eslint . && npx nuxi typecheck` |
| Backend tests | `cd backend && node --test tests/*.cjs` |
| Backend types | `cd backend && npx tsc -p tsconfig.json --noEmit` (admin: `-p src/admin/tsconfig.json`; ignore `vite.config.example.ts`) |
| Strapi types after schema edits | `cd backend && pnpm strapi ts:generate-types` (commit `types/generated/*`) |
| Builds | `cd backend && pnpm build` (includes the admin panel), `cd frontend && npx nuxi build` |
| Browser QA (a11y, keyboard, screenshots) | see `tools/qa/README.md` |

Tests transpile single TS files into a `vm` context with `typescript`; ES5
output quirks matter (use `Array.from(new Set(...))`, not spread), and globals
like `Buffer` must be passed into the context explicitly.

## How the site is built

- **Pages** (`api::page.page`) have a `slug`, `layout` (`default` = boxed
  long-form, `home` = full-width section bands), `seo`, and a `body` dynamic
  zone of blocks. `frontend/pages/[...slug].vue` renders them; it adds a hidden
  H1 from the SEO title when no block provides one.
- **Blocks**: each `f.<name>` component (backend `src/components/f/`) wraps a
  `data.<name>` component plus optional `props` (`props.q-card`). The frontend
  renders `f.<name>` with `components/F/<Name>.vue` via `Component/Renderer.vue`.
  Current blocks: hero (variants overlay/split/intro), content (markdown),
  split, cards, quote, cta, service-list, faq, contact-form, about.
  Section blocks wrap themselves in `App/Section.vue` with a `tone`
  (default / muted / dark). How to add one: `docs/content-blocks.md`.
- **Data loading**: `composables/usePage.ts` populates each block type
  explicitly under `populate.body.on`; a new block must be added there.
  Global settings (`composables/globalSettings.ts`), navigation
  (`useNavigation`), services and social links load separately.
- **Markdown from the CMS** is rendered with `useMarkdown`/`useCmsHtml` and
  always passed through `sanitizeCmsHtml`. Keep it that way.
- **SEO/AI**: `utils/seo.ts` builds Organization/WebSite/WebPage JSON-LD from
  Global Settings → Organization; FAQ and services blocks add their own
  JSON-LD. Server routes generate `sitemap.xml`, `robots.txt` (optional AI
  training block), `llms.txt`, `/.well-known/security.txt` and the IndexNow key.
- **Contact form**: `F/ContactForm.vue` → `POST /api/contact-messages`. The
  backend controller rate-limits, validates, checks a signed form token
  (`/api/contact-token` on the site, secret shared by both apps) and drops spam
  silently (`backend/src/utils/contact-submission.ts`). Saved messages trigger a
  notification email (`utils/contact-email.ts`). Admins can (re)send from
  Strapi: custom document/bulk actions in `backend/src/admin/` call admin-only
  routes registered in `src/utils/contact-delivery-route.ts`.
- **Email** goes through Strapi's email plugin: SendGrid by default, or SMTP
  with `EMAIL_PROVIDER=smtp` (see `backend/.env.example`).

## Conventions

- **Accessibility is a requirement** (WCAG 2.1 AA). Every page keeps one H1
  and ordered headings; real `<a>`/`<button>`/labelled inputs; visible focus.
  White on the brand blue is only ~3:1, so primary buttons use **bold 19px**
  labels (large text). Text links use `--site-link`. Run `tools/qa` checks on
  every page in light and dark mode after visual changes.
- Style with the CSS custom properties at the top of
  `frontend/assets/styles/main.scss` (`--site-*`); dark mode overrides them on
  `body.body--dark`. Avoid hard-coded colours in components.
- Keep CMS content editable: prefer new block fields over hard-coded copy, and
  make new enum fields optional (existing rows hold NULL; treat it as default).
- Copy changes on the live site: use the site's own wording; don't invent
  claims, numbers or testimonials. Ask when wording is a business decision.
- Commit messages: conventional style (`feat(scope): …`, `fix: …`), body
  explaining why.

## Gotchas (learned the hard way)

- **PM2 does not load `frontend/.env` at runtime.** Nuxt only sees those values
  at build time, so runtime config that must come from `.env` is read with
  `process.env.X` in `nuxt.config.ts` (see `siteUrl`, `blockAiTraining`).
  Changing such a value needs a rebuild/deploy, not just a restart. The
  backend (Strapi) does load `backend/.env` at startup.
- Strapi forces routes under `src/api/*/routes` to the public content API. For
  admin-only endpoints register them with
  `strapi.server.routes({ type: 'admin', ... })` (in `src/index.ts` register)
  and check `ctx.state.userAbility`.
- Content-manager admin extensions: hooks run inside action components;
  refresh lists by dispatching `adminApi/invalidateTags` with
  `{ type: 'Document', id: '<uid>_LIST' }` (needs `react-redux`).
- Populating dynamic zones: `populate[body][populate]=*` is only one level deep
  and drops nested media/components. Use `on: { 'f.x': { populate: { data: { populate: '*' } } } }`,
  and note that `on` only returns the listed component types.
- The SendGrid provider calls `send(msg, false, callback)`; test doubles must
  honour the callback or Strapi crashes on an unhandled rejection.
- Never use `pkill -f <pattern>` / `pgrep -f` where the pattern also appears in
  your own command line: it kills your own shell. Match on the program, e.g.
  `ps -eo pid,args | awk '$2 ~ /node$/ && /strapi/ {print $1}' | xargs -r kill`.
- `ops/backup-db.sh <label>` only accepts `[A-Za-z0-9_-]` (no dots). In a
  pipeline, check the script's own exit status and its "Backup written" line
  before continuing; don't rely on `| tail`.
- The local `backend/.tmp/data.db` is an old, scrubbed copy: content, theme
  colours and pages differ from production. Treat local contrast or content
  findings as provisional until checked on the live site.

## Working on production

- Deploys: pushing `main` is deployed automatically by a cron job running
  `deploy.sh`, so **pushing is deploying**: commit locally and ask before
  pushing. Once approved, ship with `ops/ship.sh`: it pushes `main` and deploys
  immediately (`ops/deploy-now.sh`), then verify the live site. The target is
  `git config paginita.deployRemote` (local, never committed).
- Before changing CMS data or the schema on production, take a backup with
  `ops/backup-db.sh <label>` and confirm it succeeded.
- Content migrations: write a one-off Strapi script using the document service
  (`docs/content-migrations.md`), run `--dry-run` first, stop the backend while
  it runs, and keep the script out of the repo if it holds site content.
- Never send real emails or create real contact messages to test; stub the
  email transport or use a local SMTP catcher.
- Root/sudo actions are done by the site owner: prepare the exact command and
  hand it over instead of working around permission prompts.

## More documentation

- `README.md`: setup, deployment, backups, IndexNow.
- `docs/content-blocks.md`, `docs/content-migrations.md`: how-tos.
- `docs/contact-abuse-protection.md`, `docs/contact-data-policy.md`,
  `docs/browser-security.md`, `docs/seo-audit.md`,
  `docs/privacy-policy-template.md`, `docs/privacy-notice-release.md`.
