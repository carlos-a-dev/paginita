# Adding a page block

Pages are a `body` dynamic zone of blocks. Each block is a pair of Strapi
components plus one Vue component. Example: a block called `gallery`.

## 1. Backend schema

Create three things in `backend/src/components/`:

- `data/gallery.json`: the block's content fields (`collectionName:
  components_data_galleries`). Repeatable sub-items go in a `shared/*.json`
  component referenced from here.
- `f/gallery.json`: the wrapper, same shape as the other `f/*.json` files:
  `visible` (boolean, default true), `data` (component `data.gallery`,
  required) and `props` (component `props.q-card`).
- Add `"f.gallery"` to the `body` components in
  `backend/src/api/page/content-types/page/schema.json`.

Rules:
- New enumeration fields (tones, variants, styles) are **optional** with a
  default. Existing rows read NULL; the frontend treats NULL as the default.
- Long text that can exceed 255 characters is `text`/`richtext`, not `string`.
- Regenerate and commit types: `cd backend && pnpm strapi ts:generate-types`.

Strapi creates the tables when it starts; no migration file is needed.

## 2. Frontend

- `frontend/components/F/Gallery.vue`: the name is the PascalCase of
  `f.gallery`; `Component/Renderer.vue` resolves it automatically. Props:
  `defineProps<{ data: GalleryData }>()`; add the type to
  `frontend/types/strapi/blocks.ts`.
- Wrap section blocks in `<app-section :tone="data.tone">` to get the
  full-width band, container and tone (default / muted / dark).
- Use the shared building blocks where they fit: `.eyebrow`,
  `.section-title`, `.section-header`, `.section-lead`, `.split`,
  `<app-highlights>` (icon facts, link cards, big-number facts), `.card-grid`,
  `.site-btn site-btn-primary`. Styles live in `assets/styles/main.scss`.
- Markdown fields: render with `useCmsHtml()` (sanitized) and `v-html`.
  Do it inside a `computed` and without `v-once`: code in the text is coloured
  by a library that may arrive after the first render
  ([page weight](page-weight.md)).
- Headings: the page has one H1 (hero or markdown `# `); blocks use H2 for
  their title and H3 below it.
- Add the block to `composables/usePage.ts` under `populate.body.on`
  (`'f.gallery': componentPopulate`, or a deeper populate for nested media).
- If the block should appear in structured data (like FAQ or services), add a
  builder in `utils/seo.ts` with a test, and inject it with `useHead`.

## 3. Check it

- Local: `./paginita_dev.sh`, add the block to a page in the admin, look at
  it in light and dark mode and at phone width.
- `cd frontend && npx eslint . && npx nuxi typecheck && node --test tests/*.test.mjs`
- `tools/qa`: `BASE=http://localhost:3000 PAGES=",<slug>" pnpm check`.
