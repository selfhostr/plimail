import { describe, expect, it } from 'vitest';
import {
  fakeIdp,
  googleClaims,
  type IdpAnswer,
  idToken,
  MS_CONSUMERS_TENANT,
  microsoftClaims,
  TEST_MS_TENANT,
} from './idp.testkit.ts';
import {
  authorizeUrl,
  checkIdToken,
  exchangeCode,
  GOOGLE_AUTHORIZE_URL,
  newFlowSecrets,
  pkceChallenge,
  type SignInClient,
  SignInError,
  signInConfig,
  signInOrigin,
} from './signin.ts';
import { GOOGLE_TOKEN_URL, microsoftTokenUrl, type OAuthClients } from './tokens.ts';

const clients: OAuthClients = {
  google: { clientId: 'g-id', clientSecret: 'g-secret' },
  microsoft: { clientId: 'ms-id', clientSecret: 'ms-secret', tenantId: TEST_MS_TENANT },
};
const config = signInConfig(clients, 'https://mail.example.test/some/path');
const google = config.google as SignInClient;
const microsoft = config.microsoft as SignInClient;
const publicMs: SignInClient = { ...microsoft, clientSecret: undefined } as SignInClient;
delete (publicMs as { clientSecret?: string }).clientSecret;

describe('which sign-ins are offered', () => {
  it('takes the redirect URI from the origin of APP_URL only', () => {
    expect(google.redirectUri).toBe('https://mail.example.test/oauth/google/callback');
    expect(microsoft.redirectUri).toBe('https://mail.example.test/oauth/microsoft/callback');
  });

  it('needs https, or http on localhost', () => {
    expect(signInOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(signInOrigin('http://mail.example.test')).toBeNull();
    expect(signInOrigin('https://user:pw@mail.example.test')).toBeNull();
    expect(signInOrigin('not a url')).toBeNull();
    expect(signInOrigin(null)).toBeNull();
    expect(signInConfig(clients, 'http://mail.example.test')).toEqual({});
  });

  it('offers Google only with its secret, Microsoft with or without one', () => {
    const c = signInConfig(
      {
        google: { clientId: 'g-id' },
        microsoft: { clientId: 'ms-id', tenantId: 'common' },
      },
      'https://mail.example.test',
    );
    expect(c.google).toBeUndefined();
    expect(c.microsoft?.clientSecret).toBeUndefined();
    expect(signInConfig({ google: {}, microsoft: { tenantId: 'common' } }, 'https://x.test')).toEqual({});
    expect(
      signInConfig({ google: {}, microsoft: { clientId: 'm', tenantId: 'a/b' } }, 'https://x.test').microsoft,
    ).toBeUndefined();
  });
});

describe('authorize URL', () => {
  it('Google: PKCE S256, state, nonce, offline access, the mail scope and the fixed redirect URI', () => {
    const s = newFlowSecrets();
    const url = new URL(authorizeUrl(google, s, 'ann@gmail.com'));
    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTHORIZE_URL);
    const q = url.searchParams;
    expect(q.get('client_id')).toBe('g-id');
    expect(q.get('redirect_uri')).toBe(google.redirectUri);
    expect(q.get('response_type')).toBe('code');
    expect(q.get('state')).toBe(s.state);
    expect(q.get('nonce')).toBe(s.nonce);
    expect(q.get('code_challenge')).toBe(pkceChallenge(s.verifier));
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('scope')?.split(' ')).toContain('https://mail.google.com/');
    expect(q.get('access_type')).toBe('offline');
    expect(q.get('login_hint')).toBe('ann@gmail.com');
    // the verifier itself never leaves the server
    expect(url.toString()).not.toContain(s.verifier);
  });

  it('Microsoft: the tenant, IMAP, SMTP and offline_access', () => {
    const s = newFlowSecrets();
    const url = new URL(authorizeUrl(microsoft, s));
    expect(url.host).toBe('login.microsoftonline.com');
    expect(url.pathname).toBe(`/${TEST_MS_TENANT}/oauth2/v2.0/authorize`);
    const scope = url.searchParams.get('scope')?.split(' ') ?? [];
    expect(scope).toEqual(
      expect.arrayContaining([
        'offline_access',
        'https://outlook.office.com/IMAP.AccessAsUser.All',
        'https://outlook.office.com/SMTP.Send',
        'openid',
        'email',
      ]),
    );
    expect(url.searchParams.get('login_hint')).toBeNull();
  });

  it('gives every flow its own random secrets (RFC 7636 verifier length)', () => {
    const a = newFlowSecrets();
    const b = newFlowSecrets();
    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.verifier.length).toBeGreaterThanOrEqual(43);
    expect(a.verifier.length).toBeLessThanOrEqual(128);
  });
});

describe('code exchange', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  const ok = (claims: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    body: {
      access_token: 'at-1',
      refresh_token: 'rt-1',
      expires_in: 3599,
      id_token: idToken(claims),
      ...extra,
    },
  });

  it('Google: sends the verifier, the secret and the fixed redirect URI; returns the verified address', async () => {
    const idp = fakeIdp([
      ok(googleClaims({ nonce: 'n1' }, now), { scope: 'openid https://mail.google.com/' }),
    ]);
    const got = await exchangeCode({
      client: google,
      code: 'code-1',
      verifier: 'v'.repeat(64),
      nonce: 'n1',
      fetch: idp.fetch,
      now: () => now,
    });
    expect(idp.calls[0]?.url).toBe(GOOGLE_TOKEN_URL);
    expect(idp.calls[0]?.form).toMatchObject({
      grant_type: 'authorization_code',
      code: 'code-1',
      code_verifier: 'v'.repeat(64),
      client_id: 'g-id',
      client_secret: 'g-secret',
      redirect_uri: google.redirectUri,
    });
    expect(got).toMatchObject({
      provider: 'google',
      email: 'ann@gmail.com',
      name: 'Ann',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresIn: 3599,
      publicClient: false,
    });
  });

  it('Microsoft public client: no secret sent, recorded as public, tenant kept', async () => {
    const idp = fakeIdp([ok(microsoftClaims({ nonce: 'n2' }, now))]);
    const got = await exchangeCode({
      client: publicMs,
      code: 'c',
      verifier: 'w'.repeat(50),
      nonce: 'n2',
      fetch: idp.fetch,
      now: () => now,
    });
    expect(idp.calls[0]?.url).toBe(microsoftTokenUrl(TEST_MS_TENANT));
    expect(idp.calls[0]?.form.client_secret).toBeUndefined();
    expect(idp.calls[0]?.form.code_verifier).toBe('w'.repeat(50));
    expect(got).toMatchObject({
      email: 'bob@contoso.example',
      publicClient: true,
      tenantId: TEST_MS_TENANT,
      clientId: 'ms-id',
    });
  });

  const refuses = async (client: SignInClient, answer: IdpAnswer, code: string, nonce = 'n') => {
    const idp = fakeIdp([answer]);
    const err = await exchangeCode({
      client,
      code: 'c',
      verifier: 'v'.repeat(43),
      nonce,
      fetch: idp.fetch,
      now: () => now,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignInError);
    expect((err as SignInError).code).toBe(code);
  };

  it('refuses a refused code (replayed or expired: invalid_grant)', async () => {
    await refuses(
      google,
      { status: 400, body: { error: 'invalid_grant', error_description: 'Bad Request' } },
      'exchange',
    );
  });

  it('refuses an answer without a refresh token', async () => {
    await refuses(
      google,
      ok(googleClaims({ nonce: 'n' }, now), { refresh_token: undefined }),
      'no_refresh_token',
    );
  });

  it('refuses a Google consent without the mail permission', async () => {
    await refuses(google, ok(googleClaims({ nonce: 'n' }, now), { scope: 'openid email' }), 'scope');
  });

  it('refuses an oversize answer', async () => {
    await refuses(google, { body: { access_token: 'x', pad: 'x'.repeat(70 * 1024) } }, 'exchange');
  });

  it('refuses a network failure as an exchange error', async () => {
    await refuses(google, () => Promise.reject(new Error('ECONNRESET')), 'exchange');
  });

  it.each([
    ['another audience', { aud: 'someone-else' }],
    ['another nonce', { nonce: 'other' }],
    ['no nonce', { nonce: undefined }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: Math.floor(now / 1000) - 3600 }],
    ['an unverified address', { email_verified: false }],
    ['no address', { email: undefined }],
  ])('refuses a Google id_token with %s', async (_label, over) => {
    await refuses(google, ok(googleClaims({ nonce: 'n', ...over }, now)), 'identity');
  });

  it('refuses a missing id_token', async () => {
    await refuses(google, ok({}, { id_token: undefined }), 'identity');
  });

  it.each([
    [
      'another tenant than the configured one',
      microsoftClaims({ nonce: 'n' }, now, '99999999-2222-3333-4444-555555555555'),
    ],
    [
      'an issuer that disagrees with tid',
      microsoftClaims({ nonce: 'n', tid: '99999999-2222-3333-4444-555555555555' }, now),
    ],
    ['no usable address', microsoftClaims({ nonce: 'n', preferred_username: 'not-an-address' }, now)],
  ])('refuses a Microsoft id_token with %s', async (_label, claims) => {
    await refuses(microsoft, ok(claims), 'identity');
  });

  it('takes a work address only when its domain is verified by its tenant (xms_edov)', () => {
    const t = (over: Record<string, unknown>) => idToken(microsoftClaims({ nonce: 'n', ...over }, now));
    const common = { ...microsoft, tenantId: 'common' };
    expect(() => checkIdToken(common, t({ xms_edov: undefined }), 'n', now)).toThrow(/xms_edov/);
    expect(() => checkIdToken(common, t({ xms_edov: false }), 'n', now)).toThrow(SignInError);
    // with it, `email` first
    expect(checkIdToken(common, t({ email: 'b@verified.example' }), 'n', now).email).toBe(
      'b@verified.example',
    );
  });

  it('takes a personal account’s Microsoft sign-in name, not its `email` claim', () => {
    const claims = microsoftClaims(
      {
        nonce: 'n',
        xms_edov: undefined,
        email: 'other@elsewhere.example',
        preferred_username: 'me@outlook.com',
      },
      now,
      MS_CONSUMERS_TENANT,
    );
    const got = checkIdToken({ ...microsoft, tenantId: 'common' }, idToken(claims), 'n', now);
    expect(got.email).toBe('me@outlook.com');
    expect(got.subject).toBe(`${MS_CONSUMERS_TENANT}:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`);
  });

  it('says whether the provider answers for the address, so that no mail has to prove it', () => {
    const common = { ...microsoft, tenantId: 'common' };
    const g = (over: Record<string, unknown>) =>
      checkIdToken(google, idToken(googleClaims({ nonce: 'n', ...over }, now)), 'n', now).addressProven;
    const ms = (over: Record<string, unknown>, tenant?: string) =>
      checkIdToken(common, idToken(microsoftClaims({ nonce: 'n', ...over }, now, tenant)), 'n', now)
        .addressProven;
    expect(g({ email: 'me@gmail.com', hd: undefined })).toBe(true);
    expect(g({ email: 'me@company.example', hd: 'company.example' })).toBe(true);
    // A Google account opened on somebody else's domain: Google does not host that mailbox.
    expect(g({ email: 'me@elsewhere.example', hd: undefined })).toBe(false);
    expect(g({ email: 'me@gmail.com.evil.example', hd: undefined })).toBe(false);
    expect(ms({ email: 'b@verified.example', xms_edov: true })).toBe(true);
    // The sign-in name is not what `xms_edov` speaks of.
    expect(ms({ email: undefined, preferred_username: 'b@any.example', xms_edov: true })).toBe(false);
    expect(ms({ preferred_username: 'me@hotmail.com' }, MS_CONSUMERS_TENANT)).toBe(true);
    expect(ms({ preferred_username: 'me@live.co.uk' }, MS_CONSUMERS_TENANT)).toBe(true);
    expect(ms({ preferred_username: 'me@elsewhere.example' }, MS_CONSUMERS_TENANT)).toBe(false);
    // They look like Microsoft's, and are not.
    expect(ms({ preferred_username: 'me@live.io' }, MS_CONSUMERS_TENANT)).toBe(false);
    expect(ms({ preferred_username: 'me@outlook.xyz' }, MS_CONSUMERS_TENANT)).toBe(false);
    // A guest of the directory: the address is somebody else's to prove.
    expect(ms({ email: 'b@verified.example', xms_edov: true, acct: 1 })).toBe(false);
    expect(ms({ email: 'b@verified.example', xms_edov: true, acct: 0 })).toBe(true);
    expect(ms({ preferred_username: 'me@outlook.evil.example' }, MS_CONSUMERS_TENANT)).toBe(false);
  });

  it('needs the provider subject: Google sub, Microsoft oid', () => {
    expect(() =>
      checkIdToken(google, idToken(googleClaims({ nonce: 'n', sub: undefined }, now)), 'n', now),
    ).toThrow(/subject/);
    expect(() =>
      checkIdToken(microsoft, idToken(microsoftClaims({ nonce: 'n', oid: 'not-a-guid' }, now)), 'n', now),
    ).toThrow(/subject/);
    expect(checkIdToken(google, idToken(googleClaims({ nonce: 'n' }, now)), 'n', now).subject).toBe('1234');
    expect(checkIdToken(microsoft, idToken(microsoftClaims({ nonce: 'n' }, now)), 'n', now).subject).toBe(
      `${TEST_MS_TENANT}:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`,
    );
  });

  it('checks the tenant family of consumers and organizations', () => {
    const consumers = { ...microsoft, tenantId: 'consumers' };
    const orgs = { ...microsoft, tenantId: 'organizations' };
    const personal = idToken(microsoftClaims({ nonce: 'n' }, now, MS_CONSUMERS_TENANT));
    const work = idToken(microsoftClaims({ nonce: 'n' }, now));
    expect(checkIdToken(consumers, personal, 'n', now).email).toBe('bob@contoso.example');
    expect(() => checkIdToken(consumers, work, 'n', now)).toThrow(SignInError);
    expect(() => checkIdToken(orgs, personal, 'n', now)).toThrow(SignInError);
    expect(checkIdToken({ ...microsoft, tenantId: 'common' }, personal, 'n', now).email).toBe(
      'bob@contoso.example',
    );
  });
});
