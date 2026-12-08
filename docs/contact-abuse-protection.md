# Contact endpoint abuse protection

The server checks the honeypot when present; the form now sends it in the API
payload. It is discarded before saving or emailing. Bots can leave honeypots
empty, so this is only one signal, not proof that a sender is human.

## Limits

Two limits apply to posts the API answers as accepted. Both return HTTP 429
with `Retry-After`.

- **One accepted post per client every two minutes.** A client is an IPv4
  address or an IPv6 /64 network: one IPv6 subscriber or server holds at least
  a /64 and could otherwise post from a new address each time.
- **An endpoint-wide ceiling**, by default 120 saved messages in a rolling
  minute. Each backend installation can set `CONTACT_GLOBAL_SUBMISSION_LIMIT`
  to an integer from 1 to 1000 for its own traffic.

Only an accepted post takes the client's slot. A post answered 400 (a field
that fails validation, a missing or expired form token) takes nothing, so the
visitor can correct it and send again at once; a save that fails gives the
slot back. A client that holds a slot is answered 429 before its post is
looked at. A post dropped as spam (by the spam rules, or for a form token that
is too young, see "Form token") is answered as accepted and takes the slot
like a saved message, so the post that follows is answered 429 either way and
cannot be used to tell the two apart. It does not count towards the ceiling,
which only counts messages about to be saved: neither invalid requests nor
spam can use up the places of real messages.

The single backend process keeps both limits in memory and takes the slot
synchronously, before any database work, so posts arriving together cannot
both get through. Saved messages are also checked in the database (one query
for the messages of the last two minutes), so restarting the process does not
reset their cooldown or the ceiling.

Refused posts are logged without addresses: the first one at once
(`Contact message refused (429): ...`, naming the limit), then one line a
minute with the number that followed, so a flood cannot fill the log. The web
server's access log has the individual requests.

Unverified email addresses do not create cooldowns: someone submitting another
person's email cannot block that person at a different IP. Blacklist rules are
still applied, and server-owned fields remain excluded from user input.

Set CONTACT_TRUSTED_PROXIES to the exact reverse-proxy socket addresses. An empty
setting ignores forwarded headers; behind a proxy this can make all visitors
share one IP. Do not trust arbitrary proxies or user-controlled headers.

## Form token

When `CONTACT_FORM_SECRET` (CMS) and `NUXT_CONTACT_FORM_SECRET` (site) hold the
same value, the site issues a signed, timestamped token at `/api/contact-token`
and the CMS accepts a message only with a valid one. No token, a bad signature
or a token older than 6 hours gets HTTP 400 ("This form has expired..."). A
token younger than 3 seconds is treated as automated: the CMS answers as if it
had accepted the message, saves nothing and logs `Contact message dropped as
spam: sent too soon after the form loaded.`

Because that drop is silent, a visitor's message must never carry a token the
form has just fetched. `frontend/utils/contactFormToken.ts` fetches one when
the form appears and renews it once it is an hour old (when the page is shown
again, or when the visitor sends). After a renewal, or when the first request
failed, it holds the message until the token is 4 seconds old. Only a message
sent within 4 seconds of the form appearing is posted with a token that young,
so the check above still catches automated posts. A token request that gets no
answer within 8 seconds is given up, so it cannot block sending: the message
then goes out with the previous token, or with none and the visitor is told
that the form has expired. When changing either age limit, change both
sides: `frontend/tests/contact-form-token.test.mjs` runs the token route, the
form's token handling and the CMS check together and fails when they disagree.

## What the visitor is told

Every send ends with one lasting message under the button, in plain words
(`frontend/utils/contactFormFeedback.ts`, used by
`frontend/components/F/ContactForm.vue`). Refusals that only make sense to a
visitor who is told about them, such as the limits above, depend on it.

| What happened | What the form says |
|---|---|
| The CMS confirmed the message (`{ data: ... }`), also when it dropped it as spam | "Your message has been received." The form is cleared. |
| HTTP 429 from the CMS | The form can only take one message every few minutes; wait a few minutes and try again. |
| HTTP 400 "This form has expired" | Try again in a few minutes; if that does not help, copy the message and reload the page. |
| HTTP 400 about a field of the form ("message must contain 21–500 characters.") | "Your message was not sent." followed by the CMS's explanation. |
| The browser reports that it is offline | Check your connection and send the message again. |
| Anything else: another refusal or an error inside the CMS, a proxy's error page, a failed or cut connection, no answer within 30 seconds, a success status without the CMS's confirmation | "Something went wrong and your message may not have been sent." Try again in a few minutes. |

- The last row does not say "not sent" on purpose: when the answer is missing
  or unreadable the form cannot know whether the CMS saved the message. The
  same goes for a connection that drops while sending.
- The wording has to be true for every way the limits above can answer. A
  CMS that counts a refused post against the sender's two-minute slot answers
  429 to a visitor who corrects a field and sends again at once, so the 429
  text says what the limit is, not that the visitor sent too much.
- Only the CMS's explanations about a field are passed on. Its other refusals
  (no client address behind a misconfigured proxy, a malformed body) are not
  the visitor's to correct and get the last row.
- The messages that ask the visitor to wait or to try again later also offer
  the organization's email address (Global Settings, Organization, email) when
  one is set, so nobody is left without a way to get in touch.
- On a failure the visitor's text stays in the form. Error names, status codes
  and addresses go to the browser console only.
- The message sits in two live regions that are always on the page
  (`role="status"` for the confirmation, `role="alert"` for a failure), so
  screen readers announce it; it stays until the next send. The button is busy
  while sending but not disabled, which keeps the keyboard focus on it.
- The answer is scrolled into view, clear of the header that stays at the top
  and of the navigation bar that floats at the bottom of small screens. The
  distances are the `scroll-margin` values of `.contact-feedback` in
  `frontend/assets/styles/main.scss`: change them there when either bar
  changes height.
- A browser hides the error page of a reverse proxy in front of the CMS when
  the page comes without CORS headers: the form then only learns that the
  request failed. That is one of the cases of the last row; nothing needs to be
  configured for it.

`frontend/tests/contact-form-feedback.test.mjs` runs the form's own send logic
with the real Strapi client and fetch library against a local stand-in for the
CMS, one case per row and shape of failure. It takes the "form has expired"
wording from the contact controller, so changing that text there shows up as a
failing test here.

## Limits of this protection

This is application-level backpressure for the current one-process backend.
Configure host/proxy request limits for volumetric traffic. Before scaling the
backend to multiple workers, use a shared atomic limiter; database count checks
alone cannot reserve concurrent capacity across processes. If sustained bot
traffic occurs below the ceiling, add a server-verified bot challenge. Do not
claim that a honeypot or an IP address establishes the sender's identity.

Validation covers filled honeypots, direct controller calls, concurrent calls,
email-address impersonation, refused posts that must not take a slot, IPv6
networks, endpoint-wide limits, and database cooldowns after a process
restart. No production messages are submitted by these tests.

## Notification email

Saving a message and emailing its notification are separate. The email starts
once the message is committed and the visitor's answer does not wait for it:
a slow or unreachable mail server cannot delay or fail a submission, and
cannot hold up the database while it is tried. A message is marked `sent`
only when the mail server has accepted the notification. When delivery fails
the message stays saved with `sent` false and the backend logs
`Contact email delivery failed` with the message id and the server's reason;
a delivery cut short by a restart leaves `sent` false without a log line.
Either way the "Send email" action on the message in the admin panel sends it
again.

With `EMAIL_PROVIDER=smtp` the connection gives up after
`SMTP_TIMEOUT_SECONDS` (default 20) without an answer, instead of
nodemailer's defaults of up to 10 minutes.

The form checks its fields with the same limits as the API
(`frontend/utils/contactFormRules.ts`), measured after trimming as the API
does; `frontend/tests/contact-form-rules.test.mjs` fails when they disagree.
