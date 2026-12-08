// highlight.js with all its languages, behind a module of the app's own. It is
// only ever imported dynamically (composables/useCodeHighlighter.ts), so the
// build gives it a file of its own, listed under this module's path: the name
// the server uses to have pages with code preload that file
// (HIGHLIGHT_JS_MODULE in utils/codeHighlighter.ts).
//
// It sits in a subfolder on purpose. Nuxt makes everything directly in utils/
// available everywhere without an import; a module there could be used by name
// in any component, which would quietly put the library back into every page.
export { default } from 'highlight.js'
