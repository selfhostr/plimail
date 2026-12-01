import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AiStatusOff,
  ApiTokensDisabled,
  CategoryCounts,
  CategorySources,
  ContactGroupsEmpty,
  IntegrationsStatusOff,
  OauthResult,
  PgpKdf,
  PgpKeys,
  PgpLookup,
  PgpVerifyPassword,
  SieveUnsupported,
  V11EmptyList,
  V11NotAvailable,
  v11EmptyRoutes,
} from './v1-1-empty.ts';

const specFile = readFileSync(new URL('../../../../specs/api/v1-1-empty.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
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

describe('v1-1-empty contract', () => {
  it('has unique route ids', () => {
    const ids = v11EmptyRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has unique method and path pairs', () => {
    const keys = v11EmptyRoutes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of v11EmptyRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/v1-1-empty.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('documents a spec section for every spec anchor that is a route id', () => {
    const ids = new Set(v11EmptyRoutes.map((r) => r.id.toLowerCase().replace(/[^a-z0-9_-]/g, '')));
    const routeLike = [...anchors].filter((a) => /^[a-z]+[a-z0-9]*$/.test(a) && a.length > 6);
    // every route id is an anchor
    for (const id of ids) expect(anchors.has(id), id).toBe(true);
    expect(routeLike.length).toBeGreaterThan(0);
  });

  it('accepts the empty answers', () => {
    expect(V11EmptyList.parse([])).toEqual([]);
    expect(V11EmptyList.safeParse([{}]).success).toBe(false);
    expect(CategorySources.parse({ sources: [], builtinSets: [] })).toBeTruthy();
    expect(CategoryCounts.parse({ counts: {}, totals: {} })).toBeTruthy();
    expect(CategoryCounts.parse({ counts: {} })).toBeTruthy();
    expect(SieveUnsupported.parse({ supported: false, reason: 'unreachable' })).toBeTruthy();
    expect(SieveUnsupported.safeParse({ supported: true, reason: 'x' }).success).toBe(false);
    expect(PgpKeys.parse({ keys: [] })).toBeTruthy();
    expect(ContactGroupsEmpty.parse({ groups: [] })).toBeTruthy();
    expect(OauthResult.parse({ result: null })).toBeTruthy();
  });

  it('accepts the PGP routes V1 implements', () => {
    expect(PgpKdf.parse({ salt: 'q83vEjRWeJq83vEjRWeJqw==' })).toBeTruthy();
    expect(PgpKdf.safeParse({ salt: 'short' }).success).toBe(false);
    expect(PgpVerifyPassword.parse({ ok: false, hasPassword: false })).toBeTruthy();
    expect(
      PgpLookup.parse({
        results: {
          'Ann@Example.org': { source: null, keys: [] },
          'ann@example.org': { source: null, keys: [] },
        },
      }),
    ).toBeTruthy();
    expect(
      PgpLookup.safeParse({ results: { 'a@b.co': { source: null, keys: [], error: true } } }).success,
    ).toBe(true);
  });

  it('accepts the disabled states', () => {
    expect(
      ApiTokensDisabled.parse({ enabled: false, reauth: 'password', expiryChoices: [], maxTokens: 20, tokens: [] }),
    ).toBeTruthy();
    expect(AiStatusOff.parse({
      enabled: false,
      provider: null,
      features: { compose: false, summarize: false },
      reconnectRequired: false,
    })).toBeTruthy();
    const off = {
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
      google: { configured: false, signIn: false, envRedirectUri: false },
    };
    expect(IntegrationsStatusOff.parse(off)).toBeTruthy();
    expect(IntegrationsStatusOff.safeParse({ ...off, google: { ...off.google, signIn: true } }).success).toBe(false);
  });

  it('accepts the refusal of a write', () => {
    expect(V11NotAvailable.parse({ error: 'Not available in this version', code: 'not_available' })).toBeTruthy();
    expect(V11NotAvailable.safeParse({ error: 'x' }).success).toBe(false);
  });
});
