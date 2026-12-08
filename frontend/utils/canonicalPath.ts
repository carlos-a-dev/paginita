// Backslashes and control characters: browsers read `/\host` as `//host` and
// drop tabs and line breaks from an address before reading it.
const unsafe = /[\\\p{Cc}]/u

/**
 * The one address a page is served at. Given the path of a route, returns the
 * path to redirect to, or null when the path is fine as it is.
 *
 * - Trailing slashes are dropped: `/about/` -> `/about`.
 * - `/index` is the home page's CMS slug, not a second home page: -> `/`.
 *
 * Paths with an empty segment before the end (`//host/`, `/a//b/`), a
 * backslash or a control character are left alone and answer as they did
 * without this rule: a redirect built from them could point to another site,
 * because a browser reads `//host` as a host name. A result always starts
 * with one single slash and is itself canonical.
 */
export function canonicalPagePath(path: string): string | null {
  if (!path.startsWith('/') || unsafe.test(path)) return null
  const trimmed = path.replace(/\/+$/, '')
  if (trimmed.includes('//')) return null
  const canonical = trimmed === '/index' ? '/' : trimmed
  // '' is what is left of `//` and `///`: not a page address, no redirect.
  return canonical === path || canonical === '' ? null : canonical
}
