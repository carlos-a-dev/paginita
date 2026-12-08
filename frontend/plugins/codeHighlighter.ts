// Decides when highlight.js is loaded before the first render (see
// utils/codeHighlighter.ts for why it is not simply part of every page).
export default defineNuxtPlugin(async () => {
  // Server: always, so pages are sent with their code already coloured.
  // Browser: only when the page it received has code, and before Vue takes the
  // page over, so that it renders the same HTML the server sent.
  // A page reached later by an in-site link loads it when its code is rendered.
  // It does not wait for ever: after a few seconds the page starts without it
  // and the code is coloured when the file arrives.
  if (import.meta.server) {
    await useCodeHighlighter().ensureLoaded()
  }
  else if (document.querySelector('code')) {
    await Promise.race([
      useCodeHighlighter().ensureLoaded(),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ])
  }
})
