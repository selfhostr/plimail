import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IntegrationsStatus, OAuthSignInResult, OAuthStartQuery, oauthRoutes } from './oauth.ts';

const anchors = new Set(
  readFileSync(new URL('../../../../specs/api/oauth.md', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

describe('oauth contract', () => {
  it('has unique ids, each pointing at an anchor of specs/api/oauth.md', () => {
    const ids = oauthRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of oauthRoutes) {
      const [file, anchor] = r.spec.split('#');
      expect(file).toBe('specs/api/oauth.md');
      expect(anchors.has(anchor ?? ''), r.id).toBe(true);
    }
  });

  it('accepts the status of a server with Google only', () => {
    expect(
      IntegrationsStatus.parse({
        microsoft: {
          configured: false,
          builtinApp: false,
          builtinAppShipped: false,
          personalAccounts: false,
          personalVia: null,
          workAccounts: false,
          workRedirect: false,
          personalRedirect: false,
        },
        google: { configured: true, signIn: true, envRedirectUri: false },
      }),
    ).toBeTruthy();
  });

  it('accepts the outcomes of a sign-in', () => {
    expect(OAuthSignInResult.parse({ result: null })).toEqual({ result: null });
    expect(
      OAuthSignInResult.parse({
        result: { ok: true, provider: 'google', accountId: 'a1', email: 'ann@gmail.com', created: true },
      }),
    ).toBeTruthy();
    expect(
      OAuthSignInResult.parse({
        result: {
          ok: false,
          provider: 'microsoft',
          error: 'wrong_account',
          signedInAs: 'x@contoso.example',
          expected: 'y@contoso.example',
        },
      }),
    ).toBeTruthy();
    expect(
      OAuthSignInResult.safeParse({ result: { ok: false, provider: 'google', error: 'nope' } }).success,
    ).toBe(false);
  });

  it('bounds the start query', () => {
    expect(OAuthStartQuery.safeParse({ from: 'elsewhere' }).success).toBe(false);
    expect(OAuthStartQuery.safeParse({ accountId: 'x'.repeat(65) }).success).toBe(false);
  });
});
