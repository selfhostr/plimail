// What is being written and only this page holds: an open message the server has not taken yet, a chat message
// being typed. Whoever ends the session asks here first (`leave.ts`). Nothing else: this is in the first load.

import { unsavedKeys, unsentKey, unsentWords } from './storedKeys.ts';
import { uuid } from './uuid.ts';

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
export const TAB = uuid();

const lockOf = (tab: string) => `plimail.tab.${tab}`;
let named = false;

/** Held as long as the page lives: how the other tabs know that what is written under its name is of a living one. */
export function nameTab(): void {
  if (named) return;
  named = true;
  // Tabs hold no lock on http, nor in an old browser.
  void navigator.locks?.request(lockOf(TAB), () => new Promise(() => {})).catch(() => {});
}

/** Whether a tab is still open; null where nothing can say. */
export async function openTabs(): Promise<((tab: string) => boolean) | null> {
  if (!navigator.locks) return null;
  const { held = [] } = await navigator.locks.query();
  const names = new Set([lockOf(TAB), ...held.map((l) => l.name ?? '')]);
  return (tab) => names.has(lockOf(tab));
}

/** Without locks, how long the word of a tab nobody can check is believed. */
const WORD_MS = 3_600_000;

/** Whether `user` would lose something with this browser: a text written here, or what an open tab says it holds. */
export async function atRiskHere(user: string): Promise<boolean> {
  if (unsavedKeys(user).length > 0) return true;
  const words = unsentWords(user);
  if (words.length === 0) return false;
  const open = await openTabs();
  return words.some(({ tab, at }) => (open ? open(tab) : Date.now() - at < WORD_MS));
}

/**
 * While the user looks elsewhere this tab may be too slow, or frozen, to answer another one that signs them out: it
 * leaves a word that it holds something, without content (`unsentKey`). The texts themselves are written by who holds
 * them. The word goes as soon as nothing is at risk any more, when the tab is back, or closes.
 */
export function watchAway(user: string): () => void {
  nameTab();
  const key = unsentKey(user, TAB);
  const back = () => {
    try {
      localStorage.removeItem(key);
    } catch {}
  };
  const away = () => {
    if (!somethingUnsaved()) {
      back();
      return false;
    }
    try {
      localStorage.setItem(key, JSON.stringify({ at: Date.now() }));
    } catch {}
    return true;
  };
  const stop = onAway(away, back);
  return () => {
    stop();
    back();
  };
}

const LOOK_MS = 1_000;
const looks = new Set<() => void>();

/** What is written for an absence is looked at again now: something was just saved. */
export function lookAgain(): void {
  for (const look of [...looks]) look();
}

/**
 * `away`: the user looks at something else (another tab, another window); true when it has something to follow, and it
 * is then called again until it has not, a save on its way ends after they left. `back`: here again, or this page goes.
 */
export function onAway(away: () => boolean, back: () => void): () => void {
  let gone = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const rest = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const look = () => {
    if (timer !== undefined && !away()) rest();
  };
  const leave = () => {
    if (gone) return;
    rest();
    if (away()) timer = setInterval(look, LOOK_MS);
  };
  const here = () => {
    rest();
    back();
  };
  const visibility = () => {
    // A page that goes is hidden last, after `pagehide`.
    if (document.visibilityState === 'hidden') leave();
    else here();
  };
  const hide = () => {
    gone = true;
    here();
  };
  const show = () => {
    gone = false;
  };
  const events: [EventTarget, string, () => void][] = [
    [document, 'visibilitychange', visibility],
    [window, 'blur', leave],
    [window, 'focus', here],
    [window, 'pagehide', hide],
    [window, 'pageshow', show],
  ];
  for (const [target, type, on] of events) target.addEventListener(type, on);
  looks.add(look);
  return () => {
    rest();
    looks.delete(look);
    for (const [target, type, on] of events) target.removeEventListener(type, on);
  };
}
