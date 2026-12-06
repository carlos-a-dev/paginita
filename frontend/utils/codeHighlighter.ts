// Syntax colours for code in CMS text, without making every page pay for them.
//
// highlight.js with all its languages is about 290 KB compressed: more than
// the rest of a page's JavaScript together, and most pages show no code. So it
// is not part of the page's own scripts. The server always has it and sends
// code already coloured; a browser downloads it only when a page has code, and
// until it arrives the code is shown as plain text.

// The two highlight.js functions the Markdown renderer calls.
export interface Highlighter {
  highlight: (code: string, options: { language: string, ignoreIllegals?: boolean }) => { value: string }
  highlightAuto: (code: string) => { value: string }
}

export interface CodeHighlighterOptions {
  // Fetches highlight.js: a dynamic import in the app.
  load: () => Promise<Highlighter>
  // Where the fetched library is kept. In the app it is a Vue shallowRef, so
  // text that was rendered while it was empty is rendered again once it is set.
  holder: { value: Highlighter | null }
  // Called whenever code is rendered, coloured or not. The server uses it to
  // note that the page it is rendering needs highlight.js.
  onUse?: () => void
}

// The app module that wraps highlight.js (utils/lazy/highlightJs.ts), as the
// build's list of files names it: its path from the app's source folder.
export const HIGHLIGHT_JS_MODULE = 'utils/lazy/highlightJs.ts'

// The same characters markdown-it escapes in code it does not highlight.
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

export function escapeCode(code: string): string {
  return code.replace(/[&<>"]/g, character => HTML_ESCAPES[character] ?? character)
}

export function createCodeHighlighter({ load, holder, onUse }: CodeHighlighterOptions) {
  let pending: Promise<boolean> | null = null

  // Resolves to whether highlight.js is ready. Calls made while it is on its
  // way share one request; a failed request is forgotten, so a later call
  // tries again.
  function ensureLoaded(): Promise<boolean> {
    if (holder.value) return Promise.resolve(true)

    if (!pending) {
      const request: Promise<boolean> = Promise.resolve()
        .then(load)
        .then((highlighter) => {
          holder.value = highlighter
          return true
        })
        .catch(() => false)
        .then((ready) => {
          if (pending === request) pending = null
          return ready
        })
      pending = request
    }

    return pending
  }

  // Colours the code when highlight.js is here. When it is not, asks for it
  // and answers with the code as plain text, escaped, so the page is never
  // held up and never shows unescaped CMS text.
  function highlighted(code: string, run: (highlighter: Highlighter) => { value: string }): { value: string } {
    onUse?.()
    const highlighter = holder.value
    if (highlighter) return run(highlighter)

    void ensureLoaded()
    return { value: escapeCode(code) }
  }

  // Stands in for highlight.js in the Markdown renderer.
  const hljs: Highlighter = {
    highlight: (code, options) => highlighted(code, highlighter => highlighter.highlight(code, options)),
    highlightAuto: code => highlighted(code, highlighter => highlighter.highlightAuto(code)),
  }

  return { hljs, ensureLoaded, isLoaded: () => holder.value !== null }
}

// Build time (nuxt.config.ts). Nuxt hints browsers to download, in idle time,
// every file a page might import later. For highlight.js that hint would bring
// back on every page the download this file exists to avoid, so the entries
// for it in the build's list of files (the wrapper module, and the library if
// the build keeps it apart) are marked "do not prefetch". Returns how many
// entries it marked: 0 in a production build means highlight.js is no longer a
// file of its own and this needs another look.
export function dropHighlighterPrefetch(manifest: Record<string, { prefetch?: boolean }>): number {
  let marked = 0
  for (const [id, file] of Object.entries(manifest)) {
    const isHighlighter = id.replace(/\\/g, '/') === HIGHLIGHT_JS_MODULE || /[\\/]node_modules[\\/]highlight\.js[\\/]/.test(id)
    if (isHighlighter && file.prefetch) {
      file.prefetch = false
      marked++
    }
  }
  return marked
}
