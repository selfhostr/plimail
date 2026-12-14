import { describe, expect, it } from 'vitest';
import { type Message, replyDraft } from './reply.ts';

const message = {
  id: '11111111-1111-4111-8111-111111111111',
  message_id: '<o@x.test>',
  thread_references: null,
  subject: 'Hello',
  date: '2026-11-30T10:00:00.000Z',
  from_name: 'Ann',
  from_email: 'ann@x.test',
  reply_to: [],
  to_addresses: [{ name: '', email: 'me@x.test' }],
  cc_addresses: [],
} as unknown as Message;

describe('replyDraft: which original is marked once the mail is sent', () => {
  it.each(['reply', 'replyAll', 'forward'] as const)('names the original and the kind for %s', (mode) => {
    const d = replyDraft(mode, message, undefined, new Set(['me@x.test']), 'account:a1');
    expect(d.reply?.handled).toEqual({ messageId: message.id, kind: mode });
  });
});
