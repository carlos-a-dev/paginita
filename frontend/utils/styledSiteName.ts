// One HTML tag or comment. Quoted attribute values may contain ">".
const tagPattern = /(<!--[\s\S]*?-->|<(?:[^>"']|"[^"]*"|'[^']*')*>)/

// markdown-it escapes these characters in text, so the site name is looked for in this form.
const escapeText = (text: string) => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

// Replaces the plain site name with its styled HTML in the text of rendered markdown,
// never inside tags or their attributes (alt, title, href...), where markup would be
// broken or shown as text.
export function styleSiteName(html: string, siteName: string, styledSiteName: string): string {
  if (!siteName) return html
  const name = escapeText(siteName)
  // split with a capture group: even indexes are text, odd indexes are tags.
  return html
    .split(tagPattern)
    .map((part, index) => (index % 2 === 0 ? part.split(name).join(styledSiteName) : part))
    .join('')
}
