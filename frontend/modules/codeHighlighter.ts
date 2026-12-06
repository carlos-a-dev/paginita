import { defineNuxtModule } from 'nuxt/kit'
import { dropHighlighterPrefetch } from '../utils/codeHighlighter'

// Build-time half of loading highlight.js only on pages that show code
// (utils/codeHighlighter.ts): keeps Nuxt from hinting every page to download
// it ahead of time. Nuxt loads the modules in this folder by itself.
export default defineNuxtModule({
  meta: { name: 'code-highlighter' },
  setup(_options, nuxt) {
    nuxt.hook('build:manifest', (manifest) => {
      // The development server has no such list of files to mark.
      if (!dropHighlighterPrefetch(manifest) && !nuxt.options.dev) {
        console.warn('highlight.js is not a separate file in this build: check that pages without code still do not download it.')
      }
    })
  },
})
