<template>
  <q-layout view="lHh Lpr lFf">
    <q-page-container>
      <q-page class="error-page row justify-center items-center text-center">
        <div class="error-content column items-center q-pa-md">
          <q-icon
            :name="errorIcon"
            :color="text.notFound ? 'info' : 'negative'"
            size="7rem"
            class="q-mb-lg"
            aria-hidden="true"
          />

          <p
            class="error-code text-h2 text-weight-light q-mb-sm"
            :class="{ 'error-code--failure': !text.notFound }"
          >
            {{ text.statusCode }}
          </p>

          <h1 class="error-heading text-h4 text-weight-bold q-mt-none q-mb-sm">
            {{ text.heading }}
          </h1>

          <p class="error-message text-h6 text-weight-regular q-mb-xl">
            {{ text.message }}
          </p>

          <div
            v-if="hasDetails"
            v-show="showDetails"
            id="error-details"
            class="error-details q-mb-lg text-left"
          >
            <h2 class="error-details-heading">
              Technical details
            </h2>
            <pre>{{ details }}</pre>
          </div>

          <a
            href="/"
            class="site-btn site-btn-primary"
            @click="goHome"
          >
            <q-icon
              name="fas fa-home"
              aria-hidden="true"
            />
            Go to Homepage
          </a>

          <p class="error-help q-mt-lg q-mb-none">
            <template v-if="hasDetails">
              If you think this is a mistake, you can <button
                type="button"
                class="error-details-toggle"
                aria-controls="error-details"
                :aria-expanded="showDetails ? 'true' : 'false'"
                @click="showDetails = !showDetails"
              >
                view details
              </button> or contact support.
            </template>
            <template v-else>
              If you think this is a mistake, please contact support.
            </template>
          </p>
        </div>
      </q-page>
    </q-page-container>
  </q-layout>
</template>

<script setup lang="ts">
import { errorPageText } from '~/utils/errorPage'

const props = defineProps({
  error: Object as () => ({ statusCode: number, message?: string, statusMessage?: string, data?: unknown }),
})
// A plain click clears the error in place; a modified click (new tab, new
// window) is left to the browser, which opens / like any link.
const goHome = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  clearError({ redirect: '/' })
}
const showDetails = ref(false)

const text = computed(() => errorPageText(props.error))
const hasDetails = computed(() => props.error?.data !== undefined && props.error?.data !== null)
const details = computed(() => JSON.stringify(props.error?.data, null, 2))

const errorIcon = computed(() => {
  if (text.value.notFound) return 'fas fa-map-signs'
  if (text.value.statusCode >= 500) return 'fas fa-cogs'
  return 'fas fa-exclamation-triangle'
})

useSeoMeta({
  title: () => text.value.title,
  description: () => `An error occurred: ${text.value.message}`,
  robots: 'noindex, nofollow',
})

const { themeStyle, darkMode } = useTheme()
useQuasar().dark.set(darkMode.value)

if (themeStyle) {
  useHead({
    style: [
      {
        textContent: themeStyle,
        tagPosition: 'bodyOpen',
        tagPriority: 1,
      },
    ],
  })
}
</script>

<style scoped>
.error-page {
  min-height: 100vh;
}
.error-content {
  width: 100%;
  max-width: 500px;
}
/* Large text (60px): needs 3:1. The logo blue is below that on the light background. */
.error-code {
  color: var(--site-muted);
  line-height: 1.1;
}
.error-code--failure {
  color: var(--site-accent);
}
.error-heading {
  color: var(--site-ink);
  line-height: 1.25;
}
.error-message,
.error-help {
  color: var(--site-muted);
}
.error-help {
  font-size: 0.875rem;
}
.error-details-toggle {
  padding: 0;
  border: 0;
  background: none;
  color: var(--site-link);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.error-details-toggle:hover {
  text-decoration-thickness: 2px;
}
.error-details {
  width: 100%;
  padding: 16px;
  border: 1px solid var(--site-border-strong);
  border-radius: 8px;
  background: var(--site-tint-red);
  color: var(--site-ink);
}
.error-details-heading {
  margin: 0 0 8px;
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.4;
}
pre {
  margin: 0;
  font-size: 0.85em;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
