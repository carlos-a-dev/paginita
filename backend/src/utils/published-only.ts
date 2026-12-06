import type { Core } from '@strapi/strapi';

/**
 * Visitors only ever get published content.
 *
 * Strapi's content API takes `status` from the query string, so without this
 * `GET /api/pages?status=draft` hands the unpublished version of every page to
 * anyone. This document-service middleware makes every read done for a web
 * request return published content, whatever the request asks for. It covers
 * all content types, because `status` also decides which version of a related
 * entry is populated.
 *
 * Drafts stay readable for:
 *   - the admin panel: admin routes called with an administrator's login,
 *   - code that runs outside a web request (scripts, cron jobs, bootstrap),
 *   - content API requests made with an API token (created by an administrator).
 *
 * Only reads through the document service (`strapi.documents()`, which the core
 * controllers use) are covered; `strapi.db.query()` has no notion of a request.
 */

const READ_ACTIONS = ['findMany', 'findFirst', 'findOne', 'count'];

// Names of Strapi's login strategies. If a release renames one, its requests get
// published content: the safe way to fail.
const ADMIN_STRATEGIES = ['admin', 'admin-token'];
const API_TOKEN_STRATEGIES = ['content-api-token', 'api-token']; // `api-token` in older releases

// Query parameters that tell which entries have unpublished changes.
const DRAFT_HINT_PARAMS = ['publicationFilter', 'hasPublishedVersion'];

type RequestState = {
  route?: { info?: { type?: string } };
  auth?: { strategy?: { name?: string } };
};

/**
 * Whether the current work may read drafts. `request` is the web request being
 * answered (`strapi.requestContext.get()`), or nothing outside a request.
 */
export function mayReadDrafts(request?: { state?: RequestState } | null): boolean {
  if (!request) return true;
  const { route, auth } = request.state ?? {};
  const type = route?.info?.type;
  const login = auth?.strategy?.name ?? '';
  // An admin route alone is not enough: plugins can declare admin routes that need
  // no login, and `auth` is only set once a login was checked.
  if (type === 'admin') return ADMIN_STRATEGIES.includes(login);
  // Anything else answering a web request is a visitor's, unless it is the content
  // API called with an API token.
  return type === 'content-api' && API_TOKEN_STRATEGIES.includes(login);
}

/** The same read parameters, limited to published content. */
export function publishedOnly(params?: Record<string, unknown> | null): Record<string, unknown> {
  const limited: Record<string, unknown> = { ...(params ?? {}), status: 'published' };
  for (const name of DRAFT_HINT_PARAMS) delete limited[name];
  return limited;
}

/** Registers the middleware; call from `register()`. */
export function registerPublishedOnly(strapi: Core.Strapi) {
  strapi.documents.use((context, next) => {
    if (READ_ACTIONS.includes(context.action) && !mayReadDrafts(strapi.requestContext.get())) {
      context.params = publishedOnly(context.params);
    }
    return next();
  });
}
