/**
 * Keeps the contact form's anti-spam token acceptable to the CMS.
 *
 * The site issues the token (`server/api/contact-token.get.ts`) and the CMS
 * checks its age (`backend/src/utils/contact-submission.ts`). A token younger
 * than the CMS's FORM_TOKEN_MIN_AGE_MS (3 s) is taken for a bot that posted
 * right after loading the form: the message is dropped while the sender is
 * told it arrived. One older than its FORM_TOKEN_MAX_AGE_MS (6 h) is refused.
 *
 * A visitor's token can be that young too: when the form has to renew it at
 * send time, because the page was open for a long time or the first request
 * failed. Such a message must wait until the token has aged, or it is lost.
 * `tests/contact-form-token.test.mjs` checks the values below against the
 * CMS's.
 */

/** Age a token must reach before it is posted: the CMS minimum plus a margin. */
export const FORM_TOKEN_SEND_AGE_MS = 4 * 1000
/** Renew the token once it is this old, well before the CMS refuses it. */
export const FORM_TOKEN_REFRESH_AGE_MS = 60 * 60 * 1000
/** Give up on a token request after this long, so a stalled one cannot block sending. */
export const FORM_TOKEN_FETCH_TIMEOUT_MS = 8 * 1000

interface FormToken {
  value: string
  fetchedAt: number
  /** Resolves once the token is old enough to be posted. */
  oldEnough: Promise<void>
}

export function createContactFormToken(options: {
  /** Asks the site for a new token. May reject (offline, token not configured). */
  fetchToken: () => Promise<string>
  now?: () => number
  wait?: (ms: number) => Promise<void>
}) {
  const now = options.now ?? (() => Date.now())
  // A timer, not clock arithmetic: it cannot end early when the clock is changed.
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  let current: FormToken | null = null
  let pending: Promise<void> | null = null
  let shown = false
  let shownForAWhile = false

  const age = (token: FormToken) => now() - token.fetchedAt
  // A negative age means the clock was set back: the real age is unknown.
  const isStale = () => !current || age(current) < 0 || age(current) > FORM_TOKEN_REFRESH_AGE_MS

  // On a failed or unanswered request the previous token, if any, is kept:
  // the CMS accepts it for hours, and tells the visitor when it no longer does.
  async function fetchAndKeep(): Promise<void> {
    try {
      const value = await Promise.race([
        options.fetchToken(),
        wait(FORM_TOKEN_FETCH_TIMEOUT_MS).then(() => null),
      ])
      if (typeof value === 'string' && value) {
        current = { value, fetchedAt: now(), oldEnough: wait(FORM_TOKEN_SEND_AGE_MS) }
      }
    }
    catch {
      // Nothing to do: see above.
    }
  }

  // One request at a time: callers that overlap share it.
  function refresh(): Promise<void> {
    pending ??= fetchAndKeep().finally(() => {
      pending = null
    })
    return pending
  }

  return {
    /**
     * Call once, when the form appears: fetches the first token and starts
     * counting how long the form has been on screen. Never rejects.
     */
    async formShown(): Promise<void> {
      if (!shown) {
        shown = true
        wait(FORM_TOKEN_SEND_AGE_MS).then(() => {
          shownForAWhile = true
        })
      }
      if (isStale()) await refresh()
    },

    /**
     * Fetches a token when there is none or it is getting old. Call it when a
     * long-open page is shown again, so a token is ready by the time the
     * visitor sends. Never rejects.
     */
    async refreshIfStale(): Promise<void> {
      if (isStale()) await refresh()
    },

    /**
     * The token to post with a message, renewed first when needed, or null
     * when none could ever be fetched. Resolves only once the token is old
     * enough for the CMS, which can take a few seconds after a renewal, and
     * always resolves: a token request that gets no answer is given up.
     *
     * The exception is a message sent within seconds of the form appearing:
     * its token is handed out at once, so the CMS's check for automated posts
     * keeps working as before.
     */
    async forSubmit(): Promise<string | null> {
      if (isStale()) await refresh()
      const token = current
      if (!token) return null
      if (shownForAWhile || !shown) await token.oldEnough
      return token.value
    },
  }
}
