// Small helpers over the contract tests' HTTP client: sign-in (with TOTP), CardDAV and CalDAV calls,
// waiting for a backend, Mailpit lookups.
import { HttpClient, type HttpResponse } from '@plimail/e2e-contract/http';
import { freshTotpCode } from '@plimail/e2e-har/totp';

export { HttpClient, type HttpResponse };

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function short(body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return (text ?? String(body)).slice(0, 300);
}

/** Throws unless the status is one of `ok` (200 by default). */
export function expectOk(what: string, response: HttpResponse, ok: number[] = [200]): HttpResponse {
  if (!ok.includes(response.status))
    throw new Error(`${what} answered ${response.status}: ${short(response.body)}`);
  return response;
}

export async function waitForHealth(baseUrl: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.status === 200) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = String(error);
    }
    await sleep(1_000);
  }
  throw new Error(`${baseUrl} not healthy after ${timeoutMs} ms (${last})`);
}

export type Totp = { secret: string; lastCode?: string };

export type SignIn = { response: HttpResponse; second?: HttpResponse; usedTotp: boolean };

/**
 * Password sign-in on `client`, then the TOTP step when the backend asks for one. The old backend
 * refuses a code it accepted already: a new 30 s step is awaited when the last code would repeat.
 */
export async function signIn(
  client: HttpClient,
  username: string,
  password: string,
  totp?: Totp,
  rememberDevice = false,
): Promise<SignIn> {
  const response = await client.post('/api/auth/login', { username, password });
  const body = response.body as { requiresTOTP?: boolean } | undefined;
  if (response.status !== 200 || !body?.requiresTOTP) return { response, usedTotp: false };
  if (!totp) throw new Error(`${username}: TOTP asked, no secret known`);
  // The old backend stores the pending sign-in asynchronously.
  await sleep(1_500);
  const code = await freshTotpCode(totp.secret, totp.lastCode);
  totp.lastCode = code;
  const second = await client.post('/api/auth/2fa/challenge', { code, rememberDevice });
  return { response, second, usedTotp: true };
}

export function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

/** A CardDAV call on the backend, Basic auth with the user's web password. */
export async function carddav(
  baseUrl: string,
  method: string,
  path: string,
  auth: string,
  body?: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: auth,
      ...(body ? { 'content-type': method === 'PUT' ? 'text/vcard; charset=utf-8' : 'application/xml' } : {}),
      ...headers,
    },
    body,
  });
  return { status: response.status, text: await response.text() };
}

export const PROPFIND_HOME = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop><d:current-user-principal/><card:addressbook-home-set/><d:displayname/><d:getetag/></d:prop>
</d:propfind>`;

/** The address book id of the user, from a PROPFIND of the principal. */
export async function addressBook(baseUrl: string, userId: string, auth: string): Promise<string> {
  const answer = await carddav(baseUrl, 'PROPFIND', `/carddav/${userId}/`, auth, PROPFIND_HOME, {
    depth: '1',
  });
  const id = new RegExp(`/carddav/${userId}/([^/<]+)/`).exec(answer.text)?.[1];
  if (!id) throw new Error(`no address book in PROPFIND /carddav/${userId}/ (${answer.status})`);
  return id;
}

export type MailpitSummary = { ID: string; Subject: string; To?: { Address: string }[] };

/** Messages of the shared Mailpit matching a search (`subject:"x"`, `to:a@b.c`); never deletes anything. */
export async function mailpitSearch(api: string, query: string): Promise<MailpitSummary[]> {
  const response = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(query)}&limit=50`);
  if (response.status !== 200) throw new Error(`Mailpit search answered ${response.status}`);
  return ((await response.json()) as { messages?: MailpitSummary[] }).messages ?? [];
}

export async function mailpitMessage(
  api: string,
  id: string,
): Promise<{ Text: string; HTML: string; Subject: string }> {
  const response = await fetch(`${api}/api/v1/message/${id}`);
  if (response.status !== 200) throw new Error(`Mailpit message answered ${response.status}`);
  return (await response.json()) as { Text: string; HTML: string; Subject: string };
}

/** Waits until Mailpit has a message matching `query`. */
export async function waitForMailpit(
  api: string,
  query: string,
  timeoutMs = 60_000,
): Promise<MailpitSummary> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await mailpitSearch(api, query);
    if (found[0]) return found[0];
    await sleep(1_000);
  }
  throw new Error(`no message matching ${query} in Mailpit after ${timeoutMs} ms`);
}
