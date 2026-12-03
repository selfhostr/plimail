import { NO_ID } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// Server filters run on the lab account's ManageSieve (Dovecot, port 4190 of the IMAP host, no STARTTLS; the
// bootstrap allows plain text). The cases write only Plimail's own script (`plimail`) of the lab mailbox:
// rules that never match, a reply that is off, then the script is made inactive. The old backend requires
// STARTTLS, so against it the status answers `supported: false` and the writes are not sent. The lab turns
// Sieve on for u1..u3 and u5, so the default contract user (u5) works.
const legacyTls = 'the old backend requires STARTTLS, which the lab ManageSieve does not offer';
const account = (ctx: Ctx) => ({ accountId: ctx.account.id });
const script = (ctx: Ctx) => ({ accountId: ctx.account.id, name: 'plimail' });

/** Fixtures of the server filters routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'sieve.status': [
    { params: account },
    { name: 'unknown account', params: { accountId: NO_ID }, expectStatus: 404 },
  ],
  // Read after the writes below created the script.
  'sieve.getScript': [
    { params: script, phase: 'destroy', legacySkip: legacyTls },
    {
      name: 'invalid name',
      params: (ctx) => ({ accountId: ctx.account.id, name: '\u0001' }),
      expectStatus: 400,
    },
  ],
  'sieve.check': [
    { params: account, body: { content: 'keep;\n' }, legacySkip: legacyTls },
    { name: 'no content', params: account, body: {}, expectStatus: 400, invalidInput: true },
  ],
  'sieve.saveRules': [
    {
      params: account,
      body: (ctx) => ({
        rules: [{ field: 'subject', contains: `no-match-${ctx.runId}`, action: 'markRead' }],
        replaceActive: true,
        overwrite: true,
      }),
      legacySkip: legacyTls,
    },
    {
      name: 'invalid rule',
      params: account,
      body: { rules: [{ field: 'body', contains: 'x', action: 'markRead' }] },
      expectStatus: 400,
    },
  ],
  // New route: the old backend has no full filters.
  'sieve.saveFilters': [
    {
      params: account,
      body: (ctx) => ({
        filters: [
          {
            name: 'Contract',
            logic: 'any',
            conditions: [
              { field: 'subject', operator: 'starts_with', value: `no-match-${ctx.runId}` },
              { field: 'size', operator: 'over', value: '2000M' },
            ],
            actions: [{ type: 'addflag', flag: '\\Flagged' }],
            stop: false,
            enabled: false,
          },
        ],
        replaceActive: true,
      }),
      legacySkip: 'new route: the old backend has no full server filters',
    },
    {
      name: 'invalid filter',
      params: account,
      body: { filters: [{ conditions: [], actions: [{ type: 'discard' }] }] },
      expectStatus: 400,
      legacySkip: 'new route: the old backend has no full server filters',
    },
  ],
  'sieve.saveVacation': {
    params: account,
    body: {
      vacation: {
        enabled: false,
        subject: '',
        body: 'Contract run',
        start: null,
        end: null,
        days: 7,
        addresses: [],
      },
      overwrite: true,
    },
    legacySkip: legacyTls,
  },
  'sieve.saveScript': {
    name: 'unknown account',
    params: { accountId: NO_ID, name: 'plimail' },
    body: { content: 'keep;\n' },
    expectStatus: 404,
  },
  'sieve.setActive': { params: account, body: { name: null }, legacySkip: legacyTls },
});
