import { describe, expect, it } from 'vitest';
import { vapidHeader, vapidKeys } from '../test/helpers.ts';
import { checkVapid, isP256PublicKey } from './vapid.ts';

const AUD = 'https://push.example.org';
const NOW = 1_800_000_000;
const keys = vapidKeys();
const claims = { aud: AUD, exp: NOW + 12 * 3600, sub: 'mailto:admin@example.org' };
const expected = { key: keys.publicKey, audience: AUD };

describe('checkVapid', () => {
  it('accepts a token signed by the registered key for this audience', () => {
    expect(checkVapid(vapidHeader(keys, claims), expected, NOW)).toEqual({ ok: true, key: keys.publicKey });
  });

  it('accepts an http subject (an instance whose APP_URL is plain http)', () => {
    expect(checkVapid(vapidHeader(keys, { ...claims, sub: 'http://mail.lan' }), expected, NOW).ok).toBe(true);
  });

  it.each([
    ['no header', undefined, 'missing Authorization'],
    ['another scheme', 'Bearer abc', 'Authorization is not vapid'],
    ['no k', 'vapid t=a.b.c', 'vapid needs t and k'],
  ])('refuses %s', (_name, header, reason) => {
    expect(checkVapid(header, expected, NOW)).toEqual({ ok: false, reason });
  });

  it('refuses a key other than the registered one, even when correctly signed', () => {
    const other = vapidKeys();
    const r = checkVapid(vapidHeader(other, claims), expected, NOW);
    expect(r).toEqual({ ok: false, reason: 'key differs from the registered applicationServerKey' });
  });

  it('refuses a token signed by another key under the registered k', () => {
    const other = vapidKeys();
    const forged = vapidHeader(other, claims).replace(other.publicKey, keys.publicKey);
    expect(checkVapid(forged, expected, NOW)).toEqual({ ok: false, reason: 'bad signature' });
  });

  it('refuses tampered claims', () => {
    const [t, k] = vapidHeader(keys, claims).split(', ') as [string, string];
    const [h, , s] = t.slice('vapid t='.length).split('.');
    const p = Buffer.from(JSON.stringify({ ...claims, aud: 'https://evil.example' })).toString('base64url');
    expect(checkVapid(`vapid t=${h}.${p}.${s}, ${k}`, expected, NOW)).toEqual({
      ok: false,
      reason: 'bad signature',
    });
  });

  it('refuses another alg', () => {
    const r = checkVapid(vapidHeader(keys, claims, { alg: 'none' }), expected, NOW);
    expect(r).toEqual({ ok: false, reason: 'alg must be ES256' });
  });

  it.each([
    ['another audience', { aud: 'https://push.example.org:8443' }, 'aud is not this relay'],
    ['an expired token', { exp: NOW - 120 }, 'token expired'],
    ['no exp', { exp: undefined }, 'token expired'],
    ['exp beyond 24 h', { exp: NOW + 25 * 3600 }, 'exp more than 24 h ahead'],
    ['no sub', { sub: undefined }, 'sub must be a URI'],
    ['a sub that is not a URI', { sub: 'admin' }, 'sub must be a URI'],
  ])('refuses %s', (_name, patch, reason) => {
    expect(checkVapid(vapidHeader(keys, { ...claims, ...patch }), expected, NOW)).toEqual({
      ok: false,
      reason,
    });
  });
});

describe('isP256PublicKey', () => {
  it('accepts an uncompressed point and refuses anything else', () => {
    expect(isP256PublicKey(keys.publicKey)).toBe(true);
    expect(isP256PublicKey(keys.publicKey.slice(0, -4))).toBe(false);
    expect(isP256PublicKey(Buffer.alloc(65, 4).toString('base64url'))).toBe(false); // not on the curve
    expect(isP256PublicKey(`${keys.publicKey}=`)).toBe(false);
  });
});
