// A fake JMAP server behind the transport port, for what Stalwart will not do on demand: 429 and 503, a
// request-level error, a session without a field, a response to a call nobody made, a new sessionState.
// Methods are answered by handlers; any exchange can be replaced once by a scripted response.
import type { JmapHttpRequest, JmapHttpResponse, JmapTransport } from './transport.ts';

export type FakeReply = { status: number; headers?: Record<string, string>; body?: string | Uint8Array };

type Invocation = [string, Record<string, unknown>, string];
export type FakeMethod = (
  args: Record<string, unknown>,
  server: FakeJmapServer,
) => Record<string, unknown> | FakeError;
export type FakeError = { error: string; description?: string };

export const FAKE_ORIGIN = 'https://jmap.fake.test';

export function fakeSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    capabilities: {
      'urn:ietf:params:jmap:core': {
        maxSizeUpload: 1000,
        maxConcurrentUpload: 4,
        maxSizeRequest: 10_000,
        maxConcurrentRequests: 4,
        maxCallsInRequest: 4,
        maxObjectsInGet: 100,
        maxObjectsInSet: 100,
        collationAlgorithms: [],
      },
      'urn:ietf:params:jmap:mail': {},
    },
    accounts: {
      A1: {
        name: 'me@fake.test',
        isPersonal: true,
        isReadOnly: false,
        accountCapabilities: { 'urn:ietf:params:jmap:mail': {} },
      },
    },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'A1' },
    username: 'me@fake.test',
    apiUrl: `${FAKE_ORIGIN}/api/`,
    downloadUrl: `${FAKE_ORIGIN}/download/{accountId}/{blobId}/{name}?accept={type}`,
    uploadUrl: `${FAKE_ORIGIN}/upload/{accountId}/`,
    eventSourceUrl: `${FAKE_ORIGIN}/events/?types={types}&closeafter={closeafter}&ping={ping}`,
    state: 's1',
    ...overrides,
  };
}

export class FakeJmapServer {
  session: Record<string, unknown> = fakeSession();
  /** The `sessionState` every API response carries. */
  sessionState = 's1';
  readonly methods = new Map<string, FakeMethod>();
  readonly blobs = new Map<string, Uint8Array>();
  readonly requests: Array<{
    method: string;
    url: string;
    authorization: string | undefined;
    body?: unknown;
  }> = [];
  /** Credentials accepted: an `Authorization` header value. */
  readonly accepted = new Set<string>();
  private readonly scripted: Array<{ path: RegExp; reply: FakeReply }> = [];
  private blobSeq = 0;

  /** The next exchange whose path matches gets `reply` instead of the server's own answer. */
  script(path: RegExp, reply: FakeReply): this {
    this.scripted.push({ path, reply });
    return this;
  }

  readonly transport: JmapTransport = async (req) => this.handle(req);

  private async handle(req: JmapHttpRequest): Promise<JmapHttpResponse> {
    const text = req.body ? new TextDecoder().decode(req.body) : undefined;
    let body: unknown = text;
    try {
      body = text === undefined ? undefined : JSON.parse(text);
    } catch {}
    this.requests.push({
      method: req.method,
      url: req.url.toString(),
      authorization: req.headers.Authorization,
      body,
    });
    const i = this.scripted.findIndex((s) => s.path.test(req.url.pathname));
    if (i >= 0) {
      const [s] = this.scripted.splice(i, 1);
      return reply(s?.reply as FakeReply);
    }
    const path = req.url.pathname;
    if (path === '/.well-known/jmap') return reply({ status: 307, headers: { location: '/session' } });
    const auth = req.headers.Authorization;
    if (!auth || !this.accepted.has(auth))
      return reply({ status: 401, headers: { 'www-authenticate': 'Basic' } });
    if (path === '/session') return json(200, this.session);
    if (path === '/api/' && req.method === 'POST') {
      const request = body as { using: string[]; methodCalls: Invocation[] };
      const methodResponses: Invocation[] = request.methodCalls.map(([name, args, id]) => {
        const m = this.methods.get(name);
        if (!m) return ['error', { type: 'unknownMethod' }, id];
        const out = m(args, this);
        return 'error' in out && typeof out.error === 'string'
          ? ['error', { type: out.error, description: out.description }, id]
          : [name, out as Record<string, unknown>, id];
      });
      return json(200, { methodResponses, sessionState: this.sessionState });
    }
    const up = /^\/upload\/([^/]+)\/$/.exec(path);
    if (up && req.method === 'POST') {
      const blobId = `B${++this.blobSeq}`;
      const data = req.body ?? new Uint8Array();
      this.blobs.set(blobId, data);
      return json(201, {
        accountId: decodeURIComponent(up[1] as string),
        blobId,
        type: req.headers['Content-Type'],
        size: data.byteLength,
      });
    }
    const down = /^\/download\/([^/]+)\/([^/]+)\//.exec(path);
    if (down) {
      const data = this.blobs.get(decodeURIComponent(down[2] as string));
      return data ? reply({ status: 200, body: data }) : reply({ status: 404 });
    }
    return reply({ status: 404 });
  }
}

export function json(status: number, value: unknown, headers: Record<string, string> = {}): JmapHttpResponse {
  return reply({
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(value),
  });
}

export function reply(r: FakeReply): JmapHttpResponse {
  const bytes = typeof r.body === 'string' ? new TextEncoder().encode(r.body) : (r.body ?? new Uint8Array());
  let cancelled = false;
  return {
    status: r.status,
    headers: new Headers(r.headers ?? {}),
    body: (async function* () {
      if (!cancelled && bytes.byteLength) yield bytes;
    })(),
    cancel() {
      cancelled = true;
    },
  };
}
