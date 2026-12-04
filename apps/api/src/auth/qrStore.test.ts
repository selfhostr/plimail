import { describe, expect, it } from 'vitest';
import { describeUserAgent, QrStore, verifierMatches } from './qrStore.ts';

describe('verifierMatches', () => {
  it('checks RFC 7636 S256 (appendix B example)', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(verifierMatches(verifier, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
    expect(verifierMatches(verifier, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cN')).toBe(false);
    expect(verifierMatches(verifier, 'short')).toBe(false);
  });
});

describe('describeUserAgent', () => {
  it.each([
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox 140', 'Linux'],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      'Edge 141',
      'Windows',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
      'Safari 19',
      'macOS',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      'Safari 19',
      'iOS',
    ],
    [
      'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      'Chrome 141',
      'Android',
    ],
  ])('%s', (ua, browser, os) => {
    expect(describeUserAgent(ua)).toEqual({ browser, os });
  });

  it('answers null for what it does not know', () => {
    expect(describeUserAgent(null)).toEqual({ browser: null, os: null });
    expect(describeUserAgent('curl/8.0')).toEqual({ browser: null, os: null });
  });
});

describe('QrStore', () => {
  it('expires an open entry, keeps it 30 s, then forgets it and its code', () => {
    let now = 1_000_000;
    const s = new QrStore(() => now);
    s.addPairing(
      {
        kind: 'pair',
        userId: 'u',
        owner: 'o',
        status: 'waiting',
        reason: null,
        createdAt: now,
        expiresAt: now + 60_000,
        endedAt: null,
        challenge: null,
        device: null,
        epoch: null,
        failures: 0,
      },
      'code',
      'id',
    );
    expect(s.pairingByCode('code')?.status).toBe('waiting');
    now += 60_000;
    expect(s.pairing('id')?.status).toBe('expired');
    now += 30_000;
    expect(s.pairing('id')).toBeNull();
    expect(s.pairingByCode('code')).toBeNull();
    expect(s.size).toBe(0);
  });
});
