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
  seo: { enabled: true }
});
