import { canonicalPagePath } from '~/utils/canonicalPath'

// One address per page: `/about/` and `/index` go to `/about` and `/` instead
// of answering 404 or a second copy of the home page. On the server this is an
// HTTP 301; in the browser the visitor simply lands on the right address (one
// history entry, so Back returns to the page before). Global middleware runs
// before a page's own (`page-data`), which then runs for the new address only:
// when that page does not exist the answer is a plain 404, not a redirect to one.
//
// The query string and the fragment are kept. The router writes the query its
// own way (a space sent as `%20` comes out as `+`): same values.
export default defineNuxtRouteMiddleware((to) => {
  const path = canonicalPagePath(to.path)
  if (path) {
    return navigateTo({ path, query: to.query, hash: to.hash }, { redirectCode: 301 })
  }
})
