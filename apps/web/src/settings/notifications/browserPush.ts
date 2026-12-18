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

export async function readBrowserPush(): Promise<BrowserPushState> {
  const env = pushEnv();
  if (!env.supported()) return { kind: 'unsupported' };
  const perm = env.permission();
  if (perm === 'denied') return { kind: 'denied' };
  if (perm === 'default') return { kind: 'ask' };
  const sub = await env.current();
  return sub ? { kind: 'on', endpoint: sub.endpoint } : { kind: 'off' };
}

/** Why turning it on failed: the server has no VAPID keys (503), or anything else. */
export const pushFailure = (e: unknown): 'not_configured' | 'other' =>
  e instanceof Error && 'status' in e && e.status === 503 ? 'not_configured' : 'other';

/**
 * Asks the permission, subscribes this browser with the server's key and registers the subscription. Answers
 * `false` when the user did not allow it (the browser then keeps the choice: Réglages explains how to change it).
 */
export async function enableBrowserPush(): Promise<boolean> {
  const env = pushEnv();
  const perm = await env.requestPermission();
  if (perm !== 'granted') return false;
  const { publicKey } = await api.call(route('auth.pushVapidKey'), {});
  const sub = await env.subscribe(publicKey);
  await api.call(route('auth.pushSubscribe'), { body: { endpoint: sub.endpoint, keys: sub.keys } });
  return true;
}
