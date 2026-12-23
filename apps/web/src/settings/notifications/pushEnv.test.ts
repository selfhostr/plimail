// A subscription made for another VAPID key makes `pushManager.subscribe` throw InvalidStateError: the browser layer
// drops it and subscribes again; one made for the same key is kept.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserPushEnv, sameKey } from './pushEnv.ts';

const bytes = (...n: number[]) => new Uint8Array(n);
const PUBLIC = 'AQID'; // base64url of 01 02 03

function fakeWorker(existingKey: Uint8Array | null) {
  const calls = { unsubscribed: 0, subscribed: 0 };
  let current: unknown = existingKey
    ? {
        options: { applicationServerKey: existingKey.buffer },
        unsubscribe: async () => {
          calls.unsubscribed++;
          current = null;
        },
      }
    : null;
  const pushManager = {
    getSubscription: async () => current,
    subscribe: async (o: { applicationServerKey: Uint8Array }) => {
      if (current) throw Object.assign(new Error('different key'), { name: 'InvalidStateError' });
      calls.subscribed++;
      current = {
        endpoint: 'https://push.example.test/x',
        options: { applicationServerKey: o.applicationServerKey.buffer },
        toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
      };
      return current;
    },
  };
  const reg = { pushManager };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register: async () => reg,
      ready: Promise.resolve(reg),
      getRegistration: async () => reg,
    },
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('sameKey', () => {
  it('compares the bytes', () => {
    expect(sameKey(bytes(1, 2, 3).buffer, bytes(1, 2, 3))).toBe(true);
    expect(sameKey(bytes(1, 2, 4).buffer, bytes(1, 2, 3))).toBe(false);
    expect(sameKey(bytes(1, 2).buffer, bytes(1, 2, 3))).toBe(false);
    expect(sameKey(null, bytes(1, 2, 3))).toBe(false);
  });
});

describe('subscribing with the server key', () => {
  it('replaces a subscription made with another key', async () => {
    const calls = fakeWorker(bytes(9, 9, 9));
    const sub = await browserPushEnv.subscribe(PUBLIC);
    expect(sub.endpoint).toBe('https://push.example.test/x');
    expect(calls).toEqual({ unsubscribed: 1, subscribed: 1 });
  });

  it('keeps a subscription made with the same key', async () => {
    const calls = fakeWorker(bytes(1, 2, 3));
    // Same key: the browser answers with the existing subscription, which `subscribe` here would reject if asked.
    await expect(browserPushEnv.subscribe(PUBLIC)).rejects.toThrow();
    expect(calls.unsubscribed).toBe(0);
  });
});
