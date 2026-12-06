import type { Core } from '@strapi/strapi';
import { registerContactDeliveryRoute } from './utils/contact-delivery-route';
import { registerPublishedOnly } from './utils/published-only';

export default {
  /**
   * An asynchronous register function that runs before
   * your application is initialized.
   *
   * This gives you an opportunity to extend code.
   */
  register({ strapi }: { strapi: Core.Strapi }) {
    registerContactDeliveryRoute(strapi);
    registerPublishedOnly(strapi);
  },

  /**
   * An asynchronous bootstrap function that runs before
   * your application gets started.
   *
   * This gives you an opportunity to set up your data model,
   * run jobs, or perform some special logic.
   */
  bootstrap(/* { strapi }: { strapi: Core.Strapi } */) {}
};
