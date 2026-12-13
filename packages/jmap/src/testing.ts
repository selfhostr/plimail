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

// ---- a mail store behind the fake server (RFC 8621 read methods), for the engine's tests

type FakeEmail = {
  id: string;
  raw: Uint8Array;
  blobId: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
  receivedAt: string;
};

type FakeMailboxRow = { id: string; name: string; parentId: string | null; role: string | null };

/** Header fields of a raw message as JMAP's `headers` gives them (raw value after the colon). */
function rawHeaders(raw: Uint8Array): Array<{ name: string; value: string }> {
  const text = new TextDecoder().decode(raw);
  const end = text.search(/\r?\n\r?\n/);
  const block = end < 0 ? text : text.slice(0, end);
  const out: Array<{ name: string; value: string }> = [];
  for (const line of block.split(/\r?\n/)) {
    const last = out.at(-1);
    if (/^[ \t]/.test(line) && last) last.value += `\r\n${line}`;
    else {
      const i = line.indexOf(':');
      if (i > 0) out.push({ name: line.slice(0, i), value: line.slice(i + 1) });
    }
  }
  return out;
}

/**
 * A JMAP mail account in memory: mailboxes, emails, and a change log the `/changes` methods answer from.
 * `forgetBefore` drops the log (the next `Email/changes` from an older state is `cannotCalculateChanges`);
 * `queryCap` makes `Email/query` answer at most that many ids per mailbox while still counting them all.
 */
export class FakeMailStore {
  readonly mailboxes = new Map<string, FakeMailboxRow>();
  readonly emails = new Map<string, FakeEmail>();
  private emailLog: Array<{ state: number; id: string; kind: 'created' | 'updated' | 'destroyed' }> = [];
  private emailState = 1;
  private mailboxState = 1;
  private oldestState = 1;
  private seq = 0;
  queryCap: number | null = null;
  /** Every method name the server ran, in order. */
  readonly ran: string[] = [];

  readonly server: FakeJmapServer;

  constructor(server: FakeJmapServer) {
    this.server = server;
    const m = server.methods;
    const wrap = (name: string, fn: (a: Record<string, unknown>) => Record<string, unknown> | FakeError) =>
      m.set(name, (args) => {
        this.ran.push(name);
        return fn(args);
      });
    wrap('Mailbox/get', () => ({
      accountId: 'A1',
      state: `m${this.mailboxState}`,
      list: [...this.mailboxes.values()].map((b) => ({
        ...b,
        totalEmails: [...this.emails.values()].filter((e) => e.mailboxIds[b.id]).length,
        unreadEmails: [...this.emails.values()].filter((e) => e.mailboxIds[b.id] && !e.keywords.$seen).length,
      })),
      notFound: [],
    }));
    wrap('Email/get', (a) => this.get(a));
    wrap('Email/changes', (a) => this.changes(a));
    wrap('Email/query', (a) => this.query(a));
    this.addMailbox('inbox', 'Inbox', 'inbox');
  }

  addMailbox(id: string, name: string, role: string | null = null, parentId: string | null = null): string {
    this.mailboxes.set(id, { id, name, parentId, role });
    this.mailboxState++;
    return id;
  }

  renameMailbox(id: string, name: string): void {
    const b = this.mailboxes.get(id);
    if (b) b.name = name;
    this.mailboxState++;
  }

  destroyMailbox(id: string): void {
    this.mailboxes.delete(id);
    for (const e of this.emails.values()) {
      if (e.mailboxIds[id]) {
        delete e.mailboxIds[id];
        this.log(e.id, 'updated');
      }
    }
    this.mailboxState++;
  }

  private log(id: string, kind: 'created' | 'updated' | 'destroyed'): void {
    this.emailState++;
    this.emailLog.push({ state: this.emailState, id, kind });
  }

  /** Adds a message; returns its Email id. */
  add(raw: string, mailboxes: string[] = ['inbox'], keywords: string[] = [], receivedAt?: string): string {
    const id = `E${++this.seq}`;
    const bytes = new TextEncoder().encode(raw.replace(/\r?\n/g, '\r\n'));
    const blobId = `blob-${id}`;
    this.server.blobs.set(blobId, bytes);
    this.emails.set(id, {
      id,
      raw: bytes,
      blobId,
      mailboxIds: Object.fromEntries(mailboxes.map((m) => [m, true])),
      keywords: Object.fromEntries(keywords.map((k) => [k, true])),
      receivedAt: receivedAt ?? new Date(Date.UTC(2026, 11, 1, 10, 0, this.seq)).toISOString(),
    });
    this.log(id, 'created');
    return id;
  }

  setKeywords(id: string, keywords: string[]): void {
    const e = this.emails.get(id);
    if (!e) return;
    e.keywords = Object.fromEntries(keywords.map((k) => [k, true]));
    this.log(id, 'updated');
  }

  setMailboxes(id: string, mailboxes: string[]): void {
    const e = this.emails.get(id);
    if (!e) return;
    e.mailboxIds = Object.fromEntries(mailboxes.map((m) => [m, true]));
    this.log(id, 'updated');
  }

  destroy(id: string): void {
    this.emails.delete(id);
    this.log(id, 'destroyed');
  }

  /** The change log is gone: a client at an older state must resync. */
  forgetChanges(): void {
    this.oldestState = this.emailState;
    this.emailLog = [];
  }

  /** Changes `id` without logging it, as a server whose changes lost an entry. */
  silently(fn: () => void): void {
    const before = this.emailLog.length;
    fn();
    this.emailLog = this.emailLog.slice(0, before);
  }

  private get(a: Record<string, unknown>): Record<string, unknown> {
    const ids = (a.ids as string[] | null) ?? [...this.emails.keys()];
    const props = (a.properties as string[] | undefined) ?? null;
    const list: Record<string, unknown>[] = [];
    const notFound: string[] = [];
    for (const id of ids) {
      const e = this.emails.get(id);
      if (!e) {
        notFound.push(id);
        continue;
      }
      const full: Record<string, unknown> = {
        id,
        blobId: e.blobId,
        threadId: `T${id}`,
        mailboxIds: { ...e.mailboxIds },
        keywords: { ...e.keywords },
        size: e.raw.byteLength,
        receivedAt: e.receivedAt,
        hasAttachment: false,
        preview:
          new TextDecoder()
            .decode(e.raw)
            .split(/\r?\n\r?\n/)[1]
            ?.slice(0, 60) ?? '',
        headers: rawHeaders(e.raw),
        sender: null,
      };
      list.push(props ? Object.fromEntries(['id', ...props].map((p) => [p, full[p]])) : full);
    }
    return { accountId: 'A1', state: `e${this.emailState}`, list, notFound };
  }

  private changes(a: Record<string, unknown>): Record<string, unknown> | FakeError {
    const since = Number(String(a.sinceState).replace(/^e/, ''));
    if (!Number.isFinite(since) || since < this.oldestState) return { error: 'cannotCalculateChanges' };
    const max = Number(a.maxChanges ?? 1000);
    const pending = this.emailLog.filter((l) => l.state > since);
    const page = pending.slice(0, max);
    const newState = page.length ? (page.at(-1)?.state ?? since) : this.emailState;
    const created = new Set<string>();
    const updated = new Set<string>();
    const destroyed = new Set<string>();
    for (const l of page) {
      if (l.kind === 'created') created.add(l.id);
      else if (l.kind === 'updated' && !created.has(l.id)) updated.add(l.id);
      else if (l.kind === 'destroyed') {
        if (created.delete(l.id)) continue;
        updated.delete(l.id);
        destroyed.add(l.id);
      }
    }
    return {
      accountId: 'A1',
      oldState: `e${since}`,
      newState: `e${newState}`,
      hasMoreChanges: pending.length > page.length,
      created: [...created],
      updated: [...updated],
      destroyed: [...destroyed],
    };
  }

  private query(a: Record<string, unknown>): Record<string, unknown> {
    const inMailbox = (a.filter as { inMailbox?: string } | undefined)?.inMailbox;
    const all = [...this.emails.values()]
      .filter((e) => !inMailbox || e.mailboxIds[inMailbox])
      .sort((x, y) => y.receivedAt.localeCompare(x.receivedAt))
      .map((e) => e.id);
    const visible = this.queryCap === null ? all : all.slice(0, this.queryCap);
    const position = Number(a.position ?? 0);
    const limit = Number(a.limit ?? 100);
    return {
      accountId: 'A1',
      queryState: `q${this.emailState}`,
      canCalculateChanges: false,
      position,
      ids: visible.slice(position, position + limit),
      ...(a.calculateTotal ? { total: all.length } : {}),
    };
  }
}
