// Stalwart's JMAP (lab/compat/compose.yml), for packages/jmap and the JMAP engine's tests. Plain HTTP on
// 127.0.0.1; the session Stalwart hands out names https://mail.lab.test (it has no setting for its public
// URL), so jmapLabUrl maps that origin onto the lab port, as Stalwart's own CLI does with its --url.
// Users j1 and j2 are set up by stalwart/plan.ndjson; a test file empties the one it uses (resetJmapUser)
// and fills it with seedJmap (upload + Email/import), so nothing depends on what a run left behind.

const env = process.env;

export const jmapLab = {
  /** Where Stalwart's HTTP listener is published. Tests that need it run only when PLIMAIL_LAB_JMAP_URL is set. */
  origin: (env.PLIMAIL_LAB_JMAP_URL ?? 'http://127.0.0.1:1380').replace(/\/+$/, ''),
  /** The origin Stalwart writes into its session (apiUrl, uploadUrl, downloadUrl...). */
  publicOrigin: 'https://mail.lab.test',
  users: ['j1', 'j2'] as const,
  password: 'compat-lab-zebra-quartz',
  domain: 'lab.test',
} as const;

export type JmapLabUser = (typeof jmapLab.users)[number];

/** True when the JMAP lab is up and named (PLIMAIL_LAB_JMAP_URL): the gate of every JMAP lab test. */
export const jmapLabEnabled = (): boolean => Boolean(env.PLIMAIL_LAB_JMAP_URL);

/** A URL of Stalwart's session, moved onto the lab port. Other URLs are left as they are. */
export function jmapLabUrl(url: string | URL): URL {
  const u = new URL(url);
  if (u.origin === jmapLab.publicOrigin) {
    const lab = new URL(jmapLab.origin);
    u.protocol = lab.protocol;
    u.host = lab.host;
  }
  return u;
}

const CORE = 'urn:ietf:params:jmap:core';
const MAIL = 'urn:ietf:params:jmap:mail';

const basic = (user: string) => `Basic ${Buffer.from(`${user}:${jmapLab.password}`).toString('base64')}`;

type Session = { apiUrl: string; uploadUrl: string; primaryAccounts: Record<string, string> };

async function session(user: JmapLabUser): Promise<Session & { accountId: string }> {
  const res = await fetch(`${jmapLab.origin}/jmap/session`, { headers: { Authorization: basic(user) } });
  if (!res.ok) throw new Error(`JMAP lab session for ${user}: HTTP ${res.status}`);
  const s = (await res.json()) as Session;
  const accountId = s.primaryAccounts[MAIL];
  if (!accountId) throw new Error(`JMAP lab session for ${user}: no mail account`);
  return { ...s, accountId };
}

type Invocation = [string, Record<string, unknown>, string];

/** One JMAP request as `user`. Throws on an HTTP error and on any method answering `error`. */
export async function jmapLabCall(
  user: JmapLabUser,
  calls: (accountId: string) => Invocation[],
  using: string[] = [CORE, MAIL],
): Promise<Array<Record<string, unknown>>> {
  const s = await session(user);
  const res = await fetch(jmapLabUrl(s.apiUrl), {
    method: 'POST',
    headers: { Authorization: basic(user), 'Content-Type': 'application/json' },
    body: JSON.stringify({ using, methodCalls: calls(s.accountId) }),
  });
  if (!res.ok) throw new Error(`JMAP lab request: HTTP ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { methodResponses: Invocation[] };
  return body.methodResponses.map(([name, args]) => {
    if (name === 'error') throw new Error(`JMAP lab method error: ${JSON.stringify(args)}`);
    for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
      const failed = args[key] as Record<string, unknown> | null | undefined;
      if (failed && Object.keys(failed).length)
        throw new Error(`JMAP lab ${name} ${key}: ${JSON.stringify(failed)}`);
    }
    return args;
  });
}

/** The object a /set or /import call created under `key`; throws when it is not there. */
function created<T>(answer: Record<string, unknown> | undefined, key: string): T {
  const value = (answer?.created as Record<string, T> | null | undefined)?.[key];
  if (!value) throw new Error(`JMAP lab: nothing created for ${key}`);
  return value;
}

export type JmapLabMailbox = { id: string; name: string; role: string | null; parentId: string | null };

export async function jmapLabMailboxes(user: JmapLabUser): Promise<JmapLabMailbox[]> {
  const [got] = await jmapLabCall(user, (accountId) => [
    ['Mailbox/get', { accountId, properties: ['name', 'role', 'parentId'] }, 'm'],
  ]);
  return (got?.list ?? []) as JmapLabMailbox[];
}

/** Every Email destroyed and every mailbox without a role removed: the user as Stalwart created it. */
export async function resetJmapUser(user: JmapLabUser): Promise<void> {
  for (;;) {
    const [query] = await jmapLabCall(user, (accountId) => [['Email/query', { accountId, limit: 500 }, 'q']]);
    const ids = (query?.ids ?? []) as string[];
    if (!ids.length) break;
    await jmapLabCall(user, (accountId) => [['Email/set', { accountId, destroy: ids }, 'd']]);
  }
  const boxes = await jmapLabMailboxes(user);
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const depth = (b: JmapLabMailbox): number =>
    b.parentId ? 1 + depth(byId.get(b.parentId) as JmapLabMailbox) : 0;
  // children before their parent: Stalwart refuses to destroy a mailbox that still has one
  const custom = boxes.filter((b) => !b.role).sort((a, b) => depth(b) - depth(a));
  for (const box of custom) {
    await jmapLabCall(user, (accountId) => [
      ['Mailbox/set', { accountId, destroy: [box.id], onDestroyRemoveEmails: true }, 'b'],
    ]);
  }
}

/** A mailbox by role (`inbox`, `drafts`...) or by name, created at the top level when no such name exists. */
export async function jmapLabMailbox(user: JmapLabUser, roleOrName: string): Promise<string> {
  const boxes = await jmapLabMailboxes(user);
  const found = boxes.find((b) => b.role === roleOrName) ?? boxes.find((b) => b.name === roleOrName);
  if (found) return found.id;
  const [set] = await jmapLabCall(user, (accountId) => [
    ['Mailbox/set', { accountId, create: { n: { name: roleOrName, parentId: null } } }, 's'],
  ]);
  return created<{ id: string }>(set, 'n').id;
}

export type JmapSeedMessage = {
  raw: string | Uint8Array;
  /** Role or name; `inbox` when left out. */
  mailbox?: string;
  keywords?: string[];
  receivedAt?: string;
};

/** Uploads each message and imports it with Email/import; the new Email ids, in order. */
export async function seedJmap(user: JmapLabUser, messages: JmapSeedMessage[]): Promise<string[]> {
  const s = await session(user);
  const ids: string[] = [];
  for (const m of messages) {
    const uploadUrl = jmapLabUrl(s.uploadUrl.replace('{accountId}', encodeURIComponent(s.accountId)));
    const body = typeof m.raw === 'string' ? new TextEncoder().encode(m.raw) : m.raw;
    const up = await fetch(uploadUrl, {
      method: 'POST',
      headers: { Authorization: basic(user), 'Content-Type': 'message/rfc822' },
      // a copy on its own ArrayBuffer: BodyInit (DOM lib, as the web typecheck sees it) refuses ArrayBufferLike
      body: new Uint8Array(body),
    });
    if (!up.ok) throw new Error(`JMAP lab upload: HTTP ${up.status}`);
    const { blobId } = (await up.json()) as { blobId: string };
    const mailboxId = await jmapLabMailbox(user, m.mailbox ?? 'inbox');
    const keywords = Object.fromEntries((m.keywords ?? []).map((k) => [k, true]));
    const email: Record<string, unknown> = { blobId, mailboxIds: { [mailboxId]: true }, keywords };
    if (m.receivedAt) email.receivedAt = m.receivedAt;
    const [imported] = await jmapLabCall(user, (accountId) => [
      ['Email/import', { accountId, emails: { e: email } }, 'i'],
    ]);
    ids.push(created<{ id: string }>(imported, 'e').id);
  }
  return ids;
}

/** A new API key of `user`, for Bearer authentication (Stalwart's own `x:ApiKey/set`). */
export async function createJmapApiKey(user: JmapLabUser): Promise<string> {
  const [set] = await jmapLabCall(
    user,
    () => [['x:ApiKey/set', { create: { k: { description: 'plimail lab' } } }, 'k']],
    [CORE, 'urn:stalwart:jmap'],
  );
  return created<{ secret: string }>(set, 'k').secret;
}
