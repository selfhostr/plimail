import { stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const contactId = (ctx: Ctx) => ({ id: stored<string>(ctx, 'contact') });

/** Fixtures of the contacts routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'contacts.create': {
    body: (ctx) => ({
      displayName: `Contract ${ctx.runId}`,
      firstName: 'Contract',
      lastName: ctx.runId,
      emails: [{ value: `contact.${ctx.runId}@contract.plimail.test`, type: 'work' }],
      phones: [{ value: '+41 00 000 00 00', type: 'cell' }],
      organization: 'selfhostr',
      notes: 'made by the contract tests',
    }),
    after: (ctx, body) => {
      ctx.store.set('contact', String((body as { id: string | number }).id));
    },
  },
  // Needs the contact made in the write phase: runs in the destroy phase, before contacts.delete.
  'contacts.get': { phase: 'destroy', params: contactId },
  'contacts.update': { params: contactId, body: { notes: 'updated by the contract tests' } },
  'contacts.photo': [{ name: 'none', query: { email: 'nobody@contract.plimail.test' }, expectStatus: 404 }],
  'contacts.gravatar': { skip: 'calls gravatar.com: no outside traffic from the tests' },
  'contacts.delete': { params: contactId },
});
