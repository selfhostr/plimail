// Linking a Google or Microsoft mail account: the authorization code flow with PKCE (specs/api/oauth.md).
// This file holds what does not touch the database or the session: which providers are offered, the
// authorize URL, the code exchange and the checks of the identity the provider answers with.
//
// - The redirect URI is always `<origin of APP_URL>/oauth/<provider>/callback`: never taken from a request.
// - PKCE (S256) on every flow. Microsoft without MS_CLIENT_SECRET is a public client (no secret is sent, the
//   account is recorded `oauth_public_client`); Google needs its secret (Google web clients require it).
// - The id_token comes straight from the token endpoint over TLS (fixed hosts, no redirect followed), so
//   its signature is not checked (OpenID Connect Core 3.1.3.7, item 6); its issuer, audience, expiry and
//   nonce are. Google's address must be verified; a Microsoft work address needs `xms_edov` (its domain is
//   verified by its tenant), a personal one is its Microsoft sign-in name. The provider subject (Google `sub`,
//   Microsoft `<tid>:<oid>`) is returned so the account records who signed in.
// - The token endpoint answer is read with the same 64 KB ceiling and 10 s deadline as a refresh.

import { createHash, randomBytes } from 'node:crypto';
import type { Logger } from '@plimail/core';
import { scrubEmails } from '@plimail/core';
import { readBounded } from '../boundedBody.ts';
import {
  GOOGLE_TOKEN_URL,
  MAX_TOKEN_ANSWER_BYTES,
  MICROSOFT_SCOPE,
  microsoftTokenUrl,
  type OAuthClients,
  TENANT_RE,
  TOKEN_TIMEOUT_MS,
} from './tokens.ts';

export type Provider = 'google' | 'microsoft';

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const microsoftAuthorizeUrl = (tenant: string) =>
  `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`;
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export const GOOGLE_MAIL_SCOPE = 'https://mail.google.com/';
export const GOOGLE_SCOPE = `${GOOGLE_MAIL_SCOPE} openid email profile`;
/** What a Microsoft sign-in asks: the identity, then IMAP, SMTP and a refresh token. */
export const MICROSOFT_SIGNIN_SCOPE = `openid email profile ${MICROSOFT_SCOPE}`;

const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const MS_ISSUER_RE = /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The tenant of personal Microsoft accounts (outlook.com, hotmail.com...). */
export const MS_CONSUMERS_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
/** Clock skew tolerated on `exp` and `iat`. */
const SKEW_S = 300;

/** One provider as this server offers it. */
export type SignInClient = {
  provider: Provider;
  clientId: string;
  /** Absent: a public client (Microsoft only). */
  clientSecret?: string;
  /** Microsoft only. */
  tenantId?: string;
  /** What the provider redirects to: the instance's own callback, or the relay's for a built-in app. */
  redirectUri: string;
  /** A built-in app: the relay to register the flow with, and the origin it sends the browser back to. */
  relay?: { url: string; origin: string };
};

/** Who the tokens are asked for: what the token answer and its id_token are checked against. */
export type TokenClient = Pick<SignInClient, 'provider' | 'clientId' | 'clientSecret' | 'tenantId'>;

export type SignInConfig = Partial<Record<Provider, SignInClient>>;

/**
 * The public origin of APP_URL, or null when it cannot carry a sign-in: missing, not a URL, or plain HTTP on
 * a host other than localhost (the providers refuse those redirect URIs, and the code must not travel in clear).
 */
export function signInOrigin(appUrl: string | null | undefined): string | null {
  if (!appUrl) return null;
  let url: URL;
  try {
    url = new URL(appUrl.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url.origin;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  return url.protocol === 'http:' && local ? url.origin : null;
}

/** Which sign-ins are offered: a provider needs its client (Google: and its secret) and a usable APP_URL. */
export function signInConfig(
  clients: OAuthClients,
  appUrl: string | null | undefined,
  /** Origin of the relay the built-in apps sign in through; null: they are not offered. */
  relayUrl: string | null = null,
): SignInConfig {
  const origin = signInOrigin(appUrl);
  if (!origin) return {};
  const out: SignInConfig = {};
  // A built-in app redirects to the relay, which sends the browser back to this origin.
  const where = (provider: Provider, builtin: boolean) =>
    builtin
      ? relayUrl
        ? { redirectUri: `${relayUrl}/oauth/${provider}/callback`, relay: { url: relayUrl, origin } }
        : null
      : { redirectUri: `${origin}/oauth/${provider}/callback` };
  const g = clients.google;
  const gw = where('google', g.builtin === true);
  if (g.clientId && g.clientSecret && gw) {
    out.google = { provider: 'google', clientId: g.clientId, clientSecret: g.clientSecret, ...gw };
  }
  const m = clients.microsoft;
  const mw = where('microsoft', false);
  if (m.clientId && TENANT_RE.test(m.tenantId) && mw) {
    out.microsoft = {
      provider: 'microsoft',
      clientId: m.clientId,
      ...(m.clientSecret ? { clientSecret: m.clientSecret } : {}),
      tenantId: m.tenantId,
      ...mw,
    };
  }
  return out;
}

// ── PKCE, state, nonce ───────────────────────────────────────────────────────────────────────────────

const random = (bytes: number) => randomBytes(bytes).toString('base64url');

export type FlowSecrets = { state: string; nonce: string; verifier: string; challenge: string };

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** A new state (CSRF), nonce (replay of an id_token) and PKCE verifier, all random. */
export function newFlowSecrets(): FlowSecrets {
  const verifier = random(48);
  return { state: random(24), nonce: random(16), verifier, challenge: pkceChallenge(verifier) };
}

/** The provider's consent page for this flow. `loginHint`: the address of an account signed in again. */
export function authorizeUrl(client: SignInClient, secrets: FlowSecrets, loginHint?: string): string {
  const common = {
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    state: secrets.state,
    nonce: secrets.nonce,
    code_challenge: secrets.challenge,
    code_challenge_method: 'S256',
    ...(loginHint ? { login_hint: loginHint } : {}),
  };
  if (client.provider === 'google') {
    const q = new URLSearchParams({
      ...common,
      scope: GOOGLE_SCOPE,
      // A refresh token comes only with offline access, and again on a new consent only when asked.
      access_type: 'offline',
      prompt: 'consent select_account',
    });
    return `${GOOGLE_AUTHORIZE_URL}?${q}`;
  }
  const q = new URLSearchParams({
    ...common,
    scope: MICROSOFT_SIGNIN_SCOPE,
    response_mode: 'query',
    prompt: 'select_account',
  });
  return `${microsoftAuthorizeUrl(client.tenantId ?? 'common')}?${q}`;
}

// ── Code exchange ────────────────────────────────────────────────────────────────────────────────────

/** Why the exchange did not give a usable account (the `oauth_error` codes of specs/api/oauth.md). */
export type ExchangeErrorCode = 'exchange' | 'identity' | 'no_refresh_token' | 'scope';

export class SignInError extends Error {
  readonly code: ExchangeErrorCode;
  constructor(code: ExchangeErrorCode, message: string) {
    super(message);
    this.name = 'SignInError';
    this.code = code;
  }
}

export type SignedIn = {
  provider: Provider;
  /** Who signed in at the provider: Google `sub`, Microsoft `<tid>:<oid>`. */
  subject: string;
  email: string;
  /** The provider itself answers for this address (checkIdToken): it needs no verification mail. */
  addressProven?: boolean;
  name: string | null;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  clientId: string;
  tenantId: string | null;
  publicClient: boolean;
};

export type TokenAnswer = Record<string, unknown>;

export async function postForm(
  doFetch: typeof fetch,
  url: string,
  form: Record<string, string>,
): Promise<{ status: number; body: TokenAnswer }> {
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    redirect: 'error',
  });
  let body: unknown = {};
  try {
    body = JSON.parse((await readBounded(res, MAX_TOKEN_ANSWER_BYTES)).toString('utf8'));
  } catch {
    // not JSON, or over the cap: no usable answer
  }
  return { status: res.status, body: body && typeof body === 'object' ? (body as TokenAnswer) : {} };
}

/** The claims of a JWT, without checking its signature (see the file header). Null when unreadable. */
export function jwtClaims(jwt: unknown): Record<string, unknown> | null {
  if (typeof jwt !== 'string' || jwt.length > 16_384) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * Google answers for an address only when it hosts it: Gmail, or a Workspace domain (`hd`). A Google account can be
 * opened on any other address, checked once, long ago.
 */
const googleOwnsAddress = (email: string, hd: string | null) =>
  hd !== null || /@(gmail|googlemail)\.com$/i.test(email);

/**
 * The domains of Microsoft's own mailboxes, for the proof of an address: a personal account can be opened on any other
 * address, checked once. Not all of them; one that is missing only gets the verification mail.
 */
const MICROSOFT_MAILBOXES = new Set(
  [
    'outlook: com at be cl cz de dk es fr hu ie in it jp kr lv my ph pt sa sg sk com.ar com.au com.br com.gr com.tr com.vn co.id co.il co.th',
    'hotmail: com be ca de es fr it co.uk',
    'live: com be ca de dk fr it nl no se co.uk com.au',
    'msn: com',
  ].flatMap((line) => {
    const [name, endings = ''] = line.split(': ');
    return endings.split(' ').map((e) => `${name}.${e}`);
  }),
);
const microsoftOwnsAddress = (email: string) =>
  MICROSOFT_MAILBOXES.has(email.slice(email.lastIndexOf('@') + 1).toLowerCase());

/** What looks like a personal Microsoft address: a hint for which sign-in to offer, never a proof. */
export const MICROSOFT_MAIL_RE = /@((outlook|hotmail|live)\.[a-z]{2,3}(\.[a-z]{2})?|msn\.com)$/i;

/**
 * The address and name the id_token proves, or a SignInError('identity'). `nonce` null: a sign-in with a code, whose
 * request carries none (RFC 8628); the device code the server kept is what ties the answer to it.
 */
export function checkIdToken(
  client: TokenClient,
  idToken: unknown,
  nonce: string | null,
  nowMs: number,
): { email: string; name: string | null; subject: string; addressProven: boolean } {
  const fail = (why: string): never => {
    throw new SignInError('identity', `id_token refused: ${why}`);
  };
  const c = jwtClaims(idToken) ?? fail('missing or unreadable');
  const aud = c.aud;
  const audOk = Array.isArray(aud) ? aud.includes(client.clientId) : aud === client.clientId;
  if (!audOk) fail('audience');
  if (Array.isArray(aud) && aud.length > 1 && c.azp !== client.clientId) fail('authorized party');
  const now = nowMs / 1000;
  const exp = Number(c.exp);
  if (!Number.isFinite(exp) || exp + SKEW_S < now) fail('expired');
  const iat = Number(c.iat);
  if (Number.isFinite(iat) && iat - SKEW_S > now) fail('issued in the future');
  if (nonce !== null && c.nonce !== nonce) fail('nonce');

  if (client.provider === 'google') {
    if (!GOOGLE_ISSUERS.has(String(c.iss))) fail('issuer');
    if (c.email_verified !== true && c.email_verified !== 'true') fail('address not verified');
    const email = str(c.email);
    if (!email || !EMAIL_RE.test(email)) fail('no address');
    const sub = str(c.sub);
    if (!sub || sub.length > 255) fail('no subject');
    return {
      email: email as string,
      name: str(c.name),
      subject: sub as string,
      addressProven: googleOwnsAddress(email as string, str(c.hd)),
    };
  }

  // Microsoft: the issuer names the tenant that signed the user in, and must agree with `tid`.
  const tid = MS_ISSUER_RE.exec(String(c.iss))?.[1] ?? fail('issuer');
  if (c.tid !== undefined && c.tid !== tid) fail('tenant');
  const tenant = client.tenantId ?? 'common';
  if (GUID_RE.test(tenant) && tid.toLowerCase() !== tenant.toLowerCase()) fail('tenant');
  if (tenant === 'consumers' && tid !== MS_CONSUMERS_TENANT) fail('tenant');
  if (tenant === 'organizations' && tid === MS_CONSUMERS_TENANT) fail('tenant');
  // The stable identity of the user: the object id within the tenant that signed them in.
  const oid = str(c.oid);
  if (!oid || !GUID_RE.test(oid)) fail('no subject');
  // The address. In a multi-tenant app, `email` (and the domain of `preferred_username`) is whatever the
  // signing tenant's admin wrote. A personal account (consumers tenant) is Microsoft's own sign-in name,
  // verified by Microsoft. A work account is taken only when the token says its email domain is verified by
  // the tenant that owns it (`xms_edov`, an optional claim the app registration must emit).
  const personal = tid === MS_CONSUMERS_TENANT;
  const verifiedDomain =
    c.xms_edov === true || c.xms_edov === 'true' || c.xms_edov === 1 || c.xms_edov === '1';
  if (!personal && !verifiedDomain) fail('email domain not verified by its tenant (xms_edov)');
  const order = personal ? [c.preferred_username, c.email] : [c.email, c.preferred_username];
  const email = order.map(str).find((v) => v !== null && EMAIL_RE.test(v));
  if (!email) fail('no address');
  return {
    email: email as string,
    name: str(c.name),
    subject: `${tid.toLowerCase()}:${(oid as string).toLowerCase()}`,
    // `xms_edov` is about `email` alone. A personal sign-in name may be an address of another provider, and so may
    // the one of a guest of the directory (`acct` 1, an optional claim).
    addressProven: personal
      ? microsoftOwnsAddress(email as string)
      : email === str(c.email) && c.acct !== 1 && c.acct !== '1',
  };
}

const describeAnswer = (a: TokenAnswer, status: number) => {
  const error = typeof a.error === 'string' ? a.error : `HTTP ${status}`;
  const description = typeof a.error_description === 'string' ? a.error_description.slice(0, 300) : '';
  return description ? `${error}: ${description}` : error;
};

/** Trades the authorization code for tokens and checks who signed in. Throws SignInError. */
export async function exchangeCode(opts: {
  client: SignInClient;
  code: string;
  verifier: string;
  nonce: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: Pick<Logger, 'warn'>;
}): Promise<SignedIn> {
  const { client } = opts;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const form: Record<string, string> = {
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: client.redirectUri,
    client_id: client.clientId,
    code_verifier: opts.verifier,
    ...(client.provider === 'microsoft' ? { scope: MICROSOFT_SIGNIN_SCOPE } : {}),
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
  };
  const url =
    client.provider === 'google' ? GOOGLE_TOKEN_URL : microsoftTokenUrl(client.tenantId ?? 'common');
  let answer: { status: number; body: TokenAnswer };
  try {
    answer = await postForm(doFetch, url, form);
  } catch (err) {
    throw new SignInError('exchange', `token endpoint unreachable: ${(err as Error)?.message ?? err}`);
  }
  const a = answer.body;
  if (answer.status < 200 || answer.status >= 300 || typeof a.access_token !== 'string' || !a.access_token) {
    const text = describeAnswer(a, answer.status);
    opts.log?.warn({ provider: client.provider, err: scrubEmails(text) }, 'OAuth code exchange refused');
    throw new SignInError('exchange', text);
  }
  if (client.provider === 'google' && typeof a.scope === 'string') {
    // Google lets the user untick the mail permission on the consent page.
    if (!a.scope.split(' ').includes(GOOGLE_MAIL_SCOPE)) {
      throw new SignInError('scope', 'the mail permission was not granted');
    }
  }
  return signedInFrom(client, a, opts.nonce, now());
}

/** What a granted token answer gives: the tokens, and who signed in. Throws SignInError. */
export function signedInFrom(
  client: TokenClient,
  a: TokenAnswer,
  nonce: string | null,
  nowMs: number,
): SignedIn {
  const accessToken = str(a.access_token);
  if (!accessToken) throw new SignInError('exchange', 'the provider sent no access token');
  const refreshToken = str(a.refresh_token);
  if (!refreshToken) {
    throw new SignInError('no_refresh_token', 'the provider sent no refresh token');
  }
  const { email, name, subject, addressProven } = checkIdToken(client, a.id_token, nonce, nowMs);
  const expiresIn = Number(a.expires_in);
  return {
    provider: client.provider,
    subject,
    email,
    addressProven,
    name,
    accessToken,
    refreshToken,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(expiresIn, 86_400) : 3600,
    clientId: client.clientId,
    tenantId: client.provider === 'microsoft' ? (client.tenantId ?? 'common') : null,
    publicClient: client.provider === 'microsoft' && !client.clientSecret,
  };
}

/** Revokes a Google grant (refresh token). Errors are the caller's to log; never throws on a refusal. */
export async function revokeGoogleToken(token: string, doFetch: typeof fetch = fetch): Promise<number> {
  const res = await postForm(doFetch, GOOGLE_REVOKE_URL, { token });
  return res.status;
}
