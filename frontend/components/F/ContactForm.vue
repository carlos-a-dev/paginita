<!-- eslint-disable vue/no-v-text-v-html-on-component vue/no-v-html -->
<template>
  <app-section
    id="contact"
    :tone="data?.tone"
    class="contact-section"
  >
    <div class="split contact-split">
      <div class="split-main contact-intro">
        <p
          v-if="data?.eyebrow"
          class="eyebrow"
        >
          {{ data.eyebrow }}
        </p>
        <div
          v-if="data?.header"
          class="cms-prose contact-header"
          v-html="header"
        />
        <app-highlights
          v-if="data?.details?.length"
          :items="data.details"
          :variant="data.details.some(item => item.text) ? 'cards' : 'inline'"
          class="contact-details"
        />
      </div>
      <div class="contact-card">
        <h2
          v-if="data?.formTitle"
          class="contact-form-title"
        >
          {{ data.formTitle }}
        </h2>
        <q-form
          ref="contactForm"
          greedy
          @submit.prevent="submitForm"
          @reset="onReset"
        >
          <div class="contact-fields">
            <q-input
              v-model="formData.name"
              outlined
              label="Name"
              name="name"
              aria-required="true"
              autocomplete="name"
              maxlength="100"
              :rules="[val => !!val || 'Name is required']"
              lazy-rules
            />
            <q-input
              v-model="lastName"
              type="text"
              autocomplete="off"
              label="Last Name"
              name="lastName"
              class="hidden"
              tabindex="-1"
              aria-hidden="true"
            />
            <q-input
              v-model="formData.email"
              outlined
              label="Email"
              name="email"
              aria-required="true"
              autocomplete="email"
              maxlength="254"
              type="email"
              :rules="[
                val => !!val || 'Email is required',
                val => /.+@.+\..+/.test(val) || 'Enter a valid email',
              ]"
              lazy-rules
            />
            <q-input
              v-model="formData.message"
              outlined
              label="Message"
              name="message"
              aria-required="true"
              type="textarea"
              placeholder="Tell us a little about your business and how we can help."
              :input-style="{ minHeight: '140px' }"
              :rules="[
                val => !!val || 'Message is required',
                val => val.length <= 500 || 'Message must be less than 500 characters',
                val => val.length > 20 || 'Message must be more than 20 characters',
              ]"
              counter
              maxlength="500"
            />
          </div>
          <p class="contact-note">
            All fields are required.
            Please do not include passwords, payment details, government identification numbers, or medical information.
            We use your details to respond to your inquiry.
            <template v-if="privacyPolicyPath">
              Read our <NuxtLink :to="privacyPolicyPath">Privacy Policy</NuxtLink>.
            </template>
          </p>
          <div class="contact-actions">
            <q-btn
              icon="send"
              label="Send message"
              color="primary"
              text-color="white"
              type="submit"
              class="full-width contact-submit"
              unelevated
              :loading="submitting"
            />
          </div>
          <!-- Both regions are always in the page, so screen readers announce what appears in them. -->
          <div
            ref="feedbackRegion"
            class="contact-feedback"
          >
            <div role="status">
              <p
                v-if="feedback?.kind === 'success'"
                class="contact-feedback-message contact-feedback-success"
              >
                <q-icon
                  name="check_circle"
                  aria-hidden="true"
                />
                <span>{{ feedback.text }}</span>
              </p>
            </div>
            <div role="alert">
              <p
                v-if="feedback?.kind === 'error'"
                class="contact-feedback-message contact-feedback-error"
              >
                <q-icon
                  name="error"
                  aria-hidden="true"
                />
                <span>
                  {{ feedback.text }}
                  <template v-if="feedback.offerEmail && contactEmail">
                    You can also email us at <a :href="`mailto:${contactEmail}`">{{ contactEmail }}</a>.
                  </template>
                </span>
              </p>
            </div>
          </div>
        </q-form>
      </div>
    </div>
  </app-section>
</template>

<script setup lang="ts">
import { ref } from 'vue'

import type { Highlight, Tone } from '~/types/strapi/blocks'
import { trackUmamiEvent } from '~/utils/umami'

const props = defineProps<{
  data?: {
    header?: string
    eyebrow?: string | null
    formTitle?: string | null
    details?: Highlight[]
    tone?: Tone
  }
}>()

const render = useCmsHtml()
const header = computed(() => render(props.data?.header))

const privacyPolicyPath = usePrivacyPolicy()
const contactForm = ref()
const formData = ref({
  name: '',
  email: '',
  phone: '',
  message: '',
})
const lastName = ref('')

// Anti-spam token from the site. The CMS drops a message whose token is only
// seconds old without telling the sender, so the token is fetched when the
// form appears, renewed when a long-open page is shown again, and a renewed
// token is not posted before it has aged (utils/contactFormToken.ts).
const formToken = createContactFormToken({
  fetchToken: async () => (await $fetch<{ token: string }>('/api/contact-token')).token,
})
function refreshFormToken() {
  if (document.visibilityState === 'visible') formToken.refreshIfStale()
}
onMounted(() => {
  formToken.formShown()
  document.addEventListener('visibilitychange', refreshFormToken)
})
onBeforeUnmount(() => document.removeEventListener('visibilitychange', refreshFormToken))
const submitting = ref(false)

// What happened to the last send, shown under the button until the next one
// (utils/contactFormFeedback.ts). It stays on screen: a notice that fades after
// a few seconds is easy to miss, and then nobody knows whether the message went.
const feedback = ref<ContactFeedback | null>(null)
const feedbackRegion = ref<HTMLElement | null>(null)
const { globalSettings } = useGlobalSettings()
const contactEmail = computed(() => contactEmailAddress(globalSettings.value?.organization?.email))

async function showFeedback(result: ContactFeedback) {
  feedback.value = result
  await nextTick()
  // The button can sit at the very bottom of the screen, or the visitor has
  // scrolled on while waiting: bring the answer into view, clear of the header
  // and the floating navigation (the scroll margins of `.contact-feedback`).
  const region = feedbackRegion.value
  if (!region) return
  const margins = getComputedStyle(region)
  const block = answerScrollBlock(
    region.getBoundingClientRect(),
    { top: parseFloat(margins.scrollMarginTop) || 0, bottom: parseFloat(margins.scrollMarginBottom) || 0 },
    window.innerHeight,
  )
  if (!block) return
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  region.scrollIntoView({ block, behavior: calm ? 'auto' : 'smooth' })
}

async function submitForm() {
  // The button is busy while sending but not disabled: a disabled button drops
  // the keyboard focus, and the visitor would be back at the top of the page.
  if (submitting.value) return
  submitting.value = true
  try {
    if (!await contactForm.value?.validate()) {
      return
    }

    if (lastName.value) return

    // Only now: a second press on the form a sent message left empty must not
    // take the confirmation away and leave nothing but "Name is required".
    feedback.value = null
    const result = await sendMessage()
    // The answer first: whatever happens while tidying up, the visitor has it.
    await showFeedback(result)
    if (result.kind === 'success') {
      // Analytics (when configured): only that a message was sent, never its content.
      trackUmamiEvent('contact-form-sent')
      contactForm.value?.reset()
    }
  }
  finally {
    submitting.value = false
  }
}

// Posts the message and resolves with what to tell the visitor. It never
// rejects, and nothing that follows a confirmed send runs inside its `try`: a
// slip while clearing the form must not turn "received" into "may not have
// been sent".
async function sendMessage(): Promise<ContactFeedback> {
  try {
    const token = await formToken.forSubmit()
    const answer = await useStrapiClient()('/contact-messages', {
      method: 'POST',
      body: { data: { ...formData.value, lastName: lastName.value, formToken: token ?? undefined } },
      timeout: CONTACT_SEND_TIMEOUT_MS,
    })
    if (!isContactAccepted(answer)) throw answer
    return CONTACT_SENT
  }
  catch (error) {
    // The visitor's text stays in the form, so they can send it again.
    console.error('Contact form: the message was not sent.', error)
    return contactSendFailure(error, { online: navigator.onLine })
  }
}

function onReset() {
  formData.value = {
    name: '',
    email: '',
    phone: '',
    message: '',
  }

  lastName.value = ''
}
</script>
