import { randomUUID } from 'node:crypto';
import { type SeedKey, seedMessageId } from '../seed.ts';
import { seeded, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// An unknown held send answers 200 { status: 'unknown' }, not an error.
// Everything here goes out through the lab account, whose SMTP server is the lab's Mailpit.
const NO_ID = '00000000-0000-4000-8000-000000000000';
const id = (key: SeedKey) => async (ctx: Ctx) => ({ id: (await seeded(ctx, key)).id });
const scheduled = (ctx: Ctx) => ({ id: stored<string>(ctx, 'scheduled') });
const inTwoDays = () => new Date(Date.now() + 2 * 86400_000).toISOString();
const message = (ctx: Ctx, what: string) => ({
  accountId: ctx.account.id,
  to: [`recipient.${ctx.runId}@contract.plimail.test`],
  subject: `[contract ${ctx.runId}] ${what}`,
  body: `<p>${what} from the contract tests</p>`,
  bodyIsHtml: true,
});

/** Fixtures of the mail-send routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'mailSend.send': [
    { name: 'now', body: (ctx) => ({ ...message(ctx, 'send'), undoSeconds: 0 }) },
    {
      name: 'reply',
      body: (ctx) => ({
        ...message(ctx, 'reply'),
        undoSeconds: 0,
        inReplyTo: seedMessageId(ctx.runId, 'plain'),
        references: seedMessageId(ctx.runId, 'plain'),
      }),
    },
  ],
  'mailSend.sendStatus': { name: 'unknown id', params: { id: NO_ID } },
  'mailSend.cancelSend': { name: 'unknown id', params: { id: NO_ID } },
  'mailSend.sendHeldNow': { name: 'unknown id', params: { id: NO_ID } },
  'mailSend.getReadReceipt': { params: id('plain') },
  'mailSend.replyDraftIndicators': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'plain')).id], accountId: ctx.account.id }),
  },
  'mailSend.getReplyDraft': { params: id('plain'), query: (ctx) => ({ accountId: ctx.account.id }) },
  'mailSend.saveDraft': {
    body: (ctx) => ({ ...message(ctx, 'draft'), to: `recipient.${ctx.runId}@contract.plimail.test` }),
    after: (ctx, body) => {
      ctx.store.set('draft', body);
    },
  },
  'mailSend.deleteDraft': {
    params: (ctx) => ({ uid: String(stored<{ uid: number }>(ctx, 'draft').uid) }),
    query: (ctx) => ({ accountId: ctx.account.id, folder: stored<{ folder: string }>(ctx, 'draft').folder }),
  },
  'mailSend.countScheduled': { query: (ctx) => ({ accountId: ctx.account.id }) },
  'mailSend.createScheduled': {
    body: (ctx) => ({ ...message(ctx, 'scheduled'), sendAt: inTwoDays(), clientKey: randomUUID() }),
    after: (ctx, body) => {
      ctx.store.set('scheduled', (body as { id: string }).id);
    },
  },
  // Reads, but of the message createScheduled makes: they run in the destroy phase, before deleteScheduled.
  'mailSend.getScheduled': { phase: 'destroy', params: scheduled },
  'mailSend.getScheduledAttachment': {
    name: 'none',
    phase: 'destroy',
    params: (ctx) => ({ ...scheduled(ctx), index: '0' }),
    expectStatus: 404,
  },
  'mailSend.holdScheduled': {
    params: scheduled,
    body: {},
    after: (ctx, body) => {
      ctx.store.set('editToken', (body as { editToken: string }).editToken);
    },
  },
  'mailSend.releaseScheduled': {
    params: scheduled,
    body: (ctx) => ({ editToken: stored<string>(ctx, 'editToken') }),
  },
  'mailSend.rescheduleScheduled': { params: scheduled, body: () => ({ sendAt: inTwoDays() }) },
  'mailSend.cancelScheduled': { params: scheduled },
  'mailSend.restoreScheduled': { params: scheduled },
  'mailSend.deleteScheduled': { params: scheduled, expectStatus: 204 },
  'mailSend.getSignatureImage': { name: 'unknown', params: { id: NO_ID }, expectStatus: 404 },
});
