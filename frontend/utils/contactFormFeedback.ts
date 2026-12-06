/**
 * What the contact form tells the visitor after pressing Send.
 *
 * A failed send reaches the form in very different shapes: the CMS's own
 * refusal (`{ error: { status, name, message } }`), the HTML error page of a
 * proxy while the CMS restarts, or no answer at all (no connection, a
 * cross-origin error page the browser hides, a request given up after
 * CONTACT_SEND_TIMEOUT_MS). Whatever it is, the visitor gets one plain
 * sentence that says what to do next, never a technical error name and never
 * silence. `tests/contact-form-feedback.test.mjs` runs every shape.
 */

/** Give up on a send that gets no answer, so the button cannot spin for ever. */
export const CONTACT_SEND_TIMEOUT_MS = 30 * 1000

export interface ContactFeedback {
  kind: 'success' | 'error'
  text: string
  /** Also offer the organization's email address as another way to get in touch. */
  offerEmail: boolean
}

export const CONTACT_SENT: ContactFeedback = {
  kind: 'success',
  text: 'Your message has been received. Thank you for getting in touch!',
  offerEmail: false,
}

// Shown when it is unknown whether the message arrived: a server error, an
// unreadable answer or none. It may have been saved, so it does not say "not sent".
const UNCONFIRMED = 'Sorry, something went wrong and your message may not have been sent. Please try again in a few minutes.'
// No word on whether it was sent: the connection may have dropped after the CMS saved it.
const OFFLINE = 'You seem to be offline. Check your connection and send your message again.'
// Says what the limit is, not what the visitor did: a CMS may count a refused
// post too, and then one corrected message is enough to get this answer.
const TOO_MANY = 'This form can only take one message every few minutes, so this one was not accepted. Please wait a few minutes and try again.'
// The CMS's own text says to reload the page, which would throw away what the
// visitor typed. Sending again fetches a new form token, so try that first;
// "in a few minutes" because the CMS may hold the next post back for a while.
const EXPIRED = 'This form has expired, so your message was not sent. Please try again in a few minutes. If that does not help, copy your message and reload the page.'
const REFUSED = 'Your message was not sent.'
// The CMS's explanations a visitor can act on: the ones about a field of the
// form (`validateContact` in the CMS). Its other refusals are faults the
// visitor cannot correct, such as a proxy setting, and get the general message.
const FIELD_REASON = /^(?:name|email|message) must |valid email/i

/** Longest CMS explanation shown to the visitor; anything longer is not a field hint. */
const REASON_MAX_LENGTH = 200

interface Refusal {
  status: number
  name: string
  message: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown) => (typeof value === 'string' ? value : '')

// The status and the CMS's explanation, from what the Strapi client throws: the
// response body. A fetch error that still carries its response is read too, for
// a form that posts without that client; through it, the status of an answer
// without a JSON body (a proxy's page) is lost and the general message is shown.
function readRefusal(error: unknown): Refusal | null {
  if (!isObject(error)) return null
  const body = isObject(error.error) ? error : isObject(error.data) ? error.data : null
  const details = body && isObject(body.error) ? body.error : null
  const status = [details?.status, error.status, error.statusCode].find(value => typeof value === 'number')
  if (typeof status !== 'number') return null
  return { status, name: text(details?.name), message: text(details?.message) }
}

// The CMS's explanation as one tidy sentence, or '' when there is none worth showing.
function reason(message: string): string {
  // Control characters (line breaks, tabs) and runs of spaces become one space.
  const tidy = message.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (!tidy || tidy.length > REASON_MAX_LENGTH) return ''
  const sentence = tidy.charAt(0).toUpperCase() + tidy.slice(1)
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
}

/**
 * True when the answer to a send is the CMS's confirmation (`{ data: {...} }`).
 * Anything else that arrives with a success status, such as a page put in
 * front of the CMS by a network, is not a received message.
 */
export function isContactAccepted(answer: unknown): boolean {
  return isObject(answer) && isObject(answer.data)
}

/**
 * The message for a send that failed. `error` is whatever was thrown; `online`
 * is the browser's `navigator.onLine` (only `false` is trusted).
 */
export function contactSendFailure(error: unknown, options: { online?: boolean } = {}): ContactFeedback {
  if (options.online === false) return { kind: 'error', text: OFFLINE, offerEmail: false }

  const refusal = readRefusal(error)
  if (refusal?.status === 429) return { kind: 'error', text: TOO_MANY, offerEmail: true }
  // Only the contact endpoint's own refusals are worded for visitors.
  if (refusal?.status === 400 && refusal.name === 'BadRequestError') {
    if (/\bexpired\b/i.test(refusal.message)) return { kind: 'error', text: EXPIRED, offerEmail: true }
    const why = reason(refusal.message)
    if (FIELD_REASON.test(why)) return { kind: 'error', text: `${REFUSED} ${why}`, offerEmail: false }
  }
  return { kind: 'error', text: UNCONFIRMED, offerEmail: true }
}

/**
 * How to bring the answer into view: the `block` for `scrollIntoView`, or null
 * when it is already clear of what covers the edges of the screen. `clear` is
 * the element's scroll margins, which the style sheet sets to the height of
 * the header that stays at the top and of a navigation bar floating at the
 * bottom. `block: 'nearest'` cannot do this: a browser leaves an element alone
 * that is inside the screen, also when it sits under such a bar.
 */
export function answerScrollBlock(
  box: { top: number, bottom: number },
  clear: { top: number, bottom: number },
  screenHeight: number,
): 'start' | 'end' | null {
  if (box.top < clear.top) return 'start'
  if (box.bottom > screenHeight - clear.bottom) return 'end'
  return null
}

/** The organization's email address when it can be used in a `mailto:` link, else ''. */
export function contactEmailAddress(value: unknown): string {
  const email = text(value).trim()
  return /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email) ? email : ''
}
