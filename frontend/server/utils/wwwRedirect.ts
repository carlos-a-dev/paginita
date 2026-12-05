// Where to send a request for www.<site host>, or null when it is not one.
// Only the request's path and query are kept, set on the site's own origin, so
// the target always stays on the site: a path such as `//evil.example/x` must
// not be read as a protocol-relative URL pointing at another host.
export function wwwRedirectLocation(siteUrl: string, host: string, requestUrl: string): string | null {
  const site = new URL(siteUrl)
  if (host.toLowerCase() !== `www.${site.host}`) return null
  const request = new URL(requestUrl, site.origin)
  const target = new URL(site.origin)
  target.pathname = request.pathname
  target.search = request.search
  return target.href
}
