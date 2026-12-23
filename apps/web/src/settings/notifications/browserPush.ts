// Web Push of this browser, shared by Réglages > Notifications and the chat's « Activer » banner: what the browser
// says (supported, permission, subscription) and the one way to turn it on, so both ask for the permission,
// subscribe and tell the server the same way (`auth.pushSubscribe`).
import { route } from '@plimail/client';
import { api } from '../../app/api.ts';
import { pushEnv } from './pushEnv.ts';

export type BrowserPushState =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'denied' }
  | { kind: 'ask' }
  | { kind: 'off' }
  | { kind: 'on'; endpoint: string };

// Who turned it on in this browser, per user: a subscription belongs to the person who chose it, so another user
// signing in here neither sees it as on nor gets it registered, and « off » stays off.
const CHOICES = 'plimail.push.choices';
type Choice = 'on' | 'off';

function choices(): Record<string, Choice> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(CHOICES) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, Choice>) : {};
  } catch {
    return {};
  }
}

export function pushChoice(userId: string): Choice | undefined {
  return choices()[userId];
}

export function setPushChoice(userId: string, choice: Choice | null) {
  const all = choices();
  if (choice) all[userId] = choice;
  else delete all[userId];
  try {
    window.localStorage.setItem(CHOICES, JSON.stringify(all));
  } catch {
    // Private mode: the choice lasts until the page is closed, no longer.
  }
}

/** What this browser says, for this user: on only if they turned it on here and the browser still holds it. */
export async function readBrowserPush(userId: string): Promise<BrowserPushState> {
  const env = pushEnv();
  if (!env.supported()) return { kind: 'unsupported' };
  const perm = env.permission();
  if (perm === 'denied') return { kind: 'denied' };
  if (perm === 'default') return { kind: 'ask' };
  const sub = await env.current();
  return sub && pushChoice(userId) === 'on' ? { kind: 'on', endpoint: sub.endpoint } : { kind: 'off' };
}

/** Why turning it on failed: the server has no VAPID keys (503), or anything else. */
export const pushFailure = (e: unknown): 'not_configured' | 'other' =>
  e instanceof Error && 'status' in e && e.status === 503 ? 'not_configured' : 'other';

/**
 * Asks the permission, subscribes this browser with the server's key and registers the subscription. Answers
 * `false` when the user did not allow it (the browser then keeps the choice: Réglages explains how to change it).
 */
export async function enableBrowserPush(userId: string): Promise<boolean> {
  const env = pushEnv();
  const perm = await env.requestPermission();
  if (perm !== 'granted') return false;
  await registerBrowserPush();
  setPushChoice(userId, 'on');
  return true;
}

/** Subscribes with the server's current key (a subscription made with another key is replaced) and tells the server. */
export async function registerBrowserPush(): Promise<void> {
  const { publicKey } = await api.call(route('auth.pushVapidKey'), {});
  const sub = await pushEnv().subscribe(publicKey);
  await api.call(route('auth.pushSubscribe'), { body: { endpoint: sub.endpoint, keys: sub.keys } });
}

/** Turns it off for this user: remembered first, so nothing registers it again, then the browser, then the server. */
export async function disableBrowserPush(userId: string): Promise<void> {
  setPushChoice(userId, 'off');
  const env = pushEnv();
  const sub = await env.current();
  await env.unsubscribe();
  if (sub) await api.call(route('auth.pushUnsubscribe'), { body: { endpoint: sub.endpoint } });
}

/**
 * Sign-out: the endpoint the server must forget for this user (`auth.logout`'s `pushEndpoint`), when they had turned
 * it on here. The browser subscription goes too unless another user of this browser still wants it.
 */
export async function leaveBrowserPush(userId: string): Promise<string | undefined> {
  if (pushChoice(userId) !== 'on') return undefined;
  setPushChoice(userId, null);
  const env = pushEnv();
  if (!env.supported()) return undefined;
  const sub = await env.current();
  if (!sub) return undefined;
  if (!Object.values(choices()).includes('on')) await env.unsubscribe();
  return sub.endpoint;
}
