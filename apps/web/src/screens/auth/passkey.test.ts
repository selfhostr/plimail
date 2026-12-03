import { describe, expect, it } from 'vitest';
import { fromBase64url, requestOptions, toBase64url } from './passkey.ts';

describe('base64url', () => {
  it('round-trips bytes that use every alphabet difference (+ / and padding)', () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0xbf, 0x00, 0x3e, 0x3f, 0x7f]);
    const text = toBase64url(bytes);
    expect(text).toBe('-_-_AD4_fw');
    expect(new Uint8Array(fromBase64url(text))).toEqual(bytes);
  });
});

describe('requestOptions', () => {
  it('decodes the challenge and the allowed credential ids, keeps the other options', () => {
    const options = requestOptions({
      challenge: 'AQID',
      rpId: 'mail.example.com',
      userVerification: 'required',
      allowCredentials: [{ id: 'BAU', type: 'public-key', transports: ['internal'] }],
    });
    expect(new Uint8Array(options.challenge as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
    expect(options.rpId).toBe('mail.example.com');
    expect(options.userVerification).toBe('required');
    const allowed = options.allowCredentials?.[0];
    expect(new Uint8Array(allowed?.id as ArrayBuffer)).toEqual(new Uint8Array([4, 5]));
    expect(allowed?.transports).toEqual(['internal']);
  });

  it('asks for user verification when the options do not say (the contract keeps only the challenge)', () => {
    expect(requestOptions({ challenge: 'AQID' }).userVerification).toBe('required');
  });
});
