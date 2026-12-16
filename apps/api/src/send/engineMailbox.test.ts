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
  it('reads the header block and the server flags in one call, the block as bytes ended by a blank line', async () => {
    const calls: unknown[][] = [];
    const fetchHeaders = async (...args: unknown[]) => {
      calls.push(args);
      return { headers: Buffer.from('Subject: é', 'utf8'), flags: ['$MDNSent', '\\Seen'] };
    };
    const { block, flags } = await mailbox({ fetchHeaders }).fetchHeadersAndFlags(ref);
    expect(Buffer.from(block)).toEqual(Buffer.from('Subject: é\r\n\r\n', 'utf8'));
    expect(flags).toEqual(['$MDNSent', '\\Seen']);
    expect(calls).toEqual([[ref, { withFlags: true }]]);
  });

  it('keeps a raw 8-bit header that is not UTF-8 byte for byte', async () => {
    const headers = Buffer.from('Message-ID: <m@x>\r\nSubject: caf\xe9', 'latin1');
    const fetchHeaders = async () => ({ headers, flags: [] });
    const { block } = await mailbox({ fetchHeaders }).fetchHeadersAndFlags(ref);
    expect(Buffer.from(block)).toEqual(Buffer.concat([headers, Buffer.from('\r\n\r\n')]));
  });

  it('never falls back to the synced flags: a failed read throws', async () => {
    const fetchHeaders = async () => {
      throw new Error('the server returned no FLAGS');
    };
    await expect(mailbox({ fetchHeaders }).fetchHeadersAndFlags(ref)).rejects.toThrow('no FLAGS');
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

  it('adds a flag through setFlagsReport: true only when stored, false when gone, throws when refused', async () => {
    const calls: unknown[] = [];
    let report: { applied: MessageRef[]; gone: MessageRef[]; refused: unknown[]; skipped: MessageRef[] } = {
      applied: [ref],
      gone: [],
      refused: [],
      skipped: [],
    };
    const m = mailbox({
      setFlagsReport: async (...a: unknown[]) => {
        calls.push(a);
        return report;
      },
      setFlags: async () => {
        throw new Error('not this path');
      },
    });
    expect(await m.addFlag(ref, '\\Answered')).toBe(true);
    report = { applied: [], gone: [ref], refused: [], skipped: [] };
    expect(await m.addFlag(ref, '\\Answered')).toBe(false);
    report = { applied: [], gone: [], refused: [{ ref, reason: 'uidvalidity_changed' }], skipped: [] };
    await expect(m.addFlag(ref, '\\Answered')).rejects.toThrow(/uidvalidity_changed/);
    expect(calls).toEqual([
      [[ref], ['\\Answered'], 'add'],
      [[ref], ['\\Answered'], 'add'],
      [[ref], ['\\Answered'], 'add'],
    ]);
  });

  it('adds a keyword through setKeywords, so a folder whose PERMANENTFLAGS cannot keep it answers false', async () => {
    const calls: unknown[] = [];
    const report = (applied: MessageRef[]) => ({ applied, gone: [], refused: [], unsupported: [] });
    let applied: MessageRef[] = [ref];
    const m = mailbox({
      setKeywords: async (...a: unknown[]) => {
        calls.push(a);
        return report(applied);
      },
      setFlags: async () => {
        throw new Error('not this path');
      },
    });
    expect(await m.addKeyword(ref, '$Forwarded')).toBe(true);
    applied = [];
    expect(await m.addKeyword(ref, '$Forwarded')).toBe(false);
    expect(calls).toEqual([
      [[ref], ['$Forwarded'], 'add'],
      [[ref], ['$Forwarded'], 'add'],
    ]);
  });

  it('falls back to a plain STORE when the engine has no setKeywords', async () => {
    const calls: unknown[] = [];
    const m = mailbox({ setFlags: async (...a: unknown[]) => void calls.push(a) });
    expect(await m.addKeyword(ref, '$Forwarded')).toBe(true);
    expect(calls).toEqual([[[ref], ['$Forwarded'], 'add']]);
  });
});
