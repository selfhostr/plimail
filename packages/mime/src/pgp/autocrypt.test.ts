import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  authenticationFailed,
  MAX_AUTOCRYPT_KEYDATA_BYTES,
  parseAutocryptValue,
  readAutocrypt,
} from './autocrypt.ts';
import { ALICE, ALICE_FPR, CAROL, CAROL_FPR, REV, SIG } from './keys.testkit.ts';
import { dearmor, readPackets, TAG } from './packets.ts';

const NOW = new Date('2026-12-02T00:00:00Z');
const corpus = (f: string) =>
  new Uint8Array(readFileSync(new URL(`../../test/corpus/${f}`, import.meta.url)));

const fold = (b64: string) => (b64.match(/.{1,76}/g) ?? []).join('\r\n ');
function message(from: string, autocrypt: string[], extra: string[] = []): Uint8Array {
  const lines = [
    `From: ${from}`,
    'To: bob@example.test',
    'Date: Tue, 01 Dec 2026 10:00:00 +0100',
    'Subject: hi',
    ...extra,
    ...autocrypt.map((v) => `Autocrypt: ${v}`),
    '',
    'body',
  ];
  return Buffer.from(lines.join('\r\n'));
}
const header = (addr: string, key: string, more = '') => `addr=${addr};${more} keydata=\r\n ${fold(key)}`;

describe('Autocrypt header', () => {
  it('keeps the key of a valid header, cut down, with its fingerprint and timestamp', () => {
    const r = readAutocrypt(corpus('autocrypt-valid.eml'), { now: NOW });
    expect(r).toMatchObject({
      ok: true,
      addr: 'alice@example.test',
      fingerprint: ALICE_FPR,
      preferEncrypt: 'mutual',
      authFailed: false,
      timestamp: '2026-12-01T09:00:00.000Z',
    });
    if (!r.ok) return;
    expect(dearmor(r.armored).bytes).toEqual(Buffer.from(ALICE, 'base64'));
  });

  it('leaves out other user IDs, third-party certifications and extra subkeys', () => {
    const r = readAutocrypt(message('Carol <carol@example.test>', [header('carol@example.test', CAROL)]), {
      now: NOW,
    });
    expect(r).toMatchObject({ ok: true, fingerprint: CAROL_FPR, preferEncrypt: null });
    if (!r.ok) return;
    const kept = readPackets(dearmor(r.armored).bytes);
    expect(kept.map((p) => p.tag)).toEqual([
      TAG.PUBLIC_KEY,
      TAG.USER_ID,
      TAG.SIGNATURE,
      TAG.PUBLIC_SUBKEY,
      TAG.SIGNATURE,
    ]);
    expect(kept[1]?.body.toString()).toBe('Carol Test <carol@example.test>');
    expect(readPackets(Buffer.from(CAROL, 'base64')).length).toBeGreaterThan(kept.length + 3);
  });

  it.each([
    ['no header', message('alice@example.test', []), 'noHeader'],
    ['an addr other than From', corpus('autocrypt-addr-mismatch.eml'), 'addrMismatch'],
    ['junk keydata', corpus('autocrypt-malformed.eml'), 'unparseable'],
    ['an expired key', corpus('autocrypt-expired.eml'), 'expired'],
    ['a revoked key', message('rev@example.test', [header('rev@example.test', REV)]), 'revoked'],
    ['no encryption subkey', message('sig@example.test', [header('sig@example.test', SIG)]), 'cannotEncrypt'],
    [
      'a key without the addr as user ID',
      message('x@example.test', [header('x@example.test', ALICE)]),
      'cannotEncrypt',
    ],
    [
      'two valid headers',
      message('alice@example.test', [
        header('alice@example.test', ALICE),
        header('alice@example.test', ALICE),
      ]),
      'multiple',
    ],
    [
      'an unknown critical attribute',
      message('alice@example.test', [header('alice@example.test', ALICE, ' color=blue;')]),
      'invalidHeader',
    ],
    [
      'bytes that are not a key',
      message('a@x.test', [`addr=a@x.test; keydata=${Buffer.from('hello').toString('base64')}`]),
      'unparseable',
    ],
    [
      'keydata over the cap',
      message('a@x.test', [
        `addr=a@x.test; keydata=${'A'.repeat((MAX_AUTOCRYPT_KEYDATA_BYTES / 3) * 4 + 8)}`,
      ]),
      'tooLarge',
    ],
  ])('refuses %s', (_name, raw, reason) => {
    expect(readAutocrypt(raw, { now: NOW })).toEqual({ ok: false, reason });
  });

  it('takes the key with a non-critical attribute and an uppercase From address', () => {
    const raw = message('Alice <ALICE@Example.test>', [
      header('alice@example.test', ALICE, ' _note=x; prefer-encrypt=nopreference;'),
    ]);
    expect(readAutocrypt(raw, { now: NOW })).toMatchObject({
      ok: true,
      addr: 'alice@example.test',
      preferEncrypt: null,
    });
  });

  it('never dates a key in the future, and falls back to the message date', () => {
    const future = message('alice@example.test', [header('alice@example.test', ALICE)]);
    expect(readAutocrypt(future, { now: new Date('2026-11-01T00:00:00Z') })).toMatchObject({
      timestamp: '2026-11-01T00:00:00.000Z',
    });
    const undated = Buffer.from(
      Buffer.from(future)
        .toString()
        .replace(/Date: [^\r]*\r\n/, ''),
    );
    expect(readAutocrypt(undated, { now: NOW, messageDate: '2026-11-30T12:00:00Z' })).toMatchObject({
      timestamp: '2026-11-30T12:00:00.000Z',
    });
    expect(readAutocrypt(undated, { now: NOW })).toMatchObject({ ok: true, timestamp: null });
  });

  it('reports a DKIM or DMARC failure from the topmost Authentication-Results only', () => {
    const failed = message(
      'alice@example.test',
      [header('alice@example.test', ALICE)],
      [
        'Authentication-Results: mx.example.test; dkim=fail header.d=example.test; dmarc=pass',
        'Authentication-Results: sender.test; dkim=pass',
      ],
    );
    expect(readAutocrypt(failed, { now: NOW })).toMatchObject({ ok: true, authFailed: true });
    expect(authenticationFailed('mx.test; spf=fail; dkim=pass\nother; dmarc=fail')).toBe(false);
    expect(authenticationFailed('mx.test; dmarc=policy')).toBe(true);
    expect(authenticationFailed(undefined)).toBe(false);
  });

  it('parses one header value', () => {
    expect(parseAutocryptValue('addr=<A@B.test>; prefer-encrypt=MUTUAL; keydata=AA BB\r\n CC')).toEqual({
      addr: 'a@b.test',
      keydata: 'AABBCC',
      preferEncrypt: 'mutual',
    });
    expect(parseAutocryptValue('addr=a@b.test')).toBeNull();
  });
});
