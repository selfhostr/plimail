import type { ImapFlow } from 'imapflow';

/** A scriptable imapflow stand-in for the decision-logic tests: it records calls and answers from a mailbox model. */
export type FakeMessage = {
  uid: number;
  messageId?: string;
  from?: string;
  subject?: string;
  date?: string;
  size?: number;
  deleted?: boolean;
  /** The header block and structure a FETCH of them gives; by default none, and a lone text part. */
  headers?: string;
  structure?: object;
};

export type FakeOptions = {
  capabilities?: string[];
  folders: Record<string, FakeMessage[]>;
  uidNext?: Record<string, number>;
  /** Called for messageMove / messageCopy: return what the server answers. */
  onMove?: (uids: number[], dest: string) => unknown;
  onCopy?: (uids: number[], dest: string) => unknown;
  arrivals?: Record<string, FakeMessage[]>;
  /** UIDVALIDITY per folder, exposed as `client.mailbox.uidValidity` once the folder is locked. */
  uidValidity?: Record<string, number>;
  /** PERMANENTFLAGS per folder, exposed as `client.mailbox.permanentFlags`; absent: the server sent none. */
  permanentFlags?: Record<string, string[]>;
  /** What messageDelete answers; `false` leaves the mailbox as it was (the EXPUNGE failed). */
  deleteResult?: boolean;
  /** An accepted MOVE leaves the source untouched (a server that answers OK without moving). */
  moveKeepsSource?: boolean;
  /** Called after a `\\Deleted` STORE was applied: lets a test act as another client in between. */
  afterFlagsAdd?: (uids: number[]) => void;
  /** Each search, STORE and expunge yields this long first, so concurrent sessions interleave. */
  latencyMs?: number;
  /**
   * Shared by the sessions of one server: what each expunge removed. A session that did not expunge them keeps
   * seeing them (with their flags) in its searches until it syncs its view (SELECT, NOOP), as Dovecot does.
   */
  expungeLog?: Array<{ folder: string; message: FakeMessage }>;
};

export function fakeClient(options: FakeOptions) {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const folders = options.folders;
  let selected = '';
  const parse = (set: string) => set.split(',').map(Number);
  const record = (name: string, ...args: unknown[]) => calls.push({ name, args });
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, options.latencyMs ?? 0));
  const log = options.expungeLog;
  let synced = log?.length ?? 0;
  const own = new Set<FakeMessage>();
  /** What the session still sees of the messages other sessions expunged since its last sync. */
  const ghosts = () =>
    (log ?? [])
      .slice(synced)
      .filter((e) => e.folder === selected && !own.has(e.message))
      .map((e) => e.message);
  const toFetch = (m: FakeMessage) => ({
    uid: m.uid,
    size: m.size ?? 100,
    headers: Buffer.from(m.headers ?? '\r\n'),
    bodyStructure: m.structure ?? { type: 'text/html' },
    internalDate: new Date(m.date ?? '2026-01-01T00:00:00Z'),
    envelope: {
      messageId: m.messageId,
      subject: m.subject ?? 's',
      date: new Date(m.date ?? '2026-01-01T00:00:00Z'),
      from: [{ address: m.from ?? 'a@example.com' }],
    },
  });
  const client = {
    capabilities: new Map((options.capabilities ?? []).map((c) => [c, true])),
    mailbox: false as false | { path: string; uidValidity: bigint; permanentFlags?: Set<string> },
    async getMailboxLock(path: string) {
      selected = path;
      synced = log?.length ?? 0;
      const uv = options.uidValidity?.[path];
      const permanent = options.permanentFlags?.[path];
      client.mailbox =
        uv === undefined
          ? false
          : { path, uidValidity: BigInt(uv), ...(permanent ? { permanentFlags: new Set(permanent) } : {}) };
      record('lock', path);
      return { release: () => record('release', path) };
    },
    async *fetch(set: string) {
      for (const uid of parse(set)) {
        const m = (folders[selected] ?? []).find((x) => x.uid === uid);
        if (m) yield toFetch(m);
      }
    },
    async search(query: Record<string, unknown>) {
      record('search', query);
      if (options.latencyMs) await tick();
      const list = folders[selected] ?? [];
      if (typeof query.uid === 'string') {
        if (query.uid.includes(':')) {
          return (options.arrivals?.[selected] ?? []).map((m) => m.uid);
        }
        const want = new Set(parse(query.uid));
        return list.filter((m) => want.has(m.uid)).map((m) => m.uid);
      }
      if (query.deleted)
        return [...list, ...ghosts()]
          .filter((m) => m.deleted)
          .map((m) => m.uid)
          .sort((x, y) => x - y);
      if (query.since) return [];
      return list.map((m) => m.uid);
    },
    async status(path: string) {
      return { path, uidNext: options.uidNext?.[path] };
    },
    async messageMove(set: string, dest: string) {
      record('messageMove', set, dest);
      const answer = options.onMove
        ? options.onMove(parse(set), dest)
        : { path: selected, destination: dest };
      // An accepted MOVE takes the messages out of the source (unless the test's server says otherwise).
      if (answer && !options.moveKeepsSource) {
        const moved = new Set(parse(set));
        folders[selected] = (folders[selected] ?? []).filter((m) => !moved.has(m.uid));
      }
      return answer;
    },
    async messageCopy(set: string, dest: string) {
      record('messageCopy', set, dest);
      return options.onCopy ? options.onCopy(parse(set), dest) : { path: selected, destination: dest };
    },
    async messageDelete(set: string) {
      record('messageDelete', set);
      if (options.latencyMs) await tick();
      if (options.deleteResult === false) return false;
      const gone = new Set(parse(set));
      const list = folders[selected] ?? [];
      // plain EXPUNGE semantics without UIDPLUS: every \Deleted goes
      const expunges = (m: FakeMessage) =>
        gone.has(m.uid) || (!client.capabilities.get('UIDPLUS') && m.deleted);
      for (const m of list.filter(expunges)) {
        own.add(m);
        log?.push({ folder: selected, message: { ...m } });
      }
      folders[selected] = list.filter((m) => !expunges(m));
      return true;
    },
    async noop() {
      record('noop');
      if (options.latencyMs) await tick();
      synced = log?.length ?? 0;
    },
    async messageFlagsAdd(set: string, flags: string[]) {
      record('flagsAdd', set, flags);
      if (options.latencyMs) await tick();
      for (const m of folders[selected] ?? [])
        if (parse(set).includes(m.uid) && flags.includes('\\Deleted')) m.deleted = true;
      options.afterFlagsAdd?.(parse(set));
      return true;
    },
    async messageFlagsRemove(set: string, flags: string[]) {
      record('flagsRemove', set, flags);
      if (options.latencyMs) await tick();
      for (const m of folders[selected] ?? [])
        if (parse(set).includes(m.uid) && flags.includes('\\Deleted')) m.deleted = false;
      return true;
    },
  };
  return { client: client as unknown as ImapFlow, calls, folders };
}
