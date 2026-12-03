import { describe, expect, it } from 'vitest';
import { fakeFcm } from '../test/helpers.ts';
import { relayConfigFromEnv } from './config.ts';
import { hashInstanceToken } from './instances.ts';

const fcm = await fakeFcm();
await fcm.close();
const read = () => fcm.serviceAccount;
const base = {
  RELAY_PUBLIC_URL: 'https://push.example.org',
  FCM_SERVICE_ACCOUNT_FILE: '/run/secrets/fcm.json',
  RELAY_INSTANCES: `home:${hashInstanceToken('a'.repeat(40)).toString('hex')}`,
};

describe('relayConfigFromEnv', () => {
  it('refuses to start without instances: a relay nobody is listed on would be open or useless', () => {
    expect(() => relayConfigFromEnv({ ...base, RELAY_INSTANCES: '' }, read)).toThrow(/RELAY_INSTANCES/);
    expect(() => relayConfigFromEnv({ ...base, RELAY_INSTANCES: 'home:notahash' }, read)).toThrow(
      /name:sha256hex/,
    );
  });

  it('reads the instances and the platforms', () => {
    const c = relayConfigFromEnv(base, read);
    expect(c.instances.check('a'.repeat(40))).toBe('home');
    expect(c.fcm?.projectId).toBe('test-project');
    expect(c.apns).toBeNull();
    expect(c.maxRegistrations).toBe(100_000);
    expect(c.inactiveDays).toBe(180);
  });

  it('reads the registration cap and the inactivity delay, and refuses nonsense', () => {
    const c = relayConfigFromEnv(
      { ...base, RELAY_MAX_REGISTRATIONS: '500', RELAY_INACTIVE_DAYS: '30' },
      read,
    );
    expect([c.maxRegistrations, c.inactiveDays]).toEqual([500, 30]);
    expect(() => relayConfigFromEnv({ ...base, RELAY_MAX_REGISTRATIONS: '0' }, read)).toThrow(
      /RELAY_MAX_REGISTRATIONS/,
    );
    expect(() => relayConfigFromEnv({ ...base, RELAY_INACTIVE_DAYS: '1e3' }, read)).toThrow(
      /RELAY_INACTIVE_DAYS/,
    );
  });
});
