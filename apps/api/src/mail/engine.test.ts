import type { MailEngine, MessageRef } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { headerText } from './body.ts';
import { EngineUnsupportedError, MailOps } from './engine.ts';

// A hand-made engine: each test says exactly what the server answers.
const A = '11111111-1111-4111-8111-111111111111';
const ref = (uid: number, folder = 'INBOX', messageId: string | null = `m${uid}@x`): MessageRef => ({
  accountId: A,
  folder,
  uid,
  messageId,
});
const ops = (engine: Partial<MailEngine> & Record<string, unknown>) => new MailOps(engine as MailEngine);

describe('MailOps.move', () => {
  it('treats a UIDVALIDITY change like a mismatch: refused, not failed', async () => {
    const r = ref(1);
    const report = await ops({
      move: async (group: MessageRef[]) => ({
        moved: [],
        failed: group.map((g) => ({ ref: g, reason: 'uidvalidity_changed' })),
      }),
    }).move([r], 'Trash');
    expect(report).toEqual({ moved: [], refused: [r], failed: [] });
  });

  it('counts a refusal that is not about identity (not moved) as failed', async () => {
    const r = ref(1);
    const report = await ops({
      move: async (group: MessageRef[]) => ({
        moved: [],
        failed: group.map((g) => ({ ref: g, reason: 'not_moved' })),
      }),
    }).move([r], 'Trash');
    expect(report).toEqual({ moved: [], refused: [], failed: [r] });
  });

  it('never calls a ref moved when the engine does not answer for it', async () => {
    const [one, two] = [ref(1), ref(2)] as [MessageRef, MessageRef];
    const report = await ops({
      move: async () => ({ moved: [{ from: one, newUid: 7 }], failed: [] }),
    }).move([one, two], 'Trash');
    expect(report.moved).toEqual([{ ref: one, newUid: 7 }]);
    expect(report.failed).toEqual([two]);
  });

  it('moves per folder: one failing folder does not fail the others', async () => {
    const inbox = ref(1, 'INBOX');
    const spam = ref(2, 'Spam');
    const report = await ops({
      move: async (group: MessageRef[]) => {
        if (group[0]?.folder === 'Spam') throw new Error('connection lost');
        return { moved: group.map((from) => ({ from, newUid: 9 })), failed: [] };
      },
    }).move([inbox, spam], 'Archive');
    expect(report.moved.map((m) => m.ref)).toEqual([inbox]);
    expect(report.failed).toEqual([spam]);
  });
});

describe('MailOps.remove', () => {
  it('fails a ref the engine gives no outcome for, and a whole batch when the call throws', async () => {
    const [one, two] = [ref(1), ref(2)] as [MessageRef, MessageRef];
    expect(await ops({ remove: async () => [{ ref: one, outcome: 'removed' }] }).remove([one, two])).toEqual({
      deleted: [one],
      refused: [],
      failed: [two],
    });
    expect(
      await ops({
        remove: async () => {
          throw new Error('connection lost');
        },
      }).remove([one, two]),
    ).toEqual({ deleted: [], refused: [], failed: [one, two] });
  });

  it('refuses on unprovable and on UIDVALIDITY change', async () => {
    const [one, two] = [ref(1), ref(2)] as [MessageRef, MessageRef];
    const report = await ops({
      remove: async () => [
        { ref: one, outcome: 'unprovable' },
        { ref: two, outcome: 'uidvalidity_changed' },
      ],
    }).remove([one, two]);
    expect(report.refused).toEqual([one, two]);
    expect(report.deleted).toEqual([]);
  });
});

describe('MailOps.setFlag', () => {
  it('retries a failed batch one message at a time and reports which ones the server took', async () => {
    const [one, two, three] = [ref(1), ref(2), ref(3)] as [MessageRef, MessageRef, MessageRef];
    const calls: number[][] = [];
    const report = await ops({
      setFlags: async (refs: MessageRef[]) => {
        calls.push(refs.map((r) => r.uid));
        if (refs.length > 1 || refs[0]?.uid === 2) throw new Error('no');
      },
    }).setFlag([one, two, three], 'flagged', true);
    expect(report).toEqual({ done: [one, three], failed: [two] });
    expect(calls).toEqual([[1, 2, 3], [1], [2], [3]]);
  });

  it('does not call the server for an empty list, and maps the flag and direction', async () => {
    const seen: unknown[] = [];
    const o = ops({ setFlags: async (...args: unknown[]) => void seen.push(args) });
    expect(await o.setFlag([], 'seen', true)).toEqual({ done: [], failed: [] });
    expect(seen).toEqual([]);
    const r = ref(1);
    await o.setFlag([r], 'seen', false);
    expect(seen).toEqual([[[r], ['\\Seen'], 'remove']]);
  });
});

describe('fetchHeaders', () => {
  const bytes = (...parts: Array<string | number>) =>
    new Uint8Array(parts.flatMap((p) => (typeof p === 'number' ? [p] : [...Buffer.from(p, 'latin1')])));

  // MailOps hands the bytes over untouched; the routes decode them with headerText (mail/body.ts).
  const headers = (block: Uint8Array): Record<string, unknown> => ({ fetchHeaders: async () => block });

  it('reads the bytes of the IMAP engine as UTF-8 when they are', async () => {
    const o = ops(headers(bytes('Subject: ', 0xc3, 0xa9, '\r\n')));
    expect(headerText(await o.fetchHeaders(ref(1)))).toBe('Subject: \u00e9\r\n');
  });

  it('reads raw 8-bit bytes as Windows-1252, not U+FFFD (INV-13)', async () => {
    const o = ops(headers(bytes('Subject: ', 0xe9, '\r\n')));
    expect(headerText(await o.fetchHeaders(ref(1)))).toBe('Subject: \u00e9\r\n');
  });
});

describe('capabilities the engine may lack', () => {
  it('throws EngineUnsupportedError instead of a TypeError', async () => {
    const o = ops({});
    const r = ref(1);
    await expect(o.copy(r, 'X')).rejects.toBeInstanceOf(EngineUnsupportedError);
    await expect(o.createFolder(A, 'X')).rejects.toBeInstanceOf(EngineUnsupportedError);
    await expect(o.renameFolder(A, 'X', 'Y')).rejects.toBeInstanceOf(EngineUnsupportedError);
    await expect(o.deleteFolder(A, 'X')).rejects.toBeInstanceOf(EngineUnsupportedError);
  });

  it('copy: throws when the engine does not confirm the copy, returns the new UID otherwise', async () => {
    const r = ref(1);
    await expect(ops({ copy: async () => [] }).copy(r, 'X')).rejects.toThrow('copy not confirmed');
    expect(await ops({ copy: async () => [{ from: r, newUid: 4 }] }).copy(r, 'X')).toBe(4);
    expect(await ops({ copy: async () => [{ from: r, newUid: null }] }).copy(r, 'X')).toBeNull();
  });
});

describe('MailOps.prefetchVerdict', () => {
  it('says later while the account cools down, yes once the time has passed', () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(ops({ health: () => ({ cooldownUntil: soon }) as never }).prefetchVerdict(A)).toBe('later');
    expect(ops({ health: () => ({ cooldownUntil: past }) as never }).prefetchVerdict(A)).toBe('yes');
    expect(ops({ health: () => ({ cooldownUntil: null }) as never }).prefetchVerdict(A)).toBe('yes');
  });
});

describe('MailOps.contentIds', () => {
  it('normalizes Content-IDs given by the engine without reading the message', async () => {
    let read = false;
    const o = ops({
      fetchRaw: async () => {
        read = true;
        return new Uint8Array();
      },
    });
    const map = await o.contentIds(ref(1), [
      { partId: '2', contentId: '<Logo@X>' },
      { partId: '3', contentId: null as never },
    ]);
    expect([...map]).toEqual([['logo@x', { partId: '2' }]]);
    expect(read).toBe(false);
  });

  it('falls back to the source of the message when the engine gives none', async () => {
    const raw = Buffer.from(
      [
        'From: a@x',
        'Content-Type: multipart/related; boundary=b',
        '',
        '--b',
        'Content-Type: text/html',
        '',
        '<img src="cid:pic@x">',
        '--b',
        'Content-Type: image/png',
        'Content-ID: <Pic@X>',
        'Content-Transfer-Encoding: base64',
        '',
        'AAAA',
        '--b--',
        '',
      ].join('\r\n'),
    );
    const map = await ops({ fetchRaw: async () => raw }).contentIds(ref(1), [
      { partId: '2', contentId: undefined },
    ]);
    expect([...map.keys()]).toEqual(['pic@x']);
  });
});
