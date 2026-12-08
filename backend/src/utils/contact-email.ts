import type { Core, Data } from '@strapi/strapi';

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
  const template = await strapi.db
    .query('plugin::email-designer-v5.email-designer-template')
    .findOne({ where: { templateReferenceId: settings.emailTemplateId }, select: ['id'] });
  if (!template) throw new Error('The configured contact email template does not exist');

  await strapi
    .plugin('email-designer-v5')
    .service('email')
    .sendTemplatedEmail(
      {
        to: settings.to.map((recipient) => recipient.email),
        cc: settings.cc?.map((recipient) => recipient.email) ?? [],
        bcc: settings.bcc?.map((recipient) => recipient.email) ?? [],
        replyTo: result.email
      },
      { templateReferenceId: settings.emailTemplateId },
      { name: result.name, email: result.email, phone: result.phone, message: result.message }
    );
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
