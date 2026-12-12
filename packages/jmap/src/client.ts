// The JMAP client (RFC 8620): the session, batched method calls, blob upload and download. It knows no mail
// semantics; the engine builds on it.
//
// Reliability rules it keeps:
// - Credentials go only to the session URL and the URLs that session names; redirects are never followed
//   with them (a 3xx is an error), so a credential is never repeated to a host nobody chose.
// - A limit the session announces (calls per request, request size, upload size) is checked before sending.
// - 429 is retried a bounded number of times after its Retry-After (the server did not run the request),
//   then thrown as JmapRateLimitError. Nothing else is retried here: a 5xx may have run the methods, and
//   only the caller knows whether running them twice is harmless.
// - A changed `sessionState` in a response makes the next call fetch the session again first.
// - Every exchange has a deadline for its headers and one for its whole body, and a byte cap.
import {
  JMAP_ERROR_PREFIX,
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
import { CORE, expandTemplate, type JmapSession, MAIL, parseSession } from './session.ts';
import { type JmapHttpResponse, type JmapTransport, readBody } from './transport.ts';

export type JmapAuth =
  | { type: 'basic'; username: string; password: string }
  | { type: 'bearer'; token: string };

/** One method call: name, arguments, call id (unique within the request). */
export type JmapInvocation = [name: string, args: Record<string, unknown>, callId: string];

export type JmapResponse = {
  /** In the order the server answered; `error` invocations included. */
  methodResponses: JmapInvocation[];
  sessionState: string;
};

export type JmapClientOptions = {
  /** The session resource itself (after discovery), not `.well-known/jmap`. */
  sessionUrl: string;
  auth: JmapAuth;
  transport: JmapTransport;
  /** Deadline for the status line and headers of one exchange. */
  headersTimeoutMs?: number;
  /** Deadline for one whole exchange, body included. */
  timeoutMs?: number;
  /** Cap on a session or API response body. */
  maxResponseBytes?: number;
  /** Cap on a downloaded blob unless the call names its own. */
  maxDownloadBytes?: number;
  /** 429 retries before JmapRateLimitError, and the longest Retry-After the client waits for. */
  rateLimit?: { retries: number; maxWaitMs: number };
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const DEFAULTS = {
  headersTimeoutMs: 15_000,
  timeoutMs: 60_000,
  maxResponseBytes: 32 * 1024 * 1024,
  maxDownloadBytes: 64 * 1024 * 1024,
  rateLimit: { retries: 2, maxWaitMs: 30_000 },
};

/** Without Retry-After, the wait before retrying a 429. */
const DEFAULT_RETRY_MS = 1_000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export class JmapClient {
  readonly sessionUrl: string;
  private readonly auth: JmapAuth;
  private readonly transport: JmapTransport;
  private readonly opts: typeof DEFAULTS;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private cached: JmapSession | null = null;
  private stale = false;
  private loading: Promise<JmapSession> | null = null;

  constructor(options: JmapClientOptions) {
    this.sessionUrl = options.sessionUrl;
    this.auth = options.auth;
    this.transport = options.transport;
    this.opts = {
      headersTimeoutMs: options.headersTimeoutMs ?? DEFAULTS.headersTimeoutMs,
      timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
      maxResponseBytes: options.maxResponseBytes ?? DEFAULTS.maxResponseBytes,
      maxDownloadBytes: options.maxDownloadBytes ?? DEFAULTS.maxDownloadBytes,
      rateLimit: options.rateLimit ?? DEFAULTS.rateLimit,
    };
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = options.now ?? Date.now;
  }

  private authorization(): string {
    return this.auth.type === 'basic'
      ? `Basic ${Buffer.from(`${this.auth.username}:${this.auth.password}`).toString('base64')}`
      : `Bearer ${this.auth.token}`;
  }

  /**
   * One exchange with the credentials, 429 retried. Returns the response with its deadline; the caller reads
   * or cancels the body. Any status but 2xx is turned into an error here, after reading a problem body.
   */
  private async exchange(
    method: 'GET' | 'POST',
    url: URL,
    headers: Record<string, string>,
    body?: Uint8Array,
  ): Promise<{ res: JmapHttpResponse; deadline: AbortSignal }> {
    for (let attempt = 0; ; attempt++) {
      const deadline = AbortSignal.timeout(this.opts.timeoutMs);
      const headersDeadline = AbortSignal.timeout(this.opts.headersTimeoutMs);
      let res: JmapHttpResponse;
      try {
        res = await this.transport({
          method,
          url,
          headers: { ...headers, Authorization: this.authorization() },
          body,
          signal: AbortSignal.any([deadline, headersDeadline]),
        });
      } catch (err) {
        if (err instanceof JmapTransportError) throw err;
        if (deadline.aborted || headersDeadline.aborted) throw new JmapTransportError('timeout', 'timed out');
        throw new JmapTransportError('network', 'request failed');
      }
      if (res.status >= 200 && res.status < 300) return { res, deadline };
      const wait = retryAfterMs(res.headers.get('retry-after'), this.now());
      if (res.status === 429) {
        res.cancel();
        const ms = wait ?? DEFAULT_RETRY_MS;
        if (attempt < this.opts.rateLimit.retries && ms <= this.opts.rateLimit.maxWaitMs) {
          await this.sleep(ms);
          continue;
        }
        throw new JmapRateLimitError(wait);
      }
      throw await this.failure(res, deadline, wait);
    }
  }

  private async failure(res: JmapHttpResponse, deadline: AbortSignal, wait: number | null): Promise<Error> {
    if (res.status === 401) {
      res.cancel();
      return new JmapAuthError(res.status);
    }
    if (res.status >= 300 && res.status < 400) {
      res.cancel();
      return new JmapHttpError(res.status, `JMAP: redirect not followed (HTTP ${res.status})`);
    }
    if (res.status === 404) {
      res.cancel();
      return new JmapNotFoundError('JMAP: not found (HTTP 404)');
    }
    // A request-level error is a problem details object (RFC 7807) whose type names it.
    let problem: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(await readBody(res, 64 * 1024, deadline)));
      if (isObject(parsed)) problem = parsed;
    } catch {
      // not JSON, or too large: the status alone speaks
    }
    const type = typeof problem?.type === 'string' ? problem.type : null;
    if (type?.startsWith(JMAP_ERROR_PREFIX)) {
      const limit = typeof problem?.limit === 'string' ? problem.limit : null;
      return new JmapRequestError(type.slice(JMAP_ERROR_PREFIX.length), res.status, limit);
    }
    return new JmapHttpError(res.status, `JMAP: HTTP ${res.status}`, wait);
  }

  private async readJson(res: JmapHttpResponse, deadline: AbortSignal): Promise<unknown> {
    const bytes = await readBody(res, this.opts.maxResponseBytes, deadline);
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new JmapProtocolError('JMAP: the response is not JSON');
    }
  }

  /** The session, fetched once and again after a response announced a new `sessionState`, or on `refresh`. */
  async session(opts: { refresh?: boolean } = {}): Promise<JmapSession> {
    if (this.cached && !this.stale && !opts.refresh) return this.cached;
    if (!this.loading) {
      this.loading = (async () => {
        const { res, deadline } = await this.exchange('GET', new URL(this.sessionUrl), {
          Accept: 'application/json',
        });
        const session = parseSession(await this.readJson(res, deadline), this.sessionUrl);
        this.cached = session;
        this.stale = false;
        return session;
      })().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  /**
   * One API request. `using` defaults to core and mail. Checks the session's limits first; answers
   * the server's method responses as they are (an `error` invocation is not thrown: see `call`).
   */
  async request(calls: JmapInvocation[], using: string[] = [CORE, MAIL]): Promise<JmapResponse> {
    const session = await this.session();
    for (const cap of using) {
      if (!(cap in session.capabilities)) throw new JmapCapabilityError(cap);
    }
    if (calls.length > session.core.maxCallsInRequest) {
      throw new JmapLimitError('maxCallsInRequest', session.core.maxCallsInRequest, calls.length);
    }
    const ids = new Set(calls.map((c) => c[2]));
    if (ids.size !== calls.length) throw new JmapProtocolError('JMAP: call ids must be unique in a request');
    const body = new TextEncoder().encode(JSON.stringify({ using, methodCalls: calls }));
    if (body.byteLength > session.core.maxSizeRequest) {
      throw new JmapLimitError('maxSizeRequest', session.core.maxSizeRequest, body.byteLength);
    }
    const { res, deadline } = await this.exchange(
      'POST',
      new URL(session.apiUrl),
      { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
    );
    const parsed = await this.readJson(res, deadline);
    if (
      !isObject(parsed) ||
      !Array.isArray(parsed.methodResponses) ||
      typeof parsed.sessionState !== 'string'
    ) {
      throw new JmapProtocolError('JMAP: malformed response');
    }
    const methodResponses: JmapInvocation[] = [];
    for (const inv of parsed.methodResponses) {
      if (
        !Array.isArray(inv) ||
        inv.length !== 3 ||
        typeof inv[0] !== 'string' ||
        !isObject(inv[1]) ||
        typeof inv[2] !== 'string'
      ) {
        throw new JmapProtocolError('JMAP: malformed method response');
      }
      // An answer to a call that was not made means the response cannot be matched to the request.
      if (!ids.has(inv[2])) throw new JmapProtocolError('JMAP: response to an unknown call id');
      methodResponses.push([inv[0], inv[1], inv[2]]);
    }
    if (parsed.sessionState !== session.state) this.stale = true;
    return { methodResponses, sessionState: parsed.sessionState };
  }

  /**
   * One method call, its answer's arguments. An `error` answer throws JmapMethodError; an answer of another
   * name (the server ran something else) throws JmapProtocolError.
   */
  async call<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    using?: string[],
  ): Promise<T> {
    const { methodResponses } = await this.request([[name, args, 'c0']], using);
    const answer = methodResponses.find((r) => r[2] === 'c0');
    if (!answer) throw new JmapProtocolError(`JMAP: no answer to ${name}`);
    return methodResult<T>(answer, name);
  }

  /** Uploads one blob into `accountId`. Checks `maxSizeUpload` first and the size the server stored after. */
  async upload(
    accountId: string,
    data: Uint8Array,
    type: string,
  ): Promise<{ blobId: string; type: string; size: number }> {
    const session = await this.session();
    if (data.byteLength > session.core.maxSizeUpload) {
      throw new JmapLimitError('maxSizeUpload', session.core.maxSizeUpload, data.byteLength);
    }
    const { res, deadline } = await this.exchange(
      'POST',
      expandTemplate(session.uploadUrl, { accountId }),
      { 'Content-Type': type, Accept: 'application/json' },
      data,
    );
    const parsed = await this.readJson(res, deadline);
    if (!isObject(parsed) || typeof parsed.blobId !== 'string' || typeof parsed.size !== 'number') {
      throw new JmapProtocolError('JMAP: malformed upload response');
    }
    if (parsed.size !== data.byteLength) {
      throw new JmapProtocolError(
        `JMAP: uploaded ${data.byteLength} bytes, the server stored ${parsed.size}`,
      );
    }
    return {
      blobId: parsed.blobId,
      type: typeof parsed.type === 'string' ? parsed.type : type,
      size: parsed.size,
    };
  }

  /** Downloads one blob. JmapNotFoundError when the server has no such blob; `too_large` past `maxBytes`. */
  async download(
    accountId: string,
    blobId: string,
    opts: { name?: string; type?: string; maxBytes?: number } = {},
  ): Promise<Uint8Array> {
    const session = await this.session();
    const url = expandTemplate(session.downloadUrl, {
      accountId,
      blobId,
      name: opts.name ?? 'blob',
      type: opts.type ?? 'application/octet-stream',
    });
    const { res, deadline } = await this.exchange('GET', url, { Accept: '*/*' });
    return readBody(res, opts.maxBytes ?? this.opts.maxDownloadBytes, deadline);
  }
}

/** The arguments of a method response named `name`; throws on `error` or on an answer of another name. */
export function methodResult<T = Record<string, unknown>>(inv: JmapInvocation, name: string): T {
  const [answered, args, callId] = inv;
  if (answered === 'error') {
    const type = typeof args.type === 'string' ? args.type : 'unknown';
    const description = typeof args.description === 'string' ? args.description : null;
    throw new JmapMethodError(type, name, callId, description);
  }
  if (answered !== name) throw new JmapProtocolError(`JMAP: ${name} answered as ${answered}`);
  return args as T;
}
