import { CALDAV_READ_ONLY_BOOT_LINE } from '@plimail/calendar';
import { SMTP_DISABLED_BOOT_LINE } from '@plimail/smtp';
import { describe, expect, it } from 'vitest';
import { logShadowGuards } from './bootGuards.ts';
import { OAUTH_REFRESH_DISABLED_BOOT_LINE } from './oauth/tokens.ts';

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

  it('logs OAUTH_REFRESH_DISABLED with the same on/off rule', () => {
    expect(OAUTH_REFRESH_DISABLED_BOOT_LINE).toBe(
      'OAUTH_REFRESH_DISABLED: no OAuth token is refreshed and Google or Microsoft is never contacted',
    );
    expect(lines({ OAUTH_REFRESH_DISABLED: '0' })).toEqual([]);
    expect(lines({ OAUTH_REFRESH_DISABLED: ' FALSE ' })).toEqual([]);
    expect(lines({ OAUTH_REFRESH_DISABLED: 'yes' })).toEqual([OAUTH_REFRESH_DISABLED_BOOT_LINE]);
  });
});
