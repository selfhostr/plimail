// The network side of the render differential: fill a lab mailbox, sign in to a backend, add the
// mailbox as an account, wait for the sync, then read the list rows and the bodies through the API.
import { ImapFlow } from 'imapflow';
import type { CorpusMessage } from './corpus.ts';
import type { Answer } from './normalize.ts';

/** A cookie-keeping JSON client that sends what the frontend sends (the old backend's CSRF guard). */
export class Api {
  readonly base: string;
  readonly #cookies = new Map<string, string>();

  constructor(base: string) {
    this.base = base.replace(/\/+$/, '');
  }

  async call(method: string, path: string, json?: unknown): Promise<Answer> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-requested-with': 'XMLHttpRequest',
    };
    if (this.#cookies.size) headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (json !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      redirect: 'manual',
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      if (eq > 0) this.#cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await res.text();
    let body: unknown = text === '' ? undefined : text;
    if ((res.headers.get('content-type') ?? '').includes('json')) {
      try {
        body = JSON.parse(text);
      } catch {
        // keep the text
      }
    }
    return { status: res.status, body };
  }

  get = (path: string) => this.call('GET', path);
}

function must(step: string, a: Answer, ok = 200): Answer {
  if (a.status !== ok)
    throw new Error(`${step} answered ${a.status}: ${JSON.stringify(a.body).slice(0, 200)}`);
  return a;
}

export type MailboxSettings = {
  user: string;
  password: string;
  address: string;
  /** The IMAP server as the backend reaches it. */
  host: string;
  imapPort: number;
};

/** Signs in (or registers the first user of a fresh backend), opens the lab, adds the mailbox. */
export async function prepare(
  api: Api,
  admin: { user: string; password: string },
  mail: MailboxSettings,
): Promise<string> {
  must('health', await api.get('/api/health'));
  const creds = { username: admin.user, password: admin.password };
  let login = await api.call('POST', '/api/auth/login', creds);
  if (login.status === 401)
    login = must(
      'register (is the backend fresh?)',
      // The backend is started with SETUP_CODE (e2e/README.md); the old one ignores it.
      await api.call('POST', '/api/auth/register', {
        ...creds,
        setupCode: process.env.SETUP_CODE ?? 'lab-setup-code',
      }),
    );
  must('login', login);
  // Asked before the settings; the old backend, without the route, needs none.
  await api.call('POST', '/api/admin/backup/confirm', { password: admin.password });
  must(
    'admin settings',
    await api.call('PATCH', '/api/admin/settings', {
      allow_private_hosts: true,
      allow_insecure_tls: true,
      allow_nonstandard_ports: true,
    }),
  );
  const list = must('accounts', await api.get('/api/accounts')).body as {
    id: string;
    email_address: string;
  }[];
  const found = list.find((a) => a.email_address === mail.address);
  if (found) return found.id;
  const created = must(
    'account creation',
    await api.call('POST', '/api/accounts', {
      name: 'Render',
      sender_name: 'Render Diff',
      email_address: mail.address,
      imap_host: mail.host,
      imap_port: mail.imapPort,
      smtp_host: mail.host,
      smtp_port: 1025,
      smtp_tls: 'none',
      auth_user: mail.user,
      auth_pass: mail.password,
    }),
  );
  return (created.body as { id: string }).id;
}

/** Empties INBOX of a lab mailbox and appends the corpus to it, in order. */
export async function fill(
  imap: { host: string; port: number; user: string; password: string },
  corpus: readonly CorpusMessage[],
): Promise<void> {
  const client = new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user: imap.user, pass: imap.password },
    logger: false,
  });
  client.on('error', () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      if ((client.mailbox && typeof client.mailbox === 'object' ? client.mailbox.exists : 0) > 0)
        await client.messageDelete('1:*');
    } finally {
      lock.release();
    }
    for (const m of corpus) await client.append('INBOX', m.raw, [], new Date('2025-12-03T08:00:00Z'));
  } finally {
    await client.logout().catch(() => {});
  }
}

export type Row = { id: string; message_id: string | null; [k: string]: unknown };

const listPath = (accountId: string) =>
  `/api/mail/messages?accountId=${encodeURIComponent(accountId)}&folder=INBOX&limit=500`;

/** Lists INBOX until every wanted Message-ID is there (asking for a sync every 5 s). */
export async function waitForRows(
  api: Api,
  accountId: string,
  wanted: readonly string[],
  timeoutMs: number,
): Promise<Map<string, Row>> {
  const deadline = Date.now() + timeoutMs;
  let lastSync = 0;
  let missing = [...wanted];
  while (Date.now() < deadline) {
    if (Date.now() - lastSync > 5_000) {
      await api.call('POST', '/api/mail/sync', { accountId });
      lastSync = Date.now();
    }
    const rows = await listRows(api, accountId);
    missing = wanted.filter((id) => !rows.has(id));
    if (missing.length === 0) return rows;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(
    `${api.base}: after ${timeoutMs} ms still missing ${missing.length}: ${missing.slice(0, 5).join(', ')}`,
  );
}

export async function listRows(api: Api, accountId: string): Promise<Map<string, Row>> {
  const a = await api.get(listPath(accountId));
  const rows = new Map<string, Row>();
  if (a.status !== 200) return rows;
  for (const r of ((a.body as { messages?: Row[] }).messages ?? []) as Row[])
    if (r.message_id) rows.set(r.message_id, r);
  return rows;
}

/** The variants of `mail.getBody` asked for, in this order, on both sides. */
export const BODY_VARIANTS = [
  // The first open: remote images blocked (the default preference), body fetched from IMAP.
  { name: 'default', query: '' },
  // "Load images": the stored body, images through the proxy, trackers dropped.
  { name: 'remoteImages', query: '?remoteImages=1' },
] as const;

export type Snapshot = {
  /** List row before any body was opened (snippet as the sync wrote it). */
  listBefore: unknown;
  /** List row after (the body fetch may rewrite the snippet). */
  listAfter: unknown;
  message: Answer;
  bodies: Record<string, Answer>;
};

/** Everything one backend shows for each message of the corpus, keyed by Message-ID. */
export async function snapshot(
  api: Api,
  accountId: string,
  before: Map<string, Row>,
  ids: readonly string[],
): Promise<Map<string, Snapshot>> {
  const out = new Map<string, Snapshot>();
  for (const mid of ids) {
    const row = before.get(mid);
    if (!row) continue;
    const bodies: Record<string, Answer> = {};
    for (const v of BODY_VARIANTS)
      bodies[v.name] = await api.get(`/api/mail/messages/${row.id}/body${v.query}`);
    const message = await api.get(`/api/mail/messages/${row.id}`);
    out.set(mid, { listBefore: row, listAfter: undefined, message, bodies });
  }
  const after = await listRows(api, accountId);
  for (const [mid, s] of out) s.listAfter = after.get(mid);
  return out;
}
