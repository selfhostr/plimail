// What this browser keeps in localStorage, and what goes when its user leaves. Everything is personal unless it is
// listed here as a choice about the device: a key added later is forgotten at sign-out by default.

/** Remembered so that an app opened offline knows whose copy to show before `auth.me` can answer. */
export const LAST_USER = 'plimail-offline-user';

/** How this device shows the app: nothing about a person, kept from one user to the next. */
const DEVICE = new Set([
  'plimail.theme',
  'plimail.language',
  'plimail.clock',
  'plimail.seenVersion',
  'plimail.sidebar.width',
  'plimail.sidebar.compact',
  'plimail.nav.favorites',
  'plimail.mail.listWidth',
  'plimail.mail.readingTheme',
  'plimail-list-choice',
  'plimail.compose.size',
  'plimail.compose.formatBar',
  'plimail.chat.pushBanner',
  // By user id, without content: « off » stays off for whoever chose it (settings/notifications/pushChoice.ts).
  'plimail.push.choices',
  'plimail.push.failures',
  // A sign-out the server has not heard of (app/unfinished.ts): nobody's any more, and sent until it has.
  'plimail-signout-unfinished',
  // How the last one left, for the other tabs (`noteHow`).
  'plimail-left',
  // And when (`leftAt`).
  'plimail-left-at',
  // And who, by user id (`leftBy`).
  'plimail-left-by',
]);
/**
 * By user id, without content, and kept because losing them would show again what was already dealt with: when the
 * recovery address was put off (status/RecoveryReminder.tsx), which reminders were closed (calendar/dueReminders.ts).
 */
const DONE = ['plimail.recoveryReminder.', 'plimail.reminders.'];
/** The switches of the mock build. */
const MOCK = 'plimail.mock.';

const COMPOSE = 'plimail.compose.';
const CHAT_DRAFTS = 'plimail.chat.drafts.';
/** Without content: a tab not being looked at holds something the server does not have (app/unsaved.ts). */
const UNSENT = 'plimail.unsent.';
export const RECIPIENTS = 'plimail.recipients.';
export const SEARCHES = 'plimail.searches.';
/** The keys that name their user, right after the prefix and up to the next dot. */
const OWNED = [COMPOSE, CHAT_DRAFTS, UNSENT, RECIPIENTS, SEARCHES, 'plimail.notices.'];
export const remindersKey = (user: string) => `plimail.reminders.${user}`;
/** Closed reminders as they were before they were kept per user: ids and times only, taken over by `adoptOld`. */
const OLD_REMINDERS = 'plimail.reminders.v1';
/**
 * Lists from before they were kept per user. The addresses and the searches go: on a shared browser they may be of
 * several people, and the next one must not be shown them. They fill again with use.
 */
const OLD = ['plimail.compose.recents', 'plimail.search.recent', OLD_REMINDERS];
/** The devices are the browser's, the volume given to each person is not (rooms/prefs.ts). */
const ROOMS = 'plimail.rooms.prefs';

/** How long a message the server never took waits here for its author, from the day they left (`leftAt`). */
export const DRAFT_DAYS = 7;

/** One per tab: two of them never write over each other. */
export const chatDraftsKey = (user: string, tab: string) => `${CHAT_DRAFTS}${user}.${tab}`;
export const chatDraftsKeys = (user: string) => keys().filter((k) => k.startsWith(`${CHAT_DRAFTS}${user}.`));
export const unsentKey = (user: string, tab: string) => `${UNSENT}${user}.${tab}`;

function keys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter(
      (k) =>
        k !== '' &&
        k !== LAST_USER &&
        !DEVICE.has(k) &&
        !k.startsWith(MOCK) &&
        (OLD.includes(k) || !DONE.some((p) => k.startsWith(p))),
    );
  } catch {
    return [];
  }
}

function ownerOf(key: string): string | null {
  if (OLD.includes(key)) return null;
  const prefix = OWNED.find((p) => key.startsWith(p));
  return prefix ? (key.slice(prefix.length).split('.')[0] ?? null) : null;
}

function drop(key: string) {
  try {
    if (key !== ROOMS) return localStorage.removeItem(key);
    const { volumes: _, ...devices } = JSON.parse(localStorage.getItem(key) ?? '{}') as { volumes?: unknown };
    localStorage.setItem(key, JSON.stringify(devices));
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // storage blocked: nothing is kept either
    }
  }
}

type Draft = { at?: number; saved?: boolean };

/** The text kept under `key` when the server does not have it (`saved`, written by localDraft.ts); else null. */
function unsavedDraft(key: string): Draft | null {
  if (ownerOf(key) === null || !(key.startsWith(COMPOSE) || key.startsWith(CHAT_DRAFTS))) return null;
  try {
    const draft = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null;
    return draft && draft.saved !== true ? draft : null;
  } catch {
    return null;
  }
}

/** The texts of `user` in this browser that the server does not have. */
export function unsavedKeys(user: string): string[] {
  return keys().filter((k) => ownerOf(k) === user && unsavedDraft(k));
}

/** The tabs that say they hold something of `user` (app/unsaved.ts), and when they last said it. */
export function unsentWords(user: string): { tab: string; at: number }[] {
  const prefix = `${UNSENT}${user}.`;
  return keys()
    .filter((k) => k.startsWith(prefix))
    .map((k) => {
      let at = 0;
      try {
        at = (JSON.parse(localStorage.getItem(k) ?? '{}') as { at?: number }).at ?? 0;
      } catch {
        // not readable: too old to be believed
      }
      return { tab: k.slice(prefix.length), at };
    });
}

/** How the last user of this browser left: may what the server does not have be kept for them? */
export type How = 'keep' | 'drop';
const HOW = 'plimail-left';

/** Nothing written: kept. Losing a text needs a reason, a missing word is not one. */
export function howLeft(): How {
  try {
    return localStorage.getItem(HOW) === 'drop' ? 'drop' : 'keep';
  } catch {
    return 'keep';
  }
}

/** Written before the user is forgotten. A `drop` stands until the next sign-in (`clearHow`), whoever comes after. */
export function noteHow(how: How): void {
  if (howLeft() === 'drop') return;
  try {
    localStorage.setItem(HOW, how);
    leftAt();
  } catch {
    // storage blocked: the other tabs hear of nothing anyway
  }
}

const LEFT_BY = 'plimail-left-by';

/** Who left this browser last, by user id: the page they were on is given back in full to nobody else. */
export function noteLeaver(user: string | null): void {
  try {
    if (user) localStorage.setItem(LEFT_BY, user);
  } catch {
    // storage blocked: the page keeps its address for whoever comes, as for a first visit
  }
}

/** Kept after the next sign-in: another tab may still show the sign-in page with the address of whoever left. */
export function leftBy(): string | null {
  try {
    return localStorage.getItem(LEFT_BY);
  } catch {
    return null;
  }
}

const LEFT_AT = 'plimail-left-at';

/**
 * When the last user left: noted once, and until the next sign-in, however many tabs say so. Now when nothing says it
 * (texts kept before this was noted), or when it says a day to come.
 */
function leftAt(now = Date.now()): number {
  try {
    const at = Number(localStorage.getItem(LEFT_AT));
    if (at > 0 && at <= now) return at;
    localStorage.setItem(LEFT_AT, String(now));
  } catch {
    // storage full or blocked: noted at the next page
  }
  return now;
}

export function clearHow(): void {
  try {
    localStorage.removeItem(HOW);
    localStorage.removeItem(LEFT_AT);
  } catch {}
}

/** `user` leaves this browser. `stays`: the one it remembers now, when that is someone else. */
export function forgetKeys(user: string | null, stays: string | null, kept: readonly string[] = []): void {
  for (const key of keys()) {
    const owner = ownerOf(key);
    if (owner === null ? stays === null : owner === user) if (!kept.includes(key)) drop(key);
  }
}

/** The reminders closed before they were kept per user become those of `me`, once, when the browser was theirs. */
export function adoptOld(me: string): void {
  try {
    if (localStorage.getItem(LAST_USER) !== me) return;
    const old = localStorage.getItem(OLD_REMINDERS);
    if (old === null) return;
    if (localStorage.getItem(remindersKey(me)) === null) localStorage.setItem(remindersKey(me), old);
    localStorage.removeItem(OLD_REMINDERS);
  } catch {
    // storage blocked: they were not kept either
  }
}

/** `me` is signed in: nothing of anyone else stays. `changed`: someone else was remembered here until now. */
export function forgetOthers(me: string, changed: boolean): void {
  adoptOld(me);
  for (const key of keys()) {
    const owner = ownerOf(key);
    if (owner === null ? changed || OLD.includes(key) : owner !== me) drop(key);
  }
}

/** A page that starts with nobody signed in: only the texts still waited for stay, and not for ever. */
export function forgetSignedOut(now = Date.now()): void {
  for (const key of keys()) if (!unsavedDraft(key) || now - leftAt(now) > DRAFT_DAYS * 86_400_000) drop(key);
}
