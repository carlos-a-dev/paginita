// The site logo is drawn small (header and footer) but is usually uploaded
// large, so it goes through the site's image resizer instead of being sent as
// uploaded.

// The box the logo is drawn in, in CSS pixels (the <img> width and height).
export const LOGO_BOX = 60

// Screen densities a resized logo is offered in, so it stays sharp on phones.
export const LOGO_DENSITIES = [1, 2, 3]

// Only PNG and JPEG files uploaded to the CMS itself are resized. An SVG is
// small and sharp at any size already; GIF, WebP and AVIF may be animated,
// which resizing would stop; and a file kept on another host (a storage
// service) is outside what the resizer is allowed to fetch.
export function isResizableLogo(src?: string | null): boolean {
  return /^\/strapi\/uploads\/[^?#]+\.(?:png|jpe?g)$/i.test(src ?? '')
}

// The srcset for a resized logo: one address per screen density.
export function logoSrcset(urlForBox: (box: number) => string): string {
  return LOGO_DENSITIES.map(density => `${urlForBox(LOGO_BOX * density)} ${density}x`).join(', ')
}
