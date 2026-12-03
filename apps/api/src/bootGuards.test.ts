import { readFileSync } from 'node:fs';
import { CALDAV_READ_ONLY_BOOT_LINE } from '@plimail/calendar';
import { SMTP_DISABLED_BOOT_LINE } from '@plimail/smtp';
import { describe, expect, it } from 'vitest';
import { CARDDAV_READ_ONLY_BOOT_LINE } from './addressBooks/readOnly.ts';
import { logShadowGuards } from './bootGuards.ts';
import { OAUTH_REFRESH_DISABLED_BOOT_LINE } from './oauth/tokens.ts';
import { PUSH_DISABLED_BOOT_LINE } from './push/guard.ts';
import { SIEVE_READ_ONLY_BOOT_LINE } from './sieve/readOnly.ts';

const lines = (env: NodeJS.ProcessEnv) => {
  const out: string[] = [];
  logShadowGuards({ warn: (m) => void out.push(m) }, env);
  return out;
};

describe('shadow run boot lines', () => {
  it('has the exact strings deploy/shadow looks for', () => {
    expect(SMTP_DISABLED_BOOT_LINE).toBe(
      'SMTP_DISABLED: every send is refused and no SMTP server is contacted',
    );
    expect(CALDAV_READ_ONLY_BOOT_LINE).toBe(
      'CALDAV_READ_ONLY: no calendar write is sent to any CalDAV server',
    );
    expect(PUSH_DISABLED_BOOT_LINE).toBe('PUSH_DISABLED: no Web Push notification is sent to any browser');
    expect(SIEVE_READ_ONLY_BOOT_LINE).toBe(
      'SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve server',
    );
  });

  it('logs one line per safeguard that is on, none when both are off', () => {
    expect(lines({})).toEqual([]);
    expect(lines({ SMTP_DISABLED: '0', CALDAV_READ_ONLY: 'false' })).toEqual([]);
    expect(lines({ SMTP_DISABLED: '1' })).toEqual([SMTP_DISABLED_BOOT_LINE]);
    expect(lines({ CALDAV_READ_ONLY: '1' })).toEqual([CALDAV_READ_ONLY_BOOT_LINE]);
    expect(lines({ SMTP_DISABLED: '1', CALDAV_READ_ONLY: 'yes' })).toEqual([
      SMTP_DISABLED_BOOT_LINE,
      CALDAV_READ_ONLY_BOOT_LINE,
    ]);
  });

  it('logs CARDDAV_READ_ONLY with the same on/off rule', () => {
    expect(CARDDAV_READ_ONLY_BOOT_LINE).toBe(
      'CARDDAV_READ_ONLY: no address book write is sent to any CardDAV server',
    );
    expect(lines({ CARDDAV_READ_ONLY: '0' })).toEqual([]);
    expect(lines({ CARDDAV_READ_ONLY: 'false' })).toEqual([]);
    expect(lines({ CARDDAV_READ_ONLY: 'yes' })).toEqual([CARDDAV_READ_ONLY_BOOT_LINE]);
  });

  it('logs OAUTH_REFRESH_DISABLED with the same on/off rule', () => {
    expect(OAUTH_REFRESH_DISABLED_BOOT_LINE).toBe(
      'OAUTH_REFRESH_DISABLED: no OAuth token is refreshed and Google or Microsoft is never contacted',
    );
    expect(lines({ OAUTH_REFRESH_DISABLED: '0' })).toEqual([]);
    expect(lines({ OAUTH_REFRESH_DISABLED: ' FALSE ' })).toEqual([]);
    expect(lines({ OAUTH_REFRESH_DISABLED: 'yes' })).toEqual([OAUTH_REFRESH_DISABLED_BOOT_LINE]);
  });

  it('logs the push line for PUSH_DISABLED and for IMAP_READ_ONLY', () => {
    expect(lines({ PUSH_DISABLED: '1' })).toEqual([PUSH_DISABLED_BOOT_LINE]);
    expect(lines({ IMAP_READ_ONLY: '1' })).toContain(PUSH_DISABLED_BOOT_LINE);
    expect(lines({ IMAP_READ_ONLY: 'yes' })).toContain(PUSH_DISABLED_BOOT_LINE);
    expect(lines({ IMAP_READ_ONLY: '0' })).toEqual([]);
  });

  it('logs the Sieve line for SIEVE_READ_ONLY and for IMAP_READ_ONLY (the shadow run sets the latter)', () => {
    expect(lines({ SIEVE_READ_ONLY: '1' })).toEqual([SIEVE_READ_ONLY_BOOT_LINE]);
    expect(lines({ IMAP_READ_ONLY: '1' })).toEqual([PUSH_DISABLED_BOOT_LINE, SIEVE_READ_ONLY_BOOT_LINE]);
    // fails closed, unlike the engine's own reading of IMAP_READ_ONLY
    expect(lines({ IMAP_READ_ONLY: 'yes' })).toContain(SIEVE_READ_ONLY_BOOT_LINE);
    expect(lines({ SIEVE_READ_ONLY: '0', IMAP_READ_ONLY: 'false' })).toEqual([]);
  });
});

// Every guard with a boot line is in the G3 instructions (docs/GATES.md: description, the grep line, the
// production checklist) and on in the soak, which runs with the shadow guards except IMAP_READ_ONLY.
describe('shadow guards are wired everywhere', () => {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const guards = [...read('apps/api/src/bootGuards.ts').matchAll(/\b([A-Z_]+)_BOOT_LINE\b/g)].map((m) =>
    String(m[1]),
  );

  it('finds the guards', () => {
    expect(new Set(guards)).toEqual(
      new Set([
        'SMTP_DISABLED',
        'CALDAV_READ_ONLY',
        'CARDDAV_READ_ONLY',
        'SIEVE_READ_ONLY',
        'OAUTH_REFRESH_DISABLED',
        'PUSH_DISABLED',
      ]),
    );
  });

  it('docs/GATES.md lists each one, greps its boot line and checks it is off in production', () => {
    const gates = read('docs/GATES.md');
    const grep = gates.match(/grep -E '([^']+)'/)?.[1]?.split('|') ?? [];
    const production = gates.slice(gates.indexOf('**Shadow guards removed.**'));
    for (const g of guards) {
      expect(gates, g).toMatch(new RegExp(`^\\| \`${g}\` +\\| \`${g}: `, 'm'));
      expect(grep, g).toContain(g);
      expect(production.slice(0, 400), g).toContain(`\`${g}\``);
    }
  });

  it('the soak turns each one on', () => {
    const soak = read('e2e/api-soak/src/main.ts');
    for (const g of guards) expect(soak, g).toMatch(new RegExp(`\\b${g}: '1'`));
  });
});

it('deploy/shadow/lib.sh checks the exact boot line of each guard', () => {
  const lib = readFileSync(new URL('../../../deploy/shadow/lib.sh', import.meta.url), 'utf8');
  expect(lib).toContain(`GUARD_LOG_SMTP='${SMTP_DISABLED_BOOT_LINE}'`);
  expect(lib).toContain(`GUARD_LOG_CALDAV='${CALDAV_READ_ONLY_BOOT_LINE}'`);
  expect(lib).toContain(`GUARD_LOG_PUSH='${PUSH_DISABLED_BOOT_LINE}'`);
  expect(lib).toContain(`GUARD_LOG_OAUTH='${OAUTH_REFRESH_DISABLED_BOOT_LINE}'`);
  expect(lib).toContain(`GUARD_LOG_SIEVE='${SIEVE_READ_ONLY_BOOT_LINE}'`);
  expect(lib).toContain(`GUARD_LOG_CARDDAV='${CARDDAV_READ_ONLY_BOOT_LINE}'`);
});
