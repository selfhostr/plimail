import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authQrRoutes, QrCodeVerifier, QrRandom } from './auth-qr.ts';

const ROOT = new URL('../../../../', import.meta.url);

function anchors(specPath: string): Set<string> {
  const text = readFileSync(new URL(specPath, ROOT), 'utf8');
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /^#{1,6} (.+)$/.exec(line);
    if (m?.[1])
      found.add(
        m[1]
          .trim()
          .toLowerCase()
          .replace(/[^\w\- ]/g, '')
          .replace(/ /g, '-'),
      );
  }
  return found;
}

const USER = {
  id: '6f1c2a4e-3b7d-4c1a-9e2f-0a1b2c3d4e5f',
  username: 'rox',
  displayName: null,
  avatar: null,
  isAdmin: false,
  totpEnabled: true,
};
const ID = 'q8Jt0b0qJ3d2rWl3m3Hc2yQx0n0Pp1Kk9sVb7cXy5zA';
const CODE = 'Zk3p9Qw2Lr8Tn5Vb1Xc7Ym4Hs6Dg0Fj2Ka9Pe3Ru5Wo';
const AT = '2026-12-03T10:00:00.000Z';
const UNTIL = '2026-12-03T10:01:00.000Z';
const REQUESTER = {
  ip: '203.0.113.7',
  location: null,
  browser: 'Firefox 140',
  os: 'Linux',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  sameNetwork: false,
};
const OK = { ok: true };

/** One realistic answer per route. */
const examples: Record<string, [number, unknown][]> = {
  'auth.qrPairCreate': [
    [
      200,
      {
        id: ID,
        code: CODE,
        qrPayload: `https://mail.example.com/qr#pair=${CODE}`,
        expiresAt: UNTIL,
        expiresIn: 60,
      },
    ],
    [403, { error: 'Set up two-factor authentication before pairing a device', code: 'mfa_required' }],
    [403, { error: 'Enter your current password to pair a device.', code: 'reauth_required' }],
    [423, { error: 'Locked', locked: true }],
  ],
  'auth.qrPairStatus': [
    [200, { id: ID, status: 'waiting', reason: null, createdAt: AT, expiresAt: UNTIL, device: null }],
    [
      200,
      {
        id: ID,
        status: 'claimed',
        reason: null,
        createdAt: AT,
        expiresAt: UNTIL,
        device: { name: 'Pixel 9', platform: 'android', claimedAt: AT, requester: REQUESTER },
      },
    ],
    [200, { id: ID, status: 'denied', reason: 'contested', createdAt: AT, expiresAt: UNTIL, device: null }],
    [404, { error: 'Pairing not found' }],
  ],
  'auth.qrPairClaim': [
    [200, { id: ID, status: 'claimed', expiresAt: UNTIL, expiresIn: 120 }],
    [404, { error: 'Pairing code not found or expired', code: 'expired' }],
  ],
  'auth.qrPairApprove': [
    [200, OK],
    [409, { error: 'Nothing to approve', code: 'not_claimed' }],
  ],
  'auth.qrPairDeny': [[200, OK]],
  'auth.qrPairExchange': [
    [200, { status: 'claimed', expiresAt: UNTIL }],
    [
      200,
      {
        status: 'completed',
        token: 'plmd_Zk3p9Qw2Lr8Tn5Vb1Xc7Ym4Hs6Dg0Fj2Ka9Pe3Ru5Wo',
        expiresAt: '2027-03-04T10:00:00.000Z',
        device: {
          id: '0d5e8f7a-1b2c-4d3e-8f9a-b0c1d2e3f4a5',
          name: 'Pixel 9',
          platform: 'android',
          createdAt: AT,
          lastUsedAt: AT,
          lastIp: '203.0.113.9',
          current: false,
        },
        user: USER,
      },
    ],
    [403, { error: 'Wrong verifier', code: 'wrong_verifier' }],
    [403, { error: 'The pairing was refused on the computer', code: 'denied' }],
  ],
  'auth.qrLoginCreate': [
    [200, { id: ID, qrPayload: `https://mail.example.com/qr#login=${ID}`, expiresAt: UNTIL, expiresIn: 120 }],
    [503, { error: 'Too many pending QR sign-ins, try again in a minute', code: 'qr_busy' }],
  ],
  'auth.qrLoginPoll': [
    [200, { status: 'waiting', expiresAt: UNTIL }],
    [200, { status: 'scanned', expiresAt: UNTIL }],
    [200, { status: 'approved', user: USER }],
    [403, { error: 'The sign-in was refused on the phone', code: 'denied' }],
    [404, { error: 'Sign-in request not found or expired', code: 'expired' }],
  ],
  'auth.qrLoginScan': [
    [
      200,
      { id: ID, status: 'scanned', createdAt: AT, expiresAt: UNTIL, requester: REQUESTER, pinRequired: true },
    ],
    [404, { error: 'Sign-in request not found' }],
  ],
  'auth.qrLoginApprove': [
    [200, OK],
    [403, { error: 'Enter your lock PIN to approve', code: 'pin_required' }],
    [409, { error: 'Already decided', code: 'already_decided' }],
  ],
  'auth.qrLoginDeny': [[200, OK]],
};

describe('authQrRoutes', () => {
  it('has unique ids, all in the auth group', () => {
    const ids = authQrRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^auth\.qr[A-Z]/);
  });

  it('points every route at an existing anchor of its spec', () => {
    for (const route of authQrRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(anchors(file as string), route.id).toContain(anchor);
    }
  });

  it('accepts a realistic answer for every route', () => {
    for (const route of authQrRoutes) {
      const cases = examples[route.id];
      expect(cases, route.id).toBeDefined();
      for (const [status, body] of cases ?? []) {
        const schema = (
          route.responses as Partial<Record<number, { safeParse(v: unknown): { success: boolean } }>>
        )[status];
        expect(schema, `${route.id} ${status}`).toBeDefined();
        expect(schema?.safeParse(body).success, `${route.id} ${status}`).toBe(true);
      }
    }
  });

  it('takes an RFC 7636 S256 challenge and verifier', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(QrCodeVerifier.safeParse(verifier).success).toBe(true);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    // The example of RFC 7636 appendix B.
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(QrRandom.safeParse(challenge).success).toBe(true);
    expect(QrCodeVerifier.safeParse('short').success).toBe(false);
    expect(QrRandom.safeParse(`${challenge}=`).success).toBe(false);
  });
});
