import { randomUUID } from 'node:crypto';
import { seeded, stored } from './helpers.ts';
import { hold, inTwoDays, message } from './mail-send.ts';
import type { Ctx, FixtureCase } from './types.ts';

/**
 * The refusals of the scheduled-send state machine and of the send routes that need a message in a given state. Each
 * case makes its own scheduled message, so the cases of `mail-send.ts` keep theirs. Added to the route's fixtures by
 * `withIdErrors` (shared-errors.ts). The old backend words these answers differently (see the specs).
 */
const LEGACY = 'error answers of the new backend: the old one differs in wording or status (see the specs)';

async function create(ctx: Ctx, what: string): Promise<string> {
  const answer = await ctx.http.post('/api/mail/scheduled', {
    ...message(ctx, what),
    sendAt: inTwoDays(),
    clientKey: randomUUID(),
  });
  if (answer.status !== 200 && answer.status !== 201)
    throw new Error(`createScheduled answered ${answer.status}`);
  return (answer.body as { id: string }).id;
}

/** A scheduled message of this case, kept in the store under `key`: `prepare` may hold it or cancel it first. */
function onFresh(
  key: string,
  prepare?: (ctx: Ctx, id: string) => Promise<void>,
): Pick<FixtureCase, 'before' | 'after' | 'params'> {
  return {
    before: async (ctx) => {
      const id = await create(ctx, key);
      await prepare?.(ctx, id);
      ctx.store.set(`send-errors:${key}`, id);
    },
    // Best effort: the account may hold only so many scheduled messages, and a rerun on the same database adds up.
    after: async (ctx) => {
      await ctx.http.request(
        'DELETE',
        `/api/mail/scheduled/${ctx.store.get(`send-errors:${key}`) as string}`,
      );
    },
    params: (ctx) => ({ id: ctx.store.get(`send-errors:${key}`) as string }),
  };
}

const cancelled = async (ctx: Ctx, id: string) => {
  const answer = await ctx.http.post(`/api/mail/scheduled/${id}/cancel`);
  if (answer.status !== 200) throw new Error(`cancel answered ${answer.status}`);
};

const refused = (
  status: number,
  name: string,
  rest: Omit<FixtureCase, 'name' | 'expectStatus'>,
): FixtureCase => ({
  name,
  expectStatus: status,
  legacySkip: LEGACY,
  ...rest,
});

export const SEND_ERRORS: Record<string, readonly FixtureCase[]> = {
  // One clientKey, two different messages: the second create is told that the first one is already scheduled.
  'mailSend.createScheduled': [
    refused(409, 'same clientKey, another text', {
      before: async (ctx) => {
        const clientKey = randomUUID();
        const answer = await ctx.http.post('/api/mail/scheduled', {
          ...message(ctx, 'client-key'),
          sendAt: inTwoDays(),
          clientKey,
        });
        if (answer.status !== 201) throw new Error(`createScheduled answered ${answer.status}`);
        ctx.store.set('send-errors:client-key', { clientKey, id: (answer.body as { id: string }).id });
      },
      body: (ctx) => ({
        ...message(ctx, 'client-key, changed'),
        sendAt: inTwoDays(),
        clientKey: stored<{ clientKey: string }>(ctx, 'send-errors:client-key').clientKey,
      }),
      after: async (ctx) => {
        const { id } = stored<{ id: string }>(ctx, 'send-errors:client-key');
        await ctx.http.request('DELETE', `/api/mail/scheduled/${id}`);
      },
    }),
  ],
  'mailSend.holdScheduled': [
    refused(409, 'held by another window', {
      ...onFresh('hold-twice', async (ctx, id) => void (await hold(ctx, id))),
      body: {},
    }),
    refused(400, 'edit token is not a UUID', {
      ...onFresh('hold-bad-token'),
      body: { editToken: 'nope' },
      invalidInput: true,
    }),
  ],
  'mailSend.releaseScheduled': [
    refused(409, 'hold lost', { ...onFresh('release-lost'), body: { editToken: randomUUID() } }),
    refused(400, 'edit token is not a UUID', {
      ...onFresh('release-bad-token'),
      body: { editToken: 'nope' },
      invalidInput: true,
    }),
    refused(404, 'unknown', {
      params: { id: '00000000-0000-4000-8000-000000000000' },
      body: { editToken: randomUUID() },
    }),
  ],
  'mailSend.updateScheduled': [
    refused(409, 'hold lost', {
      ...onFresh('update-lost'),
      body: (ctx) => ({
        ...message(ctx, 'update'),
        editToken: randomUUID(),
        version: 1,
        sendAt: inTwoDays(),
      }),
    }),
    refused(404, 'unknown', {
      params: { id: '00000000-0000-4000-8000-000000000000' },
      body: (ctx) => ({
        ...message(ctx, 'update'),
        editToken: randomUUID(),
        version: 1,
        sendAt: inTwoDays(),
      }),
    }),
  ],
  'mailSend.rescheduleScheduled': [
    refused(409, 'cancelled', {
      ...onFresh('reschedule-cancelled', cancelled),
      body: () => ({ sendAt: inTwoDays() }),
    }),
    refused(400, 'too soon', {
      ...onFresh('reschedule-soon'),
      body: () => ({ sendAt: new Date(Date.now() + 5_000).toISOString() }),
    }),
  ],
  'mailSend.sendScheduledNow': [
    refused(409, 'cancelled', { ...onFresh('now-cancelled', cancelled), body: { confirm: true } }),
    refused(400, 'edit token is not a UUID', {
      ...onFresh('now-bad-token'),
      body: { editToken: 'nope' },
      invalidInput: true,
    }),
  ],
  'mailSend.undoScheduledSendNow': [
    refused(409, 'nothing to undo', { ...onFresh('undo-none'), body: { undoToken: 'not-a-token' } }),
  ],
  'mailSend.resumeScheduled': [
    refused(409, 'not paused', { ...onFresh('resume-running'), body: { confirm: true } }),
  ],
  'mailSend.restoreScheduled': [refused(409, 'not cancelled', onFresh('restore-running'))],
  'mailSend.sendReaction': [
    refused(409, 'already reacted', {
      body: async (ctx) => ({ messageId: (await seeded(ctx, 'plain')).id, emoji: '\u{1F44D}' }),
    }),
    refused(422, 'mailing list', {
      body: async (ctx) => ({ messageId: (await seeded(ctx, 'html')).id, emoji: '\u{1F44D}' }),
    }),
  ],
  'mailSend.answerReadReceipt': [
    refused(409, 'none asked', {
      params: async (ctx) => ({ id: (await seeded(ctx, 'plain')).id }),
      body: { action: 'ignore' },
    }),
  ],
};
