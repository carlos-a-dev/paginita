<template>
  <q-header
    class="site-header"
    :class="$q.dark.isActive ? 'text-white' : 'text-dark'"
    height-hint="88"
  >
    <a
      href="#main-content"
      class="skip-link"
    >Skip to content</a>
    <q-toolbar class="site-toolbar">
      <NuxtLink
        to="/"
        class="site-brand"
        :aria-label="`${globalSettings?.siteName} home`"
      >
        <q-avatar size="46px"><app-logo /></q-avatar>
        <!-- eslint-disable vue/no-v-html -->
        <span
          class="site-brand-name"
          v-html="sanitizeCmsHtml(globalSettings?.siteNameStyled || '')"
        />
        <!-- eslint-enable vue/no-v-html -->
      </NuxtLink>

      <app-nav-links
        class="desktop-navigation gt-sm"
        :primary="4"
      />

      <div class="site-header-actions">
        <app-dark-btn />
        <NuxtLink
          v-if="navigation?.cta"
          :to="navigation.cta.url"
          :data-cta="navigation.cta.label"
          class="site-btn site-btn-dark header-cta gt-sm"
        >
          {{ navigation.cta.label }}
        </NuxtLink>
      </div>
    </q-toolbar>
  </q-header>
</template>

<script setup lang="ts">
import { sanitizeCmsHtml } from '~/utils/sanitizeCmsHtml'

const { globalSettings } = useGlobalSettings()
const { data: navigation } = useNavigation()
</script>
