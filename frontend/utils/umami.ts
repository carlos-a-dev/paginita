// Optional, cookieless Umami analytics (https://umami.is). Off unless both the
// script URL and the website ID are set; nothing here may break the page.

export interface UmamiSettings {
  /** Normalized script URL. */
  src: string
  websiteId: string
  /** Origin of the script; the tracker sends events to the same origin. */
  origin: string
}

export type UmamiEventData = Record<string, string>

const websiteIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const localHosts = ['localhost', '127.0.0.1', '[::1]']

// Returns null when either value is missing (analytics off). Throws on values
// that are set but unusable, so a bad build-time setting fails loudly.
export function umamiSettings(src?: string | null, websiteId?: string | null): UmamiSettings | null {
  const scriptUrl = String(src ?? '').trim()
  const id = String(websiteId ?? '').trim()
  if (!scriptUrl || !id) return null
  let url: URL
  try {
    url = new URL(scriptUrl)
  }
  catch {
    throw new Error('NUXT_PUBLIC_UMAMI_SRC must be the absolute URL of the Umami tracker script')
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && localHosts.includes(url.hostname))
  if (!secure || url.username || url.password || url.hash
    || !/^(?:[a-z\d.-]+|\[[a-f\d:]+\])$/i.test(url.hostname)) {
    throw new Error('NUXT_PUBLIC_UMAMI_SRC must be an https:// URL (http:// only for localhost) without credentials')
  }
  if (!websiteIdPattern.test(id)) {
    throw new Error('NUXT_PUBLIC_UMAMI_WEBSITE_ID must be the Umami website ID (a UUID)')
  }
  return { src: url.href, websiteId: id.toLowerCase(), origin: url.origin }
}

// Runtime variant: an unusable value turns analytics off instead of failing requests.
export function safeUmamiSettings(src?: string | null, websiteId?: string | null): UmamiSettings | null {
  try {
    return umamiSettings(src, websiteId)
  }
  catch {
    return null
  }
}

// The tracker's data-domains: the site host with and without www., so copies of
// the site on other hosts are not counted. Empty (no restriction) for local or
// unusable URLs, so a missing site URL never silently drops every visit.
export function umamiDomains(siteUrl?: string | null): string {
  try {
    const host = new URL(String(siteUrl ?? '')).hostname.toLowerCase()
    if (!host || localHosts.includes(host)) return ''
    const bare = host.replace(/^www\./, '')
    return [bare, `www.${bare}`].join(',')
  }
  catch {
    return ''
  }
}

// Short, single-line text for event data (Umami keeps at most 500 characters).
export function umamiLabel(text?: string | null): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')

// Destination host of a link that leaves the site, or null for same-site and
// non-web links (mailto:, tel:, javascript: ...). Never returns path or query.
export function outboundHost(href: string | null | undefined, pageUrl: string): string | null {
  if (!href) return null
  try {
    const page = new URL(pageUrl)
    const url = new URL(href, page)
    if (!['http:', 'https:'].includes(url.protocol)) return null
    if (bareHost(url.hostname) === bareHost(page.hostname)) return null
    return url.hostname.toLowerCase()
  }
  catch {
    return null
  }
}

// Events for a click on a link or button: a CTA (marked with data-cta="<label>")
// and/or a link that leaves the site.
export function umamiClickEvents(
  target: { href?: string | null, cta?: string | null },
  pageUrl: string,
): Array<[string, UmamiEventData]> {
  const events: Array<[string, UmamiEventData]> = []
  if (target.cta != null) {
    const label = umamiLabel(target.cta)
    if (label) events.push(['cta-click', { label }])
  }
  const host = outboundHost(target.href, pageUrl)
  if (host) events.push(['outbound-link', { host }])
  return events
}

interface UmamiTracker {
  track?: (name: string, data?: UmamiEventData) => unknown
}

// Sends an event through window.umami.track. A no-op when the tracker is absent
// (not configured, blocked, not loaded yet) and never throws.
export function trackUmamiEvent(name: string, data?: UmamiEventData, scope: unknown = globalThis): void {
  try {
    const umami = (scope as { umami?: UmamiTracker } | undefined)?.umami
    if (typeof umami?.track !== 'function') return
    const result = data ? umami.track(name, data) : umami.track(name)
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {})
    }
  }
  catch {
    // Analytics must never break the page.
  }
}
