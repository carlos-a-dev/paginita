import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const SUBMISSION_TIMEFRAME_MS = 2 * 60 * 1000;
export const GLOBAL_SUBMISSION_WINDOW_MS = 60 * 1000;
const configuredLimit = process.env.CONTACT_GLOBAL_SUBMISSION_LIMIT?.trim() || '120';
if (
  !/^\d+$/.test(configuredLimit) ||
  Number(configuredLimit) < 1 ||
  Number(configuredLimit) > 1000
) {
  throw new Error('CONTACT_GLOBAL_SUBMISSION_LIMIT must be an integer between 1 and 1000.');
}
export const GLOBAL_SUBMISSION_LIMIT = Number(configuredLimit);

export function normalizeIP(value: string): string {
  const ip = value.trim();
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6) return '';
  let address: string;
  try {
    address = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return ''; // An address with a zone, such as "fe80::1%eth0".
  }
  // IPv4 that arrived over an IPv6 socket ("::ffff:192.0.2.1") is that IPv4 address.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (!mapped) return address;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/**
 * What the limits treat as one client: an IPv4 address, or the /64 network of
 * an IPv6 address. One IPv6 subscriber or server holds at least a /64 and can
 * post from any of its addresses, so limiting single addresses limits nothing.
 */
export function clientKey(ip: string): string {
  const address = normalizeIP(ip);
  if (isIP(address) !== 6) return address;
  const [head, tail] = address.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    while (groups.length + end.length < 8) groups.push('0');
    groups.push(...end);
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

export function getClientIP(peer: string, forwarded: string, trustedProxies: string[]): string {
  const trusted = new Set(trustedProxies.map(normalizeIP).filter(Boolean));
  let ip = normalizeIP(peer);
  // Walk from the socket towards the client; never trust hops beyond an untrusted peer.
  for (const hop of forwarded.split(',').reverse()) {
    if (!trusted.has(ip)) break;
    const next = normalizeIP(hop);
    if (!next) break;
    ip = next;
  }
  return ip;
}

export function validateContact(data: Record<string, unknown>): Record<string, string> {
  if (data.lastName !== undefined && (typeof data.lastName !== 'string' || data.lastName !== '')) {
    throw new Error('Unable to accept this message.');
  }
  const result: Record<string, string> = {};
  for (const [field, min, max] of [
    ['name', 1, 100],
    ['email', 3, 254],
    ['phone', 0, 50],
    ['message', 21, 500]
  ] as const) {
    const value = field === 'phone' && data[field] === undefined ? '' : data[field];
    if (typeof value !== 'string' || value.trim().length < min || value.length > max) {
      throw new Error(`${field} must contain ${min}–${max} characters.`);
    }
    result[field] = value.trim();
  }
  result.email = result.email.toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) {
    throw new Error('Enter a valid email address.');
  }
  return result;
}

export type SubmissionLimit = 'client' | 'endpoint';

export interface SubmissionSlot {
  /** Seconds to wait when the slot was refused; 0 when it was taken. */
  retryAfter: number;
  /** The limit that refused the slot, or null when it was taken. */
  limit: SubmissionLimit | null;
  /** Gives a taken slot back, for a post that was not accepted after all. */
  release: () => void;
}

/**
 * The limits on accepted posts, kept in memory by the single backend process.
 *
 * A client (see clientKey) that was answered "accepted" waits two minutes
 * before its next post; the endpoint saves at most GLOBAL_SUBMISSION_LIMIT
 * messages in a rolling minute. A post that is answered 400 takes nothing, so
 * the visitor can correct it and send again at once.
 */
export function createSubmissionLimiter() {
  const deadlines = new Map<string, number>();
  let saves: number[] = [];
  const waitFor = (client: string, now: number): number => {
    for (const [key, deadline] of deadlines) {
      if (deadline <= now) deadlines.delete(key);
    }
    const remaining = (deadlines.get(client) ?? 0) - now;
    return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
  };
  return {
    /** Seconds until this client may post again, 0 when it may. Takes nothing. */
    waitFor: (client: string, now = Date.now()): number => waitFor(client, now),

    /**
     * Takes the client's two-minute slot for a post that is answered as
     * accepted. With `save` (the message is about to be stored and emailed) it
     * also takes one of the endpoint's places for this minute; a post dropped
     * as spam passes `save: false`, so that spam cannot use up the places of
     * real messages. Synchronous: call it before the first `await`, so that
     * posts arriving together cannot both get through.
     */
    take(client: string, { save }: { save: boolean }, now = Date.now()): SubmissionSlot {
      const refused = (limit: SubmissionLimit, retryAfter: number): SubmissionSlot => ({
        retryAfter,
        limit,
        release: () => {}
      });
      const wait = waitFor(client, now);
      if (wait) return refused('client', wait);
      if (save) {
        saves = saves.filter((time) => time > now - GLOBAL_SUBMISSION_WINDOW_MS);
        if (saves.length >= GLOBAL_SUBMISSION_LIMIT) {
          return refused(
            'endpoint',
            Math.max(1, Math.ceil((saves[0] + GLOBAL_SUBMISSION_WINDOW_MS - now) / 1000))
          );
        }
        saves.push(now);
      }
      // Unverified email addresses cannot reserve another person's submission slot.
      const deadline = now + SUBMISSION_TIMEFRAME_MS;
      deadlines.set(client, deadline);
      let held = true;
      return {
        retryAfter: 0,
        limit: null,
        release: () => {
          if (!held) return;
          held = false;
          if (deadlines.get(client) === deadline) deadlines.delete(client);
          const index = save ? saves.indexOf(now) : -1;
          if (index !== -1) saves.splice(index, 1);
        }
      };
    }
  };
}

const REFUSAL_REASON: Record<SubmissionLimit, string> = {
  client: 'the sender has to wait before sending another message',
  endpoint: `the limit of ${GLOBAL_SUBMISSION_LIMIT} messages a minute for the whole form is reached`
};

/**
 * Logs posts answered 429 without letting a flood fill the log: the first
 * refusal by a limit is written at once, the ones that follow are counted and
 * written as one line a minute. No address is logged; the web server's access
 * log has the requests themselves.
 */
export function createRefusalLog(
  write: (message: string) => void,
  intervalMs = 60 * 1000,
  schedule: (callback: () => void, ms: number) => void = (callback, ms) => {
    setTimeout(callback, ms).unref();
  }
) {
  const pending: Record<SubmissionLimit, number | null> = { client: null, endpoint: null };
  const summarize = (limit: SubmissionLimit) => {
    const count = pending[limit];
    if (!count) {
      pending[limit] = null;
      return;
    }
    write(
      `${count} more contact message${count === 1 ? '' : 's'} refused (429) in the last ` +
        `${Math.round(intervalMs / 1000)} seconds: ${REFUSAL_REASON[limit]}.`
    );
    pending[limit] = 0;
    schedule(() => summarize(limit), intervalMs);
  };
  return (limit: SubmissionLimit): void => {
    if (pending[limit] !== null) {
      pending[limit]++;
      return;
    }
    write(`Contact message refused (429): ${REFUSAL_REASON[limit]}.`);
    pending[limit] = 0;
    schedule(() => summarize(limit), intervalMs);
  };
}

// --- Spam protection ---

const LINK = /(https?:\/\/|www\.)\S+/gi;

// Words of 8+ letters that flip from lower to upper case 3+ times read as
// generated noise ("MbiXMuXHJcVfosjDkfYVHGPI"); real names and words rarely do.
function looksRandom(text: string): boolean {
  return text.split(/\s+/).some((word) => {
    if (!/^[A-Za-z]{8,}$/.test(word)) return false;
    return (word.match(/[a-z][A-Z]/g) ?? []).length >= 3;
  });
}

/**
 * Why a validated contact message looks like spam, or null. Callers drop spam
 * silently (answering as if accepted) so bots get no signal to adapt to.
 */
export function spamReason(data: { name: string; email: string; message: string }): string | null {
  if (data.message.trim().split(/\s+/).length < 3) return 'message has fewer than 3 words';
  if (looksRandom(data.name) || looksRandom(data.message)) return 'random-case text';
  const [local, domain] = data.email.split('@');
  if (/^(gmail|googlemail)\.com$/.test(domain) && (local.match(/\./g) ?? []).length >= 3) {
    return 'dot-padded Gmail address';
  }
  if ((data.message.match(LINK) ?? []).length >= 2) return 'two or more links';
  return null;
}

// Form tokens: the site issues `<timestamp>.<HMAC>` when the form loads; the
// API accepts a message only with a valid, unexpired token, and treats a
// submission within a few seconds of loading the form as automated.
export const FORM_TOKEN_MIN_AGE_MS = 3 * 1000;
export const FORM_TOKEN_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function sign(secret: string, timestamp: string): string {
  return createHmac('sha256', secret).update(`contact-form:${timestamp}`).digest('base64url');
}

export function createFormToken(secret: string, now = Date.now()): string {
  return `${now}.${sign(secret, String(now))}`;
}

export function checkFormToken(
  token: unknown,
  secret: string,
  now = Date.now()
): 'ok' | 'missing' | 'invalid' | 'too-fast' | 'expired' {
  if (typeof token !== 'string' || !token) return 'missing';
  const match = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return 'invalid';
  const expected = Buffer.from(sign(secret, match[1]));
  const given = Buffer.from(match[2]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid';
  const age = now - Number(match[1]);
  if (age < -60 * 1000 || age > FORM_TOKEN_MAX_AGE_MS) return 'expired';
  if (age < FORM_TOKEN_MIN_AGE_MS) return 'too-fast';
  return 'ok';
}
