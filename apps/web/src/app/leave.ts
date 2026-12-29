// The one way out of a session: signed out, expired, revoked, ended by wrong PINs, or replaced by someone else's.
// Nothing of the person who leaves stays: not in this tab (the page is loaded again, which clears every module at
// once, those nobody thought of included), not in the other tabs, not in the browser's storage. The choices about
// the device stay (`storedKeys.ts`). A call that got no answer is never a reason to come here.
//
// What was being written and the server never took is the exception, and is always said: a sign-out asks first
// (`askLeave`); a session that died keeps it here for its author, at most DRAFT_DAYS from then and until someone else signs
// in; five wrong PINs drop it, since the person in front of the screen may not be its author.
import { useSyncExternalStore } from 'react';
import { forgetOffline, lastUser } from '../offline/offline.ts';
import { forgetUnlockedKeys } from '../pgp/session.ts';
import type { Notice } from '../screens/auth/session.ts';
import { LoginPage, load } from './lazy.ts';
import { closeNotes } from './pageNotes.ts';
import { forgetKeys, type How, howLeft, LAST_USER, noteHow, noteLeaver, unsavedKeys } from './storedKeys.ts';
import { unfinishedLock } from './unfinished.ts';
import { atRiskHere, keepUnsaved, lookAgain, saveUnsaved, somethingUnsaved } from './unsaved.ts';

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
  hideAll(false);
  answer(false);
}

/**
 * Empties what is `user`'s. What is kept is read each time, never carried from one sweep to the next: another tab may
 * have written its own text in between.
 */
function sweep(user: string | null, how: How) {
  const now = lastUser();
  const someoneElse = user !== null && now !== null && now !== user;
  const keeps = how === 'keep' && howLeft() === 'keep' && user !== null && !someoneElse;
  forgetKeys(user, someoneElse ? now : null, keeps ? unsavedKeys(user) : []);
}

/** The cards the system still shows, and the count on the app's icon. */
async function clearScreen() {
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  await nav.clearAppBadge?.();
  const reg = await nav.serviceWorker?.getRegistration?.('/');
  for (const n of (await reg?.getNotifications()) ?? []) n.close();
}

const SCREEN_MS = 1_000;

/** Forgets `user` in this browser. Someone else remembered since is left alone. */
export async function forgetUser(user: string | null, how: How): Promise<void> {
  forgetUnlockedKeys();
  closeNotes();
  // The keys before the remembered user, which is what the other tabs watch.
  sweep(user, how);
  const now = lastUser();
  if (user === null || now === null || now === user)
    await Promise.race([
      clearScreen().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, SCREEN_MS)),
    ]);
  await forgetOffline(user, undefined, how);
}

/** Until the page is gone its timers may still write: the last word is ours. */
export function sweepAtTheEnd(user: string | null, how: How) {
  if (lastSweep) window.removeEventListener('pagehide', lastSweep);
  lastSweep = () => {
    // One that came up since.
    closeNotes();
    // Signed in again meanwhile, in another tab: it is all theirs.
    if (user === null || lastUser() !== user) sweep(user, how);
  };
  window.addEventListener('pagehide', lastSweep);
}

type Nav = { navigate(options: object): Promise<unknown> };
type Cache = { clear(): void };

/**
 * Nothing of <body> is drawn (Gate.module.css): the windows of the app (attachment viewer, dialogs, menus) stand there,
 * beside the app and not in it.
 */
function hideAll(on: boolean) {
  if (on) document.documentElement.dataset.leaving = '';
  else delete document.documentElement.dataset.leaving;
}

/** The longest the sign-in page's own file is waited for, with nothing drawn. */
const LOGIN_MS = 1_500;

/**
 * Takes the whole app away, then shows the sign-in page in its place. False when its file does not come: the app stays,
 * hidden, and the caller opens the sign-in page as a page of its own, once nothing of the user is left.
 */
async function goToLogin(router: Nav, search: Record<string, string> = {}): Promise<boolean> {
  // It has no `preload` left once its file is there.
  const missing = () => (LoginPage as { preload?: unknown }).preload !== undefined;
  if (missing()) {
    await Promise.race([load(LoginPage), new Promise((resolve) => setTimeout(resolve, LOGIN_MS))]);
    if (missing()) return false;
  }
  try {
    await router.navigate({ to: '/login', search, replace: true });
  } finally {
    hideAll(false);
  }
  return true;
}

export type Leaving = {
  notice?: Notice | undefined;
  /** The page to come back to. */
  redirect?: string | undefined;
  /** What the server does not have: kept here for its author, or dropped. */
  unsaved: How;
  /** Another site ends the sign-in there too. */
  next?: string | undefined;
};

/**
 * Several calls can report the same dead session: only the first one acts. To be called while the app is still
 * mounted: what it is writing is asked here.
 */
export async function leave(router: Nav, cache: Cache, how: Leaving): Promise<void> {
  if (leaving || (signingOut && how.unsaved === 'keep')) return;
  leaving = true;
  hideAll(true);
  const user = shown ?? lastUser();
  // Another tab ended this session by a sign-out or by wrong PINs: it has the last word on what stays.
  const unsaved = howLeft() === 'drop' ? 'drop' : how.unsaved;
  const own = somethingUnsaved();
  const allKept = unsaved === 'drop' || user === null || keepUnsaved(user);
  let { notice } = how;
  if (notice === 'lockedOut' && (own || (user !== null && (await atRiskHere(user)))))
    notice = 'lockedOutDraft';
  if (!allKept) notice = 'expiredLost';
  else if (unsaved === 'keep' && user && unsavedKeys(user).length > 0) notice = 'expiredDraft';
  const search = { ...(how.redirect ? { redirect: how.redirect } : {}), ...(notice ? { notice } : {}) };
  if (user === null || lastUser() === null || lastUser() === user) {
    noteHow(unsaved);
    noteLeaver(user);
  }
  let there = true;
  try {
    // Leave first, then forget: the page behind must not ask again and get a storm of 401.
    there = await goToLogin(router, search);
    unfinishedLock.clear();
    cache.clear();
    await forgetUser(user, unsaved);
  } finally {
    // Nothing was drawn: this page holds nothing of anyone.
    if (shown === null && !how.next && there) leaving = false;
    else {
      sweepAtTheEnd(user, unsaved);
      document.body.style.display = 'none';
      if (how.next) page.open(how.next);
      else if (there) page.reload();
      else page.open(`/login?${new URLSearchParams(search)}`);
    }
  }
}

/** Another tab ended `user`'s session, or signed someone else in: this one starts again as whoever is there now. */
export async function leftElsewhere(router: Nav, cache: Cache, user: string): Promise<void> {
  if (leaving) return;
  leaving = true;
  hideAll(true);
  const how: How = lastUser() === null ? howLeft() : 'drop';
  const allKept = how === 'drop' || keepUnsaved(user);
  // Whoever is there now has their own mail to see; nobody, and this tab says what became of its texts.
  const notice = !allKept ? 'expiredLost' : unsavedKeys(user).length > 0 ? 'expiredDraft' : 'expired';
  try {
    // Everything drawn goes first, with what it still wanted to write.
    await goToLogin(router);
    cache.clear();
    await forgetUser(user, how);
  } finally {
    sweepAtTheEnd(user, how);
    document.body.style.display = 'none';
    page.open(how === 'keep' && lastUser() === null ? `/login?notice=${notice}` : '/mail');
  }
}

// --- Between the tabs of one user ---

type TabMessage = { user: string; ask?: true; risk?: true };
let channel: BroadcastChannel | null = null;
let heardRisk = false;

/** Follows the remembered user from a tab that shows `user`, and answers a tab that wants to sign them out. */
export function watchOtherTabs(router: Nav, cache: Cache, user: string): () => void {
  const changed = (e: StorageEvent) => {
    // What is there now, not what the event says: it can come late, after the same person signed in again.
    if (e.key === LAST_USER && lastUser() !== user) void leftElsewhere(router, cache, user);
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
    void saveUnsaved().then(lookAgain);
  });
  return () => {
    window.removeEventListener('storage', changed);
    window.removeEventListener('pageshow', back);
    own?.close();
    if (channel === own) channel = null;
  };
}

/**
 * How long the other tabs have to answer once, and to save what they hold. One that is too slow to answer has written
 * down what it holds, or that it holds something, when it left the front: `atRiskHere`.
 */
const ANSWER_MS = 200;
const OTHER_TABS_MS = 3_000;

/** Every text being written is on the server, in this tab and in the others. */
export async function allSaved(user: string | null): Promise<boolean> {
  // Without a network nothing more reaches the server: the question comes at once.
  const offline = navigator.onLine === false;
  if (!(await saveUnsaved(offline ? 0 : undefined))) return false;
  if (!user) return true;
  const until = offline ? 0 : Date.now() + OTHER_TABS_MS;
  for (;;) {
    heardRisk = false;
    channel?.postMessage({ user, ask: true } satisfies TabMessage);
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    if (!heardRisk && !(await atRiskHere(user))) return true;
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

/** What was asked about is safe now: the question goes, as if answered yes. */
export function endAsk(): void {
  answer(true);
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
