// Test support: a fake Google and Microsoft token endpoint (never the network) and id_tokens to go with it.
import { vi } from 'vitest';
import { MS_CONSUMERS_TENANT } from './signin.ts';

export const TEST_MS_TENANT = '11111111-2222-3333-4444-555555555555';

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** An unsigned JWT with these claims (the sign-in does not check signatures, see signin.ts). */
export function idToken(claims: Record<string, unknown>): string {
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.c2ln`;
}

export function googleClaims(over: Record<string, unknown> = {}, nowMs = Date.now()) {
  return {
    iss: 'https://accounts.google.com',
    aud: 'g-id',
    sub: '1234',
    email: 'ann@gmail.com',
    email_verified: true,
    name: 'Ann',
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(nowMs / 1000) + 3600,
    ...over,
  };
}

export function microsoftClaims(
  over: Record<string, unknown> = {},
  nowMs = Date.now(),
  tid = TEST_MS_TENANT,
) {
  return {
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    aud: 'ms-id',
    tid,
    oid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    // the app registration emits the optional claim: the email domain is verified by its tenant
    xms_edov: true,
    preferred_username: 'bob@contoso.example',
    name: 'Bob',
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(nowMs / 1000) + 3600,
    ...over,
  };
}

export { MS_CONSUMERS_TENANT };

export type IdpCall = { url: string; form: Record<string, string> };
export type IdpAnswer = { status?: number; body: unknown; raw?: string } | (() => Promise<never> | Response);

/** A fake token endpoint: answers in order and records each request (URL and form). */
export function fakeIdp(answers: IdpAnswer[] = []) {
  const calls: IdpCall[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), form: Object.fromEntries(new URLSearchParams(String(init?.body))) });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected request to ${String(url)}`);
    if (typeof next === 'function') return next();
    return new Response(next.raw ?? JSON.stringify(next.body), { status: next.status ?? 200 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, answers };
}
