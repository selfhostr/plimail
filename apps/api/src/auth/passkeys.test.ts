import { describe, expect, it } from 'vitest';
import { cleanPasskeyName, passkeyView, relyingParty, userHandle, userHandleBase64Url } from './passkeys.ts';

describe('relyingParty', () => {
  it('needs APP_URL to be a name over HTTPS, or HTTP on localhost', () => {
    expect(relyingParty(null, null)).toEqual({ available: false, reason: 'noAppUrl' });
    expect(relyingParty('https://192.0.2.1', null)).toEqual({ available: false, reason: 'ip' });
    expect(relyingParty('https://[2001:db8::1]', null)).toEqual({ available: false, reason: 'ip' });
    expect(relyingParty('http://mail.example.com', null)).toEqual({ available: false, reason: 'insecure' });
    expect(relyingParty('http://app.localhost:3000', null)).toEqual({
      available: true,
      rpId: 'app.localhost',
      origins: ['http://app.localhost:3000'],
    });
  });

  it('adds FRONTEND_URL only on the same host', () => {
    expect(relyingParty('https://mail.example.com', 'https://mail.example.com:5173')).toMatchObject({
      origins: ['https://mail.example.com', 'https://mail.example.com:5173'],
    });
    expect(relyingParty('https://mail.example.com', 'https://evil.example.net')).toMatchObject({
      origins: ['https://mail.example.com'],
    });
  });
});

describe('passkey helpers', () => {
  it('uses the 16 bytes of the user uuid as user handle', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(Buffer.from(userHandle(id)).toString('hex')).toBe('0f8fad5bd9cb469fa16570867728950e');
    expect(userHandleBase64Url(id)).toBe(
      Buffer.from('0f8fad5bd9cb469fa16570867728950e', 'hex').toString('base64url'),
    );
  });

  it('cleans names', () => {
    expect(cleanPasskeyName('  My\u0000\u0001key \n  laptop ')).toBe('My key laptop');
    expect(cleanPasskeyName('x'.repeat(80))).toHaveLength(64);
    expect(cleanPasskeyName(42)).toBe('');
  });

  it('shows dates as ISO strings', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    expect(passkeyView({ id: 'i', name: 'n', created_at: at, last_used_at: null, backed_up: true })).toEqual({
      id: 'i',
      name: 'n',
      createdAt: '2026-01-02T03:04:05.000Z',
      lastUsedAt: null,
      backedUp: true,
    });
  });
});
