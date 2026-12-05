/**
 * The contact form's field checks.
 *
 * They accept exactly what the CMS accepts (`validateContact` in
 * `backend/src/utils/contact-submission.ts`), which trims every field before
 * measuring it. A form that measured the untrimmed text would let through a
 * message that is long enough only because of the spaces or line breaks
 * around it, and the visitor would get the CMS's refusal instead of a hint at
 * the field. `tests/contact-form-rules.test.mjs` runs both on the same values:
 * change the limits on both sides.
 */

type Rule = (value: unknown) => true | string

const NAME_MAX = 100
const EMAIL_MAX = 254
const MESSAGE_MIN = 21
const MESSAGE_MAX = 500

const raw = (value: unknown) => (typeof value === 'string' ? value : '')
const text = (value: unknown) => raw(value).trim()

function tooShort(value: unknown): string {
  // The counter under the field counts every character, so say why it disagrees.
  return raw(value).length >= MESSAGE_MIN
    ? `Message must be more than ${MESSAGE_MIN - 1} characters, not counting spaces at the start or end`
    : `Message must be more than ${MESSAGE_MIN - 1} characters`
}

export const contactFormRules: Record<'name' | 'email' | 'message', Rule[]> = {
  name: [
    value => !!text(value) || 'Name is required',
    value => raw(value).length <= NAME_MAX || `Name must be ${NAME_MAX} characters or fewer`,
  ],
  email: [
    value => !!text(value) || 'Email is required',
    value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(value)) || 'Enter a valid email',
    value => raw(value).length <= EMAIL_MAX || `Email must be ${EMAIL_MAX} characters or fewer`,
  ],
  message: [
    value => !!text(value) || 'Message is required',
    value => raw(value).length <= MESSAGE_MAX || `Message must be ${MESSAGE_MAX} characters or fewer`,
    value => text(value).length >= MESSAGE_MIN || tooShort(value),
  ],
}
