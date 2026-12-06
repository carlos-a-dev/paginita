# Page weight

What the site does so that a first visit downloads little, and what to keep in
mind when changing it. On a page with a hero image and a few sections these
three measures took a first visit from about 1 MB to about 0.6 MB, and the
JavaScript the browser has to read from about 1.6 MB to about 0.75 MB.

## Syntax colours are loaded only where there is code

Code in CMS text (fenced blocks and inline code in Markdown) is coloured with
highlight.js. With all its languages it is about 300 KB compressed, more than
the rest of a page's scripts together, and most pages show no code. So it is
not part of the scripts every page loads:

- **The server always has it.** Pages are sent with their code already
  coloured, exactly as before.
- **A browser downloads it only for a page with code.** A page that is opened
  directly preloads it together with its other scripts (the server notes that
  the page rendered code). A page reached by an in-site link asks for it when
  its code is rendered: for a moment the code is shown plain, then coloured.
- **If the download fails or is slow**, the page works without it: code is
  shown plain (and escaped), and is coloured if and when the library arrives.
  A page opened directly waits at most 3 seconds for it before it becomes
  interactive.
- **Any code counts, also one inline `word` in backticks.** Inline code is
  coloured too, so a page with a single backtick pair in any CMS text is a
  page with code and downloads the library.
- **No page prefetches it.** Nuxt normally hints browsers to fetch, in idle
  time, every file a page might need later; the local module
  `frontend/modules/codeHighlighter.ts` switches that hint off for this file.
  If a build ever stops giving highlight.js a file of its own, that module
  prints a warning during `nuxt build`.

Where it lives:

| File | Role |
|---|---|
| `frontend/utils/codeHighlighter.ts` | The stand-in the Markdown renderer talks to; loads the library on demand |
| `frontend/utils/lazy/highlightJs.ts` | The only place that imports highlight.js; only ever imported dynamically |
| `frontend/composables/useCodeHighlighter.ts` | The app's single instance |
| `frontend/plugins/codeHighlighter.ts` | Loads it before the first render: always on the server, in the browser only when the page has code |
| `frontend/modules/codeHighlighter.ts` | Build step: no prefetch hint |

When you change this area:

- Do not import `highlight.js` or `markdown-it-highlightjs` (the full entry)
  anywhere else: either one puts the whole library back into every page.
  `frontend/tests/code-highlighter.test.mjs` fails if that happens.
- Keep the wrapper in `utils/lazy/`. Nuxt makes every module directly in
  `utils/` usable by name without an import, and using it by name is a normal
  import of the whole library.
- The server names the wrapper by its path (`HIGHLIGHT_JS_MODULE`) so that
  pages with code preload the file. If the wrapper is moved, change that
  constant too; the tests check that the two agree.
- Render Markdown inside a `computed` (as `useCmsHtml()` users do) and do not
  put `v-once` on its element. The text is rendered again when the library
  arrives; a value computed once in `setup`, or a `v-once`, would leave code
  plain after an in-site navigation.

To check a site (replace the host): list the scripts a page without code asks
for, with their sizes. The largest should be about 200 KB; a file of 900 KB
or more means highlight.js is back on every page.

```bash
curl -s https://example.com/ | grep -o '/_nuxt/[^"]*\.js' | sort -u |
  while read -r file; do curl -s -o /dev/null -w "%{size_download} $file\n" "https://example.com$file"; done |
  sort -n | tail -3
```

## The logo is sent at the size it is shown

The header and footer logo is drawn in a box of at most 60 pixels, but logos
are usually uploaded much larger. `frontend/components/App/Logo.vue` therefore
sends it through the site's image resizer (`/_ipx/...`) as WebP, fitted inside
60, 120 or 180 pixels depending on the screen's density, keeping its shape and
never enlarging it. A 1200-pixel PNG of 120 KB becomes 3 to 10 KB.

Only PNG and JPEG files uploaded to the CMS itself are resized
(`frontend/utils/siteLogo.ts`). These are sent as uploaded:

- SVG: already small, and sharp at any size.
- GIF, WebP, AVIF: may be animated, which resizing would stop.
- Files kept on another host (a storage service): the resizer only fetches
  from the CMS.

## Uploaded files are kept by browsers

The CMS serves uploaded files (`/uploads/...`) with a cache lifetime, so a
browser keeps images instead of asking for them again on every page. The
site's resized images (`/_ipx/...`) get the same lifetime, because the resizer
copies it from the file it fetched.

- Setting: `UPLOADS_CACHE_MAX_AGE` in `backend/.env`, in seconds. Unset or
  empty means one day (86400); `0` means "always ask again", which is what
  Strapi does by itself; a year is the most. A value that is not a whole
  number is ignored: the CMS logs a warning naming the setting at start and
  uses one day.
- It is read in `backend/config/plugins.ts` and handed to the upload plugin's
  file server.
- **"Replace media" keeps a file's address.** After replacing a file in the
  Media Library, visitors who already have the old one may see it until the
  lifetime is over. To change an image for everyone at once, upload it as a
  new file and select that one. This is why the default is a day and not a
  month.
- A proxy in front of the CMS that sets its own `Cache-Control` for
  `/uploads/` overrides this.

To check (replace host and file name):

```bash
curl -sI https://cms.example.com/uploads/<file> | grep -i cache-control      # max-age=86400
curl -sI 'https://example.com/_ipx/w_600/strapi/uploads/<file>' | grep -i cache-control
```

## Known heavier parts, left as they are

- The Material Icons font (about 130 KB): icon names are stored in CMS
  content, so the set of icons in use is not known at build time.
- Markdown rendering and sanitizing in the browser (about 75 KB compressed):
  pages reached by in-site links are rendered there.
