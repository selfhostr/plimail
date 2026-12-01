import { lab } from '@plimail/lab';
import { afterAll, describe, expect, it } from 'vitest';
import {
  type ManagedState,
  type ManageSieveOptions,
  openManageSieve,
  readManaged,
  SieveError,
  withManageSieve,
  writeManaged,
} from '../src/index.ts';

// Against the lab's Dovecot Pigeonhole. Scripts only: nothing delivers mail through them here, and
// no other test uses Sieve, so u1's scripts are this file's. PLIMAIL_LAB_SIEVE_PORT points it at
// another Dovecot.
const opts: ManageSieveOptions = {
  host: lab.host,
  port: Number(process.env.PLIMAIL_LAB_SIEVE_PORT ?? lab.managesieve.port),
  user: 'u1',
  pass: lab.password,
  // the lab has no TLS
  policy: { allowPrivateHosts: true, allowInsecureTls: true },
  timeoutMs: 5000,
};
const NAMES = ['plimail', 'mine "été"', 'big'];

afterAll(async () => {
  await withManageSieve(opts, async (s) => {
    await s.setActive(null);
    for (const { name } of await s.listScripts()) if (NAMES.includes(name)) await s.deleteScript(name);
  });
});

const HAND_WRITTEN = [
  'require ["fileinto", "envelope"];',
  '# hand written',
  'if envelope :is "from" "a@example.org" {',
  '  fileinto "Été";',
  '}',
  '',
].join('\r\n');

const state: ManagedState = {
  rules: [
    { field: 'subject', contains: 'a "quoted" \\ back\\slash', action: 'move', folder: 'Dossier "été"' },
    { field: 'from', contains: 'news@', action: 'markRead' },
    { field: 'recipient', contains: '"; discard; "', action: 'delete' },
    { field: 'from', contains: 'x@example.org', action: 'redirect', address: 'y@example.org' },
  ],
  vacation: {
    enabled: true,
    subject: 'Absent "for real"',
    body: 'Back soon.\n# END PLIMAIL\n.\n"; discard; "\\',
    start: '2026-12-20',
    end: '2027-01-03',
    days: 5,
    addresses: ['u1@lab.test'],
  },
};

describe('ManageSieve against Dovecot Pigeonhole', () => {
  // A wrong password is covered by the unit tests only: Dovecot's auth penalty would slow every
  // other lab login from this address.
  it('refuses plain text without the policy, before any password is sent', async () => {
    await expect(openManageSieve({ ...opts, policy: { allowPrivateHosts: true } })).rejects.toMatchObject({
      code: 'no_starttls',
    });
  });

  it('stores Plimail rules next to a hand-written script, byte for byte, and activates it', async () => {
    await withManageSieve(opts, async (s) => {
      expect(s.capabilities.implementation).toMatch(/Pigeonhole/);
      expect(s.capabilities.sieve).toEqual(
        expect.arrayContaining(['fileinto', 'vacation', 'date', 'relational']),
      );
      const script = writeManaged(HAND_WRITTEN, state, {
        extensions: s.capabilities.sieve,
        trashFolder: 'Trash',
      });
      expect(await s.checkScript(script)).toEqual({ warnings: null });
      await s.putScript('plimail', script);
      await s.setActive('plimail');
      expect(await s.listScripts()).toContainEqual({ name: 'plimail', active: true });
      const back = await s.getScript('plimail');
      expect(back).toBe(script);
      expect(readManaged(back)).toMatchObject({ status: 'managed', state });
      expect(back.startsWith(HAND_WRITTEN.split('\r\n')[0] as string)).toBe(true);
      expect(back).toContain('# hand written\r\nif envelope :is "from" "a@example.org"');
    });
  });

  it('turns refusals into typed errors', async () => {
    await withManageSieve(opts, async (s) => {
      const bad = await s.checkScript('frobnicate;\r\n').catch((e: unknown) => e);
      expect(bad).toBeInstanceOf(SieveError);
      expect(bad).toMatchObject({ code: 'rejected', message: expect.stringMatching(/frobnicate/) });
      await expect(s.getScript('nope')).rejects.toMatchObject({ serverCode: 'NONEXISTENT' });
      await expect(s.deleteScript('plimail')).rejects.toMatchObject({ serverCode: 'ACTIVE' });
      expect(await s.haveSpace('big', 10_000)).toBe(true);
      // the session survives refusals
      expect((await s.listScripts()).length).toBeGreaterThan(0);
    });
  });

  it('carries names that need quoting and scripts larger than a quoted string', async () => {
    await withManageSieve(opts, async (s) => {
      await s.putScript('mine "été"', 'keep;\r\n');
      expect(await s.getScript('mine "été"')).toBe('keep;\r\n');
      const big = `${'# remplissage ééé\r\n'.repeat(2000)}keep;\r\n`;
      await s.putScript('big', big);
      expect(await s.getScript('big')).toBe(big);
      await s.renameScript('big', 'big2').then(() => s.renameScript('big2', 'big'));
      await s.deleteScript('big');
      expect((await s.listScripts()).map((x) => x.name)).not.toContain('big');
    });
  });
});
