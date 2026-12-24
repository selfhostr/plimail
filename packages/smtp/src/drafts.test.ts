import { describe, expect, it, vi } from 'vitest';
import type { HtmlTools, Identity } from './compose.ts';
import {
  type DraftBookkeeping,
  type DraftDeps,
  type DraftMailbox,
  deleteDraft,
  saveDraft,
  singleUid,
  validateDraftInput,
} from './drafts.ts';
import type { SendError } from './errors.ts';

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };
const me: Identity = {
  fromName: 'Ann',
  fromEmail: 'ann@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: false,
};

function deps(over: Partial<DraftMailbox> = {}, rows: Record<number, string | null> = { 5: '<old@x>' }) {
  const calls: string[] = [];
  const mailbox: DraftMailbox = {
    append: vi.fn(async (_a, _f, raw: Uint8Array, flags: string[]) => {
      calls.push(
        `append:${flags.join(' ')}:${Buffer.from(raw).includes('data-plimail-signature') ? 'marked' : 'plain'}`,
      );
      return 9;
    }),
    findUidByMessageId: vi.fn(async () => 11),
    removeIfMessageId: vi.fn(async (ref) => {
      calls.push(`remove:${ref.uid}:${ref.messageId}`);
      return 'removed' as const;
    }),
    removeUnchecked: vi.fn(async (_a, _f, uid) => void calls.push(`unchecked:${uid}`)),
    syncFolder: vi.fn(async () => {}),
    ...over,
  };
  const drafts: DraftBookkeeping = {
    draftsFolder: async () => 'Drafts',
    isDraftsFolder: async (_a, f) => f === 'Drafts',
    ownsAccount: async (_u, a) => a === 'acc',
    rowMessageId: async (_a, _f, uid) => rows[uid],
    isEncrypted: vi.fn(async () => false),
    writeDraftRow: vi.fn(async (_a, _f, uid) => void calls.push(`row:${uid}`)),
    deleteRow: vi.fn(async (_a, _f, uid) => void calls.push(`delrow:${uid}`)),
    changed: vi.fn(() => void calls.push('changed')),
  };
  const d: DraftDeps = { mailbox, drafts, html };
  return { d, calls, mailbox, drafts };
}

const body = { accountId: 'acc', to: 'b@example.test', subject: 'S', body: 'hi' };

describe('saveDraft', () => {
  it('keeps the priority and the read receipt request in the saved copy', async () => {
    let raw = '';
    const { d } = deps({
      append: vi.fn(async (_a, _f, r: Uint8Array) => {
        raw = Buffer.from(r).toString('latin1');
        return 9;
      }),
    });
    await saveDraft('u', validateDraftInput({ ...body, priority: 'high', readReceipt: true }), me, d);
    expect(raw).toMatch(/^X-Priority: 1/im);
    expect(raw).toMatch(/^Disposition-Notification-To: /im);
    await saveDraft('u', validateDraftInput({ ...body, priority: 'urgent' }), me, d);
    expect(raw).not.toMatch(/^X-Priority:/im);
    expect(raw).not.toMatch(/^Disposition-Notification-To:/im);
  });

  describe('encrypted', () => {
    const armored = '-----BEGIN PGP MESSAGE-----\n\nwcBMA0\n=abcd\n-----END PGP MESSAGE-----';
    const sealed = { accountId: 'acc', to: 'b@example.test', subject: 'S', pgp: { encrypted: armored } };
    const existing = { existingUid: 5, existingFolder: 'Drafts' };

    it('is stored as the ciphertext alone, and refuses anything in the clear beside it', async () => {
      const { d, calls } = deps();
      const renderPgp = vi.fn(async () => Buffer.from('sealed'));
      await saveDraft('u', validateDraftInput(sealed), me, { ...d, renderPgp });
      expect(renderPgp).toHaveBeenCalledWith(expect.anything(), {
        kind: 'encrypted',
        armored: expect.stringContaining('BEGIN PGP MESSAGE'),
      });
      expect(calls[0]).toBe('append:\\Draft \\Seen:plain');
      expect(d.drafts.writeDraftRow).toHaveBeenCalledWith('acc', 'Drafts', 9, {
        messageId: expect.any(String),
        raw: Buffer.from('sealed'),
        keepBody: false,
      });
      for (const beside of [
        { body: 'x' },
        { quotedBodyHtml: '<p>x</p>' },
        { bcc: ['c@example.test'] },
        { attachments: [{ filename: 'a', contentBase64: 'YQ==' }] },
      ])
        expect(() => validateDraftInput({ ...sealed, ...beside })).toThrow(/inside the encryption/);
      expect(() =>
        validateDraftInput({ ...sealed, pgp: { signed: { content: 'x', signature: 'y' } } }),
      ).toThrow();
    });

    it('is neither replaced nor deleted by a client that did not read it', async () => {
      const { d, calls, drafts } = deps();
      vi.mocked(drafts.isEncrypted).mockResolvedValue(true);
      const blind = saveDraft('u', validateDraftInput({ ...body, ...existing }), me, d);
      await expect(blind).rejects.toMatchObject({ status: 409, code: 'draft_encrypted' });
      const q = { uid: '5', accountId: 'acc', folder: 'Drafts' };
      await expect(deleteDraft('u', q, d)).rejects.toMatchObject({ status: 409, code: 'draft_encrypted' });
      expect(calls).toEqual([]);
      await saveDraft('u', validateDraftInput({ ...body, ...existing, existingEncrypted: true }), me, d);
      expect(calls).toContain('delrow:5');
      calls.length = 0;
      await deleteDraft('u', { ...q, encrypted: true }, d);
      expect(calls).toContain('delrow:5');
    });
  });

  it('appends the new copy first, then removes the old one checked by Message-ID', async () => {
    const { d, calls } = deps();
    const result = await saveDraft(
      'u',
      validateDraftInput({ ...body, existingUid: 5, existingFolder: 'Drafts', includeIdentity: true }),
      me,
      d,
    );
    expect(calls).toEqual([
      'append:\\Draft \\Seen:marked',
      'row:9',
      'remove:5:<old@x>',
      'delrow:5',
      'changed',
    ]);
    expect(result).toMatchObject({ uid: 9, folder: 'Drafts' });
    expect(result.messageId).toMatch(/^<[0-9a-f]{32}@example\.test>$/);
  });

  it('never touches an old copy given as a range, or without a row Message-ID', async () => {
    for (const existingUid of ['1:*', '5,6', -1, 0, 1.5]) {
      const { d, calls } = deps();
      await saveDraft('u', validateDraftInput({ ...body, existingUid, existingFolder: 'Drafts' }), me, d);
      expect(calls.some((c) => c.startsWith('remove'))).toBe(false);
    }
    const { d, calls } = deps({}, { 5: null });
    await saveDraft('u', validateDraftInput({ ...body, existingUid: 5, existingFolder: 'Drafts' }), me, d);
    expect(calls.some((c) => c.startsWith('remove'))).toBe(false);
  });

  it('leaves the old copy when its folder is not a Drafts folder or the account not the user', async () => {
    const a = deps();
    await saveDraft('u', validateDraftInput({ ...body, existingUid: 5, existingFolder: 'INBOX' }), me, a.d);
    const b = deps();
    await saveDraft(
      'u',
      validateDraftInput({ ...body, existingUid: 5, existingFolder: 'Drafts', existingAccountId: 'theirs' }),
      me,
      b.d,
    );
    expect([...a.calls, ...b.calls].some((c) => c.startsWith('remove'))).toBe(false);
  });

  it('keeps the old row when the server copy is another message', async () => {
    const { d, calls } = deps({ removeIfMessageId: async () => 'mismatch' });
    await saveDraft('u', validateDraftInput({ ...body, existingUid: 5, existingFolder: 'Drafts' }), me, d);
    expect(calls).not.toContain('delrow:5');
  });

  it('finds the uid by Message-ID without UIDPLUS', async () => {
    const { d } = deps({ append: async () => null });
    expect((await saveDraft('u', validateDraftInput(body), me, d)).uid).toBe(11);
  });

  it('keeps the old copy when the APPEND fails', async () => {
    const { d, calls } = deps({ append: async () => Promise.reject(new Error('NO over quota')) });
    await expect(
      saveDraft('u', validateDraftInput({ ...body, existingUid: 5, existingFolder: 'Drafts' }), me, d),
    ).rejects.toMatchObject({
      status: 500,
      message: 'NO over quota',
    });
    expect(calls).toEqual([]);
  });

  it('answers 422 without a Drafts folder', async () => {
    const { d } = deps();
    d.drafts.draftsFolder = async () => null;
    await expect(saveDraft('u', validateDraftInput(body), me, d)).rejects.toMatchObject({ status: 422 });
  });
});

describe('validateDraftInput', () => {
  it('checks the account, reply headers, files and PGP', () => {
    const bad = (b: object, msg: string) => expect(() => validateDraftInput({ ...body, ...b })).toThrow(msg);
    expect(() => validateDraftInput({})).toThrow('accountId required');
    bad({ inReplyTo: '<a@x> <b@x>' }, 'Invalid reply header');
    bad({ references: `<a@x> ${'<b@x> '.repeat(2000)}` }, 'Invalid reply header');
    bad(
      { attachments: Array.from({ length: 6 }, () => ({ filename: 'a', contentBase64: '' })) },
      'attachments: 5 files max',
    );
    bad({ attachments: [{ filename: '../a', contentBase64: '' }] }, 'Invalid attachment filename');
    bad({ attachments: [{ filename: 'a', contentBase64: '%%' }] }, 'Invalid attachment content');
    bad(
      { attachments: [{ filename: 'a', contentBase64: 'A'.repeat(21 * 1024 * 1024) }] },
      'Attachments are too large (15 MB max)',
    );
    bad({ pgp: { encrypted: 'x' } }, 'pgp.encrypted must be an armored OpenPGP message');
    expect(validateDraftInput({ ...body, to: ['', 'x@y'], references: '<a@x> <b@x>' })).toMatchObject({
      to: ['x@y'],
      references: '<a@x> <b@x>',
    });
  });
  it('takes only a single positive uid', () => {
    expect(singleUid(5)).toBe(5);
    expect(singleUid('12')).toBe(12);
    expect(singleUid('1:*')).toBeNull();
    expect(singleUid(0)).toBeNull();
  });
});

describe('deleteDraft', () => {
  it('deletes a draft whose server copy is still the row', async () => {
    const { d, calls } = deps();
    expect(await deleteDraft('u', { uid: '5', accountId: 'acc', folder: 'Drafts' }, d)).toEqual({ ok: true });
    expect(calls).toEqual(['remove:5:<old@x>', 'delrow:5', 'changed']);
  });
  it('refuses with 409 and drops the stale row when the uid holds another message', async () => {
    const { d, calls, mailbox } = deps({ removeIfMessageId: async () => 'mismatch' });
    await expect(deleteDraft('u', { uid: 5, accountId: 'acc', folder: 'Drafts' }, d)).rejects.toMatchObject({
      status: 409,
    });
    expect(calls).toEqual(['delrow:5', 'changed']);
    expect(mailbox.syncFolder).toHaveBeenCalledWith('acc', 'Drafts');
  });
  it('deletes a uid without a row unchecked (the composer saved it)', async () => {
    const { d, calls } = deps();
    await deleteDraft('u', { uid: 77, accountId: 'acc', folder: 'Drafts' }, d);
    expect(calls).toEqual(['unchecked:77', 'changed']);
  });
  it('checks uid, query, account and folder', async () => {
    const { d } = deps();
    const status = (q: object) =>
      deleteDraft('u', q as never, d).catch((e: SendError) => [e.status, e.message]);
    expect(await status({ uid: '1:*', accountId: 'acc', folder: 'Drafts' })).toEqual([400, 'Invalid uid']);
    expect(await status({ uid: 1, folder: 'Drafts' })).toEqual([400, 'accountId and folder required']);
    expect(await status({ uid: 1, accountId: 'theirs', folder: 'Drafts' })).toEqual([
      404,
      'Account not found',
    ]);
    expect(await status({ uid: 1, accountId: 'acc', folder: 'INBOX' })).toEqual([
      400,
      'Folder is not a Drafts folder',
    ]);
  });
});
