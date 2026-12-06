<template>
  <img
    v-if="logo"
    :src="logo.src"
    :srcset="logo.srcset"
    :alt="alt"
    :width="LOGO_BOX"
    :height="LOGO_BOX"
    class="fit site-logo"
  >
</template>

<script setup lang="ts">
import { LOGO_BOX, isResizableLogo, logoSrcset } from '~/utils/siteLogo'

// Decorative by default: the header and footer links already name the site, so
// an alt text here would be read twice. Pass alt when the logo stands alone.
withDefaults(defineProps<{ alt?: string }>(), { alt: '' })
const { globalSettings } = useGlobalSettings()
const image = useImage()

const logo = computed(() => {
  const uploaded = globalSettings.value?.siteLogo
  if (!uploaded) return null

  // As uploaded (see utils/siteLogo.ts for which files are left alone).
  if (!isResizableLogo(uploaded)) {
    return { src: useStrapiMedia(uploaded.replace(/^\/strapi/, '')), srcset: undefined }
  }

  // Resized to fit the box, keeping its shape and never enlarged. Logos have
  // hard edges, so the quality is set higher than for photos.
  const resized = (box: number) => image(uploaded, { width: box, height: box, fit: 'inside', format: 'webp', quality: 90 })
  return { src: resized(LOGO_BOX), srcset: logoSrcset(resized) }
})
</script>
