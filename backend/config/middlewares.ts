import { parseCspHosts } from '../src/utils/csp-hosts';

export default ({ env }) => {
  // Optional site-specific sources for the admin panel (e.g. the CMS's own public host).
  const extraHosts = parseCspHosts(env('CSP_EXTRA_HOSTS', ''));
  return [
    'strapi::logger',
    'strapi::errors',
    // 'strapi::security',
    'strapi::cors',
    'strapi::poweredBy',
    'strapi::query',
    'strapi::body',
    'strapi::session',
    'strapi::favicon',
    'strapi::public',
    {
      name: 'strapi::security',
      config: {
        contentSecurityPolicy: {
          useDefaults: true,
          directives: {
            // CSP keywords must keep their single quotes; an unquoted self is read as a hostname.
            'script-src': ["'self'", 'editor.unlayer.com', ...extraHosts],
            'frame-src': ["'self'", 'editor.unlayer.com', ...extraHosts],
            upgradeInsecureRequests: null
          }
        }
      }
    }
  ];
};
