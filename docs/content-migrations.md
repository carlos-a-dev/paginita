# Changing CMS content with a script

Use a one-off script when many pages or fields must change together (for
example moving pages onto new blocks after a redesign). Small edits belong in
the Strapi admin.

## Approach

Load Strapi in a plain Node process and use the **document service**
(`strapi.documents(uid)`). It handles components, dynamic zones, drafts and
publishing the same way the admin does. Avoid raw SQL: component link tables
and draft/published rows are easy to get wrong.

## Template

Save as `backend/<name>.js` (outside `src/`), run from `backend/`:
`node <name>.js --dry-run`, then `node <name>.js`. Delete it afterwards; keep
it out of git when it contains site content.

```js
const { createStrapi, compileStrapi } = require('@strapi/strapi')

const DRY = process.argv.includes('--dry-run')

async function main() {
  const app = await createStrapi(await compileStrapi()).load()
  app.log.level = 'warn'
  try {
    const pages = app.documents('api::page.page')
    // `populate: '*'` is one level deep: list each block type you need to read.
    const deep = { populate: { data: { populate: '*' } } }
    const page = await pages.findFirst({
      filters: { slug: 'about' },
      status: 'draft',
      populate: { body: { on: { 'f.hero': deep, 'f.content': deep } } },
    })
    if (!page) throw new Error('page not found')

    const body = [
      { __component: 'f.hero', visible: true, data: { variant: 'intro', title: 'About us' } },
      // ...keep or rebuild the other blocks; media fields take the file id.
    ]

    if (DRY) {
      console.log('would set', page.documentId, body.map(b => b.__component))
      return
    }
    await pages.update({ documentId: page.documentId, data: { body, layout: 'home' } })
    await pages.publish({ documentId: page.documentId })
    console.log('updated and published')
  }
  finally {
    await app.destroy()
  }
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1) })
```

Notes:
- Updating a dynamic zone replaces the whole list: include every block the
  page should keep. Read existing values (e.g. a hero image id, FAQ items)
  from the draft first, and fail loudly when something you expected to copy
  didn't load.
- Single types without draft/publish (e.g. navigation) have no `publish()`;
  guard with `typeof docs.publish === 'function'`.
- `findFirst(... populate: { body: { on: {...} } })` only returns the block
  types listed in `on`.

## Running it on production

1. Test the script on a local copy first (`backend/.tmp/data.db`; copy it
   aside and restore it afterwards).
2. Back up: `ops/backup-db.sh pre-<what>` and confirm "Backup written".
3. Copy the script to the server's `backend/`, run `--dry-run`, read the output.
4. Stop the backend (`pm2 stop paginita-backend`), run the script, start it
   again (`pm2 start paginita-backend`), wait for `/api/global` to answer 200.
5. Delete the script on the server; check the pages and run `tools/qa`.
6. If page dates matter for search engines, the document service updates
   `updatedAt` (used for the sitemap's `lastmod`); run `ops/indexnow.sh`.
