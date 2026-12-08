/**
 * contact-message controller
 */

import { factories } from '@strapi/strapi';
import {
  checkFormToken,
  clientKey,
  createRefusalLog,
  createSubmissionLimiter,
  spamReason,
  getClientIP,
  validateContact,
  SUBMISSION_TIMEFRAME_MS,
  GLOBAL_SUBMISSION_LIMIT,
  GLOBAL_SUBMISSION_WINDOW_MS,
  type SubmissionLimit
} from '../../../utils/contact-submission';

const UID = 'api::contact-message.contact-message';
const limiter = createSubmissionLimiter();

export default factories.createCoreController(UID, ({ strapi }) => {
  const logRefusal = createRefusalLog((message) => strapi.log.warn(message));

  return {
    async create(ctx) {
      const ip = getClientIP(
        ctx.req.socket.remoteAddress ?? '',
        ctx.get('x-forwarded-for'),
        (process.env.CONTACT_TRUSTED_PROXIES ?? '').split(',')
      );
      if (!ip) return ctx.badRequest('Unable to determine client address.');
      // The limits count an IPv6 /64 network as one client.
      const client = clientKey(ip);

      const tooMany = (limit: SubmissionLimit, retryAfter: number) => {
        logRefusal(limit);
        ctx.set('Retry-After', String(retryAfter));
        return ctx.tooManyRequests('Please wait before submitting another message.');
      };

      // A client that was answered "accepted" in the last two minutes waits, whatever it sends.
      const wait = limiter.waitFor(client);
      if (wait) return tooMany('client', wait);

      // A post that is answered 400 takes no slot: the visitor can correct it and send again.
      const input = ctx.request.body?.data;
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return ctx.badRequest('Contact data is required.');
      }
      let data: Record<string, string>;
      try {
        data = validateContact(input);
      } catch (error) {
        return ctx.badRequest(error.message);
      }

      // Spam: answer as if accepted, but don't save or notify, so bots learn nothing.
      // It takes the client's slot as a saved message does: a second post is then
      // answered 429 either way, and cannot be used to tell the two apart.
      const dropAsSpam = (reason: string) => {
        limiter.take(client, { save: false });
        strapi.log.warn(`Contact message dropped as spam: ${reason}.`);
        ctx.status = 201;
        ctx.body = { data: { accepted: true } };
      };
      const secret = process.env.CONTACT_FORM_SECRET?.trim();
      if (secret) {
        const token = checkFormToken(input.formToken, secret);
        if (token === 'too-fast') return dropAsSpam('sent too soon after the form loaded');
        if (token !== 'ok') {
          return ctx.badRequest('This form has expired. Please reload the page and try again.');
        }
      }
      const reason = spamReason(data as { name: string; email: string; message: string });
      if (reason) return dropAsSpam(reason);

      // Nothing above waits, so of two posts arriving together only one gets the slot.
      const slot = limiter.take(client, { save: true });
      if (slot.retryAfter) return tooMany(slot.limit, slot.retryAfter);

      // Saved messages keep both limits across process restarts, too.
      const now = Date.now();
      let recent: { ip?: string | null; createdAt?: string | Date | null }[];
      try {
        recent = await strapi.documents(UID).findMany({
          fields: ['ip', 'createdAt'],
          filters: {
            createdAt: {
              $gte: new Date(
                now - Math.max(SUBMISSION_TIMEFRAME_MS, GLOBAL_SUBMISSION_WINDOW_MS)
              ).toISOString()
            }
          },
          sort: { createdAt: 'desc' },
          limit: 2 * GLOBAL_SUBMISSION_LIMIT
        });
      } catch (error) {
        slot.release();
        throw error;
      }
      const age = (message: (typeof recent)[number]) =>
        now - new Date(message.createdAt ?? 0).getTime();
      const lastMinute = recent.filter((message) => age(message) < GLOBAL_SUBMISSION_WINDOW_MS);
      if (lastMinute.length >= GLOBAL_SUBMISSION_LIMIT) {
        slot.release();
        return tooMany('endpoint', GLOBAL_SUBMISSION_WINDOW_MS / 1000);
      }
      const previous = recent.find(
        (message) =>
          typeof message.ip === 'string' &&
          clientKey(message.ip) === client &&
          age(message) < SUBMISSION_TIMEFRAME_MS
      );
      if (previous) {
        // This client's message from before a restart: hold its slot from the
        // time that message was saved, so that memory answers the next posts.
        slot.release();
        limiter.take(client, { save: false }, now - age(previous));
        return tooMany('client', limiter.waitFor(client, now));
      }

      // Only accept contact fields; IP and delivery state belong to the server.
      ctx.request.body = { data: { ...data, ip, sent: false } };
      try {
        return await super.create(ctx);
      } catch (error) {
        // A message the content type refused on purpose (a blacklist rule, see its
        // lifecycles) keeps the slot, as spam does. Any other failure was not an
        // accepted post: give the slot back, so the visitor can try again.
        if (error?.name !== 'ApplicationError') slot.release();
        throw error;
      }
    }
  };
});
