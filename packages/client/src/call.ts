// `call(route, { params, query, body })`: one typed fetch for every contract route. Input and result types
// come from the route's zod schemas (`z.input` / `z.output`), with no code generation.
import { BinaryBody, ErrorBody, type RouteContract } from '@plimail/contract';
import type { z } from 'zod';

type InputOf<S> = S extends z.ZodType ? z.input<S> : never;

/** A part is required when its schema has a required key, optional otherwise, absent when not declared. */
type Part<R, K extends 'params' | 'query' | 'body'> = R extends { [P in K]: z.ZodType }
  ? Record<string, never> extends InputOf<R[K]>
    ? { [P in K]?: InputOf<R[K]> }
    : undefined extends InputOf<R[K]>
      ? { [P in K]?: InputOf<R[K]> }
      : { [P in K]: InputOf<R[K]> }
  : { [P in K]?: undefined };

export type CallInput<R extends RouteContract> = Part<R, 'params'> & Part<R, 'query'> & Part<R, 'body'>;

type SuccessStatus = 200 | 201 | 202 | 204;
type Responses<R extends RouteContract> = R['responses'];

/** The parsed body of any documented 2xx answer of the route. */
export type CallResult<R extends RouteContract> = {
  [S in keyof Responses<R> & SuccessStatus]: Responses<R>[S] extends z.ZodType
    ? z.output<Responses<R>[S]>
    : never;
}[keyof Responses<R> & SuccessStatus];

type Args<R extends RouteContract> =
  Record<string, never> extends CallInput<R>
    ? [input?: CallInput<R>, init?: CallInit]
    : [input: CallInput<R>, init?: CallInit];

/** `headers`: the request headers a route reads (`headers` of its contract), such as `X-Idempotency-Key`. */
export type CallInit = { signal?: AbortSignal; headers?: Record<string, string> };

/** A 4xx or 5xx answer. `message` and `code` come from the contract's error body when there is one. */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  readonly code: string | undefined;
  readonly body: unknown;
  readonly routeId: string;
  constructor(routeId: string, status: number, body: unknown) {
    const parsed = ErrorBody.safeParse(body);
    super(parsed.success ? parsed.data.error : `HTTP ${status}`);
    this.routeId = routeId;
    this.status = status;
    this.body = body;
    const code = (body as { code?: unknown } | null)?.code;
    this.code = typeof code === 'string' ? code : undefined;
  }
}

const codeOf = (body: unknown): unknown => (body as { code?: unknown } | null)?.code;

/** `503 server_busy`: every place of the user is taken by slow requests; nothing is off or refused. */
const isBusy = (body: unknown): boolean => codeOf(body) === 'server_busy';

/** A `503` that says a function is off on this server (sending, calendar writes, push), not that it is busy. */
export const isSwitchedOff = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 503 && !isBusy(err.body);

export const isServerBusy = (err: unknown): boolean => err instanceof ApiError && isBusy(err.body);

/** A read answered `server_busy` is sent again by itself, this many times. */
const BUSY_RETRIES = 2;
const REPLACED_WAIT_MS = 150;
const BUSY_WAIT_S = { default: 5, max: 15 };

/** Seconds from `Retry-After`, a little spread so that the requests of one page do not come back together. */
function busyWaitMs(res: Response): number {
  const asked = Number(res.headers.get('retry-after') ?? Number.NaN);
  const s = asked > 0 ? Math.min(asked, BUSY_WAIT_S.max) : BUSY_WAIT_S.default;
  return s * 1000 * (1 + Math.random() * 0.4);
}

/** Resolves after `ms`; rejects like an aborted fetch when the signal fires. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/** 401: the session is gone; the app goes back to sign-in. */
export class SessionExpiredError extends ApiError {
  override name = 'SessionExpiredError';
}

/** 423: the session is locked; the app shows the lock screen. */
/** The error body of the API. A 401 without it comes from something in front of the server (a proxy, a portal). */
export const saysError = (body: unknown): body is { error: string } =>
  typeof (body as { error?: unknown } | null | undefined)?.error === 'string';

export class LockedError extends ApiError {
  override name = 'LockedError';
}

/** The request never got an answer (offline, DNS, connection reset). */
export class NetworkError extends Error {
  override name = 'NetworkError';
  readonly routeId: string;
  /** The browser was offline before the request: nothing left. Otherwise it is not known (a refused connection looks the same). */
  readonly neverSent: boolean;
  constructor(routeId: string, cause: unknown, neverSent = false) {
    super(`network error on ${routeId}`, { cause });
    this.routeId = routeId;
    this.neverSent = neverSent;
  }
}

/** A 2xx body that does not match the contract: front and back have drifted. */
export class ResponseMismatchError extends Error {
  override name = 'ResponseMismatchError';
  readonly routeId: string;
  readonly status: number;
  readonly issues: readonly z.core.$ZodIssue[];
  constructor(routeId: string, status: number, issues: readonly z.core.$ZodIssue[]) {
    super(`response of ${routeId} (${status}) does not match the contract`);
    this.routeId = routeId;
    this.status = status;
    this.issues = issues;
  }
}

export type ClientOptions = {
  /** Prefix of every path, `''` (same origin) by default. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /**
   * What a 2xx body that breaks the contract does: `throw` (dev and tests) or `report` (production: the
   * body is still returned, `onMismatch` is called). Never silent. A list that holds one item of a kind this version
   * does not know so stays whole in production, and the screens word what they do not know.
   */
  onResponseMismatch?: 'throw' | 'report';
  onMismatch?: (error: ResponseMismatchError) => void;
};

export type Client = {
  call<R extends RouteContract>(route: R, ...args: Args<R>): Promise<CallResult<R>>;
};

/** `/api/accounts/:id/folders` + `{ id }` → `/api/accounts/<id>/folders`. */
export function buildPath(path: string, params: Record<string, unknown> | undefined): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => {
    const value = params?.[name];
    if (value === undefined || value === null || value === '') throw new Error(`missing path param :${name}`);
    return encodeURIComponent(String(value));
  });
}

export function buildQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
    else search.append(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

async function readBody(res: Response, binary: boolean): Promise<unknown> {
  if (res.status === 204 || res.status === 304) return undefined;
  if (binary) return new Uint8Array(await res.arrayBuffer());
  const text = await res.text();
  if (text === '') return undefined;
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('json')) return JSON.parse(text);
  return text;
}

export function createClient(options: ClientOptions = {}): Client {
  const baseUrl = options.baseUrl ?? '';
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function call(
    route: RouteContract,
    input?: CallInput<RouteContract>,
    init?: CallInit,
    attempt = 0,
  ): Promise<unknown> {
    const { params, query, body } = (input ?? {}) as {
      params?: Record<string, unknown>;
      query?: Record<string, unknown>;
      body?: unknown;
    };
    const url = baseUrl + buildPath(route.path, params) + buildQuery(query);
    const headers: Record<string, string> = { ...init?.headers, Accept: 'application/json' };
    if (route.method !== 'GET') headers['X-Requested-With'] = 'Plimail';
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const offline = (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
    let res: Response;
    try {
      res = await doFetch(url, {
        method: route.method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        signal: init?.signal,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      throw new NetworkError(route.id, err, offline);
    }

    const schema = route.responses[res.status];
    // An answer cut on its way (the body does not arrive whole, or is not what it says): the request left and its
    // outcome is not known, as with no answer at all.
    let data: unknown;
    try {
      data = await readBody(res, schema === BinaryBody);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      throw new NetworkError(route.id, err);
    }

    if (res.status === 401 && saysError(data)) throw new SessionExpiredError(route.id, res.status, data);
    if (res.status === 423) throw new LockedError(route.id, res.status, data);
    if (route.method === 'GET' && res.status === 503 && isBusy(data) && attempt < BUSY_RETRIES) {
      await pause(busyWaitMs(res), init?.signal);
      return call(route, input, init, attempt + 1);
    }
    // Its caller still waits, so what took its place is a request its window gave up: once more, it is the newest now.
    if (res.status === 409 && codeOf(data) === 'search_replaced' && attempt === 0) {
      await pause(REPLACED_WAIT_MS, init?.signal);
      return call(route, input, init, attempt + 1);
    }
    if (!res.ok) throw new ApiError(route.id, res.status, data);

    const parsed = schema
      ? schema.safeParse(data)
      : ({
          success: false,
          error: { issues: [{ code: 'custom', message: 'undocumented status', path: [], input: data }] },
        } as const);
    if (parsed.success) return parsed.data;
    const mismatch = new ResponseMismatchError(
      route.id,
      res.status,
      parsed.error.issues as readonly z.core.$ZodIssue[],
    );
    if ((options.onResponseMismatch ?? 'throw') === 'throw') throw mismatch;
    options.onMismatch?.(mismatch);
    return data;
  }

  return { call: call as Client['call'] };
}
