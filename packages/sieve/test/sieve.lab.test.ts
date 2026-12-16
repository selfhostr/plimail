import { connect, deliver, lab, labUser, messageCount } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addInclude,
  generateScript,
  type ManageSieveOptions,
  openManageSieve,
  PLIMAIL_SCRIPT,
  readFilters,
  SieveError,
  type SieveFilters,
  saveFilters,
  withManageSieve,
} from '../src/index.ts';

// Against the lab's Dovecot Pigeonhole, as a user of its own (labUser; Sieve is on for those, for u1..u3 and u5, and off for the rest). Mail is delivered over
// LMTP and every message lands in "Sieve lab/...", never in INBOX, so other lab tests see nothing.
// PLIMAIL_LAB_SIEVE_PORT, _LMTP_PORT and _IMAP_PORT point it at another Dovecot.
const lease = labUser('sieve');
const USER = lease.user;
const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const opts: ManageSieveOptions = {
  host: lab.host,
  port: env('PLIMAIL_LAB_SIEVE_PORT', lab.managesieve.port),
  user: USER,
  pass: lab.password,
  // the lab has no TLS
  policy: { allowPrivateHosts: true, allowInsecureTls: true },
  timeoutMs: 5000,
};
const lmtpPort = env('PLIMAIL_LAB_LMTP_PORT', lab.lmtp.port);
const imapPort = env('PLIMAIL_LAB_IMAP_PORT', lab.imap.port);
const NAMES = [PLIMAIL_SCRIPT, 'mine', 'mine "été"', 'big'];
const PARENT = 'Sieve lab';
const FILED = `${PARENT}/Rangé "q"`;
const MINE_FOLDER = `${PARENT}/Mine`;

const MINE = [
  'require ["fileinto"];',
  '# hand written',
  'if header :contains "subject" "[mine-lab]" {',
  `  fileinto "${MINE_FOLDER}";`,
  '  stop;',
  '}',
  '',
].join('\r\n');

const filters: SieveFilters = {
  rules: [
    {
      name: 'Lab "rule" \\',
      logic: 'all',
      conditions: [
        { field: 'subject', operator: 'contains', value: '[sieve-lab] "q" \\ *' },
        { field: 'from', operator: 'ends_with', value: '@ext.test' },
      ],
      actions: [
        { type: 'addflag', flag: '\\Seen' },
        { type: 'addflag', flag: '\\Flagged' },
        { type: 'fileinto', folder: FILED },
      ],
      stop: true,
    },
    {
      name: '',
      logic: 'any',
      conditions: [{ field: 'subject', operator: 'contains', value: '"; discard; "' }],
      actions: [{ type: 'discard' }],
      stop: false,
    },
  ],
  // in the future, so nothing is sent from the lab
  vacation: {
    enabled: true,
    subject: 'Absent "for real"',
    body: 'Back soon.\n.\n"; discard; "\\',
    start: '2030-01-01',
    end: '2030-01-03',
    days: 5,
    addresses: [`${USER}@lab.test`],
  },
};

let imap: Awaited<ReturnType<typeof connect>>;

async function cleanScripts() {
  await withManageSieve(opts, async (s) => {
    await s.setActive(null);
    for (const { name } of await s.listScripts()) if (NAMES.includes(name)) await s.deleteScript(name);
  });
}

async function removeFolders() {
  for (const path of [FILED, MINE_FOLDER, PARENT]) await imap.mailboxDelete(path).catch(() => null);
}

beforeAll(async () => {
  await cleanScripts();
  imap = await connect({ user: USER, port: imapPort });
  await removeFolders();
  await imap.mailboxCreate(FILED);
  await imap.mailboxCreate(MINE_FOLDER);
});

afterAll(async () => {
  await cleanScripts();
  await removeFolders();
  await imap.logout();
  await lease.dispose();
});

async function flagsOfLast(path: string): Promise<string[]> {
  const lock = await imap.getMailboxLock(path);
  try {
    const msg = await imap.fetchOne('*', { flags: true });
    return msg ? [...(msg.flags ?? [])].filter((f) => f !== '\\Recent').sort() : [];
  } finally {
    lock.release();
    // STATUS on the selected mailbox would answer from imapflow's state, not the server's
    await imap.mailboxClose();
  }
}

const mail = (subject: string, from = 'someone@ext.test') =>
  `From: ${from}\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@ext.test>\r\n\r\nHello.\r\n`;

describe('ManageSieve against Dovecot Pigeonhole', () => {
  it('refuses plain text without the policy, before any password is sent', async () => {
    await expect(openManageSieve({ ...opts, policy: { allowPrivateHosts: true } })).rejects.toMatchObject({
      code: 'no_starttls',
    });
  });

  it("includes Plimail's script in the user's active one, and a delivered mail is filed by it", async () => {
    const inboxBefore = await messageCount(imap, 'INBOX');
    await withManageSieve(opts, async (s) => {
      expect(s.capabilities.implementation).toMatch(/Pigeonhole/);
      expect(s.capabilities.sieve).toEqual(expect.arrayContaining(['include', 'imap4flags', 'vacation']));
      await s.putScript('mine', MINE);
      await s.setActive('mine');

      expect(await saveFilters(s, filters)).toEqual({ placement: 'included', active: 'mine' });
      expect(await s.getScript('mine')).toBe(addInclude(MINE));
      expect(await s.getScript(PLIMAIL_SCRIPT)).toBe(
        generateScript(filters, { extensions: s.capabilities.sieve }),
      );
      expect(await readFilters(s)).toEqual({
        status: 'managed',
        filters,
        active: 'mine',
        placement: 'included',
        canInclude: true,
      });
      // saving again leaves the user's script alone
      await saveFilters(s, filters);
      expect(await s.getScript('mine')).toBe(addInclude(MINE));
    });

    expect(await deliver(USER, mail('[sieve-lab] "q" \\ * hello'), { port: lmtpPort })).toMatch(/^250 /);
    expect(await messageCount(imap, FILED)).toBe(1);
    expect(await flagsOfLast(FILED)).toEqual(['\\Flagged', '\\Seen']);
    // the user's own rule still runs after Plimail's
    await deliver(USER, mail('[mine-lab] hi'), { port: lmtpPort });
    expect(await messageCount(imap, MINE_FOLDER)).toBe(1);
    // a sender Plimail's rule does not match: only the user's rule files it
    await deliver(USER, mail('[mine-lab] [sieve-lab] "q" \\ * x', 'other@elsewhere.test'), {
      port: lmtpPort,
    });
    expect(await messageCount(imap, FILED)).toBe(1);
    expect(await messageCount(imap, MINE_FOLDER)).toBe(2);
    // Plimail's stopping rule ends with `return`, not `stop`: a mail both match is filed by both
    // (RFC 6609 3.2: `stop` in the included script would have ended the user's script too)
    await deliver(USER, mail('[mine-lab] [sieve-lab] "q" \\ * both'), { port: lmtpPort });
    expect(await messageCount(imap, FILED)).toBe(2);
    expect(await messageCount(imap, MINE_FOLDER)).toBe(3);
    expect(await messageCount(imap, 'INBOX')).toBe(inboxBefore);
  });

  it('files into a folder that does not exist yet (fileinto :create, RFC 5490)', async () => {
    const created = `${PARENT}/New ${Math.random().toString(36).slice(2, 8)}`;
    const make: SieveFilters = {
      rules: [
        {
          name: 'create',
          logic: 'all',
          conditions: [{ field: 'subject', operator: 'contains', value: '[sieve-create]' }],
          actions: [{ type: 'fileinto', folder: created }],
          stop: true,
        },
      ],
      vacation: null,
    };
    try {
      await withManageSieve(opts, async (s) => {
        expect(s.canCheckScript).toBe(true);
        expect(s.capabilities.sieve).toEqual(expect.arrayContaining(['mailbox', 'include']));
        await s.setActive(null);
        await saveFilters(s, make);
        const own = await s.getScript(PLIMAIL_SCRIPT);
        expect(own).toContain('fileinto :create ');
        expect(own).toContain('  return;\r\n');
        expect((await readFilters(s)).status).toBe('managed');
      });
      await deliver(USER, mail('[sieve-create] hi'), { port: lmtpPort });
      expect(await messageCount(imap, created)).toBe(1);
    } finally {
      await imap.mailboxDelete(created).catch(() => null);
    }
  });

  it('activates its own script when none is active', async () => {
    await withManageSieve(opts, async (s) => {
      await s.setActive(null);
      expect(await saveFilters(s, filters)).toEqual({ placement: 'active', active: PLIMAIL_SCRIPT });
      expect(await s.listScripts()).toContainEqual({ name: PLIMAIL_SCRIPT, active: true });
    });
    await deliver(USER, mail('[sieve-lab] "q" \\ * again'), { port: lmtpPort });
    expect(await messageCount(imap, FILED)).toBe(3);
  });

  it('Sieve is on for u5 as for u1..u3, and still off for u4', async () => {
    await withManageSieve({ ...opts, user: 'u5' }, async (s) => {
      expect(Array.isArray(await s.listScripts())).toBe(true);
    });
    await expect(withManageSieve({ ...opts, user: 'u4' }, async () => {})).rejects.toBeInstanceOf(SieveError);
  });

  it('turns refusals into typed errors', async () => {
    await withManageSieve(opts, async (s) => {
      const bad = await s.checkScript('frobnicate;\r\n').catch((e: unknown) => e);
      expect(bad).toBeInstanceOf(SieveError);
      expect(bad).toMatchObject({ code: 'rejected', message: expect.stringMatching(/frobnicate/) });
      await expect(s.getScript('nope')).rejects.toMatchObject({ serverCode: 'NONEXISTENT' });
      await expect(s.deleteScript(PLIMAIL_SCRIPT)).rejects.toMatchObject({ serverCode: 'ACTIVE' });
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
