// What an IMAP server may make the shared process hold. imapflow limits one response (IMAP_RESPONSE_LIMITS); a command
// may have thousands of them, and a user up to 50 accounts. Counted here, for every connection, in the memory the user
// may hold of the process (`mailServerMemory`, JMAP answers included):
// - every byte that arrives, until the command it answers is over;
// - what `fetchAll` keeps: the rows of the whole command, parsed, where a two-byte token becomes an object.
// Past the share the connection is closed with the reason: the sync fails, says so, and backs off.
import { BudgetExceededError, type BudgetLease, mailServerMemory, type SharedBudget } from '@plimail/core';
import type { FetchMessageObject, ImapFlow } from 'imapflow';

/** What a parsed value costs beside the bytes it came from, which are counted as they arrive. */
const VALUE_COST = 40;

/** The parsed values of one row: its own fields, its flags, the nodes of its structure and envelope. */
export function rowCost(row: unknown): number {
  let values = 0;
  const left: unknown[] = [row];
  while (left.length > 0) {
    const v = left.pop();
    values++;
    if (typeof v !== 'object' || v === null || v instanceof Date || ArrayBuffer.isView(v)) continue;
    if (v instanceof Map || v instanceof Set || Array.isArray(v))
      for (const one of v.values()) left.push(one);
    else for (const one of Object.values(v)) left.push(one);
  }
  return values * VALUE_COST;
}

type Internals = {
  streamer?: {
    _transform?: (chunk: Buffer | string, encoding: BufferEncoding, next: () => void) => void;
    destroy(err: Error): void;
  };
  exec?: (...args: unknown[]) => Promise<unknown>;
  fetch: ImapFlow['fetch'];
  fetchAll: ImapFlow['fetchAll'];
};

export function limitMemory(client: ImapFlow, owner: string, budget: SharedBudget = mailServerMemory): void {
  const c = client as unknown as Internals;
  let arriving: BudgetLease = budget.lease(owner);
  let closed = false;
  /** Why the connection was closed here: imapflow would only say that it is gone. */
  let refused: BudgetExceededError | undefined;
  client.on('close', () => {
    closed = true;
    arriving.release();
  });

  const { streamer, exec } = c;
  const transform = streamer?._transform;
  if (streamer && transform) {
    streamer._transform = function counted(chunk, encoding, next) {
      try {
        if (!closed) arriving.add(chunk.length);
      } catch (err) {
        // as for a literal too large: the command under way fails, the socket closes
        refused = err as BudgetExceededError;
        streamer.destroy(refused);
        next();
        return;
      }
      transform.call(this, chunk, encoding, next);
    };
  }

  if (exec) {
    c.exec = async function counted(this: unknown, ...args) {
      try {
        return await exec.apply(this, args);
      } catch (err) {
        throw refused ?? err;
      } finally {
        // One command is on the wire at a time: what arrived until its answer was for it.
        if (!closed) {
          arriving.release();
          arriving = budget.lease(owner);
        }
      }
    };
  }

  if (typeof c.fetch === 'function' && typeof c.fetchAll === 'function') {
    c.fetchAll = async (range, query, options) => {
      const rows: FetchMessageObject[] = [];
      try {
        for await (const row of c.fetch.call(client, range, query, options)) {
          // with the bytes of the same command: given back when it is over, and the rows are the caller's
          if (!closed) arriving.add(rowCost(row));
          rows.push(row);
        }
        return rows;
      } catch (err) {
        // Leaving the loop is not enough: the rest of the answer would still be read, to its end.
        if (err instanceof BudgetExceededError) client.close();
        throw refused ?? err;
      }
    };
  }
}
