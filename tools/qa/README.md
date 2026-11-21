# QA checks

Browser checks for a running Paginita site (local or production). They live
outside the pnpm workspace so deploys never install Playwright on the server.

```bash
cd tools/qa
pnpm install --ignore-workspace
pnpm run install-browser          # once: downloads Chromium for Playwright
```

| Command | What it checks |
|---|---|
| `BASE=https://example.com pnpm a11y` | axe-core WCAG 2.1 A/AA + best practices, every page, desktop/mobile, light/dark |
| `BASE=https://example.com pnpm keyboard` | Tab order: invisible or unnamed focus targets, missing focus indicator |
| `BASE=https://example.com pnpm screenshots` | Full-page screenshots into `output/` |
| `BASE=https://example.com pnpm check` | `a11y` then `keyboard`; exits 1 on any finding |

Pages come from `BASE/sitemap.xml`. Set `PAGES` to choose them instead:
`PAGES=",about,contact"` tests `/`, `/about` and `/contact`. A local site's
sitemap can be empty when its CMS pages have absolute canonical URLs for the
production domain, so set `PAGES` when testing locally.

Notes:
- The scripts set the `dark-mode` cookie to test both themes, and bypass the
  page's CSP so axe can be injected.
- A local CMS copy may have older content or theme colours than production;
  confirm contrast findings against production before acting on them.
- `keyboard` reports a link named only by an image's alt text correctly; if a
  new false positive appears, check the element in the browser first.
