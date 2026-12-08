import { createRequire } from 'node:module';
import type { Core, Data } from '@strapi/strapi';

const EMAIL_DESIGNER = 'strapi-plugin-email-designer-v5';

type Mustache = {
  render(
    template: string,
    view: unknown,
    partials?: unknown,
    config?: { escape?: (value: unknown) => string }
  ): string;
};

/**
 * Loads one of the email designer plugin's own libraries (mustache,
 * decode-html), so the subject is rendered by the same code, and the same
 * version, that renders the plugin's templates.
 */
function designerLibrary<T>(name: string): T {
  return createRequire(require.resolve(`${EMAIL_DESIGNER}/package.json`))(name) as T;
}

// What Mustache's `{{value}}` turns each character into (mustache 4.x escapeHtml).
const MUSTACHE_ESCAPES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x2F;': '/',
  '&#x60;': '`',
  '&#x3D;': '='
};

/**
 * Undoes Mustache's HTML escaping, for parts that are not HTML. The email
 * designer escapes every `{{value}}` for HTML, also in the plain-text part,
 * where an apostrophe in a visitor's message would show as `&#39;`. One pass,
 * so a visitor's own literal `&amp;` (escaped to `&amp;amp;`) comes back intact.
 */
export function unescapeMustache(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|#x2F|#x60|#x3D);/g, (entity) => MUSTACHE_ESCAPES[entity]);
}

/**
 * Renders the template's subject the way the email designer does, except that
 * the values are inserted as they are: a subject is plain text, not HTML.
 * Line breaks and runs of spaces become one space.
 */
export function renderSubject(template: string | null | undefined, data: Record<string, unknown>): string {
  const source = (template ?? '').replace(/<%/g, '{{').replace(/%>/g, '}}');
  if (!source) return 'No Subject';
  const decode = designerLibrary<(text: string) => string>('decode-html');
  const mustache = designerLibrary<Mustache>('mustache');
  const subject = mustache.render(decode(source), data, {}, { escape: (value) => String(value) });
  return subject.replace(/\s+/g, ' ').trim() || 'No Subject';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function deliveryError(error: unknown): { status?: number; reason: string } {
  const details = record(error);
  const response = record(details.response);
  const body = record(response.body);
  const messages = Array.isArray(body.errors)
    ? body.errors.map((item) => record(item).message).filter((item) => typeof item === 'string')
    : [];
  const raw = messages.length
    ? messages.join('; ')
    : String(details.message || 'Unknown delivery error');
  // SendGrid: code / response.statusCode; SMTP (nodemailer): responseCode, e.g. 535.
  const code = Number(details.responseCode || details.code || response.statusCode);
  return {
    status: code >= 400 && code <= 599 ? code : undefined,
    reason: raw
      .replace(/SG\.[A-Za-z0-9_.-]+/g, '[redacted]')
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/[\r\n\t]/g, ' ')
      .slice(0, 500)
  };
}

/**
 * Sends the notification email for a contact message and marks it as sent.
 * Throws with the provider's reason when it can't be delivered.
 * With requireEnabled (the contact form), it does nothing while "Send contact
 * messages" is off in Contact settings; a manual send from the admin ignores that switch.
 */
export async function sendContactEmail(
  strapi: Core.Strapi,
  result: Data.ContentType<'api::contact-message.contact-message'>,
  { requireEnabled = true }: { requireEnabled?: boolean } = {}
): Promise<boolean> {
  const settings = (await strapi.db.query('api::contact-setting.contact-setting').findOne({
    populate: ['to', 'cc', 'bcc']
  })) as Data.ContentType<'api::contact-setting.contact-setting'> | null;
  if (requireEnabled && !settings?.sendContactMessages) return false;
  if (!settings?.to?.length) throw new Error('Contact email has no configured recipients');
  if (!settings.emailTemplateId) throw new Error('Contact email has no configured template');
  const template = (await strapi.db
    .query('plugin::email-designer-v5.email-designer-template')
    .findOne({
      where: { templateReferenceId: settings.emailTemplateId },
      select: ['id', 'subject']
    })) as { id: number; subject?: string | null } | null;
  if (!template) throw new Error('The configured contact email template does not exist');

  const data = { name: result.name, email: result.email, phone: result.phone, message: result.message };
  // The plugin renders the HTML and plain-text parts from the template; its
  // sendTemplatedEmail would also HTML-escape the values in the subject and
  // the plain text, so those two are finished here and the email is sent
  // through Strapi's email service, as the plugin does.
  const { composedHtml, composedText } = (await strapi
    .plugin('email-designer-v5')
    .service('email')
    .compose({ templateReferenceId: settings.emailTemplateId, data })) as {
    composedHtml?: string;
    composedText?: string;
  };
  await strapi
    .plugin('email')
    .service('email')
    .send({
      to: settings.to.map((recipient) => recipient.email),
      cc: settings.cc?.map((recipient) => recipient.email) ?? [],
      bcc: settings.bcc?.map((recipient) => recipient.email) ?? [],
      replyTo: result.email,
      subject: renderSubject(template.subject, data),
      ...(composedHtml ? { html: composedHtml } : {}),
      ...(composedText ? { text: unescapeMustache(composedText) } : {})
    });
  await strapi.db.query('api::contact-message.contact-message').update({
    where: { id: result.id },
    data: { sent: true }
  });
  return true;
}

/**
 * Sends the notification for a saved contact message, if enabled. Never
 * throws: a failure leaves the message saved with `sent` false and is logged,
 * and the admin's "Send email" action can send it later.
 */
export async function deliverContactEmailNow(
  strapi: Core.Strapi,
  result: Data.ContentType<'api::contact-message.contact-message'>
): Promise<void> {
  try {
    await sendContactEmail(strapi, result);
  } catch (error) {
    // Preserve the saved enquiry. Log the actionable provider reason without its payload/PII.
    try {
      strapi.log.error('Contact email delivery failed', {
        messageId: result.id,
        ...deliveryError(error)
      });
    } catch {
      // Nobody waits for this promise: it must not reject.
    }
  }
}

/**
 * Contact form (the content type's `afterCreate`): starts the notification
 * once the message is committed and returns without waiting for it, so a slow
 * or unreachable mail server cannot delay or fail the visitor's submission.
 *
 * It also must not run inside the transaction that saves the message, as an
 * awaited send in `afterCreate` does: that keeps the transaction, and with
 * SQLite the only database connection, busy for as long as the mail server
 * takes. `onCommit` is how Strapi runs its own after-save work. If the save
 * is rolled back, nothing is sent.
 */
export async function deliverContactEmail(
  strapi: Core.Strapi,
  result: Data.ContentType<'api::contact-message.contact-message'>
): Promise<void> {
  try {
    await strapi.db.transaction(({ onCommit }) => {
      onCommit(() => {
        void deliverContactEmailNow(strapi, result);
      });
    });
  } catch (error) {
    // Never fail the visitor's submission over its notification.
    strapi.log.error('Contact email could not be queued', {
      messageId: result.id,
      ...deliveryError(error)
    });
  }
}
