import markdownit from 'markdown-it'
import markdownItAttrs from 'markdown-it-attrs'
import markdownItHighlightjs from 'markdown-it-highlightjs/core'
import { useResponsiveImage } from '~/composables/useResponsiveImage'
import { sanitizeCmsHtml } from '~/utils/sanitizeCmsHtml'

export const useMarkdown = () => {
  const md = markdownit()

  md.use(markdownItAttrs, { allowedAttributes: ['class', 'id'] })

  // Syntax colours for code. The plugin's "core" entry does not bring
  // highlight.js with it: the app's code highlighter stands in and fetches it
  // only when code is rendered (utils/codeHighlighter.ts). The first three
  // options are what the plugin's full entry turns on by itself.
  // The plugin's published types lag markdown-it 14.3's stricter plugin
  // signature (the runtime contract is unchanged), so cast to the plugin type.
  md.use(markdownItHighlightjs as unknown as Parameters<typeof md.use>[0], {
    auto: true,
    code: true,
    ignoreIllegals: true,
    inline: true,
    hljs: useCodeHighlighter().hljs,
  })

  // Customize some renders
  // md.renderer.rules.paragraph_open = (tokens, idx, _options, _env, _self) => {
  //   const nextToken = tokens[idx + 1]

  //   if (
  //     nextToken
  //     && nextToken.type === 'inline'
  //     && nextToken.children
  //     && nextToken.children.some(child => child.type === 'text' && child.content.trim() !== '')
  //   ) {
  //   // If text content exists, render with class
  //     return '<p class="text-body1">'
  //   }

  //   // Otherwise, render normal <p> tag without class
  //   return '<p>'
  // }

  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    if (!token) return ''
    // Add a class depending on the heading level
    token.attrJoin('class', `text-${token.tag}`)
    return self.renderToken(tokens, idx, options)
  }

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    if (!token) return ''
    const src = token.attrGet('src')
    // markdown-it keeps alt text in the token's children; its default image
    // renderer copies it into the alt attribute, which this override must do too.
    const alt = self.renderInlineAsText(token.children ?? [], options, env)
    token.attrSet('alt', alt)

    if (src) {
      const { src: newSrc, srcset, sizes } = useResponsiveImage(String(src), alt)
      token.attrSet('src', newSrc ?? '')
      if (srcset) {
        token.attrSet('srcset', srcset)
      }
      if (sizes) {
        token.attrSet('sizes', sizes)
      }
    }
    return self.renderToken(tokens, idx, options)
  }

  return {
    md,
    render: (source: string) => sanitizeCmsHtml(md.render(source)),
  }
}
