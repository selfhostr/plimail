import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type CallOutput,
  createApiClient,
  type FetchLike,
  type RequestInitLike,
  type ResponseLike,
} from './call.ts';
import {
  AbortedError,
  AuthError,
  ContractError,
  CsrfError,
  HttpError,
  LockedError,
  NetworkError,
  ServerError,
  TimeoutError,
  ValidationError,
} from './errors.ts';
import { routes } from './routes.ts';

const ID = '7d1f2a64-58f4-4c55-9c84-1f7f0a9c2c11';

function response(status: number, body?: unknown, type = 'application/json'): ResponseLike {
  const bytes =
    body instanceof Uint8Array
      ? body
      : new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  return {
    status,
    headers: { get: (n) => (n.toLowerCase() === 'content-type' && body !== undefined ? type : null) },
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

function fake(answer: (url: string, init: RequestInitLike) => ResponseLike | Promise<ResponseLike>) {
  const calls: Array<{ url: string; init: RequestInitLike }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return answer(url, init);
  };
  return { fetch, calls };
}

describe('call: request', () => {
  it('builds the URL from params and query, with cookies and no CSRF header on a GET', async () => {
    const { fetch, calls } = fake(() => response(200, { messages: [], total: 0 }));
    const api = createApiClient({ baseUrl: 'https://mail.example/', fetch });
    await api.call(routes.mail.listMessages, {
      query: { folder: 'A/B c', limit: '50', accountId: undefined },
    });
    await api.call(routes.mail.listFolders, { params: { id: 'a/b' } }).catch(() => {});
    expect(calls[0]?.url).toBe('https://mail.example/api/mail/messages?folder=A%2FB+c&limit=50');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(calls[0]?.init.headers['X-Requested-With']).toBeUndefined();
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[1]?.url).toBe('https://mail.example/api/accounts/a%2Fb/folders');
  });

  it('sends JSON and X-Requested-With on a mutation', async () => {
    const { fetch, calls } = fake(() => response(200, { ok: true, is_read: true }));
    const api = createApiClient({ fetch, headers: () => ({ Authorization: 'Bearer t' }) });
    const out = await api.call(routes.mail.setRead, { params: { id: ID }, body: { read: true } });
    expect(out).toEqual({ ok: true, is_read: true });
    const { url, init } = calls[0] as { url: string; init: RequestInitLike };
    expect(url).toBe(`/api/mail/messages/${ID}/read`);
    expect(init.method).toBe('PATCH');
    expect(init.headers).toMatchObject({
      'X-Requested-With': 'Plimail',
      'Content-Type': 'application/json',
      Authorization: 'Bearer t',
    });
    expect(init.body).toBe('{"read":true}');
  });

  it('sends a Uint8Array body as raw bytes and reads a binary answer', async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const { fetch, calls } = fake(() => response(200, { url: '/api/signature-images/x' }));
    const api = createApiClient({ fetch, validateResponses: 'off' });
    await api.call(routes.mailSend.uploadSignatureImage, { body: png });
    expect(calls[0]?.init.body).toBe(png);
    expect(calls[0]?.init.headers['Content-Type']).toBe('application/octet-stream');

    const bin = createApiClient({ fetch: fake(() => response(200, png, 'image/png')).fetch });
    const out = await bin.call(routes.mail.getRawMessage, { params: { id: ID } });
    expect(out).toEqual(png);
  });

  it('refuses a call missing a path parameter before sending anything', async () => {
    const { fetch, calls } = fake(() => response(200, []));
    const api = createApiClient({ fetch });
    await expect(api.call(routes.mail.listFolders, { params: { id: '' } })).rejects.toThrow(
      /missing path parameter "id"/,
    );
    expect(calls).toHaveLength(0);
  });

  it('types input and output from the contract', () => {
    expectTypeOf<CallOutput<typeof routes.mail.setRead>>().toEqualTypeOf<{ ok: true; is_read: boolean }>();
    const api = createApiClient({ fetch: fake(() => response(200, {})).fetch });
    // @ts-expect-error body is required
    void api.call(routes.mail.setRead, { params: { id: ID } }).catch(() => {});
    // @ts-expect-error unknown query key
    void api.call(routes.mail.listMessages, { query: { nope: 1 } }).catch(() => {});
    void api.call(routes.auth.me).catch(() => {});
  });
});

describe('call: answers', () => {
  it('returns the parsed answer of a documented status', async () => {
    const api = createApiClient({ fetch: fake(() => response(204)).fetch });
    await expect(api.call(routes.mail.getBody, { params: { id: ID } })).resolves.toBeUndefined();
  });

  it('throws ContractError on a body that does not match the schema', async () => {
    const api = createApiClient({ fetch: fake(() => response(200, { ok: true, is_read: 'yes' })).fetch });
    const err = await api
      .call(routes.mail.setRead, { params: { id: ID }, body: { read: true } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect(err.message).toMatch(/is_read/);
  });

  it('throws ContractError on an undocumented success status', async () => {
    const api = createApiClient({ fetch: fake(() => response(201, { ok: true, is_read: true })).fetch });
    await expect(api.call(routes.mail.setRead, { params: { id: ID }, body: { read: true } })).rejects.toThrow(
      /status not documented/,
    );
  });

  it('throws ContractError on a JSON answer that is not JSON', async () => {
    const bad: ResponseLike = { ...response(200, {}), text: async () => '<html>' };
    const api = createApiClient({ fetch: fake(() => bad).fetch });
    await expect(api.call(routes.auth.me)).rejects.toBeInstanceOf(ContractError);
  });

  it('in report mode, hands the mismatch over and returns the raw answer', async () => {
    const onContractMismatch = vi.fn();
    const api = createApiClient({
      fetch: fake(() => response(200, { ok: true, is_read: 'yes' })).fetch,
      validateResponses: 'report',
      onContractMismatch,
    });
    const out = await api.call(routes.mail.setRead, { params: { id: ID }, body: { read: true } });
    expect(out).toEqual({ ok: true, is_read: 'yes' });
    expect(onContractMismatch).toHaveBeenCalledWith(expect.any(ContractError));
  });

  it.each([
    [401, { error: 'Not authenticated' }, AuthError, 'auth'],
    [403, { error: 'Missing required X-Requested-With header' }, CsrfError, 'csrf'],
    [403, { error: 'Admin only' }, HttpError, 'http'],
    [423, { error: 'Locked', locked: true }, LockedError, 'locked'],
    [400, { error: 'Invalid folder' }, ValidationError, 'validation'],
    [422, { error: 'Bad' }, ValidationError, 'validation'],
    [500, { error: 'Boom' }, ServerError, 'server'],
    [503, undefined, ServerError, 'server'],
  ] as const)('maps %i to its error class', async (status, body, Class, kind) => {
    const api = createApiClient({ fetch: fake(() => response(status, body)).fetch });
    const err = await api.call(routes.auth.me).catch((e) => e);
    expect(err).toBeInstanceOf(Class);
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
    expect(err.routeId).toBe('auth.me');
  });

  it('keeps the error code of a coded error body', async () => {
    const api = createApiClient({
      fetch: fake(() => response(503, { error: 'Sending is off', code: 'smtp_disabled' })).fetch,
    });
    const err = await api.call(routes.auth.me).catch((e) => e);
    expect(err.code).toBe('smtp_disabled');
    expect(err.error).toBe('Sending is off');
  });
});

describe('call: network, timeout, abort', () => {
  /** A fetch that only ends when its signal aborts, like a real one. */
  const hanging: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')));
    });

  it('wraps a failed fetch in NetworkError', async () => {
    const api = createApiClient({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const err = await api.call(routes.auth.me).catch((e) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.kind).toBe('network');
  });

  it('times out', async () => {
    vi.useFakeTimers();
    try {
      const api = createApiClient({ fetch: hanging, timeoutMs: 1000 });
      const p = api.call(routes.auth.me).catch((e) => e);
      await vi.advanceTimersByTimeAsync(1000);
      const err = await p;
      expect(err).toBeInstanceOf(TimeoutError);
      expect(err).toBeInstanceOf(NetworkError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts with the caller signal, before or during the request', async () => {
    const api = createApiClient({ fetch: hanging, timeoutMs: 0 });
    const before = new AbortController();
    before.abort();
    await expect(api.call(routes.auth.me, {}, { signal: before.signal })).rejects.toBeInstanceOf(
      AbortedError,
    );

    const during = new AbortController();
    const p = api.call(routes.auth.me, {}, { signal: during.signal }).catch((e) => e);
    during.abort();
    expect(await p).toBeInstanceOf(AbortedError);
  });
});
