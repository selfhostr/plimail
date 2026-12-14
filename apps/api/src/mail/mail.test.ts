import { inflateRawSync } from 'node:zlib';
import type { MessageRef } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import { copyErrorKind } from './actions.ts';
import {
  bccFromHeaders,
  buildZip,
  bytesMatchPreviewType,
  contentDisposition,
  crc32,
  headersFromRow,
  headerText,
  imagePrefs,
  imagesBlocked,
  messageIdFromHeaders,
  previewType,
  safeFilename,
  sameMessageId,
  servedAttachmentType,
  uniqueNames,
} from './body.ts';
import { MailOps } from './engine.ts';
import { parseListUnsubscribe } from './folders.ts';
import { pageOf } from './lists.ts';
import { messageIdForms, messageIdKey, staleAllowanceMs } from './reads.ts';
import { SearchLimiter } from './search.ts';
import { parseSnoozeUntil } from './snooze.ts';
import { refOf, resolveScope } from './store.ts';

const A = '11111111-1111-4111-8111-111111111111';

describe('MailOps (engine adapter)', () => {
  const ref = (engine: FakeMailEngine, folder: string, messageId: string | null): MessageRef => ({
    accountId: A,
    folder,
    uid: engine.seed(A, folder, { messageId }),
    messageId,
  });

  it('INV-02: refuses only the message whose UID now holds another one, and moves the rest', async () => {
    const engine = new FakeMailEngine();
    engine.addFolder(A, 'Trash');
    const good = ref(engine, 'INBOX', 'a@x');
    const stale = { ...ref(engine, 'INBOX', 'b@x'), messageId: 'someone-else@x' };
    const report = await new MailOps(engine).move([good, stale], 'Trash');
    expect(report.moved.map((m) => m.ref)).toEqual([good]);
    expect(report.refused).toEqual([stale]);
    expect(engine.messages(A, 'INBOX').map((m) => m.messageId)).toEqual(['b@x']);
  });

  it('INV-01: never hands a message without Message-ID to remove or move', async () => {
    const engine = new FakeMailEngine();
    const blind = ref(engine, 'Trash', null);
    const ops = new MailOps(engine);
    expect(await ops.remove([blind])).toEqual({ deleted: [], refused: [], failed: [blind] });
    expect((await ops.move([blind], 'INBOX')).failed).toEqual([blind]);
    expect(engine.calls.filter((c) => c.method === 'remove' || c.method === 'move')).toEqual([]);
    expect(engine.messages(A, 'Trash')).toHaveLength(1);
  });

  it('INV-01: reports a refused expunge apart, and a UID already gone as deleted', async () => {
    const engine = new FakeMailEngine();
    const good = ref(engine, 'Trash', 'a@x');
    const stale = { ...ref(engine, 'Trash', 'b@x'), messageId: 'c@x' };
    const gone = { accountId: A, folder: 'Trash', uid: 99, messageId: 'd@x' };
    const report = await new MailOps(engine).remove([good, stale, gone]);
    expect(report.deleted).toEqual([good, gone]);
    expect(report.refused).toEqual([stale]);
    expect(engine.messages(A, 'Trash').map((m) => m.messageId)).toEqual(['b@x']);
  });

  it('counts an engine failure as failed, never as done', async () => {
    const engine = new FakeMailEngine();
    engine.addFolder(A, 'Archive');
    const one = ref(engine, 'INBOX', 'a@x');
    engine.failNext('move', new Error('connection lost'));
    const report = await new MailOps(engine).move([one], 'Archive');
    expect(report).toEqual({ moved: [], refused: [], failed: [one] });
    engine.failNext('setFlags');
    expect(await new MailOps(engine).setFlag([one], 'seen', true)).toEqual({ done: [], failed: [one] });
  });
});

describe('engine refs and errors', () => {
  const row = { account_id: A, folder: 'INBOX', uid: '42', message_id: '<a@x>' };

  it("refOf carries the folder's UIDVALIDITY when the row has one (#125)", () => {
    expect(refOf({ ...row, uid_validity: '1796146613' })).toEqual({
      accountId: A,
      folder: 'INBOX',
      uid: 42,
      uidValidity: 1796146613,
      messageId: '<a@x>',
    });
    expect(refOf({ ...row, uid_validity: null })).not.toHaveProperty('uidValidity');
    expect(refOf(row)).not.toHaveProperty('uidValidity');
  });

  it("tells the engine's copy errors apart by name and code, without importing them", () => {
    const named = (name: string, code?: string) => Object.assign(new Error('x'), { name, code });
    expect(copyErrorKind(named('NotFoundError', 'gone'))).toBe('gone');
    for (const code of ['mismatch', 'unprovable', 'uidvalidity_changed'])
      expect(copyErrorKind(named('MessageMismatchError', code))).toBe('refused');
    expect(copyErrorKind(named('MessageMismatchError', 'stale'))).toBe('other');
    expect(copyErrorKind(named('NotFoundError'))).toBe('other');
    expect(copyErrorKind(new Error('connection lost'))).toBe('other');
    expect(copyErrorKind('gone')).toBe('other');
  });
});

describe('MailOps.guarded (I6)', () => {
  const one: MessageRef = { accountId: A, folder: 'INBOX', uid: 1, messageId: 'a@x' };

  it('holds the refs while the work runs and releases after it', async () => {
    const engine = new FakeMailEngine();
    const result = await new MailOps(engine).guarded([one], async () => {
      expect(engine.heldGuards).toBe(1);
      return 'done';
    });
    expect([result, engine.heldGuards]).toEqual(['done', 0]);
    expect(engine.calls.map((c) => c.method)).toEqual(['guardMove', 'releaseGuard']);
  });

  it('releases when the work throws, a failed relocate included', async () => {
    const engine = new FakeMailEngine();
    const ops = new MailOps(engine);
    await expect(
      ops.guarded([one], async () => {
        await ops.move([one], 'Archive');
        throw new Error('relocate failed');
      }),
    ).rejects.toThrow('relocate failed');
    expect(engine.heldGuards).toBe(0);
    expect(engine.calls.map((c) => c.method)).toEqual(['guardMove', 'move', 'releaseGuard']);
  });

  it('takes the guard before move even when move fails', async () => {
    const engine = new FakeMailEngine();
    engine.failNext('move');
    const ops = new MailOps(engine);
    await ops.guarded([one], () => ops.move([one], 'Archive'));
    expect(engine.calls.map((c) => c.method)).toEqual(['guardMove', 'move', 'releaseGuard']);
  });
});

describe('search limiter', () => {
  it('limits to 60 searches a minute per user', () => {
    let now = 0;
    const limiter = new SearchLimiter(() => now);
    for (let i = 0; i < 60; i++) expect(limiter.take('u')).toBeNull();
    expect(limiter.take('u')).toBe(60);
    expect(limiter.take('other')).toBeNull();
    now = 60_001;
    expect(limiter.take('u')).toBeNull();
  });
});

describe('small rules', () => {
  it('clamps pages like the old backend', () => {
    expect(pageOf(undefined, undefined)).toEqual({ limit: 50, offset: 0 });
    expect(pageOf('9999', '-3')).toEqual({ limit: 500, offset: 0 });
    expect(pageOf('abc', '20')).toEqual({ limit: 50, offset: 20 });
    expect(pageOf('900', '0', 200)).toEqual({ limit: 200, offset: 0 });
  });

  it('falls back to the unified scope for an account that is not the user', () => {
    const accounts = [
      { id: 'a', include_in_unified_inbox: true },
      { id: 'b', include_in_unified_inbox: false },
      { id: 'c', include_in_unified_inbox: null },
    ];
    expect(resolveScope(accounts, 'b')).toEqual({ accountId: 'b', ids: ['b'] });
    expect(resolveScope(accounts, 'zzz')).toEqual({ accountId: null, ids: ['a', 'c'] });
  });

  it('allows stale counts by folder count', () => {
    expect(staleAllowanceMs('INBOX', 100)).toBe(180_000);
    expect(staleAllowanceMs('Archive', 3)).toBe(180_000);
    expect(staleAllowanceMs('Archive', 21)).toBe(4 * 60_000 * 1.5);
  });

  it('checks snooze times', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    expect(parseSnoozeUntil(undefined, now)).toBe('until is required');
    expect(parseSnoozeUntil('soon', now)).toBe('until must be a valid ISO date');
    expect(parseSnoozeUntil('2026-12-01T09:00:00Z', now)).toBe('until must be in the future');
    expect(parseSnoozeUntil('2027-02-01T09:00:00Z', now)).toBe('until must be within 30 days');
    expect(parseSnoozeUntil('2026-12-02T09:00:00Z', now)).toEqual(new Date('2026-12-02T09:00:00Z'));
  });

  it('blocks remote images unless the preference, sender or a parent domain allows them', () => {
    const prefs = { block: true, addresses: ['a@x.org'], domains: ['example.com'] };
    expect(imagesBlocked(prefs, 'b@x.org', false)).toBe(true);
    expect(imagesBlocked(prefs, 'A@X.org', false)).toBe(false);
    expect(imagesBlocked(prefs, 'n@mail.example.com', false)).toBe(false);
    expect(imagesBlocked(prefs, 'b@x.org', true)).toBe(false);
    expect(imagesBlocked({ ...prefs, block: false }, 'b@x.org', false)).toBe(false);
  });

  it('reads the whitelist the previous app saved: case, spaces, @domain and .domain all mean the domain', async () => {
    const stored = (preferences: unknown) =>
      imagePrefs(
        {
          selectFrom: () => ({
            select: () => ({ where: () => ({ executeTakeFirst: async () => ({ preferences }) }) }),
          }),
        } as never,
        'u',
      );
    const legacy = await stored({
      blockRemoteImages: true,
      imageWhitelist: { domains: [' @Example.COM ', '.shop.example'], addresses: [' Bob@X.org '] },
    });
    expect(imagesBlocked(legacy, 'bob@x.org', false)).toBe(false);
    expect(imagesBlocked(legacy, 'n@mail.example.com', false)).toBe(false);
    expect(imagesBlocked(legacy, 'n@shop.example', false)).toBe(false);
    expect(imagesBlocked(legacy, 'n@other.org', false)).toBe(true);
    // blockRemoteImages: false is the old « always show »
    expect(imagesBlocked(await stored({ blockRemoteImages: false }), 'n@other.org', false)).toBe(false);
    const never = await stored({
      blockRemoteImages: true,
      remoteImages: 'never',
      imageWhitelist: { domains: ['other.org'] },
    });
    expect(imagesBlocked(never, 'n@other.org', true)).toBe(true);
  });

  it('decodes a header block line by line: UTF-8, else Windows-1252, never U+FFFD', () => {
    const block = Buffer.concat([
      Buffer.from('Subject: Zoë Łukasz\r\n', 'utf8'),
      Buffer.from('Bcc: Andr\xe9 <a@x>\r\n', 'latin1'),
      Buffer.from('Message-ID: <ID@x>', 'utf8'),
    ]);
    expect(headerText(block)).toBe('Subject: Zoë Łukasz\r\nBcc: André <a@x>\r\nMessage-ID: <ID@x>');
    expect(bccFromHeaders(headerText(block))).toEqual([{ name: 'André', email: 'a@x' }]);
  });

  it('lets a known sender through unless remoteImagesKnown is off or remoteImages is never', () => {
    const prefs = { block: true, addresses: [], domains: [] };
    expect(imagesBlocked(prefs, 'c@x.org', false, true)).toBe(false);
    expect(imagesBlocked({ ...prefs, known: true }, 'c@x.org', false, true)).toBe(false);
    expect(imagesBlocked({ ...prefs, known: false }, 'c@x.org', false, true)).toBe(true);
    expect(imagesBlocked({ ...prefs, never: true }, 'c@x.org', false, true)).toBe(true);
    expect(imagesBlocked(prefs, 'c@x.org', false, false)).toBe(true);
  });

  it("remoteImages 'never' blocks whatever the whitelist or ?remoteImages=1 say", () => {
    const never = { block: true, never: true, addresses: ['a@x.org'], domains: ['example.com'] };
    expect(imagesBlocked(never, 'a@x.org', false)).toBe(true);
    expect(imagesBlocked(never, 'n@mail.example.com', false)).toBe(true);
    expect(imagesBlocked(never, 'b@x.org', true)).toBe(true);
  });

  it('reads Bcc and Message-ID from a header block', () => {
    const headers = 'From: a@x\r\nBcc: "Doe, J" <j@x>,\r\n k@x\r\nMessage-ID: <ID@x>\r\n';
    expect(bccFromHeaders(headers)).toEqual([
      { name: 'Doe, J', email: 'j@x' },
      { name: '', email: 'k@x' },
    ]);
    expect(messageIdFromHeaders(headers)).toBe('<ID@x>');
    expect(sameMessageId('<ID@x>', ' id@X')).toBe(true);
    expect(sameMessageId('<ID@x>', null)).toBe(false);
  });

  it('rebuilds headers from the row', () => {
    const headers = headersFromRow({
      from_name: 'Ann',
      from_email: 'ann@x',
      to_addresses: [{ name: '', email: 'bob@x' }],
      subject: 'Hi\r\nthere',
      message_id: 'm@x',
    } as never);
    expect(headers).toBe('From: "Ann" <ann@x>\r\nTo: bob@x\r\nSubject: Hi there\r\nMessage-ID: <m@x>');
  });

  it('builds a safe Content-Disposition', () => {
    expect(contentDisposition('a/b‮.pdf')).toBe(`attachment; filename="a_b.pdf"; filename*=UTF-8''a_b.pdf`);
    expect(contentDisposition('résumé "1".pdf')).toBe(
      `attachment; filename="r_sum_ _1_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%221%22.pdf`,
    );
    expect(contentDisposition('')).toMatch(/^attachment; filename="attachment"/);
  });

  it('serves active attachment types as opaque bytes and keeps the others', () => {
    for (const type of [
      'text/html',
      'TEXT/HTML; charset=utf-8',
      'image/svg+xml',
      'application/xhtml+xml',
      'text/xml',
      'application/xml',
      'application/rss+xml',
      'text/javascript',
      'application/javascript',
      'application/x-javascript',
      'text/ecmascript',
      'text/vbscript',
      'text/css',
      'text/xsl',
      'not a type',
      'text/plain\r\nX: y',
      '',
      null,
    ]) {
      expect([type, servedAttachmentType(type)]).toEqual([type, 'application/octet-stream']);
    }
    for (const type of [
      'application/pdf',
      'image/png',
      'text/plain; charset=utf-8',
      'application/zip',
      'text/calendar',
    ]) {
      expect(servedAttachmentType(type)).toBe(type);
    }
  });

  it('previews only PDF and raster images, under the allowlisted type', () => {
    expect(previewType('application/pdf; name="a.pdf"')).toBe('application/pdf');
    expect(previewType('IMAGE/PNG')).toBe('image/png');
    expect(previewType('image/jpg')).toBe('image/jpeg');
    expect(previewType('image/pjpeg')).toBe('image/jpeg');
    for (const t of ['image/gif', 'image/webp', 'image/avif']) expect(previewType(t)).toBe(t);
    for (const type of [
      'image/svg+xml',
      'text/html',
      'text/plain',
      'application/xhtml+xml',
      'application/rss+xml',
      'image/bmp',
      'image/x-icon',
      'application/octet-stream',
      'application/pdf\r\nX: y',
      'toString',
      '__proto__',
      '',
      null,
    ]) {
      expect([type, previewType(type)]).toEqual([type, null]);
    }
  });

  it('checks the first bytes against the previewed type', () => {
    const b = (...x: number[]) => new Uint8Array(x);
    const s = (t: string) => new TextEncoder().encode(t);
    expect(bytesMatchPreviewType('application/pdf', s('%PDF-1.4\n'))).toBe(true);
    expect(bytesMatchPreviewType('application/pdf', s(' %PDF-1.4'))).toBe(false);
    expect(bytesMatchPreviewType('application/pdf', s('<html>%PDF-'))).toBe(false);
    expect(bytesMatchPreviewType('image/png', b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(true);
    expect(bytesMatchPreviewType('image/png', b(0x89, 0x50, 0x4e, 0x47))).toBe(false);
    expect(bytesMatchPreviewType('image/jpeg', b(0xff, 0xd8, 0xff, 0xdb))).toBe(true);
    expect(bytesMatchPreviewType('image/gif', s('GIF87a'))).toBe(true);
    expect(bytesMatchPreviewType('image/gif', s('GIF88a'))).toBe(false);
    expect(bytesMatchPreviewType('image/webp', s('RIFF\0\0\0\0WEBPVP8L'))).toBe(true);
    expect(bytesMatchPreviewType('image/webp', s('RIFF\0\0\0\0WAVEfmt '))).toBe(false);
    const ftyp = (size: number, ...brands: string[]) =>
      new Uint8Array([
        0,
        0,
        0,
        size,
        ...s('ftyp'),
        ...s(brands[0] ?? ''),
        0,
        0,
        0,
        0,
        ...s(brands.slice(1).join('')),
      ]);
    expect(bytesMatchPreviewType('image/avif', ftyp(20, 'avif', 'mif1'))).toBe(true);
    expect(bytesMatchPreviewType('image/avif', ftyp(24, 'mif1', 'miaf', 'avis'))).toBe(true);
    // A brand past the box's own size is not one of its brands; HEIC is not AVIF.
    expect(bytesMatchPreviewType('image/avif', ftyp(20, 'mif1', 'heic', 'avif'))).toBe(false);
    expect(bytesMatchPreviewType('image/avif', ftyp(20, 'heic', 'mif1'))).toBe(false);
    // The right bytes under another type, or an unknown type: refused.
    expect(bytesMatchPreviewType('image/png', s('%PDF-1.4'))).toBe(false);
    expect(bytesMatchPreviewType('image/svg+xml', s('<svg'))).toBe(false);
    expect(bytesMatchPreviewType('application/pdf', new Uint8Array())).toBe(false);
  });

  it('builds an inline Content-Disposition with the same cleaned name', () => {
    expect(contentDisposition('a/b‮.pdf', 'inline')).toBe(
      `inline; filename="a_b.pdf"; filename*=UTF-8''a_b.pdf`,
    );
  });

  it('makes names safe on Windows too', () => {
    expect(safeFilename('.')).toBe('attachment');
    expect(safeFilename('..')).toBe('attachment');
    expect(safeFilename('a:b.txt')).toBe('a_b.txt');
    expect(safeFilename('CON')).toBe('CON_');
    expect(safeFilename('nul.txt')).toBe('nul_.txt');
    expect(safeFilename('Lpt9.tar.gz')).toBe('Lpt9_.tar.gz');
    expect(safeFilename('COM0')).toBe('COM0');
    expect(safeFilename('console.txt')).toBe('console.txt');
    expect(uniqueNames(['aux', 'aux'].map(safeFilename))).toEqual(['aux_', 'aux_ (2)']);
  });

  it('numbers duplicate names in a ZIP', () => {
    expect(uniqueNames(['a.pdf', 'a.pdf', 'b', 'b', 'a.pdf'])).toEqual([
      'a.pdf',
      'a (2).pdf',
      'b',
      'b (2)',
      'a (3).pdf',
    ]);
  });

  it('writes a ZIP whose entries inflate back to the input', () => {
    const content = new TextEncoder().encode('hello hello hello');
    const zip = Buffer.from(buildZip([{ name: 'h.txt', content }]));
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt32LE(14)).toBe(crc32(content));
    const nameLen = zip.readUInt16LE(26);
    const size = zip.readUInt32LE(18);
    const data = zip.subarray(30 + nameLen, 30 + nameLen + size);
    expect(new TextDecoder().decode(inflateRawSync(data))).toBe('hello hello hello');
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('finds the https link and the mailto of List-Unsubscribe', () => {
    expect(parseListUnsubscribe('<mailto:u@x?subject=stop>, <http://x/u>, <https://x/u?a=1>')).toEqual({
      url: 'https://x/u?a=1',
      mailto: 'mailto:u@x?subject=stop',
    });
    expect(parseListUnsubscribe('nothing')).toEqual({ url: null, mailto: null });
  });
});

describe('MailOps with the per-ref answers of #54', () => {
  const ref = (uid: number): MessageRef => ({ accountId: A, folder: 'Trash', uid, messageId: `m${uid}@x` });

  it('INV-01: reads per-ref remove outcomes, so a refused expunge never counts as deleted', async () => {
    const engine = new FakeMailEngine();
    engine.remove = (async () => [
      { ref: ref(1), outcome: 'removed' },
      { ref: ref(2), outcome: 'mismatch' },
      { ref: ref(3), outcome: 'gone' },
      { ref: ref(4), outcome: 'uidvalidity_changed' },
    ]) as never;
    const report = await new MailOps(engine).remove([ref(1), ref(2), ref(3), ref(4), ref(5)]);
    expect(report.deleted.map((r) => r.uid)).toEqual([1, 3]);
    expect(report.refused.map((r) => r.uid)).toEqual([2, 4]);
    expect(report.failed.map((r) => r.uid)).toEqual([5]);
  });

  it('INV-02: tells a refused move from a failed one', async () => {
    const engine = new FakeMailEngine();
    engine.move = (async () => ({
      moved: [{ from: ref(1), newUid: 7 }],
      failed: [
        { ref: ref(2), reason: 'mismatch' },
        { ref: ref(3), reason: 'not_moved' },
      ],
    })) as never;
    const report = await new MailOps(engine).move([ref(1), ref(2), ref(3)], 'INBOX');
    expect(report.moved).toEqual([{ ref: ref(1), newUid: 7 }]);
    expect(report.refused).toEqual([ref(2)]);
    expect(report.failed).toEqual([ref(3)]);
  });
});

describe('messageIdForms', () => {
  it('tries both bracket spellings, and the domain as given and lowercased (RFC 5322)', () => {
    expect(messageIdForms('<CAF=Abc@Mail.Example.COM>')).toEqual([
      '<CAF=Abc@Mail.Example.COM>',
      'CAF=Abc@Mail.Example.COM',
      '<CAF=Abc@mail.example.com>',
      'CAF=Abc@mail.example.com',
    ]);
    expect(messageIdForms(' abc@x.org ')).toEqual(['<abc@x.org>', 'abc@x.org']);
  });

  it('keeps the left part case-sensitive and the last @ as the separator', () => {
    expect(messageIdForms('<A@b@X.ORG>')).toContain('<A@b@x.org>');
    expect(messageIdForms('<A@b@X.ORG>')?.some((f) => f.includes('a@'))).toBe(false);
  });

  it('removes folding whitespace, accepts an id without @, refuses empty or nested brackets', () => {
    expect(messageIdForms('<abc@\r\n x.org>')).toEqual(['<abc@x.org>', 'abc@x.org']);
    expect(messageIdForms('no-at-sign')).toEqual(['<no-at-sign>', 'no-at-sign']);
    expect(messageIdForms('<>')).toBeNull();
    expect(messageIdForms('<a@b> <c@d>')).toBeNull();
  });

  it('keys a spelling as RFC 5322 compares it', () => {
    expect(messageIdKey('<CAF=Abc@Mail.Example.COM>')).toBe('CAF=Abc@mail.example.com');
    expect(messageIdKey('CAF=Abc@mail.example.com')).toBe('CAF=Abc@mail.example.com');
    expect(messageIdKey('<A@b@X.ORG>')).toBe('A@b@x.org');
    expect(messageIdKey('<@X.ORG>')).toBe('@X.ORG');
  });

  it('adds the 500-character cut the old column stored', () => {
    const long = `${'x'.repeat(600)}@example.org`;
    const forms = messageIdForms(`<${long}>`) ?? [];
    expect(forms).toContain(`<${long}`.slice(0, 500));
    expect(forms).toContain(long.slice(0, 500));
  });
});
