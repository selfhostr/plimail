import { Readable } from 'node:stream';
import type { ImapFlow } from 'imapflow';
import type { StructNode } from './structure.ts';

export interface FakePart {
  /** Decoded bytes, as `download` returns them. */
  bytes: Buffer;
}

/** An imapflow stand-in for one message: a BODYSTRUCTURE and the decoded bytes of each part. */
export function fakeBodyClient(
  structure: StructNode,
  parts: Record<string, Buffer>,
  opts: { failFirst?: Error; uidValidity?: number } = {},
) {
  const calls: string[] = [];
  let failures = opts.failFirst ? 1 : 0;
  const client = {
    mailbox: false as false | { path: string; uidValidity: bigint },
    async getMailboxLock(path: string) {
      calls.push(`lock ${path}`);
      if (opts.uidValidity !== undefined) client.mailbox = { path, uidValidity: BigInt(opts.uidValidity) };
      return { release: () => calls.push('release') };
    },
    async fetchOne() {
      calls.push('fetchOne');
      if (failures-- > 0 && opts.failFirst) throw opts.failFirst;
      return { uid: 1, bodyStructure: structure };
    },
    async download(_uid: string, part: string) {
      calls.push(`download ${part}`);
      const bytes = parts[part];
      return { meta: {}, content: bytes ? Readable.from([bytes]) : undefined };
    },
  };
  return { client: client as unknown as ImapFlow, calls };
}
