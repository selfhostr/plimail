import { NO_ID } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const NEW = 'new route: the old backend has no out-of-office reply per account (autoreply.md)';
const account = (ctx: Ctx) => ({ accountId: ctx.account.id });
// A reply that is off and answered by Plimail: the save never connects to the lab's ManageSieve.
const off = {
  enabled: false,
  startDate: null,
  endDate: null,
  timeZone: 'Europe/Zurich',
  subjectMode: 'reply',
  subject: '',
  bodyText: 'Contract run',
  bodyHtml: null,
  intervalDays: 7,
  mode: 'plimail',
};

/** Fixtures of the out-of-office reply routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'autoreply.get': [
    { params: account, legacySkip: NEW },
    { name: 'unknown account', params: { accountId: NO_ID }, expectStatus: 404, legacySkip: NEW },
  ],
  'autoreply.update': [
    { params: account, body: off, legacySkip: NEW },
    {
      name: 'days out of range',
      params: account,
      body: { ...off, intervalDays: 31 },
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'unknown account',
      params: { accountId: NO_ID },
      body: off,
      expectStatus: 404,
      legacySkip: NEW,
    },
  ],
});
