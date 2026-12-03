// What the soak throws at the engine: another mail client busy on every mailbox, and network faults on
// the engine's side of the wire (one Toxiproxy proxy per account).
import type { ImapFlow } from 'imapflow';
import { type FaultKind, heal, inject, soak } from './lab.ts';

export const FOLDERS = ['INBOX', 'Archive', 'Work', 'Trash'] as const;
type Folder = (typeof FOLDERS)[number];

let serial = 0;
export function message(user: string, subject: string): string {
  serial++;
  const id = `${Date.now()}.${serial}.${Math.random().toString(36).slice(2)}@soak.test`;
  return [
    `Message-ID: <${id}>`,
    'From: Other <other@soak.test>',
    `To: ${user}@soak.test`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `soak message ${serial}`,
    '',
  ].join('\r\n');
}

/** A folder at least this big is seeded once and kept across runs, as long as it is still about that size. */
export const BIG_FOLDER = 1000;

/** Message `i` of a big folder: small, unique Message-ID, dated one minute apart back from 2026. */
export function bulkMessage(user: string, folder: string, i: number): string {
  const day = new Date(Date.UTC(2026, 0, 1) - i * 60_000).toUTCString().replace('GMT', '+0000');
  return [
    `Message-ID: <bulk-${folder}-${i}@${user}.soak.test>`,
    `From: Sender ${i % 97} <s${i % 97}@soak.test>`,
    `To: ${user}@soak.test`,
    `Subject: ${folder} bulk ${i}`,
    `Date: ${day}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `bulk message ${i} of ${folder}`,
    '',
  ].join('\r\n');
}

/**
 * Empties the soak folders and puts a known starting set in place. A folder of BIG_FOLDER or more is filled
 * with `bulkMessage` over `connect()`ed sessions in parallel, and left alone when it already holds at least
 * 90 % of its size (a rerun on the same stack skips minutes of APPEND).
 */
export async function resetMailbox(
  client: ImapFlow,
  user: string,
  perFolder: Record<string, number>,
  connect?: () => Promise<ImapFlow>,
): Promise<void> {
  const keep = [...new Set([...Object.keys(perFolder), 'Drafts', 'Sent', 'Junk'])];
  const existing = (await client.list()).map((b) => b.path);
  for (const path of existing) if (!keep.includes(path)) await client.mailboxDelete(path);
  for (const path of keep) if (!existing.includes(path)) await client.mailboxCreate(path);
  const big: [string, number][] = [];
  for (const path of keep) {
    const target = perFolder[path] ?? 0;
    if (target >= BIG_FOLDER) {
      const st = await client.status(path, { messages: true });
      const n = st ? (st.messages ?? 0) : 0;
      if (n >= 0.9 * target) continue;
      big.push([path, target]);
    }
    const lock = await client.getMailboxLock(path);
    try {
      if (client.mailbox && client.mailbox.exists > 0) await client.messageDelete('1:*');
    } finally {
      lock.release();
    }
  }
  for (const [f, n] of Object.entries(perFolder)) {
    if (n >= BIG_FOLDER) continue;
    for (let i = 0; i < n; i++) {
      await client.append(f, message(user, `seed ${f} ${i}`), i % 3 === 0 ? ['\\Seen'] : []);
    }
  }
  for (const [f, n] of big) await fillBig(user, f, n, connect);
}

/** APPENDs `count` bulk messages over four sessions; one in three is \Seen, one in fifty \Flagged. */
async function fillBig(user: string, folder: string, count: number, connect?: () => Promise<ImapFlow>) {
  if (!connect) throw new Error(`resetMailbox: ${folder} needs a connect() to be filled`);
  const lanes = 4;
  await Promise.all(
    Array.from({ length: lanes }, async (_, lane) => {
      const c = await connect();
      try {
        for (let i = lane; i < count; i += lanes) {
          const flags = [...(i % 3 === 0 ? ['\\Seen'] : []), ...(i % 50 === 0 ? ['\\Flagged'] : [])];
          await c.append(folder, bulkMessage(user, folder, i), flags);
        }
      } finally {
        await c.logout().catch(() => {});
      }
    }),
  );
}

export type OpKind = 'append' | 'flag' | 'move' | 'expunge';

/** Another client acting on one mailbox: picks a random operation on a random existing message. */
export class Actor {
  readonly counts: Record<OpKind, number> = { append: 0, flag: 0, move: 0, expunge: 0 };
  errors = 0;
  private readonly client: ImapFlow;
  private readonly user: string;
  private readonly random: () => number;

  constructor(client: ImapFlow, user: string, random: () => number) {
    this.client = client;
    this.user = user;
    this.random = random;
  }

  private pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.random() * xs.length)] as T;
  }

  async step(): Promise<void> {
    const r = this.random();
    const kind: OpKind = r < 0.35 ? 'append' : r < 0.65 ? 'flag' : r < 0.85 ? 'move' : 'expunge';
    try {
      if (kind === 'append') {
        const folder = this.pick<Folder>(['INBOX', 'INBOX', 'INBOX', 'Work', 'Archive']);
        await this.client.append(
          folder,
          message(this.user, `chaos ${folder}`),
          this.random() < 0.3 ? ['\\Seen'] : [],
        );
        this.counts.append++;
        return;
      }
      const folder =
        kind === 'expunge' ? this.pick<Folder>(['INBOX', 'Trash', 'Trash', 'Work']) : this.pick(FOLDERS);
      const lock = await this.client.getMailboxLock(folder);
      try {
        const uids = await this.client.search({ all: true }, { uid: true });
        if (!uids || uids.length === 0) return;
        const uid = String(this.pick(uids));
        // keep folders bounded: a large folder loses mail instead of passing it on
        const op = kind === 'move' && uids.length >= 150 ? 'expunge' : kind;
        if (op === 'flag') {
          const flag = this.pick(['\\Seen', '\\Flagged']);
          if (this.random() < 0.5) await this.client.messageFlagsAdd(uid, [flag], { uid: true });
          else await this.client.messageFlagsRemove(uid, [flag], { uid: true });
        } else if (op === 'move') {
          await this.client.messageMove(uid, this.pick(FOLDERS.filter((f) => f !== folder)), { uid: true });
        } else {
          await this.client.messageDelete(uid, { uid: true });
        }
        this.counts[op]++;
      } finally {
        lock.release();
      }
    } catch {
      this.errors++;
    }
  }
}

export type Fault = { account: number; kind: FaultKind; latencyMs: number; start: number; end: number };

/**
 * Faults on one to three accounts at a time: cut (connection refused and dropped), latency (every
 * chunk delayed) or hang (socket open, nothing gets through, like a dead NAT entry).
 */
export class FaultDriver {
  readonly history: Fault[] = [];
  private readonly active = new Map<number, Fault>();
  private readonly random: () => number;
  private readonly accounts: number;

  constructor(accounts: number, random: () => number) {
    this.accounts = accounts;
    this.random = random;
  }

  activeOn(account: number): Fault | undefined {
    return this.active.get(account);
  }

  async injectRandom(now: number): Promise<Fault[]> {
    const n = 1 + Math.floor(this.random() * 3);
    const out: Fault[] = [];
    for (let k = 0; k < n; k++) {
      const account = Math.floor(this.random() * this.accounts);
      if (this.active.has(account)) continue;
      const r = this.random();
      const kind: FaultKind = r < 0.4 ? 'cut' : r < 0.7 ? 'hang' : 'latency';
      const latencyMs = kind === 'latency' ? 500 + Math.floor(this.random() * 2500) : 0;
      const duration = kind === 'latency' ? 30_000 + this.random() * 60_000 : 10_000 + this.random() * 70_000;
      const f: Fault = { account, kind, latencyMs, start: now, end: now + duration };
      await inject(soak.proxy(account).name, kind, latencyMs);
      this.active.set(account, f);
      this.history.push(f);
      out.push(f);
    }
    return out;
  }

  /** Heals the faults that ran their course (all of them with `all`); returns the healed ones. */
  async healDue(now: number, all = false): Promise<Fault[]> {
    const out: Fault[] = [];
    for (const [account, f] of this.active) {
      if (!all && f.end > now) continue;
      await heal(soak.proxy(account).name);
      f.end = now;
      this.active.delete(account);
      out.push(f);
    }
    return out;
  }
}
