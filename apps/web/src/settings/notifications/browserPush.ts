// Web Push of this browser, shared by Réglages > Notifications and the chat's « Activer » banner: what the browser
// says (supported, permission, subscription) and the one way to turn it on, so both ask for the permission,
// subscribe and tell the server the same way (`auth.pushSubscribe`).
import { route } from '@plimail/client';
import { api } from '../../app/api.ts';
import { pushChoice, pushWanted, setPushChoice } from './pushChoice.ts';
import { pushEnv } from './pushEnv.ts';
import {
  type PushFailure,
  pushCannotWork,
  pushFailureOf,
  rememberPushFailure,
  SubscribeError,
} from './pushFailure.ts';

export { pushChoice, setPushChoice };

export type BrowserPushState =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'denied' }
  | { kind: 'ask' }
  | { kind: 'off' }
  /** Allowed, but Web Push does not work here: Plimail notifies by itself while a page is open. */
  | { kind: 'open' }
  | { kind: 'on'; endpoint: string };

/** What this browser says, for this user: on only if they turned it on here and the browser still holds it. */
export async function readBrowserPush(userId: string): Promise<BrowserPushState> {
  const env = pushEnv();
  if (!env.notifications()) return { kind: 'unsupported' };
  const perm = env.permission();
  if (perm === 'denied') return { kind: 'denied' };
  if (perm === 'default') return { kind: 'ask' };
  if (pushChoice(userId) === 'open') return { kind: 'open' };
  const sub = env.supported() ? await env.current() : null;
  return sub && pushChoice(userId) === 'on' ? { kind: 'on', endpoint: sub.endpoint } : { kind: 'off' };
}

async function holdsSubscription(): Promise<boolean> {
  const env = pushEnv();
  return env.supported() && (await env.current().catch(() => null)) !== null;
}

/**
 * Subscribes this browser and tells the server; null when it worked. When Web Push cannot work here, the page notifies
 * by itself from now on (`open`). What failed is remembered, and its name goes to the console.
 */
export async function subscribeBrowser(userId: string): Promise<PushFailure | null> {
  try {
    await registerBrowserPush();
    setPushChoice(userId, 'on');
    rememberPushFailure(userId, null);
    return null;
  } catch (err) {
    const failure = await pushFailureOf(err);
    console.warn('push: not enabled', failure.cause, failure.detail);
    // A subscription the browser still holds goes on working: a failed renewal does not add a second way beside it.
    const held = failure.cause !== 'not_configured' && (await holdsSubscription());
    if (pushCannotWork(failure) && !held) setPushChoice(userId, 'open');
    rememberPushFailure(userId, failure);
    return failure;
  }
}

/** Asks the permission, then subscribes. A refusal is the browser's to remember: Réglages explains how to change it. */
export async function enableBrowserPush(userId: string): Promise<PushFailure | null> {
  const perm = await pushEnv().requestPermission();
  if (perm !== 'granted') return { cause: perm === 'denied' ? 'blocked' : 'dismissed', detail: null };
  return subscribeBrowser(userId);
}

/** Subscribes with the server's current key (a subscription made with another key is replaced) and tells the server. */
export async function registerBrowserPush(): Promise<void> {
  const env = pushEnv();
  if (!env.supported()) throw new SubscribeError({ name: 'NotSupportedError' });
  const { publicKey } = await api.call(route('auth.pushVapidKey'), {});
  const sub = await env.subscribe(publicKey).catch((err: unknown) => {
    throw new SubscribeError(err);
  });
  await api.call(route('auth.pushSubscribe'), { body: { endpoint: sub.endpoint, keys: sub.keys } });
}

/**
 * A browser that subscribed before the choice was kept per user holds a subscription and no choice: the server says
 * whether it is this user's, and then it is theirs from now on. Someone else's stays unknown to them.
 */
export async function claimBrowserPush(userId: string): Promise<void> {
  const env = pushEnv();
  if (pushChoice(userId) || !env.supported() || env.permission() !== 'granted') return;
  const sub = await env.current();
  if (!sub) return;
  const { renewed } = await api.call(route('auth.pushSubscribe'), {
    body: { endpoint: sub.endpoint, keys: sub.keys, renew: true },
  });
  if (renewed) setPushChoice(userId, 'on');
}

/** Turns it off for this user: remembered first, so nothing registers it again, then the browser, then the server. */
export async function disableBrowserPush(userId: string): Promise<void> {
  setPushChoice(userId, 'off');
  rememberPushFailure(userId, null);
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
  const choice = pushChoice(userId);
  if (choice !== 'on' && choice !== 'open') return undefined;
  setPushChoice(userId, null);
  rememberPushFailure(userId, null);
  const env = pushEnv();
  if (!env.supported()) return undefined;
  const sub = await env.current();
  if (!sub) return undefined;
  if (!pushWanted()) await env.unsubscribe();
  return sub.endpoint;
}
