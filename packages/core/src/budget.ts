// What one user, or a server one user chose, may take of the process everybody shares. Two ideas, used by every
// protocol instead of a limit of its own each time:
// - `SharedBudget`: an amount (bytes held in memory) with a share per owner. Past it the work is refused, never
//   queued: work that waits while it holds memory would hold it longer.
// - `FairSlots`: places to work at once (connections, sends) with a share per owner, and a line in which owners take
//   turns: however much one of them asks, the next free place goes to somebody who has fewer.

import { totalmem } from 'node:os';

/** The amount asked is over the owner's share, or over what is left of the whole. */
export class BudgetExceededError extends Error {
  override name = 'BudgetExceededError';
  readonly scope: 'owner' | 'total';
  constructor(what: string, scope: 'owner' | 'total') {
    super(
      scope === 'owner'
        ? `${what}: more than one user may hold at once`
        : `${what}: the server holds as much as it may, try again later`,
    );
    this.scope = scope;
  }
}

/** What one piece of work holds of a budget. `release` gives everything back and is safe to call twice. */
export type BudgetLease = {
  readonly held: number;
  /** Takes `amount` more; throws BudgetExceededError, and then holds no more than before. */
  add(amount: number): void;
  release(): void;
};

export type SharedBudgetOptions = {
  /** Names the budget in errors. */
  what: string;
  perOwner: number;
  total: number;
  /** One lease may reach this, over its owner's share and the total, while the others hold next to nothing. */
  alone?: number;
  /** A lease is never refused up to this: a few lines on a quiet connection, whatever the others hold. */
  small?: number;
};

export class SharedBudget {
  private readonly opts: SharedBudgetOptions;
  private readonly owners = new Map<string, number>();
  private used = 0;

  constructor(opts: SharedBudgetOptions) {
    this.opts = opts;
  }

  lease(owner: string): BudgetLease {
    let held = 0;
    let open = true;
    const move = (by: number) => {
      held += by;
      this.used += by;
      const now = (this.owners.get(owner) ?? 0) + by;
      if (now > 0) this.owners.set(owner, now);
      else this.owners.delete(owner);
    };
    return {
      get held() {
        return held;
      },
      add: (amount) => {
        // Work that goes on after its release (an answer still arriving) holds nothing any more: it must stop.
        if (!open) throw new BudgetExceededError(this.opts.what, 'owner');
        const { perOwner, total, alone = 0, small = 0 } = this.opts;
        const next = held + amount;
        // "Next to nothing", not nothing: quiet connections always hold a few bytes.
        const isAlone = this.used - held <= total / 16;
        if (next <= small || (isAlone && next <= alone)) return move(amount);
        if ((this.owners.get(owner) ?? 0) + amount > perOwner)
          throw new BudgetExceededError(this.opts.what, 'owner');
        if (this.used + amount > total) throw new BudgetExceededError(this.opts.what, 'total');
        move(amount);
      },
      release: () => {
        if (!open) return;
        open = false;
        move(-held);
      },
    };
  }

  get perOwner(): number {
    return this.opts.perOwner;
  }

  get total(): number {
    return this.opts.total;
  }

  /** What is held now, by `owner` or by everybody. */
  heldBy(owner?: string): number {
    return owner === undefined ? this.used : (this.owners.get(owner) ?? 0);
  }
}

/**
 * A request found no database connection in time: too many slow queries of the same user, or of everybody. Not a
 * fault of the request: it is answered `503 server_busy` and logged once by whoever answers it (createLogger leaves
 * it out of every other line).
 */
export class ServerBusyError extends Error {
  override name = 'ServerBusyError';
  readonly code = 'server_busy';
  /** Seconds before it is worth trying again. */
  static readonly retryAfter = 5;
  constructor(options?: ErrorOptions) {
    super('no database connection in time', options);
  }
}

/** No place came free within the time the caller could wait. */
export class SlotTimeoutError extends Error {
  override name = 'SlotTimeoutError';
}

type Line = { active: number; waiting: Array<() => void> };

export type FairSlotsOptions = {
  /** Places in all. */
  total: number;
  /** Places one owner may have at once. */
  perOwner: number;
};

export class FairSlots {
  private readonly opts: FairSlotsOptions;
  /** In the order their turn comes: an owner who gets a place goes to the end. */
  private readonly lines = new Map<string, Line>();
  private active = 0;

  constructor(opts: FairSlotsOptions) {
    this.opts = opts;
  }

  /** Resolves with the release function (safe to call twice); SlotTimeoutError after `timeoutMs` in line. */
  acquire(owner: string, timeoutMs?: number): Promise<() => void> {
    let line = this.lines.get(owner);
    if (!line) {
      line = { active: 0, waiting: [] };
      this.lines.set(owner, line);
    }
    const mine = line;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grant = () => {
        if (timer) clearTimeout(timer);
        let done = false;
        resolve(() => {
          if (done) return;
          done = true;
          this.active--;
          mine.active--;
          this.next();
          this.dropIfEmpty(owner, mine);
        });
      };
      mine.waiting.push(grant);
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          const at = mine.waiting.indexOf(grant);
          if (at < 0) return;
          mine.waiting.splice(at, 1);
          this.dropIfEmpty(owner, mine);
          reject(new SlotTimeoutError('no free place in time'));
        }, timeoutMs);
      }
      this.next();
    });
  }

  async run<T>(owner: string, task: () => Promise<T>, timeoutMs?: number): Promise<T> {
    const release = await this.acquire(owner, timeoutMs);
    try {
      return await task();
    } finally {
      release();
    }
  }

  /** Places taken now, by `owner` or by everybody. */
  inUse(owner?: string): number {
    return owner === undefined ? this.active : (this.lines.get(owner)?.active ?? 0);
  }

  waiting(owner: string): number {
    return this.lines.get(owner)?.waiting.length ?? 0;
  }

  /** Gives the free places out: to the owner with the fewest, then to the one whose turn is oldest. */
  private next(): void {
    while (this.active < this.opts.total) {
      let best: [string, Line] | null = null;
      for (const entry of this.lines) {
        const line = entry[1];
        if (line.waiting.length === 0 || line.active >= this.opts.perOwner) continue;
        if (!best || line.active < best[1].active) best = entry;
      }
      if (!best) return;
      const [owner, line] = best;
      this.lines.delete(owner);
      this.lines.set(owner, line);
      line.active++;
      this.active++;
      (line.waiting.shift() as () => void)();
    }
  }

  private dropIfEmpty(owner: string, line: Line): void {
    if (line.active === 0 && line.waiting.length === 0 && this.lines.get(owner) === line)
      this.lines.delete(owner);
  }
}

const MB = 1024 * 1024;

/**
 * The memory of the machine this process may use: the limit of its container when there is one. Without a limit Node
 * answers 0, undefined or a number far above the machine's, depending on the system.
 */
export function usableMemory(
  constrained: number | undefined = process.constrainedMemory(),
  machine: number = totalmem(),
): { bytes: number; from: 'container' | 'machine' } {
  return constrained && constrained > 0 && constrained < machine
    ? { bytes: constrained, from: 'container' }
    : { bytes: machine, from: 'machine' };
}

/** A part of that memory for one kind of work, within bounds; a user gets a third of it. */
export function memoryShare(
  o: { part: number; min: number; max: number; minPerOwner: number },
  usable: number = usableMemory().bytes,
): { total: number; perOwner: number } {
  const total = Math.floor(Math.min(o.max, Math.max(o.min, usable * o.part)));
  return { total, perOwner: Math.max(o.minPerOwner, Math.floor(total / 3)) };
}

/** Mail servers' answers: a quarter of the memory. */
export const MAIL_SERVER_MEMORY = { part: 0.25, min: 128 * MB, max: 768 * MB, minPerOwner: 64 * MB };

/** The largest mail a provider takes is 150 MB. */
const LARGEST_ANSWER = 160 * MB;

/**
 * Bytes of mail servers' answers held at once, IMAP and JMAP together: what is arriving, and what a sync keeps until
 * it is written. The largest mail passes when nothing else is being read, even where it is over a user's share.
 */
export const mailServerMemory = new SharedBudget({
  what: 'answers of mail servers',
  ...memoryShare(MAIL_SERVER_MEMORY),
  alone: LARGEST_ANSWER,
  small: 64 * 1024,
});
