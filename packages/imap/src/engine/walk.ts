// The walk of every folder of an account (a new account, or a reindex), newest first across folders: one
// header batch of each, so every folder shows its newest messages within seconds, then the rest in turns of
// one lent client's worth of batches. Folder by folder, a 10 000-message Archive held back the first header
// of Sent for minutes, and a 50 000-message INBOX held back every other folder for twenty.
//
// A turn stops a sync at a batch boundary through its signal: the rows written stay, no checkpoint is
// recorded, and the folder's next turn resumes from them (newest first again, so mail that arrived since
// comes first).

/** Batches of each folder in the first turn: its newest messages. */
export const WALK_FIRST_TURN_BATCHES = 1;

/** What a turn learns from the folder sync it ran. */
export type TurnOutcome = { complete: boolean };

export type WalkDeps = {
  /** One folder sync, stopped through `signal`; `onBatch` is called after each header batch written. */
  sync: (folder: string, signal: AbortSignal, onBatch: () => void) => Promise<TurnOutcome>;
  /** Batches per turn after the first one. */
  batchesPerTurn: number;
  /** False once the account stopped: the walk ends there. */
  active: () => boolean;
  onError: (folder: string, err: unknown) => void;
};

/**
 * Runs the turns until every folder is done. A folder leaves the walk once its sync completes, fails, or
 * ends short for a reason of its own (a UID a move holds, a server that keeps disagreeing): its next sync is
 * the status scheduler's, as after the walk folder by folder.
 */
export async function walkNewestFirst(folders: readonly string[], deps: WalkDeps): Promise<void> {
  let left = [...folders];
  for (let turn = 0; left.length > 0; turn++) {
    const next: string[] = [];
    for (const folder of left) {
      if (!deps.active()) return;
      const stop = turnSignal(turn === 0 ? WALK_FIRST_TURN_BATCHES : Math.max(1, deps.batchesPerTurn));
      try {
        const outcome = await deps.sync(folder, stop.signal, stop.onBatch);
        if (!outcome.complete && stop.signal.aborted) next.push(folder);
      } catch (err) {
        deps.onError(folder, err);
      }
    }
    left = next;
  }
}

/** A signal that aborts once `batches` header batches were written. */
function turnSignal(batches: number): { signal: AbortSignal; onBatch: () => void } {
  const abort = new AbortController();
  let written = 0;
  return {
    signal: abort.signal,
    onBatch: () => {
      written += 1;
      if (written >= batches) abort.abort();
    },
  };
}
