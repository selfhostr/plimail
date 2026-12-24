// The one way out of a session: signed out, expired, revoked, ended by wrong PINs, or replaced by someone else's.
// Nothing of the person who leaves stays: not in this tab (the page is loaded again, which clears every module at
// once, those nobody thought of included), not in the other tabs, not in the browser's storage. The choices about
// the device stay (`storedKeys.ts`). A call that got no answer is never a reason to come here.
//
// What was being written and the server never took is the exception, and is always said: a sign-out asks first
// (`askLeave`); a session that died keeps it here for its author, at most DRAFT_DAYS and until someone else signs
// in; five wrong PINs drop it, since the person in front of the screen may not be its author.
import { useSyncExternalStore } from 'react';
import { forgetOffline, lastUser } from '../offline/offline.ts';
import { forgetUnlockedKeys } from '../pgp/session.ts';
import type { Notice } from '../screens/auth/session.ts';
import { forgetKeys, LAST_USER, unsavedKeys } from './storedKeys.ts';
import { unfinishedLock } from './unfinished.ts';
import { keepUnsaved, saveUnsaved, somethingUnsaved } from './unsaved.ts';

/** The page loads, apart so that a test can stand in for them. */
export const page = {
  reload: () => window.location.reload(),
  open: (url: string) => window.location.replace(url),
};

/** The user whose app this page has drawn: its memory is theirs until the next load. */
let shown: string | null = null;
let leaving = false;
let lastSweep: (() => void) | null = null;

export const noteShown = (user: string) => {
  shown = user;
};
export const shownUser = () => shown;
export const isLeaving = () => leaving;

/** The user asked to leave: the 401 of the session just ended is not an expiry to tell them about. */
let signingOut = false;
export function setSigningOut(on: boolean) {
  signingOut = on;
}

/** For tests: what a page load does to this module. */
export function resetPage() {
  shown = null;
  leaving = false;
  signingOut = false;
  if (lastSweep) window.removeEventListener('pagehide', lastSweep);
  lastSweep = null;
  document.body.style.removeProperty('display');
  answer(false);
}

function sweep(user: string | null, kept: readonly string[]) {
  const now = lastUser();
  forgetKeys(user, user !== null && now !== user ? now : null, kept);
}

/** Forgets `user` in this browser, but the texts under `kept`. Someone else remembered since is left alone. */
export async function forgetUser(user: string | null, kept: readonly string[] = []): Promise<void> {
  forgetUnlockedKeys();
  // The keys before the remembered user, which is what the other tabs watch: they find them settled.
  sweep(user, kept);
  await forgetOffline(user);
}

/** Until the page is gone its timers may still write: the last word is ours. */
export function sweepAtTheEnd(user: string | null, kept: readonly string[] = []) {
  if (lastSweep) window.removeEventListener('pagehide', lastSweep);
  lastSweep = () => sweep(user, kept);
  window.addEventListener('pagehide', lastSweep);
}

type Nav = { navigate(options: object): Promise<unknown> };
type Cache = { clear(): void };

/** How the last user of this browser left, for its other tabs: whether what they hold may be kept. */
const HOW = 'plimail-left';

export type Leaving = {
  notice?: Notice | undefined;
  /** The page to come back to. */
  redirect?: string | undefined;
  /** What the server does not have: kept here for its author, or dropped. */
  unsaved: 'keep' | 'drop';
  /** Another site ends the sign-in there too. */
  next?: string | undefined;
};

/** Several calls can report the same dead session: only the first one acts. */
export async function leave(router: Nav, cache: Cache, how: Leaving): Promise<void> {
  if (leaving || (signingOut && how.unsaved === 'keep')) return;
  leaving = true;
  const user = shown ?? lastUser();
  const unsaved = somethingUnsaved() || (user !== null && unsavedKeys(user).length > 0);
  const allKept = how.unsaved !== 'keep' || user === null || keepUnsaved(user);
  const kept = how.unsaved === 'keep' && user ? unsavedKeys(user) : [];
  let { notice } = how;
  if (notice === 'lockedOut' && unsaved) notice = 'lockedOutDraft';
  if (!allKept) notice = 'expiredLost';
  else if (kept.length > 0) notice = 'expiredDraft';
  const search = { ...(how.redirect ? { redirect: how.redirect } : {}), ...(notice ? { notice } : {}) };
  try {
    localStorage.setItem(HOW, how.unsaved);
  } catch {
    // storage blocked: the other tabs hear of nothing anyway
  }
  try {
    // Leave first, then forget: the page behind must not ask again and get a storm of 401.
    await router.navigate({ to: '/login', search, replace: true });
    unfinishedLock.clear();
    cache.clear();
    await forgetUser(user, kept);
  } finally {
    // Nothing was drawn: this page holds nothing of anyone.
    if (shown === null && !how.next) leaving = false;
    else {
      sweepAtTheEnd(user, kept);
      document.body.style.display = 'none';
      if (how.next) page.open(how.next);
      else page.reload();
    }
  }
}

/** Another tab ended `user`'s session, or signed someone else in: this one starts again as whoever is there now. */
export async function leftElsewhere(router: Nav, cache: Cache, user: string): Promise<void> {
  if (leaving) return;
  leaving = true;
  let how: string | null = null;
  try {
    how = localStorage.getItem(HOW);
  } catch {
    // storage blocked
  }
  if (how === 'keep' && lastUser() === null) keepUnsaved(user);
  const kept = unsavedKeys(user);
  try {
    // Everything drawn goes first, with what it still wanted to write.
    await router.navigate({ to: '/login', replace: true });
    cache.clear();
    await forgetUser(user, kept);
  } finally {
    sweepAtTheEnd(user, kept);
    document.body.style.display = 'none';
    page.open('/mail');
  }
}

// --- Between the tabs of one user ---

type TabMessage = { user: string; ask?: true; risk?: true };
let channel: BroadcastChannel | null = null;
let heardRisk = false;

/** Follows the remembered user from a tab that shows `user`, and answers a tab that wants to sign them out. */
export function watchOtherTabs(router: Nav, cache: Cache, user: string): () => void {
  const changed = (e: StorageEvent) => {
    if (e.key === LAST_USER && e.newValue !== user) void leftElsewhere(router, cache, user);
  };
  // Brought back by the Back button as it was, without a load: it missed what happened meanwhile.
  const back = (e: PageTransitionEvent) => {
    if (e.persisted && lastUser() !== user) void leftElsewhere(router, cache, user);
  };
  window.addEventListener('storage', changed);
  window.addEventListener('pageshow', back);
  const own = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('plimail-unsaved');
  channel = own;
  own?.addEventListener('message', ({ data }: MessageEvent<TabMessage>) => {
    if (data?.user !== user) return;
    if (data.risk) heardRisk = true;
    if (!data.ask || !somethingUnsaved()) return;
    own.postMessage({ user, risk: true } satisfies TabMessage);
    void saveUnsaved();
  });
  return () => {
    window.removeEventListener('storage', changed);
    window.removeEventListener('pageshow', back);
    own?.close();
    if (channel === own) channel = null;
  };
}

/** How long the other tabs have to answer once, and to save what they hold. */
const ANSWER_MS = 200;
const OTHER_TABS_MS = 3_000;

/** Every text being written is on the server, in this tab and in the others. */
export async function allSaved(user: string | null): Promise<boolean> {
  if (!(await saveUnsaved())) return false;
  if (!user) return true;
  const until = Date.now() + OTHER_TABS_MS;
  for (;;) {
    heardRisk = false;
    channel?.postMessage({ user, ask: true } satisfies TabMessage);
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    if (!heardRisk && unsavedKeys(user).length === 0) return true;
    if (Date.now() > until) return false;
  }
}

// --- The question of a sign-out that would lose a text, shown by `LeaveDialog` ---

let asking: ((go: boolean) => void) | null = null;
const listeners = new Set<() => void>();

function ask(next: typeof asking) {
  asking = next;
  for (const l of listeners) l();
}

/** True: sign out all the same. */
export function askLeave(): Promise<boolean> {
  asking?.(false);
  return new Promise((resolve) => ask(resolve));
}

export function answer(go: boolean) {
  const now = asking;
  if (!now) return;
  ask(null);
  now(go);
}

export function useLeaveAsk(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => asking !== null,
  );
}
