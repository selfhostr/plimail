import { type accountsRoutes, mailReadRoutes } from '@plimail/contract';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  ApiError,
  buildPath,
  buildQuery,
  type CallResult,
  createClient,
  isServerBusy,
  isSwitchedOff,
  LockedError,
  NetworkError,
  ResponseMismatchError,
  SessionExpiredError,
} from './call.ts';
import { allRoutes, route } from './routes.ts';

const ACCOUNT_ID = '7f1c1d0e-2b7a-4c4e-9d55-0b6f3c1a2e01';

function respond(status: number, body?: unknown, type = 'application/json') {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(status === 204 ? null : text, { status, headers: { 'content-type': type } });
}

function fakeFetch(res: () => Response) {
  return vi.fn<typeof fetch>(async () => res());
}

const folder = {
  id: '2a6a3a8e-77d1-4b9d-9a0e-6f1f1a3b9c10',
  account_id: ACCOUNT_ID,
  path: 'INBOX',
  name: 'INBOX',
  delimiter: '/',
  special_use: '\\Inbox',
  no_select: false,
  total_count: 10,
  unread_count: 3,
  cached_total_count: 10,
  cached_unread_count: 3,
  counts_known: true,
  counts_stale: false,
};

describe('routes', () => {
  it('finds a route by id and collects every *Routes group', () => {
    expect(route('accounts.list').path).toBe('/api/accounts');
    expect(route('mail.listFolders')).toBe(mailReadRoutes.find((r) => r.id === 'mail.listFolders'));
    expect(allRoutes().length).toBeGreaterThan(100);
    expect(() => route('nope.nope' as never)).toThrow(/unknown route/);
  });
});

describe('buildPath / buildQuery', () => {
  it('fills and encodes params, refuses a missing one', () => {
    expect(buildPath('/api/accounts/:id/folders', { id: 'a b/c' })).toBe('/api/accounts/a%20b%2Fc/folders');
    expect(() => buildPath('/api/accounts/:id', {})).toThrow(':id');
  });

  it('skips undefined and repeats arrays', () => {
    expect(buildQuery({ a: '1', b: undefined, c: ['x', 'y'], d: 2 })).toBe('?a=1&c=x&c=y&d=2');
    expect(buildQuery({})).toBe('');
  });
});

describe('call', () => {
  it('GETs with params, parses the body with the route schema, sends no X-Requested-With', async () => {
    const f = fakeFetch(() => respond(200, [folder]));
    const { call } = createClient({ fetch: f });
    const folders = await call(route('mail.listFolders'), { params: { id: ACCOUNT_ID } });
    expect(folders[0]?.unread_count).toBe(3);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/accounts/${ACCOUNT_ID}/folders`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect((init.headers as Record<string, string>)['X-Requested-With']).toBeUndefined();
  });

  it('sends X-Requested-With and a JSON body on a mutation', async () => {
    const f = fakeFetch(() => respond(200, { ok: true }));
    const { call } = createClient({ fetch: f, baseUrl: 'https://mail.example' });
    await call(route('accounts.reorder'), { body: { ids: [ACCOUNT_ID] } });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://mail.example/api/accounts/order');
    expect(init.method).toBe('PATCH');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Requested-With']).toBe('Plimail');
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ ids: [ACCOUNT_ID] });
  });

  it('maps 401 to SessionExpiredError and 423 to LockedError', async () => {
    const expired = createClient({ fetch: fakeFetch(() => respond(401, { error: 'Not authenticated' })) });
    const e1 = await expired.call(route('accounts.list')).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(SessionExpiredError);
    expect((e1 as ApiError).message).toBe('Not authenticated');

    const locked = createClient({ fetch: fakeFetch(() => respond(423, { error: 'Locked', locked: true })) });
    const e2 = await locked.call(route('accounts.list')).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(LockedError);
    expect((e2 as ApiError).status).toBe(423);
  });

  it('does not take the 401 of a proxy or a portal for the end of the session', async () => {
    for (const answer of [
      () => respond(401, '<html>Sign in to the network</html>', 'text/html'),
      () => respond(401, ''),
      () => respond(401, { status: 'KO' }),
    ]) {
      const c = createClient({ fetch: fakeFetch(answer) });
      const err = (await c.call(route('accounts.list')).catch((e: unknown) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err).not.toBeInstanceOf(SessionExpiredError);
      expect(err.status).toBe(401);
    }
  });

  it('maps other errors to ApiError with the error body and its code', async () => {
    const c = createClient({
      fetch: fakeFetch(() => respond(409, { error: 'Signature moved', code: 'signature_moved' })),
    });
    const err = (await c
      .call(route('accounts.update'), { params: { id: ACCOUNT_ID }, body: { name: 'x' } })
      .catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(SessionExpiredError);
    expect([err.status, err.message, err.code]).toEqual([409, 'Signature moved', 'signature_moved']);
  });

  it('reads a non-JSON error as HTTP <status>', async () => {
    const c = createClient({ fetch: fakeFetch(() => respond(502, '<html>bad gateway</html>', 'text/html')) });
    const err = (await c.call(route('accounts.list')).catch((e: unknown) => e)) as ApiError;
    expect(err.message).toBe('HTTP 502');
  });

  it('wraps a failed fetch in NetworkError', async () => {
    const c = createClient({
      fetch: vi.fn<typeof fetch>(async () => {
        throw new TypeError('fetch failed');
      }),
    });
    await expect(c.call(route('accounts.list'))).rejects.toBeInstanceOf(NetworkError);
  });

  it('knows that nothing left when the browser was offline before the request', async () => {
    let online = false;
    vi.stubGlobal('navigator', {
      get onLine() {
        return online;
      },
    });
    const c = createClient({
      fetch: vi.fn<typeof fetch>(async () => {
        // What it becomes afterwards says nothing of the request.
        online = !online;
        throw new TypeError('fetch failed');
      }),
    });
    await expect(c.call(route('accounts.list'))).rejects.toMatchObject({ neverSent: true });
    await expect(c.call(route('accounts.list'))).rejects.toMatchObject({ neverSent: false });
    vi.unstubAllGlobals();
  });

  it('takes an answer cut on its way for no answer: NetworkError, not a bare parse error', async () => {
    const cut = createClient({ fetch: fakeFetch(() => respond(200, '{"id":"7f1c')) });
    await expect(cut.call(route('accounts.list'))).rejects.toBeInstanceOf(NetworkError);
    const broken = createClient({
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.error(new TypeError('terminated'));
              },
            }),
            { status: 201, headers: { 'content-type': 'application/json' } },
          ),
      ),
    });
    await expect(broken.call(route('accounts.list'))).rejects.toBeInstanceOf(NetworkError);
  });

  it('throws on a body that breaks the contract by default', async () => {
    const c = createClient({ fetch: fakeFetch(() => respond(200, [{ id: 'not-a-uuid' }])) });
    const err = (await c.call(route('accounts.list')).catch((e: unknown) => e)) as ResponseMismatchError;
    expect(err).toBeInstanceOf(ResponseMismatchError);
    expect(err.routeId).toBe('accounts.list');
    expect(err.issues.length).toBeGreaterThan(0);
  });

  it('in report mode, returns the body and reports the mismatch', async () => {
    const onMismatch = vi.fn();
    const c = createClient({
      fetch: fakeFetch(() => respond(200, [{ id: 'x' }])),
      onResponseMismatch: 'report',
      onMismatch,
    });
    await expect(c.call(route('accounts.list'))).resolves.toEqual([{ id: 'x' }]);
    expect(onMismatch).toHaveBeenCalledWith(expect.any(ResponseMismatchError));
  });

  it('treats an undocumented 2xx status as a mismatch', async () => {
    const c = createClient({ fetch: fakeFetch(() => respond(201, [])) });
    await expect(c.call(route('accounts.list'))).rejects.toBeInstanceOf(ResponseMismatchError);
  });
});

describe('types', () => {
  it('infers the result and the input from the contract', () => {
    type Accounts = CallResult<(typeof accountsRoutes)[0]>;
    expectTypeOf<Accounts>().toBeArray();
    expectTypeOf<Accounts[number]['email_address']>().toEqualTypeOf<string>();
    const c = createClient({ fetch: fakeFetch(() => respond(200, [])) });
    // Compile-time checks only: these calls are never awaited for their result.
    void c.call(route('accounts.list')).catch(() => {});
    // @ts-expect-error params are required on a route with path params
    void c.call(route('mail.listFolders')).catch(() => {});
    // @ts-expect-error the body must match the route's schema
    void c.call(route('accounts.reorder'), { body: { ids: 'x' } }).catch(() => {});
    // @ts-expect-error `from` and `to` are required in the query of calendar.listEvents
    void c.call(route('calendar.listEvents'), { query: {} }).catch(() => {});
  });
});

describe('503 server_busy', () => {
  const BUSY = { error: 'The server is busy, try again in a moment', code: 'server_busy' };
  const answers = (...list: Array<() => Response>) => {
    let i = 0;
    return vi.fn<typeof fetch>(async () => (list[Math.min(i++, list.length - 1)] as () => Response)());
  };
  const busy = () => {
    const res = respond(503, BUSY);
    res.headers.set('Retry-After', '5');
    return res;
  };

  it('sends a read again after Retry-After, twice at most', async () => {
    vi.useFakeTimers();
    try {
      const once = answers(busy, () => respond(200, [folder]));
      const ok = createClient({ fetch: once }).call(route('mail.listFolders'), {
        params: { id: ACCOUNT_ID },
      });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(once).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_200);
      expect(await ok).toHaveLength(1);

      const always = answers(busy);
      const failed = createClient({ fetch: always })
        .call(route('mail.listFolders'), { params: { id: ACCOUNT_ID } })
        .catch((e) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      const err = await failed;
      expect(always).toHaveBeenCalledTimes(3);
      expect([isServerBusy(err), isSwitchedOff(err)]).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops waiting when the caller goes away, and leaves a write and any other 503 alone', async () => {
    const f = answers(busy);
    const c = createClient({ fetch: f });
    const gone = new AbortController();
    const call = c.call(route('mail.listFolders'), { params: { id: ACCOUNT_ID } }, { signal: gone.signal });
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    gone.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    await expect(c.call(route('auth.logout'))).rejects.toMatchObject({ status: 503 });
    expect(f).toHaveBeenCalledTimes(2);

    const off = answers(() => respond(503, { error: 'off', code: 'caldav_read_only' }));
    const err = await createClient({ fetch: off })
      .call(route('mail.listFolders'), { params: { id: ACCOUNT_ID } })
      .catch((e) => e);
    expect(off).toHaveBeenCalledTimes(1);
    expect(isSwitchedOff(err)).toBe(true);
  });

  it('a search whose place was taken asks once more, unless its caller has gone', async () => {
    const replaced = () => respond(409, { error: 'A newer search took its place', code: 'search_replaced' });
    const once = answers(replaced, () => respond(200, { messages: [] }));
    expect(await createClient({ fetch: once }).call(route('search.messages'), {})).toEqual({ messages: [] });
    expect(once).toHaveBeenCalledTimes(2);

    const twice = answers(replaced);
    await expect(createClient({ fetch: twice }).call(route('search.messages'), {})).rejects.toMatchObject({
      code: 'search_replaced',
    });
    expect(twice).toHaveBeenCalledTimes(2);

    const left = answers(replaced);
    const gone = new AbortController();
    const call = createClient({ fetch: left }).call(route('search.messages'), {}, { signal: gone.signal });
    await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    gone.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    expect(left).toHaveBeenCalledTimes(1);
  });
});
