import { seedMessageId } from '../seed.ts';
import { NO_ID } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const NEW = 'new shape (#49): the old backend takes the whole file as one upload';

/** The seeded `plain` message again, as an mbox holds it: the folder has it, so the import skips it. */
const again = (ctx: Ctx) =>
  Buffer.from(
    [
      'From: Contract Sender <sender@contract.plimail.test>',
      `Message-ID: ${seedMessageId(ctx.runId, 'plain')}`,
      'Subject: already there',
      '',
      'body',
      '',
    ].join('\n'),
  ).toString('base64');

/** Fixtures of the mbox export and import (specs/api/mail-transfer.md). Nothing is appended to the lab mailbox. */
export default defineFixtures({
  'mailTransfer.export': [
    {
      name: 'inbox as mbox',
      query: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX' }),
      legacySkip:
        'the old backend asks for format=mbox|zip; the new one takes mbox only and makes it optional',
    },
    {
      name: 'not an account id',
      query: { accountId: 'nope', folder: 'INBOX' },
      invalidInput: true,
      expectStatus: 400,
    },
    {
      name: 'unknown folder',
      query: (ctx) => ({ accountId: ctx.account.id, folder: 'No such folder', format: 'mbox' }),
      expectStatus: 404,
    },
  ],
  'mailTransfer.check': [
    {
      name: 'ok',
      body: (ctx) => ({
        accountId: ctx.account.id,
        folder: 'INBOX',
        messageIds: [seedMessageId(ctx.runId, 'plain'), 'unknown@contract.plimail.test'],
      }),
      legacySkip: NEW,
    },
    {
      name: 'too many ids',
      body: (ctx) => ({
        accountId: ctx.account.id,
        folder: 'INBOX',
        messageIds: Array.from({ length: 501 }, (_, i) => `${i}@x`),
      }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'unknown account',
      body: { accountId: NO_ID, folder: 'INBOX', messageIds: [] },
      expectStatus: 404,
      legacySkip: NEW,
    },
  ],
  'mailTransfer.import': [
    {
      name: 'already there, and not a message',
      body: (ctx) => ({
        accountId: ctx.account.id,
        folder: 'INBOX',
        messages: [{ raw: again(ctx) }, { raw: Buffer.from('not a message').toString('base64') }],
      }),
      legacySkip: NEW,
    },
    {
      name: 'empty batch',
      body: (ctx) => ({ accountId: ctx.account.id, folder: 'INBOX', messages: [] }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'unknown folder',
      body: (ctx) => ({
        accountId: ctx.account.id,
        folder: 'No such folder',
        messages: [{ raw: again(ctx) }],
      }),
      expectStatus: 404,
      legacySkip: NEW,
    },
  ],
});
