/** The header that carries the instance token; VAPID already uses Authorization. */
export const RELAY_TOKEN_HEADER = 'X-Relay-Token';

/** The push relay of the native apps, and the token this instance proves itself with to it. */
export type PushRelay = { origin: string; token: string };

/**
 * PUSH_RELAY_URL and PUSH_RELAY_TOKEN, both or neither. Null when the instance has no relay: browser
 * subscriptions still work, native app endpoints on a relay then answer 401.
 */
export function loadPushRelay(env: Record<string, string | undefined>): PushRelay | null {
  const url = env.PUSH_RELAY_URL?.trim();
  const token = env.PUSH_RELAY_TOKEN?.trim();
  if (!url && !token) return null;
  if (!url || !token) throw new Error('PUSH_RELAY_URL and PUSH_RELAY_TOKEN go together');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('PUSH_RELAY_URL must be https');
  if (token.length < 32) throw new Error('PUSH_RELAY_TOKEN must be at least 32 characters');
  return { origin: parsed.origin, token };
}

/** The token goes to the relay only: a browser's push service (Google, Mozilla, Apple) never sees it. */
export function relayHeaders(relay: PushRelay | null, endpoint: string): Record<string, string> {
  if (!relay) return {};
  let origin: string;
  try {
    origin = new URL(endpoint).origin;
  } catch {
    return {};
  }
  return origin === relay.origin ? { [RELAY_TOKEN_HEADER]: relay.token } : {};
}
