// What is being written and only this page holds: an open message the server has not taken yet, a chat message
// being typed. Whoever ends the session asks here first (`leave.ts`). Nothing else: this is in the first load.
export type Unsaved = {
  /** There is something here that the server does not have. */
  atRisk: () => boolean;
  /** Sends it to the server now. Absent: only the browser can keep it. */
  save?: () => Promise<unknown>;
  /** The session is dead: writes it in this browser, for the next sign-in of `user`. False when it cannot be. */
  keep: (user: string) => boolean;
};

const sources = new Set<Unsaved>();

export function registerUnsaved(source: Unsaved): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

const risky = () => [...sources].filter((s) => s.atRisk());

export const somethingUnsaved = (): boolean => risky().length > 0;

/** Sends what the server does not have, for `ms` at most. True when nothing is left at risk. */
export async function saveUnsaved(ms = 5_000): Promise<boolean> {
  const now = risky();
  if (now.length === 0) return true;
  await Promise.race([
    Promise.all(now.map((s) => s.save?.().catch(() => undefined))),
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
  return !somethingUnsaved();
}

/** False when something is lost all the same. */
export function keepUnsaved(user: string): boolean {
  return risky()
    .map((s) => s.keep(user))
    .every(Boolean);
}
