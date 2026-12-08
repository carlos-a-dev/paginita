import { createCodeHighlighter, HIGHLIGHT_JS_MODULE, type Highlighter } from '~/utils/codeHighlighter'

// One for the whole app. On the server it is shared by all requests, which is
// fine: it holds a library, nothing about a visitor.
const codeHighlighter = createCodeHighlighter({
  // A dynamic import, so highlight.js gets a file of its own that browsers
  // fetch only when it is asked for (see utils/codeHighlighter.ts).
  load: () => import('~/utils/lazy/highlightJs').then(module => module.default).catch((error) => {
    // In a browser the page simply shows its code plain. On the server it
    // would send every page that way without anybody noticing: say so.
    if (import.meta.server) console.error('highlight.js could not be loaded: code is sent without syntax colours.', error)
    throw error
  }),
  holder: shallowRef<Highlighter | null>(null),
  // Server: a page that renders code lists the highlight.js module among the
  // modules it used, as Vue components do. Nuxt then has the page preload that
  // file with its other scripts, so the browser does not wait for it later.
  onUse: () => {
    if (!import.meta.server) return
    const ssrContext = tryUseNuxtApp()?.ssrContext
    if (ssrContext) (ssrContext.modules ??= new Set()).add(HIGHLIGHT_JS_MODULE)
  },
})

export const useCodeHighlighter = () => codeHighlighter
