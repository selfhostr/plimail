import type { MailEngine, MessageRef } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { engineMailbox } from './engineMailbox.ts';

const ref: MessageRef = { accountId: 'a', folder: 'Drafts', uid: 5, messageId: '<m@x>' };
const mailbox = (engine: Record<string, unknown>) => engineMailbox(engine as unknown as MailEngine);

describe('removeIfMessageId (INV-01: a draft is never expunged on a guess)', () => {
  const outcome = (o: string | undefined) =>
    mailbox({ remove: async () => (o === undefined ? [] : [{ ref, outcome: o }]) }).removeIfMessageId(ref);

  it('passes removed, gone and mismatch on', async () => {
    expect(await outcome('removed')).toBe('removed');
    expect(await outcome('gone')).toBe('gone');
    expect(await outcome('mismatch')).toBe('mismatch');
  });

  it('treats unprovable and a UIDVALIDITY change as a mismatch, never as removed', async () => {
    expect(await outcome('unprovable')).toBe('mismatch');
    expect(await outcome('uidvalidity_changed')).toBe('mismatch');
  });

  it('throws when the expunge is not confirmed, so the caller keeps its copy', async () => {
    await expect(outcome('failed')).rejects.toThrow('expunge not confirmed');
    await expect(outcome(undefined)).rejects.toThrow('expunge not confirmed');
  });
});

describe('the rest of the port', () => {
  it('reads the header block alone when the engine can, its bytes as they are, ended by a blank line', async () => {
    const bytes = new Uint8Array([...Buffer.from('Subject: ', 'latin1'), 0xe9, 0x0d, 0x0a]);
    const block = await mailbox({ fetchHeaders: async () => bytes }).fetchHeaderBlock(ref);
    expect([...block]).toEqual([...bytes, 0x0d, 0x0a, 0x0d, 0x0a]);
  });

  it('falls back to the whole message when it cannot', async () => {
    const raw = new Uint8Array([1, 2, 3]);
    expect(await mailbox({ fetchRaw: async () => raw }).fetchHeaderBlock(ref)).toBe(raw);
  });

  it('answers null for a part that is not there', async () => {
    expect(await mailbox({ fetchParts: async () => [] }).fetchPart(ref, '9')).toBeNull();
    const data = new Uint8Array([1]);
    expect(
      await mailbox({ fetchParts: async () => [{ partId: '1', data, contentType: 'text/plain' }] }).fetchPart(
        ref,
        '1',
      ),
    ).toEqual({ data, contentType: 'text/plain' });
  });

  it('removes a draft the composer saved with removeDraft, which the engine checks for \\Draft', async () => {
    const calls: unknown[] = [];
    await mailbox({ removeDraft: async (...a: unknown[]) => void calls.push(a) }).removeUnchecked(
      'a',
      'Drafts',
      5,
    );
    expect(calls).toEqual([['a', 'Drafts', 5]]);
  });

  it('sets and clears a flag on exactly the message asked', async () => {
    const calls: unknown[] = [];
    const m = mailbox({ setFlags: async (...a: unknown[]) => void calls.push(a) });
    await m.addFlag(ref, '$MDNSent');
    await m.removeFlag(ref, '$Forwarded');
    expect(calls).toEqual([
      [[ref], ['$MDNSent'], 'add'],
      [[ref], ['$Forwarded'], 'remove'],
    ]);
  });
});
