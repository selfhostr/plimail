// What is being written and only this page holds: an open message the server has not taken yet, a chat message
// being typed. Whoever ends the session asks here first (`leave.ts`). Nothing else: this is in the first load.
import { unsentKey } from './storedKeys.ts';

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

/** This page's name among the tabs of the browser. */
export const TAB = crypto.randomUUID();

/**
 * While the user looks elsewhere this tab may be too slow, or frozen, to answer another one that signs them out: it
 * leaves a word that it holds something, without content (`unsentKey`). The texts themselves are written by who holds
 * them. The word goes when the tab is back, or closes.
 */
export function watchAway(user: string): () => void {
  const key = unsentKey(user, TAB);
  const back = () => {
    try {
      localStorage.removeItem(key);
    } catch {}
  };
  const away = () => {
    if (!somethingUnsaved()) return back();
    try {
      localStorage.setItem(key, JSON.stringify({ at: Date.now() }));
    } catch {}
  };
  const stop = onAway(away, back);
  return () => {
    stop();
    back();
  };
}

/** `away`: the user looks at something else (another tab, another window). `back`: here again, or this page goes. */
export function onAway(away: () => void, back: () => void): () => void {
  let gone = false;
  const visibility = () => {
    // A page that goes is hidden last, after `pagehide`.
    if (document.visibilityState === 'hidden') {
      if (!gone) away();
    } else back();
  };
  const hide = () => {
    gone = true;
    back();
  };
  const show = () => {
    gone = false;
  };
  const events: [EventTarget, string, () => void][] = [
    [document, 'visibilitychange', visibility],
    [window, 'blur', away],
    [window, 'focus', back],
    [window, 'pagehide', hide],
    [window, 'pageshow', show],
  ];
  for (const [target, type, on] of events) target.addEventListener(type, on);
  return () => {
    for (const [target, type, on] of events) target.removeEventListener(type, on);
  };
}
