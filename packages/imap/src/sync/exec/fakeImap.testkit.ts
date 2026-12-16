// Test support: just enough of imapflow for the sync executor, over an in-memory mailbox without CONDSTORE.
import type { ImapFlow } from 'imapflow';
import { parseUidSet, rangesHas } from '../uidSet.ts';

export type Msg = {
  flags: string[];
  subject: string;
  refuse?: boolean;
  headerless?: boolean;
  from?: string;
  messageId?: string;
  structure?: object;
  text?: string;
};

/** Just enough of imapflow for the executor, over an in-memory mailbox without CONDSTORE. */
export class FakeImap {
  path = 'INBOX';
  uidValidity = 100;
  uidNext = 1;
  msgs = new Map<number, Msg>();
  /** Replaces UID SEARCH ALL answers, to play a server that disagrees with itself. */
  searchAllOverride: (() => number[]) | null = null;
  /** Replaces the EXISTS a SELECT reports, to play a server whose count disagrees with every UID read. */
  existsOverride: number | null = null;
  /** Makes a UID FETCH of every message (`1:*`) fail, as a server refusing it. */
  refuseFetchAll = false;
  fetches = 0;
  downloads: number[] = [];

  add(subject: string, flags: string[] = [], extra: Partial<Msg> = {}): number {
    const uid = this.uidNext++;
    this.msgs.set(uid, { flags, subject, ...extra });
    return uid;
  }

  client(): ImapFlow {
    let mailbox: unknown = false;
    const self = this;
    const uids = () => [...self.msgs.keys()].sort((a, b) => a - b);
    const select = (path: string) => {
      mailbox = {
        path,
        delimiter: '/',
        uidValidity: BigInt(self.uidValidity),
        uidNext: self.uidNext,
        exists: self.existsOverride ?? self.msgs.size,
        flags: new Set(),
      };
      return mailbox;
    };
    return {
      enabled: new Set<string>(),
      usable: true,
      get mailbox() {
        return mailbox;
      },
      // As imapflow: a lock on the selected mailbox does not SELECT it again, and NOOP updates EXISTS only.
      async getMailboxLock(path: string) {
        const current = mailbox as { path: string } | false;
        if (current === false || current.path !== path) select(path);
        return { path, release() {} };
      },
      async mailboxOpen(path: string) {
        return select(path);
      },
      async noop() {
        if (mailbox) (mailbox as { exists: number }).exists = self.msgs.size;
      },
      async search(q: { all?: boolean; uid?: string; seen?: boolean }) {
        if (q.all) return self.searchAllOverride ? self.searchAllOverride() : uids();
        if (q.uid) {
          const r = parseUidSet(q.uid);
          return uids().filter((u) => rangesHas(r, u));
        }
        if (q.seen === false) return uids().filter((u) => !self.msgs.get(u)?.flags.includes('\\Seen'));
        throw new Error('unsupported search');
      },
      async download(uid: string) {
        self.downloads.push(Number(uid));
        const text = self.msgs.get(Number(uid))?.text ?? '';
        return {
          meta: {},
          content: (async function* () {
            yield Buffer.from(text);
          })(),
        };
      },
      async fetchAll(
        range: string,
        query: { headers?: boolean; envelope?: boolean; bodyStructure?: boolean },
        opts: { uid?: boolean } = {},
      ) {
        self.fetches++;
        if (range === '1:*' && self.refuseFetchAll) throw new Error('Command failed');
        const r = parseUidSet(range, 0xffffffff);
        const out = [];
        const all = uids();
        if (opts.uid !== true && r.some(([, hi]) => hi > all.length)) throw new Error('Invalid messageset');
        for (const [i, uid] of all.entries()) {
          // without `uid` the set names sequence numbers, as on the wire
          if (!rangesHas(r, opts.uid === true ? uid : i + 1)) continue;
          const m = self.msgs.get(uid) as Msg;
          if (m.refuse && query.envelope) throw new Error('Command failed');
          if (m.headerless && query.headers) continue;
          out.push({
            seq: i + 1,
            uid,
            flags: new Set(m.flags),
            headers: query.headers
              ? Buffer.from(
                  `${m.from ? `From: ${m.from}\r\n` : ''}Subject: ${m.subject}\r\nMessage-ID: ${m.messageId ?? `<${uid}.${m.subject}@t>`}\r\n\r\n`,
                )
              : undefined,
            envelope: query.envelope ? { subject: m.subject, messageId: `<${uid}@t>` } : undefined,
            bodyStructure:
              m.structure ??
              (query.bodyStructure && m.text !== undefined
                ? { type: 'text/plain', parameters: { charset: 'utf-8' }, size: m.text.length }
                : undefined),
          });
        }
        return out;
      },
    } as unknown as ImapFlow;
  }
}
