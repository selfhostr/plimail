import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RouteContract } from '../route.ts';
import { mailSendRoutes, SendBody } from './mail-send.ts';

const specPath = new URL('../../../../specs/api/mail-send.md', import.meta.url);
const spec = readFileSync(specPath, 'utf8');

// GitHub's heading anchors: lower case, punctuation other than - and _ dropped, spaces to -.
const anchors = new Set(
  [...spec.matchAll(/^#{1,6} (.+)$/gm)].map((m) =>
    (m[1] ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9 _-]/g, '')
      .replace(/ /g, '-'),
  ),
);

const id1 = '3f2b8c1e-5a4d-4c7b-9e1f-0a2b3c4d5e6f';
const id2 = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const sentAt = '2026-11-30T09:15:00.000Z';

const scheduled = {
  id: id1,
  accountId: id2,
  status: 'scheduled',
  sendAt: '2026-12-02T08:00:00.000Z',
  dueAt: '2026-12-02T08:00:00.000Z',
  timeZone: 'Europe/Zurich',
  version: 1,
  attempts: 0,
  restoreUntil: null,
  sendingNow: false,
  sentAt: null,
  sentLate: null,
  pauseReason: null,
  failureCode: null,
  failureDetail: null,
  summary: {
    subject: 'Quarterly numbers',
    to: ['Ana <ana@example.org>'],
    ccCount: 0,
    bccCount: 1,
    snippet: 'Hi Ana, here are the numbers',
    attachmentCount: 1,
  },
  result: null,
};

const sentScheduled = {
  ...scheduled,
  id: id2,
  status: 'sent',
  sentAt,
  sentLate: false,
  summary: null,
  result: {
    sentFolder: 'Sent',
    messageId: '<0123456789abcdef0123456789abcdef@example.org>',
    sentCopySaved: true,
    rejected: [],
    deferred: [],
  },
};

// One realistic answer per route, in the shapes the old backend gives (specs/api/mail-send.md).
const examples: Record<string, Array<[number, unknown]>> = {
  'mailSend.send': [
    [
      200,
      {
        ok: true,
        sentFolder: 'Sent',
        messageId: '<0123456789abcdef0123456789abcdef@example.org>',
      },
    ],
    [200, { ok: true, sentCopySaved: false, rejected: ['bob@example.net'] }],
    [202, { ok: true, pending: true, pendingId: id1, sendAt: sentAt, remainingMs: 9840 }],
    [400, { error: 'accountId and to required' }],
    [400, { error: 'Too many recipients (max 100)' }],
    [409, { error: 'This message is already being sent.' }],
    [429, { error: 'Too many messages sent in a short time. Try again in a minute.', code: 'rate_limited' }],
    [500, { error: 'Authentication failed. Check your email account credentials.' }],
    [500, { error: 'Microsoft has turned off sending from mail apps (SMTP).', code: 'smtp_auth_disabled' }],
  ],
  'mailSend.sendReaction': [
    [200, { ok: true, sentFolder: 'Sent', messageId: '<ab@example.org>', emoji: '\u{1F44D}' }],
    [422, { error: 'This message cannot be reacted to', code: 'mailing_list' }],
  ],
  'mailSend.sendStatus': [
    [200, { status: 'pending' }],
    [200, { status: 'sent', result: { ok: true, sentFolder: 'Sent', messageId: '<ab@example.org>' } }],
    [200, { status: 'failed', error: 'Failed to send message. Please try again.' }],
    [200, { status: 'lost' }],
  ],
  'mailSend.cancelSend': [
    [200, { cancelled: true }],
    [200, { cancelled: false, status: 'sending' }],
  ],
  'mailSend.sendHeldNow': [
    [200, { started: true, status: 'sending' }],
    [200, { started: false, status: 'cancelled' }],
  ],
  'mailSend.getReadReceipt': [
    [200, { status: 'none', mode: 'never' }],
    [200, { status: 'confirm', mode: 'ask', reason: 'return_path_mismatch', address: 'ana@example.org' }],
  ],
  'mailSend.answerReadReceipt': [
    [200, { status: 'sent' }],
    [
      409,
      { error: 'This request needs your confirmation.', status: 'confirm', reason: 'multiple_addresses' },
    ],
  ],
  'mailSend.replyDraftIndicators': [
    [200, { indicators: { [id1]: { exists: true, accountId: id2 }, [id2]: { unknown: true } } }],
  ],
  'mailSend.getQuote': [
    [200, { html: null, inline: [] }],
    [
      200,
      {
        html: '<p>Bonjour</p><img src="cid:logo@example.org">',
        inline: [{ part: '1.2', contentId: 'logo@example.org', type: 'image/png', size: 4096 }],
      },
    ],
    [404, { error: 'Message not found' }],
  ],
  'mailSend.getReplyDraft': [
    [200, { draft: null }],
    [
      200,
      {
        draft: {
          id: id1,
          account_id: id2,
          folder: 'Drafts',
          uid: 412,
          uid_validity: '1700000000',
          message_id: '<cd@example.org>',
          subject: 'Re: Quarterly numbers',
          from_email: 'me@example.org',
          to_addresses: [{ name: 'Ana', email: 'ana@example.org' }],
          cc_addresses: [],
          bcc_addresses: [],
          in_reply_to: '<ab@example.org>',
          thread_references: '<ab@example.org>',
          thread_id: 'ab@example.org',
          has_attachments: false,
          attachments_complete: true,
        },
        body: { html: '<p>Draft</p>', text: 'Draft' },
      },
    ],
  ],
  'mailSend.saveDraft': [
    [200, { uid: 413, folder: 'Drafts', messageId: '<ef@example.org>' }],
    [200, { uid: null, folder: 'Drafts', scheduledRemoved: true }],
    [422, { error: 'No Drafts folder found for this account' }],
  ],
  'mailSend.deleteDraft': [
    [200, { ok: true }],
    [409, { error: 'This draft changed on the server and was not deleted. Refresh and try again.' }],
  ],
  'mailSend.createScheduled': [
    [201, { id: id1, sendAt: '2026-12-02T08:00:00.000Z', status: 'scheduled' }],
    [
      400,
      {
        error: 'The scheduled time must be at least a minute from now.',
        code: 'too_soon',
        serverNow: sentAt,
      },
    ],
  ],
  'mailSend.listScheduled': [[200, { messages: [scheduled, sentScheduled], moreSent: false }]],
  'mailSend.countScheduled': [[200, { count: 3 }]],
  'mailSend.getScheduled': [
    [
      200,
      {
        ...scheduled,
        spec: {
          v: 1,
          messageId: '<0123456789abcdef0123456789abcdef@example.org>',
          aliasId: null,
          to: ['Ana <ana@example.org>'],
          cc: [],
          bcc: ['boss@example.org'],
          subject: 'Quarterly numbers',
          body: '<p>Hi Ana, here are the numbers</p>',
          bodyIsHtml: true,
          quotedBody: null,
          quotedBodyHtml: null,
          signature: '<p>Me</p>',
          plaintextEmail: false,
          inReplyTo: null,
          references: null,
          priority: 'normal',
        },
        attachments: [
          { index: 0, filename: 'q3.pdf', contentType: 'application/pdf', size: 48213, kind: 'upload' },
        ],
      },
    ],
    [500, { error: 'This message could not be decrypted on this server.', code: 'decrypt_failed' }],
  ],
  'mailSend.getScheduledAttachment': [[404, { error: 'Attachment not found' }]],
  'mailSend.holdScheduled': [
    [
      200,
      { editToken: id2, editLeaseUntil: '2026-12-01T10:30:00.000Z', version: 1, statusBefore: 'scheduled' },
    ],
    [
      409,
      {
        error: 'This message is open for editing somewhere else.',
        code: 'held_elsewhere',
        status: 'editing',
      },
    ],
  ],
  'mailSend.releaseScheduled': [[200, { status: 'paused' }]],
  'mailSend.updateScheduled': [
    [200, { id: id1, version: 2, sendAt: '2026-12-03T08:00:00.000Z', status: 'scheduled' }],
    [409, { error: 'This message was changed elsewhere. Open it again.', code: 'version_conflict' }],
  ],
  'mailSend.rescheduleScheduled': [[200, { status: 'scheduled', sendAt: '2026-12-03T08:00:00.000Z' }]],
  'mailSend.sendScheduledNow': [
    [
      200,
      {
        status: 'scheduled',
        sendAt: '2026-12-01T10:00:10.000Z',
        undoToken: 'AQIDBAUGBwgJCgsMDQ4PEA',
        undoUntil: '2026-12-01T10:00:10.000Z',
      },
    ],
    [409, { error: 'This message is about to be sent.', code: 'sending_now', status: 'scheduled' }],
  ],
  'mailSend.undoScheduledSendNow': [
    [200, { status: 'paused', sendAt: '2026-12-01T10:00:30.000Z', pauseReason: 'user' }],
  ],
  'mailSend.resumeScheduled': [[200, { status: 'scheduled', sendAt: sentAt }]],
  'mailSend.sendScheduledAnyway': [[200, { status: 'scheduled', sendAt: sentAt }]],
  'mailSend.markScheduledSent': [[200, { status: 'sent' }]],
  'mailSend.cancelScheduled': [[200, { status: 'cancelled', undoUntil: '2026-12-01T10:10:00.000Z' }]],
  'mailSend.restoreScheduled': [[200, { status: 'scheduled', sendAt: '2026-12-02T08:00:00.000Z' }]],
  'mailSend.deleteScheduled': [
    [204, undefined],
    [409, { error: 'This message is being sent now.', status: 'sending' }],
  ],
  'mailSend.uploadSignatureImage': [
    [201, { id: id1, url: `/api/signature-images/${id1}`, width: 300, height: 80 }],
    [
      409,
      { error: 'You have reached the limit of 50 signature images or 20 MB.', code: 'signature_image_quota' },
    ],
  ],
  'mailSend.getSignatureImage': [[404, undefined]],
  'mailSend.uploadAttachment': [
    [201, { id: id1, filename: 'Plan.pdf', contentType: 'application/pdf', size: 1024, expiresAt: sentAt }],
    [413, { error: 'Attachment too large', maxBytes: 26_214_400 }],
    [429, { error: 'Too many uploads. Try again in a minute.', code: 'rate_limited' }],
  ],
  'mailSend.deleteAttachment': [
    [200, { ok: true }],
    [404, { error: 'Attachment not found' }],
  ],
};

describe('mailSendRoutes', () => {
  it('gives every route a unique id', () => {
    const ids = mailSendRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every route a unique method and path', () => {
    const keys = mailSendRoutes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(mailSendRoutes.map((r) => [r.id, r.spec] as const))(
    '%s points at an anchor of the spec',
    (_, ref) => {
      const [file, anchor] = ref.split('#');
      expect(file).toBe('specs/api/mail-send.md');
      expect(anchors.has(anchor ?? '')).toBe(true);
    },
  );

  it.each(mailSendRoutes.map((r) => [r.id, r] as const))(
    '%s has realistic examples that pass',
    (id, route) => {
      const cases = examples[id];
      expect(cases?.length).toBeGreaterThan(0);
      for (const [status, value] of cases ?? []) {
        const schema = (route.responses as RouteContract['responses'])[status];
        expect(schema, `${id} documents ${status}`).toBeDefined();
        const parsed = schema?.safeParse(value);
        expect(parsed?.success, `${id} ${status}: ${JSON.stringify(parsed?.error?.issues)}`).toBe(true);
      }
    },
  );

  it('accepts the body the composer sends', () => {
    const body = {
      accountId: id2,
      to: ['Ana <ana@example.org>'],
      cc: [],
      bcc: ['boss@example.org'],
      subject: 'Quarterly numbers',
      body: '<p>Hi</p>',
      bodyIsHtml: true,
      editedSignature: '',
      inReplyTo: undefined,
      attachments: [
        { filename: 'q3.pdf', content: 'JVBERi0=', encoding: 'base64', contentType: 'application/pdf' },
      ],
      forwardedMessages: [id1],
      undoSeconds: 10,
      draft: { uid: 413, folder: 'Drafts', accountId: id2 },
    };
    expect(SendBody.safeParse(body).success).toBe(true);
  });

  it('refuses a send without recipients', () => {
    expect(SendBody.safeParse({ accountId: id2, to: [] }).success).toBe(false);
  });
});
