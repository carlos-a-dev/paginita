import { safeUmamiSettings, trackUmamiEvent, umamiClickEvents, umamiDomains } from '~/utils/umami'

// Optional Umami analytics: adds the tracker script when both settings are set
// (see .env.example) and reports CTA and outbound-link clicks. Umami sets no
// cookies; data-do-not-track makes it respect the browser's Do Not Track.
export default defineNuxtPlugin(() => {
  const config = useRuntimeConfig().public
  const settings = safeUmamiSettings(config.umamiSrc, config.umamiWebsiteId)
  if (!settings) return

  const domains = umamiDomains(config.siteUrl)
  useHead({
    script: [{
      'key': 'umami',
      'src': settings.src,
      'defer': true,
      'data-website-id': settings.websiteId,
      'data-do-not-track': 'true',
      // In-page anchors (#main-content) are not separate page views.
      'data-exclude-hash': 'true',
      ...(domains ? { 'data-domains': domains } : {}),
    }],
  })

  if (import.meta.client) {
    const onClick = (event: MouseEvent) => {
      if (event.type === 'auxclick' && event.button !== 1) return
      const target = event.target instanceof Element ? event.target.closest('a[href], [data-cta]') : null
      if (!target) return
      const events = umamiClickEvents({
        href: target instanceof HTMLAnchorElement ? target.href : null,
        cta: target.getAttribute('data-cta'),
      }, window.location.href)
      for (const [name, data] of events) trackUmamiEvent(name, data)
    }
    // Passive listeners: tracking never delays or changes navigation.
    document.addEventListener('click', onClick, { capture: true, passive: true })
    document.addEventListener('auxclick', onClick, { capture: true, passive: true })
  }
})
