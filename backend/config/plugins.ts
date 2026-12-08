// nodemailer by default waits up to 2 minutes to connect and 10 minutes on a
// silent connection. Give up much sooner: an unreachable mail server then ends
// as a logged failure while the contact message stays saved (marked not sent),
// and the admin's "Send email" action is answered before a proxy times out.
const smtpTimeouts = (env) => {
  const seconds = env.int('SMTP_TIMEOUT_SECONDS', 20);
  // Blank or unusable values keep the default; nodemailer's own maximum wait is 10 minutes.
  const timeout = (seconds >= 1 ? Math.min(seconds, 600) : 20) * 1000;
  return {
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    dnsTimeout: timeout
  };
};

export default ({ env }) => ({
  'material-symbols': true,
  // EMAIL_PROVIDER=smtp sends through any SMTP server (e.g. Zoho Mail);
  // otherwise SendGrid. Contact notifications use whichever is configured.
  email: {
    config:
      env('EMAIL_PROVIDER', 'sendgrid') === 'smtp'
        ? {
            provider: 'nodemailer',
            providerOptions: {
              host: env('SMTP_HOST'),
              port: env.int('SMTP_PORT', 465),
              secure: env.bool('SMTP_SECURE', true),
              ...smtpTimeouts(env),
              ...(env('SMTP_USERNAME')
                ? { auth: { user: env('SMTP_USERNAME'), pass: env('SMTP_PASSWORD') } }
                : {})
            },
            settings: {
              // SMTP servers like Zoho only send From the authenticated mailbox (or its aliases).
              defaultFrom: env('EMAIL_FROM', env('SMTP_USERNAME')),
              defaultReplyTo: env('EMAIL_REPLY_TO', env('EMAIL_FROM', env('SMTP_USERNAME')))
            }
          }
        : {
            provider: 'sendgrid',
            providerOptions: {
              apiKey: env('SENDGRID_API_KEY')
            },
            settings: {
              defaultFrom: env('SENDGRID_EMAIL_FROM'),
              defaultReplyTo: env('SENDGRID_EMAIL_REPLY_TO'),
              testAddress: env('SENDGRID_EMAIL_TEST_ADDRESS')
            }
          }
  },
  'email-designer-v5': { enabled: true },
  seo: { enabled: true },
  // Uploaded files (images, the logo) are served with a cache lifetime, so browsers keep
  // them instead of asking again on every page. The site's resized images take the same
  // lifetime, because the resizer copies it.
  upload: {
    config: {
      providerOptions: {
        // Options of the upload plugin's file server (koa-static): maxage is in milliseconds.
        localServer: { maxage: uploadsMaxAgeSeconds(env('UPLOADS_CACHE_MAX_AGE')) * 1000 }
      }
    }
  }
});

// How long a browser may keep an uploaded file before it asks the CMS for it again, from
// the env value UPLOADS_CACHE_MAX_AGE in seconds. Unset or blank is one day, 0 means
// "always ask again" (the upload plugin's own default), and a year is the most.
// The price of a lifetime: "Replace media" in the Media Library keeps the file's address,
// so a visitor who already has the old file keeps seeing it until the lifetime is over.
// A day keeps that short while covering a visit and the next one.
// A value that is not a whole number is reported and ignored: a typing mistake in an
// optional setting must not keep the CMS, and with it the site, from starting.
function uploadsMaxAgeSeconds(value?: string | number | null): number {
  const oneDay = 24 * 60 * 60;
  const text = String(value ?? '').trim();
  if (text === '') return oneDay;
  if (!/^\d{1,9}$/.test(text)) {
    console.warn(
      `UPLOADS_CACHE_MAX_AGE must be a whole number of seconds (0 or more), not ${JSON.stringify(text)}: using ${oneDay} (one day).`
    );
    return oneDay;
  }
  return Math.min(Number(text), 365 * oneDay);
}
