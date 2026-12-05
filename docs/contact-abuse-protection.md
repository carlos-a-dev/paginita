# Contact endpoint abuse protection

The server checks the honeypot when present; the form now sends it in the API
payload. It is discarded before saving or emailing. Bots can leave honeypots
empty, so this is only one signal, not proof that a sender is human.

The single backend process reserves IP submission slots synchronously, before
validation or database work. One IP can attempt a submission every two minutes.
An endpoint-wide ceiling defaults to 120 distinct eligible IP attempts in a
rolling minute. Each backend installation can set CONTACT_GLOBAL_SUBMISSION_LIMIT
to an integer from 1 to 1000 for its own traffic. Repeated requests from one IP do not consume additional global
slots. Both protections return HTTP 429 with Retry-After. Successful submissions
are also checked in the database so restarting the process does not reset their
cooldown or the recent-submission ceiling.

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
then goes out with the previous token, or with none and the visitor is told to
reload. When changing either age limit, change both
sides: `frontend/tests/contact-form-token.test.mjs` runs the token route, the
form's token handling and the CMS check together and fails when they disagree.

## Limits of this protection

This is application-level backpressure for the current one-process backend.
Configure host/proxy request limits for volumetric traffic. Before scaling the
backend to multiple workers, use a shared atomic limiter; database count checks
alone cannot reserve concurrent capacity across processes. If sustained bot
traffic occurs below the ceiling, add a server-verified bot challenge. Do not
claim that a honeypot or an IP address establishes the sender's identity.

Validation covers filled honeypots, direct controller calls, concurrent calls,
email-address impersonation, endpoint-wide limits, and database cooldowns after
a process restart. No production messages are submitted by these tests.
