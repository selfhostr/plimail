// What each user of this browser chose for its notifications. Apart from the rest of the push code: the first screen
// reads it to tell the server whether this page shows the notifications itself (`app/live.ts`).
// A subscription belongs to the person who chose it, so another user signing in here neither sees it as on nor gets it
// registered, and « off » stays off.
const CHOICES = 'plimail.push.choices';
/** `open`: they said yes, but Web Push does not work here: Plimail notifies by itself while a page is open. */
export type PushChoice = 'on' | 'off' | 'open';

const listeners = new Set<() => void>();

function choices(): Record<string, PushChoice> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(CHOICES) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, PushChoice>) : {};
  } catch {
    return {};
  }
}

export function pushChoice(userId: string): PushChoice | undefined {
  return choices()[userId];
}

export function setPushChoice(userId: string, choice: PushChoice | null) {
  const all = choices();
  if (choice) all[userId] = choice;
  else delete all[userId];
  try {
    window.localStorage.setItem(CHOICES, JSON.stringify(all));
  } catch {
    // Private mode: the choice lasts until the page is closed, no longer.
  }
  for (const l of listeners) l();
}

/** Someone of this browser still wants its push. */
export const pushWanted = () => Object.values(choices()).includes('on');

/** Told when a choice changes, in this tab or in another one. */
export function onPushChoice(listener: () => void): () => void {
  const other = (e: StorageEvent) => {
    if (e.key === CHOICES || e.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', other);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', other);
  };
}

/** This page shows the notifications of the computer itself: they are allowed, and Web Push does not work here. */
export function notifiesItself(userId: string | undefined): boolean {
  return (
    !!userId &&
    pushChoice(userId) === 'open' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  );
}
