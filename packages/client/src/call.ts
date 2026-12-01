// `call(route, input)`: one typed request to a contract route, no code generation. Input and output types
// come from the route's zod schemas; the answer is checked against the schema of its status.
import type { RouteContract } from '@plimail/contract';
import type { z } from 'zod';
import {
  AbortedError,
  ApiError,
  ContractError,
  type HttpError,
  httpError,
  NetworkError,
  TimeoutError,
} from './errors.ts';

// ── Types ───────────────────────────────────────────────────────────────────

type Part<R, K extends 'params' | 'query' | 'body'> = R extends { [P in K]: infer S extends z.ZodType }
  ? // biome-ignore lint/complexity/noBannedTypes: `{}` is the "every key optional" test
    {} extends z.input<S>
    ? { [P in K]?: z.input<S> }
    : { [P in K]: z.input<S> }
  : { [P in K]?: never };

/** What a route takes: `params`, `query` and `body`, each present only when the route declares it. */
export type CallInput<R> = Part<R, 'params'> & Part<R, 'query'> & Part<R, 'body'>;

/** Statuses `call()` resolves with; every other status throws. */
export type SuccessStatus = 200 | 201 | 202 | 203 | 204 | 206 | 304;

type ResponsesOf<R> = R extends { responses: infer Rs } ? Rs : never;

/** What a route answers on success: the union of its 2xx (and 304) schemas. */
export type CallOutput<R> = {
  [S in keyof ResponsesOf<R>]: S extends SuccessStatus
    ? ResponsesOf<R>[S] extends z.ZodType
      ? z.output<ResponsesOf<R>[S]>
      : never
    : never;
}[keyof ResponsesOf<R>];

export type CallOptions = {
  signal?: AbortSignal;
  /** Overrides the client's timeout for this call. `0` disables it. */
  timeoutMs?: number;
};

/** The input argument is optional when the route needs nothing. */
export type CallArgs<R> =
  // biome-ignore lint/complexity/noBannedTypes: `{}` is the "every key optional" test
  {} extends CallInput<R>
    ? [input?: CallInput<R>, options?: CallOptions]
    : [input: CallInput<R>, options?: CallOptions];

// The few parts of fetch the client uses, so it runs on browsers, React Native and Node alike.
export type HeadersLike = { get(name: string): string | null };
export type ResponseLike = {
  status: number;
  headers: HeadersLike;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
};
export type RequestInitLike = {
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  credentials?: 'include' | 'same-origin' | 'omit';
  signal?: AbortSignal;
};
export type FetchLike = (url: string, init: RequestInitLike) => Promise<ResponseLike>;

/**
 * `throw`: a mismatching answer throws ContractError (dev, tests). `report`: it is passed to
 * `onContractMismatch` and the raw answer is returned (production). `off`: no check.
 */
export type ResponseValidation = 'throw' | 'report' | 'off';

export type ApiClientOptions = {
  /** Origin the `/api` paths are resolved against. Empty: relative URLs (same origin). */
  baseUrl?: string;
  fetch?: FetchLike;
  /** Cookie mode. Default `include`. */
  credentials?: RequestInitLike['credentials'];
  /** Extra headers on every request (a bearer token if native auth goes that way). */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Default 30 s. `0` disables the timeout. */
  timeoutMs?: number;
  /** Default `throw`. */
  validateResponses?: ResponseValidation;
  onContractMismatch?: (error: ContractError) => void;
};

export type ApiClient = {
  call<R extends RouteContract>(route: R, ...args: CallArgs<R>): Promise<CallOutput<R>>;
};

// ── Request building ────────────────────────────────────────────────────────

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/** `/api/mail/messages/:id` with `{ id }` → `/api/mail/messages/<id>`, each value URL-encoded. */
export function buildPath(route: Pick<RouteContract, 'id' | 'path'>, params: unknown): string {
  return route.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name: string) => {
    const value = (params as Record<string, unknown> | undefined)?.[name];
    if (value === undefined || value === null || value === '') {
      throw new ApiError(route.id, `${route.id}: missing path parameter "${name}"`);
    }
    return encodeURIComponent(String(value));
  });
}

/** Query string: undefined and null are left out, arrays repeat the key. */
export function buildQuery(query: unknown): string {
  if (query === undefined || query === null) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;
    for (const v of Array.isArray(value) ? value : [value]) search.append(key, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

function encodeBody(body: unknown): { body?: string | Uint8Array; type?: string } {
  if (body === undefined) return {};
  if (body instanceof Uint8Array) return { body, type: 'application/octet-stream' };
  return { body: JSON.stringify(body), type: 'application/json' };
}

type Read = { data: unknown; notJson?: string };

async function readBody(res: ResponseLike): Promise<Read> {
  if (res.status === 204 || res.status === 304) return { data: undefined };
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('json')) {
    const text = await res.text();
    if (text === '') return { data: undefined };
    try {
      return { data: JSON.parse(text) };
    } catch (err) {
      return { data: text, notJson: (err as Error).message };
    }
  }
  if (type.startsWith('text/')) return { data: await res.text() };
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { data: bytes.byteLength === 0 && !type ? undefined : bytes };
}

// ── Client ──────────────────────────────────────────────────────────────────

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  const credentials = options.credentials ?? 'include';
  const defaultTimeout = options.timeoutMs ?? 30_000;
  const validation = options.validateResponses ?? 'throw';
  const fetchFn: FetchLike =
    options.fetch ??
    ((url, init) => {
      const f = (globalThis as { fetch?: FetchLike }).fetch;
      if (!f) throw new Error('no fetch available: pass options.fetch');
      return f(url, init);
    });

  function mismatch(error: ContractError, raw: unknown): unknown {
    if (validation === 'throw') throw error;
    options.onContractMismatch?.(error);
    return raw;
  }

  async function call(route: RouteContract, input: Record<string, unknown> = {}, opts: CallOptions = {}) {
    const url = `${baseUrl}${buildPath(route, input.params)}${buildQuery(input.query)}`;
    const { body, type } = encodeBody(input.body);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(await options.headers?.()),
    };
    if (type) headers['Content-Type'] = type;
    // Any value passes the server's CSRF check; a cross-site form cannot set the header.
    if (!SAFE_METHODS.has(route.method)) headers['X-Requested-With'] = 'Plimail';

    if (opts.signal?.aborted) throw new AbortedError(route.id, `${route.id}: aborted`);
    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = opts.timeoutMs ?? defaultTimeout;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : undefined;
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    let res: ResponseLike;
    let read: Read;
    try {
      res = await fetchFn(url, {
        method: route.method,
        headers,
        credentials,
        signal: controller.signal,
        ...(body === undefined ? {} : { body }),
      });
      read = await readBody(res);
    } catch (err) {
      if (timedOut)
        throw new TimeoutError(route.id, `${route.id}: no answer in ${timeoutMs} ms`, { cause: err });
      if (opts.signal?.aborted) throw new AbortedError(route.id, `${route.id}: aborted`, { cause: err });
      throw new NetworkError(route.id, `${route.id}: ${(err as Error)?.message ?? 'network error'}`, {
        cause: err,
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }

    const { data } = read;
    const ok = (res.status >= 200 && res.status < 300) || res.status === 304;
    if (!ok) throw httpError(route.id, res.status, data) satisfies HttpError;
    if (read.notJson !== undefined) {
      return mismatch(
        new ContractError(route.id, res.status, data, `body is not JSON (${read.notJson})`),
        data,
      );
    }
    if (validation === 'off') return data;

    const schema = route.responses[res.status];
    if (!schema) {
      return mismatch(new ContractError(route.id, res.status, data, 'status not documented'), data);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      const issues = parsed.error.issues;
      const where = issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      return mismatch(new ContractError(route.id, res.status, data, where, issues), data);
    }
    return parsed.data;
  }

  return { call: call as ApiClient['call'] };
}
