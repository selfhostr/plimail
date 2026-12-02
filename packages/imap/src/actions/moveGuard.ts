// Invariant I6 (specs/api/mail-actions.md): between the IMAP MOVE and the update of the row, the row
// still names the source UID the server no longer has, and the destination already holds a UID no row
// names. A sync running then would delete the row, or file the message a second time. A hold names the
// UIDs in flight; the folder sync neither deletes nor inserts a held UID, and syncs the folder again
// once the hold is gone.

/** A UID in flight: the source before the move, the destination once the move reports it. */
export type GuardKey = { accountId: string; folder: string; uid: number };

/** One holder's claim. `release` is idempotent; a hold not released expires on its own. */
export type MoveHold = {
  /** The message at `from` is now at `to`: every live hold on `from` holds `to` too, until it ends. */
  moved(from: GuardKey, to: GuardKey): void;
  release(): void;
};

/** Long enough for a 500-message move and its database update; short enough that a lost hold heals. */
export const MOVE_HOLD_TTL_MS = 10 * 60_000;

type Hold = {
  keys: Set<string>;
  expiresAt: number;
  /** Folders a sync spared a UID of while this hold was live: `account\0folder`. */
  spared: Set<string>;
  done: boolean;
};

const keyOf = (k: GuardKey): string => `${k.accountId}\u0000${k.folder}\u0000${k.uid}`;

export type MoveGuardsOptions = {
  ttlMs?: number;
  now?: () => number;
  /** A folder a sync spared UIDs of is free again: sync it. */
  resync?: (accountId: string, folder: string) => void;
  onExpired?: (keys: number) => void;
};

/**
 * The folder sync's `MoveGuardView`. Reference-counted by construction: a UID is held while any live hold names it, so overlapping moves
 * (a user move and an inbox rule on the same message) compose.
 */
export class MoveGuards {
  private readonly byKey = new Map<string, Set<Hold>>();
  private readonly holds = new Set<Hold>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly options: MoveGuardsOptions;

  constructor(options: MoveGuardsOptions = {}) {
    this.options = options;
    this.ttlMs = options.ttlMs ?? MOVE_HOLD_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  hold(refs: Iterable<GuardKey>): MoveHold {
    for (const h of [...this.holds]) this.live(h);
    const hold: Hold = {
      keys: new Set(),
      expiresAt: this.now() + this.ttlMs,
      spared: new Set(),
      done: false,
    };
    this.holds.add(hold);
    for (const ref of refs) this.add(hold, keyOf(ref));
    return {
      moved: (from, to) => {
        if (hold.done) return;
        const source = this.byKey.get(keyOf(from));
        if (!source?.has(hold)) return;
        const target = keyOf(to);
        for (const h of [...source]) if (this.live(h)) this.add(h, target);
      },
      release: () => this.end(hold),
    };
  }

  isHeld(accountId: string, folder: string, uid: number): boolean {
    const holds = this.byKey.get(keyOf({ accountId, folder, uid }));
    if (!holds) return false;
    for (const h of [...holds]) if (this.live(h)) return true;
    return false;
  }

  spared(accountId: string, folder: string, uids: readonly number[]): void {
    const tag = `${accountId}\u0000${folder}`;
    for (const uid of uids) {
      for (const h of this.byKey.get(keyOf({ accountId, folder, uid })) ?? []) h.spared.add(tag);
    }
  }

  private add(hold: Hold, key: string): void {
    hold.keys.add(key);
    let holds = this.byKey.get(key);
    if (!holds) {
      holds = new Set();
      this.byKey.set(key, holds);
    }
    holds.add(hold);
  }

  /** A hold past its deadline is ended here: a crashed holder must not pin rows forever. */
  private live(hold: Hold): boolean {
    if (hold.done) return false;
    if (this.now() < hold.expiresAt) return true;
    this.options.onExpired?.(hold.keys.size);
    this.end(hold);
    return false;
  }

  private end(hold: Hold): void {
    if (hold.done) return;
    hold.done = true;
    this.holds.delete(hold);
    for (const key of hold.keys) {
      const holds = this.byKey.get(key);
      holds?.delete(hold);
      if (holds?.size === 0) this.byKey.delete(key);
    }
    // A UID another hold still keeps is spared again by that sync, and that hold asks in turn.
    for (const tag of hold.spared) {
      const [accountId = '', folder = ''] = tag.split('\u0000');
      this.options.resync?.(accountId, folder);
    }
  }
}

/** After `moveMessages`: the destination UIDs it reported join the holds on their sources. */
export function holdDestinations(
  hold: MoveHold,
  moved: ReadonlyArray<{ from: GuardKey; newUid: number | null }>,
  target: string,
): void {
  for (const { from, newUid } of moved) {
    if (newUid !== null) hold.moved(from, { accountId: from.accountId, folder: target, uid: newUid });
  }
}
