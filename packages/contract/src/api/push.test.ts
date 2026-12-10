import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pushRoutes } from './push.ts';

const [config, list, register, unregister] = pushRoutes;

const P256DH = `B${'A'.repeat(86)}`;
const AUTH = 'A'.repeat(22);

const device = {
  id: '0b2d6a8e-7e43-4f0b-a1f4-9a3b8d6c1e22',
  platform: 'android',
  deviceTokenId: null,
  appVersion: '0.1.0',
  locale: 'fr-CH',
  previews: false,
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z',
  lastPushAt: null,
};

describe('push contract', () => {
  it('has unique ids, a session, and specs that exist', () => {
    expect(new Set(pushRoutes.map((r) => r.id)).size).toBe(pushRoutes.length);
    const spec = readFileSync(new URL('../../../../specs/api/push.md', import.meta.url), 'utf8');
    const anchors = new Set(
      [...spec.matchAll(/^## (.+)$/gm)].map((m) => (m[1] as string).toLowerCase().replace(/[^a-z0-9]/g, '')),
    );
    for (const r of pushRoutes) {
      expect(r.auth).toBe('session');
      expect(anchors.has(r.spec.split('#')[1] as string), r.id).toBe(true);
    }
  });

  it('accepts realistic answers', () => {
    expect(
      config?.responses[200]?.safeParse({ vapidPublicKey: 'BPk', relayUrl: 'https://push.example.org' })
        .success,
    ).toBe(true);
    expect(config?.responses[200]?.safeParse({ vapidPublicKey: null, relayUrl: null }).success).toBe(true);
    expect(list?.responses[200]?.safeParse({ devices: [device] }).success).toBe(true);
    expect(register?.responses[200]?.safeParse({ device: { ...device, platform: 'ios' } }).success).toBe(
      true,
    );
    expect(unregister?.responses[200]?.safeParse({ ok: true }).success).toBe(true);
  });

  it('takes a relay registration, never a provider token field it would need', () => {
    const body = register?.body;
    const ok = {
      platform: 'ios',
      endpoint: 'https://push.example.org/push/abc',
      keys: { p256dh: P256DH, auth: AUTH },
      appVersion: '0.1.0 (12)',
      locale: 'de-CH',
    };
    expect(body?.safeParse(ok).success).toBe(true);
    expect(body?.safeParse({ ...ok, deviceTokenId: 'dt_1', previews: true }).success).toBe(true);
    expect(body?.safeParse({ ...ok, platform: 'web' }).success).toBe(false);
    expect(body?.safeParse({ ...ok, locale: 'fr-CH-u-hc-h23-mu-celsius' }).success).toBe(true);
    expect(body?.safeParse({ ...ok, locale: 'not a locale' }).success).toBe(false);
    expect(body?.safeParse({ ...ok, keys: { p256dh: 'x', auth: AUTH } }).success).toBe(false);
    expect(body?.safeParse({ ...ok, appVersion: '' }).success).toBe(false);
  });
});
