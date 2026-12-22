import { describe, expect, it } from 'vitest';
import { optionalFindings, parseSwitch, secretFindings, switchFindings } from './envChecks.ts';

describe('parseSwitch', () => {
  it('reads the switch words, trimmed and in any case', () => {
    expect(['1', 'true', ' YES ', 'On'].map(parseSwitch)).toEqual([true, true, true, true]);
    expect(['0', 'FALSE', ' no', 'off '].map(parseSwitch)).toEqual([false, false, false, false]);
    expect([undefined, '', '  '].map(parseSwitch)).toEqual([undefined, undefined, undefined]);
    expect(['2', 'enabled', 'y'].map(parseSwitch)).toEqual([null, null, null]);
  });
});

describe('switchFindings', () => {
  it('accepts switch words the old rule reads the same way', () => {
    expect(
      switchFindings({
        ALLOW_PRIVATE_IMAP_HOSTS: 'true',
        PLIMAIL_BODY_BACKFILL: '1',
        IMAP_SHARED_CONNECTIONS: 'off',
        INVITE_CATCHUP: '0',
        UPDATE_CHECK_DISABLED: 'yes',
        SMTP_DISABLED: '1',
        PLIMAIL_CHECK_CONFIG: 'cutover',
      }),
    ).toEqual({ issues: [], warnings: [] });
  });

  it('refuses a value that is no switch word, naming the variable only', () => {
    const r = switchFindings({ PLIMAIL_BODY_BACKFILL: 'enabled-xyz', IMAP_SHARED_CONNECTIONS: 'flase-xyz' });
    expect(r.issues).toEqual([
      'PLIMAIL_BODY_BACKFILL must be 1, true, yes or on, or 0, false, no or off',
      'IMAP_SHARED_CONNECTIONS must be 1, true, yes or on, or 0, false, no or off',
    ]);
    expect(r.issues.join()).not.toContain('xyz');
  });

  it('warns when the old rule reads a switch word otherwise', () => {
    const r = switchFindings({
      PLIMAIL_BODY_BACKFILL: 'yes',
      ALLOW_NONSTANDARD_PORTS: 'TRUE',
      SMTP_DISABLED: 'off',
      INVITE_CATCHUP: 'no',
      UPDATE_CHECK_DISABLED: ' 1',
    });
    expect(r.issues).toEqual([]);
    expect(r.warnings).toEqual([
      'ALLOW_NONSTANDARD_PORTS is read as off (only 1 or true turn it on)',
      'PLIMAIL_BODY_BACKFILL is read as off (only 1 or true turn it on)',
      'UPDATE_CHECK_DISABLED is read as off (write it without spaces)',
      'INVITE_CATCHUP is read as on (only 0 or false turn it off)',
      'SMTP_DISABLED is read as on (a safeguard fails closed: only 0, false or unset turn it off)',
    ]);
  });

  it('keeps a safeguard with any other value on, with a warning', () => {
    const r = switchFindings({ IMAP_READ_ONLY: 'please-xyz' });
    expect(r.issues).toEqual([]);
    expect(r.warnings).toEqual([
      'IMAP_READ_ONLY is read as on (a safeguard fails closed: only 0, false or unset turn it off); write 1 to say so',
    ]);
  });

  it('refuses an unknown PLIMAIL_CHECK_CONFIG mode', () => {
    expect(switchFindings({ PLIMAIL_CHECK_CONFIG: 'yes' }).issues).toEqual([
      'PLIMAIL_CHECK_CONFIG must be 1, true, 0, false, cutover, shadow or schema',
    ]);
  });
});

describe('optionalFindings', () => {
  it('accepts the documented values', () => {
    expect(
      optionalFindings({
        IMAP_MAX_PERSISTENT_PER_HOST: '20',
        IMAP_SYNC_INTERVAL_FLOOR_SECONDS: '300',
        IMAP_IDLE_PROBE_SECONDS: '0',
        PLIMAIL_FAVICON_PROVIDER: 'https://twenty-icons.com',
        UPDATE_CHECK_REPO: 'selfhostr/plimail',
      }),
    ).toEqual({ issues: [], warnings: [] });
    expect(optionalFindings({ PLIMAIL_FAVICON_PROVIDER: 'OFF', IMAP_MAX_PERSISTENT_PER_HOST: ' ' })).toEqual({
      issues: [],
      warnings: [],
    });
  });

  it('refuses the IMAP numbers the engine would drop without a word', () => {
    expect(
      optionalFindings({
        IMAP_MAX_PERSISTENT_PER_HOST: '2.5',
        IMAP_SYNC_INTERVAL_FLOOR_SECONDS: '5m',
        IMAP_IDLE_PROBE_SECONDS: '-1',
      }).issues,
    ).toEqual([
      'IMAP_MAX_PERSISTENT_PER_HOST must be a whole number (accounts, 0 for unlimited)',
      'IMAP_SYNC_INTERVAL_FLOOR_SECONDS must be a non-negative number (seconds, 0 for no floor)',
      'IMAP_IDLE_PROBE_SECONDS must be a non-negative number (seconds, 0 turns the probe off)',
    ]);
  });

  it('warns about an idle probe below its 5 s floor', () => {
    expect(optionalFindings({ IMAP_IDLE_PROBE_SECONDS: '2' }).warnings).toEqual([
      'IMAP_IDLE_PROBE_SECONDS is below 5 and is read as 5',
    ]);
  });

  it('refuses a favicon service that is not https and a malformed repository', () => {
    expect(
      optionalFindings({ PLIMAIL_FAVICON_PROVIDER: 'http://icons.example', UPDATE_CHECK_REPO: 'plimail' })
        .issues,
    ).toEqual([
      'PLIMAIL_FAVICON_PROVIDER must be an https:// URL, or off',
      'UPDATE_CHECK_REPO must be owner/name of a GitHub repository',
    ]);
    expect(optionalFindings({ PLIMAIL_FAVICON_PROVIDER: 'https://' }).issues).toHaveLength(1);
  });
});

describe('secretFindings', () => {
  const session = 'k3Jx9QvR2mWz7LpT4nBy8HcD6fGs1aEu';
  const key = '6f1c9a3e5b7d2048c1e9f3a5b7d90246813579bdf02468ace13579bdf0246813';

  it('finds nothing in random secrets', () => {
    expect(
      secretFindings({ SESSION_SECRET: session, ENCRYPTION_KEY: key, HEALTH_TOKEN: `${session}x` }, true),
    ).toEqual({ issues: [], warnings: [] });
  });

  it('refuses an all-zero key, a single-character secret and a placeholder in production', () => {
    const r = secretFindings(
      { SESSION_SECRET: 'changeme-changeme-changeme-changeme', ENCRYPTION_KEY: '0'.repeat(64) },
      true,
    );
    expect(r.warnings).toEqual([]);
    expect(r.issues).toEqual([
      'ENCRYPTION_KEY is one repeated character (an all-zero key, for instance): generate one with openssl rand -hex 32',
      'SESSION_SECRET is not a random value: generate one with openssl rand -hex 32',
    ]);
    expect(secretFindings({ SESSION_SECRET: session, ENCRYPTION_KEY: 'ab'.repeat(32) }, true).issues).toEqual(
      ['ENCRYPTION_KEY is not a random value: generate one with openssl rand -hex 32'],
    );
  });

  it('refuses the same value for two secrets, in any case', () => {
    const r = secretFindings(
      {
        SESSION_SECRET: key.toUpperCase(),
        ENCRYPTION_KEY: key,
        HEALTH_TOKEN: key,
        PUSH_RELAY_TOKEN: session,
      },
      true,
    );
    expect(r.issues).toEqual([
      'SESSION_SECRET and ENCRYPTION_KEY are the same value: give each its own (generate one with openssl rand -hex 32)',
      'HEALTH_TOKEN is the same value as SESSION_SECRET or ENCRYPTION_KEY: give it its own (generate one with openssl rand -hex 32)',
    ]);
  });

  it('only warns outside production, and never prints a value', () => {
    const r = secretFindings({ SESSION_SECRET: 'z'.repeat(40), ENCRYPTION_KEY: '0'.repeat(64) }, false);
    expect(r.issues).toEqual([]);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings.join()).not.toMatch(/zzz|000/);
  });
});

describe('LIVEKIT_API_SECRET', () => {
  it('is no placeholder, and not the session secret or the encryption key', () => {
    const session = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    expect(secretFindings({ LIVEKIT_API_SECRET: 'changeme'.repeat(5) }, true).issues[0]).toMatch(
      /LIVEKIT_API_SECRET is not a random/,
    );
    expect(
      secretFindings({ LIVEKIT_API_SECRET: 'aaaaaaaabbbbbbbbaaaaaaaabbbbbbbb' }, false).warnings[0],
    ).toMatch(/LIVEKIT_API_SECRET/);
    expect(
      secretFindings({ SESSION_SECRET: session, LIVEKIT_API_SECRET: session }, true).issues.join(),
    ).toMatch(/LIVEKIT_API_SECRET is the same value/);
    expect(secretFindings({ LIVEKIT_API_SECRET: 'q7Xv2LmP9sRt4WzK8nBd3FhJ6cYe1GaU' }, true).issues).toEqual(
      [],
    );
  });
});

describe('LIVEKIT_PUBLIC_URL', () => {
  it('warns of plain ws:// outside a loopback or private host, and of nothing else', () => {
    const warn = (url: string) => optionalFindings({ LIVEKIT_PUBLIC_URL: url }).warnings.join();
    expect(warn('ws://rtc.example.com')).toMatch(/LIVEKIT_PUBLIC_URL is plain ws/);
    expect(warn('ws://localhost:7880')).toBe('');
    expect(warn('ws://192.168.1.20:7880')).toBe('');
    expect(warn('ws://10.0.0.5')).toBe('');
    expect(warn('wss://rtc.example.com')).toBe('');
  });
});
