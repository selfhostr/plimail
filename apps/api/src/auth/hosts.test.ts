import { describe, expect, it } from 'vitest';
import { boundedResolver, isPublicHost } from './hosts.ts';

describe('isPublicHost', () => {
  it('refuses local names and private literals', async () => {
    const none = async () => [];
    for (const h of [
      'localhost',
      'printer.local',
      'db.internal',
      'a.localhost',
      '127.0.0.1',
      '10.1.2.3',
      '[::1]',
      '169.254.1.1',
    ]) {
      expect(await isPublicHost(h, none), h).toBe(false);
    }
    expect(await isPublicHost('8.8.8.8', none)).toBe(true);
  });

  it('refuses a name that resolves to a private address, lets an unresolvable one through', async () => {
    expect(await isPublicHost('push.example.com', async () => ['93.184.216.34'])).toBe(true);
    expect(await isPublicHost('rebind.example.com', async () => ['93.184.216.34', '192.168.1.1'])).toBe(
      false,
    );
    expect(await isPublicHost('push.invalid', async () => [])).toBe(true);
  });

  it('knows mapped and reserved IPv6', async () => {
    expect(await isPublicHost('[::ffff:10.0.0.1]')).toBe(false);
    expect(await isPublicHost('[fd00::1]')).toBe(false);
    expect(await isPublicHost('[2606:4700::1111]')).toBe(true);
  });
});

describe('boundedResolver (INV-18)', () => {
  it('answers [] when the resolver never answers', async () => {
    const resolve = boundedResolver(() => new Promise(() => {}), 20);
    expect(await resolve('slow.example.test')).toEqual([]);
  });

  it('passes a prompt answer through', async () => {
    expect(await boundedResolver(async () => ['93.184.216.34'], 20)('a.example.test')).toEqual([
      '93.184.216.34',
    ]);
  });
});
