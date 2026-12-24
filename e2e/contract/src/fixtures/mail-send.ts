import { randomUUID } from 'node:crypto';
import { type SeedKey, seedMessageId } from '../seed.ts';
import { seeded, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// An unknown held send answers 200 { status: 'unknown' }, not an error.
// Everything here goes out through the lab account, whose SMTP server is the lab's Mailpit.
const NO_ID = '00000000-0000-4000-8000-000000000000';
const id = (key: SeedKey) => async (ctx: Ctx) => ({ id: (await seeded(ctx, key)).id });
const scheduled = (ctx: Ctx) => ({ id: stored<string>(ctx, 'scheduled') });
export const inTwoDays = () => new Date(Date.now() + 2 * 86400_000).toISOString();
const PIXEL = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

type Hold = { editToken: string; version: number };

/** Takes the edit hold of the scheduled message, as the composer does when it opens it. */
export async function hold(ctx: Ctx, scheduledId = stored<string>(ctx, 'scheduled')): Promise<Hold> {
  const answer = await ctx.http.post(`/api/mail/scheduled/${scheduledId}/hold`, {});
  if (answer.status !== 200) throw new Error(`hold answered ${answer.status}`);
  return answer.body as Hold;
}

/** Puts the scheduled message on pause (hold, then release with keepPaused). */
export async function pause(ctx: Ctx, scheduledId: string): Promise<void> {
  const { editToken } = await hold(ctx, scheduledId);
  const answer = await ctx.http.post(`/api/mail/scheduled/${scheduledId}/release`, {
    editToken,
    keepPaused: true,
  });
  if (answer.status !== 200) throw new Error(`release with keepPaused answered ${answer.status}`);
}
export const message = (ctx: Ctx, what: string) => ({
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
  'mailSend.getReadReceipt': [
    { name: 'none asked', params: id('plain') },
    { name: 'asked', params: id('receipt') },
  ],
  // The receipt goes to the sender through the lab's Mailpit.
  'mailSend.answerReadReceipt': { params: id('receipt'), body: { action: 'send', confirm: true } },
  'mailSend.sendReaction': {
    body: async (ctx) => ({ messageId: (await seeded(ctx, 'plain')).id, emoji: '\u{1F44D}' }),
  },
  'mailSend.replyDraftIndicators': {
    body: async (ctx) => ({ ids: [(await seeded(ctx, 'plain')).id], accountId: ctx.account.id }),
  },
  'mailSend.getQuote': { params: id('plain') },
  'mailSend.getReplyDraft': { params: id('plain'), query: (ctx) => ({ accountId: ctx.account.id }) },
  'mailSend.saveDraft': [
    {
      name: 'ok',
      body: (ctx) => ({ ...message(ctx, 'draft'), to: `recipient.${ctx.runId}@contract.plimail.test` }),
      after: (ctx, body) => {
        ctx.store.set('draft', body);
      },
    },
    {
      // A client that does not say it has read the encrypted draft would replace it with nothing.
      name: 'over an encrypted draft, unread',
      before: async (ctx) => {
        const saved = await ctx.http.post('/api/mail/draft', {
          accountId: ctx.account.id,
          subject: `contract encrypted draft ${ctx.runId}`,
          pgp: { encrypted: '-----BEGIN PGP MESSAGE-----\n\nwcBMA0\n=abcd\n-----END PGP MESSAGE-----' },
        });
        if (saved.status !== 200) throw new Error(`the encrypted draft answered ${saved.status}`);
        ctx.store.set('encryptedDraft', saved.body);
      },
      body: (ctx) => {
        const { uid, folder } = stored<{ uid: number; folder: string }>(ctx, 'encryptedDraft');
        return { ...message(ctx, 'draft'), existingUid: uid, existingFolder: folder };
      },
      expectStatus: 409,
      legacySkip: 'new rule: the old backend keeps no encrypted draft',
    },
  ],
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
      ctx.store.set('editToken', (body as Hold).editToken);
    },
  },
  'mailSend.releaseScheduled': {
    params: scheduled,
    body: (ctx) => ({ editToken: stored<string>(ctx, 'editToken') }),
  },
  'mailSend.updateScheduled': {
    params: scheduled,
    body: async (ctx) => ({
      ...message(ctx, 'scheduled, edited'),
      ...(await hold(ctx)),
      sendAt: inTwoDays(),
      timeZone: 'Europe/Zurich',
    }),
  },
  'mailSend.sendScheduledNow': {
    params: scheduled,
    body: { confirm: true },
    after: (ctx, body) => {
      ctx.store.set('undoToken', (body as { undoToken: string }).undoToken);
    },
  },
  // Right after sendScheduledNow, inside its 10 s: the message goes back to its earlier time.
  'mailSend.undoScheduledSendNow': {
    params: scheduled,
    body: (ctx) => ({ undoToken: stored<string>(ctx, 'undoToken') }),
  },
  // Resume sends at once: on a second scheduled message, so the first one stays for the cases after.
  'mailSend.resumeScheduled': {
    before: async (ctx) => {
      const created = await ctx.http.post('/api/mail/scheduled', {
        ...message(ctx, 'scheduled, resumed'),
        sendAt: inTwoDays(),
        clientKey: randomUUID(),
      });
      if (created.status !== 200 && created.status !== 201)
        throw new Error(`createScheduled answered ${created.status}`);
      await pause(ctx, (created.body as { id: string }).id);
      ctx.store.set('scheduled2', (created.body as { id: string }).id);
    },
    params: (ctx) => ({ id: stored<string>(ctx, 'scheduled2') }),
    body: { confirm: true },
  },
  // Only for a message whose send ended uncertain (connection lost after DATA), which the lab
  // cannot produce on demand: the documented refusal for a scheduled one.
  'mailSend.sendScheduledAnyway': {
    name: 'not uncertain',
    params: scheduled,
    body: { confirm: true },
    expectStatus: 409,
  },
  'mailSend.markScheduledSent': { name: 'not uncertain', params: scheduled, expectStatus: 409 },
  'mailSend.rescheduleScheduled': { params: scheduled, body: () => ({ sendAt: inTwoDays() }) },
  'mailSend.cancelScheduled': { params: scheduled },
  'mailSend.restoreScheduled': { params: scheduled },
  'mailSend.deleteScheduled': { params: scheduled, expectStatus: 204 },
  'mailSend.uploadSignatureImage': {
    expectStatus: 201,
    raw: { bytes: PIXEL, type: 'image/png' },
    after: (ctx, body) => {
      ctx.store.set('signatureImage', (body as { id: string }).id);
    },
  },
  'mailSend.uploadAttachment': [
    {
      name: 'ok',
      phase: 'write',
      raw: { bytes: PIXEL, type: 'image/png' },
      headers: { 'x-filename': 'pixel.png' },
      expectStatus: 201,
      after: (ctx, body) => {
        ctx.store.set('attachmentUpload', (body as { id: string }).id);
      },
      legacySkip: 'new route (#49, attachments): the old backend has none',
    },
    {
      name: 'no file name',
      phase: 'write',
      raw: { bytes: PIXEL, type: 'image/png' },
      // X-Filename is required by the contract: this case leaves it out on purpose.
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route (#49, attachments): the old backend has none',
    },
    {
      name: 'empty body',
      phase: 'write',
      raw: { bytes: new Uint8Array(0), type: 'text/plain' },
      headers: { 'x-filename': 'empty.txt' },
      expectStatus: 415,
      legacySkip: 'new route (#49, attachments): the old backend has none',
    },
  ],
  'mailSend.deleteAttachment': [
    {
      name: 'unknown',
      phase: 'write',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route (#49, attachments): the old backend has none',
    },
    {
      name: 'uploaded',
      phase: 'write',
      params: (ctx) => ({ id: stored<string>(ctx, 'attachmentUpload') }),
      legacySkip: 'new route (#49, attachments): the old backend has none',
    },
  ],
  'mailSend.getSignatureImage': [
    { name: 'unknown', params: { id: NO_ID }, expectStatus: 404 },
    // After the upload: in the write phase, behind it.
    { name: 'uploaded', phase: 'write', params: (ctx) => ({ id: stored<string>(ctx, 'signatureImage') }) },
  ],
});
