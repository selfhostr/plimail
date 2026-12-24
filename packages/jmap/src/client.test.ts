import { beforeEach, describe, expect, it } from 'vitest';
import { JmapClient } from './client.ts';
import {
  JmapAuthError,
  JmapCapabilityError,
  JmapHttpError,
  JmapLimitError,
  JmapMethodError,
  JmapNotFoundError,
  JmapProtocolError,
  JmapRateLimitError,
  JmapRequestError,
  JmapTransportError,
} from './errors.ts';
import { expandTemplate, parseSession, primaryAccountId } from './session.ts';
import { FAKE_ORIGIN, FakeJmapServer, fakeSession } from './testing.ts';

const BASIC = `Basic ${Buffer.from('me:pw').toString('base64')}`;
let server: FakeJmapServer;
let slept: number[];

const client = (over: Partial<ConstructorParameters<typeof JmapClient>[0]> = {}) =>
  new JmapClient({
    sessionUrl: `${FAKE_ORIGIN}/session`,
    auth: { type: 'basic', username: 'me', password: 'pw' },
    transport: server.transport,
    sleep: async (ms) => {
      slept.push(ms);
    },
    ...over,
  });

const apiCalls = () => server.requests.filter((r) => r.url.includes('/api/'));

beforeEach(() => {
  server = new FakeJmapServer();
  server.accepted.add(BASIC);
  server.methods.set('Mailbox/get', () => ({ accountId: 'A1', state: 'm1', list: [], notFound: [] }));
  slept = [];
});

describe('session and authentication', () => {
  it('sends Basic credentials and reads the session', async () => {
    const s = await client().session();
    expect(s.apiUrl).toBe(`${FAKE_ORIGIN}/api/`);
    expect(s.core.maxCallsInRequest).toBe(4);
    expect(server.requests[0]?.authorization).toBe(BASIC);
  });

  it('sends a Bearer token', async () => {
    server.accepted.add('Bearer tok');
    await client({ auth: { type: 'bearer', token: 'tok' } }).session();
    expect(server.requests[0]?.authorization).toBe('Bearer tok');
  });

  it('refused credentials throw JmapAuthError, never retried', async () => {
    await expect(
      client({ auth: { type: 'basic', username: 'me', password: 'no' } }).session(),
    ).rejects.toBeInstanceOf(JmapAuthError);
    expect(server.requests).toHaveLength(1);
  });

  it('a session without its URLs is a protocol error', () => {
    const { apiUrl: _, ...rest } = fakeSession();
    expect(() => parseSession(rest, `${FAKE_ORIGIN}/session`)).toThrow(JmapProtocolError);
  });

  it('the mail account must be primary and carry the capability', () => {
    const s = parseSession(fakeSession(), `${FAKE_ORIGIN}/session`);
    expect(primaryAccountId(s)).toBe('A1');
    expect(() => primaryAccountId(s, 'urn:ietf:params:jmap:submission')).toThrow(JmapCapabilityError);
    const noMail = parseSession(fakeSession({ primaryAccounts: {} }), `${FAKE_ORIGIN}/session`);
    expect(() => primaryAccountId(noMail)).toThrow(JmapCapabilityError);
  });

  it('a new sessionState in a response makes the next call fetch the session again', async () => {
    const c = client();
    await c.call('Mailbox/get', { accountId: 'A1' });
    await c.call('Mailbox/get', { accountId: 'A1' });
    expect(server.requests.filter((r) => r.url.endsWith('/session'))).toHaveLength(1);
    server.sessionState = 's2';
    server.session = fakeSession({ state: 's2' });
    await c.call('Mailbox/get', { accountId: 'A1' });
    await c.call('Mailbox/get', { accountId: 'A1' });
    expect(server.requests.filter((r) => r.url.endsWith('/session'))).toHaveLength(2);
  });
});

describe('method calls', () => {
  it('answers a call with its arguments, and a method error as JmapMethodError', async () => {
    server.methods.set('Email/changes', () => ({ error: 'cannotCalculateChanges' }));
    const c = client();
    expect(await c.call('Mailbox/get', { accountId: 'A1' })).toMatchObject({ state: 'm1' });
    const err = await c.call('Email/changes', { accountId: 'A1', sinceState: 'x' }).catch((e) => e);
    expect(err).toBeInstanceOf(JmapMethodError);
    expect(err).toMatchObject({ type: 'cannotCalculateChanges', method: 'Email/changes' });
  });

  it('a request-level error (urn:ietf:params:jmap:error:*) throws JmapRequestError with its type and limit', async () => {
    server.script(/\/api\//, {
      status: 400,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        type: 'urn:ietf:params:jmap:error:limit',
        limit: 'maxSizeRequest',
        status: 400,
      }),
    });
    const err = await client()
      .call('Mailbox/get', { accountId: 'A1' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(JmapRequestError);
    expect(err).toMatchObject({ type: 'limit', limit: 'maxSizeRequest', status: 400 });
  });

  it('refuses before sending what exceeds maxCallsInRequest or maxSizeRequest, or a capability the server lacks', async () => {
    const c = client();
    const calls = [0, 1, 2, 3, 4].map(
      (i) => ['Mailbox/get', { accountId: 'A1' }, `c${i}`] as [string, Record<string, unknown>, string],
    );
    await expect(c.request(calls)).rejects.toBeInstanceOf(JmapLimitError);
    await expect(c.call('Mailbox/get', { accountId: 'A1', big: 'x'.repeat(20_000) })).rejects.toMatchObject({
      limit: 'maxSizeRequest',
    });
    await expect(
      c.call('Mailbox/get', { accountId: 'A1' }, [
        'urn:ietf:params:jmap:core',
        'urn:ietf:params:jmap:calendars',
      ]),
    ).rejects.toBeInstanceOf(JmapCapabilityError);
    expect(apiCalls()).toHaveLength(0);
  });

  it('an answer to a call id that was not made is a protocol error', async () => {
    server.script(/\/api\//, {
      status: 200,
      body: JSON.stringify({ methodResponses: [['Mailbox/get', {}, 'other']], sessionState: 's1' }),
    });
    await expect(client().call('Mailbox/get', { accountId: 'A1' })).rejects.toBeInstanceOf(JmapProtocolError);
  });

  it('a body that is not JSON is a protocol error', async () => {
    server.script(/\/api\//, { status: 200, body: '<html>' });
    await expect(client().call('Mailbox/get', { accountId: 'A1' })).rejects.toBeInstanceOf(JmapProtocolError);
  });

  it('a redirect is not followed with the credentials', async () => {
    server.script(/\/api\//, { status: 307, headers: { location: 'https://elsewhere.test/api/' } });
    const err = await client()
      .call('Mailbox/get', { accountId: 'A1' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(JmapHttpError);
    expect(err.status).toBe(307);
    expect(server.requests.some((r) => r.url.includes('elsewhere'))).toBe(false);
  });

  it('a response past the byte cap fails as too_large', async () => {
    server.methods.set('Mailbox/get', () => ({ list: 'x'.repeat(5_000) }));
    const err = await client({ maxResponseBytes: 2_000 })
      .call('Mailbox/get', {})
      .catch((e) => e);
    expect(err).toBeInstanceOf(JmapTransportError);
    expect(err.reason).toBe('too_large');
  });
});

describe('429 and 503', () => {
  it('retries a 429 after its Retry-After, then answers', async () => {
    server.script(/\/api\//, { status: 429, headers: { 'retry-after': '2' } });
    expect(await client().call('Mailbox/get', { accountId: 'A1' })).toMatchObject({ state: 'm1' });
    expect(slept).toEqual([2000]);
    expect(apiCalls()).toHaveLength(2);
  });

  it('gives up after its retries with JmapRateLimitError, and at once when Retry-After is too long', async () => {
    for (let i = 0; i < 3; i++) server.script(/\/api\//, { status: 429, headers: { 'retry-after': '1' } });
    const err = await client()
      .call('Mailbox/get', {})
      .catch((e) => e);
    expect(err).toBeInstanceOf(JmapRateLimitError);
    expect(err.retryAfterMs).toBe(1000);
    expect(apiCalls()).toHaveLength(3);

    server.requests.length = 0;
    slept = [];
    server.script(/\/api\//, { status: 429, headers: { 'retry-after': '3600' } });
    await expect(client().call('Mailbox/get', {})).rejects.toBeInstanceOf(JmapRateLimitError);
    expect(slept).toEqual([]);
    expect(apiCalls()).toHaveLength(1);
  });

  it('a 503 is not retried (the methods may have run): JmapHttpError with its Retry-After', async () => {
    server.script(/\/api\//, { status: 503, headers: { 'retry-after': '30' } });
    const err = await client()
      .call('Mailbox/get', {})
      .catch((e) => e);
    expect(err).toBeInstanceOf(JmapHttpError);
    expect(err).toMatchObject({ status: 503, retryAfterMs: 30_000 });
    expect(apiCalls()).toHaveLength(1);
  });
});

describe('blobs', () => {
  it('uploads and downloads the same bytes', async () => {
    const c = client();
    const data = new Uint8Array([0, 1, 2, 255, 13, 10]);
    const up = await c.upload('A1', data, 'message/rfc822');
    expect(up.size).toBe(6);
    expect([...(await c.download('A1', up.blobId, { type: 'message/rfc822' }))]).toEqual([...data]);
    const down = server.requests.at(-1)?.url ?? '';
    expect(down).toContain('accept=message%2Frfc822');
  });

  it('refuses an upload over maxSizeUpload before sending it', async () => {
    await expect(client().upload('A1', new Uint8Array(1001), 'message/rfc822')).rejects.toBeInstanceOf(
      JmapLimitError,
    );
    expect(server.requests.some((r) => r.url.includes('/upload/'))).toBe(false);
  });

  it('a size the server did not store is a protocol error', async () => {
    server.script(/\/upload\//, { status: 201, body: JSON.stringify({ blobId: 'x', size: 2 }) });
    await expect(client().upload('A1', new Uint8Array(3), 'message/rfc822')).rejects.toBeInstanceOf(
      JmapProtocolError,
    );
  });

  it('a missing blob is JmapNotFoundError, a blob over maxBytes is too_large', async () => {
    const c = client();
    await expect(c.download('A1', 'nope')).rejects.toBeInstanceOf(JmapNotFoundError);
    const up = await c.upload('A1', new Uint8Array(100), 'application/octet-stream');
    await expect(c.download('A1', up.blobId, { maxBytes: 10 })).rejects.toMatchObject({
      reason: 'too_large',
    });
  });

  it('expands templates as RFC 6570 level 1', () => {
    const url = expandTemplate('https://h/d/{accountId}/{blobId}/{name}?accept={type}', {
      accountId: 'a b',
      blobId: 'x/y',
      name: "it's",
      type: 'text/plain',
    });
    expect(url.toString()).toBe('https://h/d/a%20b/x%2Fy/it%27s?accept=text%2Fplain');
  });
});

describe('a client that lives as long as its account', () => {
  it('keeps nothing of an exchange that is over, however it ended', async () => {
    const c = client({ rateLimit: { retries: 1, maxWaitMs: 5_000 } });
    for (let i = 0; i < 50; i++) await c.call('Mailbox/get', {});
    server.blobs.set('B', new Uint8Array(10));
    await c.download('A1', 'B');
    await c.download('A1', 'gone').catch(() => {});
    await c.download('A1', 'B', { maxBytes: 1 }).catch(() => {});
    server
      .script(/api/, { status: 429 })
      .script(/api/, { status: 500 })
      .script(/api/, { status: 200, body: '{' });
    await c.call('Mailbox/get', {}).catch(() => {});
    await c.call('Mailbox/get', {}).catch(() => {});
    expect(slept).toHaveLength(1);
    expect(c.pending).toBe(0);
  });

  it('close() ends the wait after a 429 at once, and nothing is asked again', async () => {
    const c = client({ sleep: undefined });
    await c.session();
    server.script(/api/, { status: 429, headers: { 'retry-after': '25' } });
    const asked = server.requests.length;
    const call = c.call('Mailbox/get', {}).catch((e) => e);
    await expect.poll(() => server.requests.length).toBe(asked + 1);
    const from = performance.now();
    c.close();
    expect(await call).toBeInstanceOf(JmapTransportError);
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(server.requests).toHaveLength(asked + 1);
    expect(c.pending).toBe(0);
  });

  it('gives up on headers that do not come, and on a body that does not end', async () => {
    const never = (signal: AbortSignal) =>
      new Promise<never>((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
    const headers = client({ headersTimeoutMs: 20, transport: (req) => never(req.signal) });
    await expect(headers.session()).rejects.toMatchObject({ reason: 'timeout' });
    const body = client({
      timeoutMs: 40,
      transport: async (req) => ({
        status: 200,
        headers: new Headers(),
        body: {
          [Symbol.asyncIterator]: () => ({ next: () => never(req.signal) }),
        },
        cancel: () => {},
      }),
    });
    await expect(body.session()).rejects.toMatchObject({ reason: 'timeout' });
    expect(headers.pending + body.pending).toBe(0);
  });
});
