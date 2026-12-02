import { describe, expect, it } from 'vitest';
import { idleOptions } from './connect.ts';
import { defaultTimings } from './constants.ts';
import { effectivePoolSize, profiles, providerProfile } from './profiles.ts';

describe('providerProfile', () => {
  it.each([
    ['imap.gmail.com', 'google'],
    ['imap.mail.yahoo.com', 'yahoo'],
    ['imap.mail.me.com', 'apple'],
    ['outlook.office365.com', 'microsoft'],
    ['imap.purelymail.com', 'purelymail'],
    ['imap.strato.de', 'strato'],
    ['IMAP.GMAIL.COM', 'google'],
    ['imap.zoho.eu', 'generic'],
    ['mail.example.org', 'generic'],
  ])('%s is %s', (host, name) => expect(providerProfile(host).name).toBe(name));

  it('a Microsoft OAuth account is microsoft on any host', () => {
    expect(providerProfile('mail.contoso.com', 'microsoft').name).toBe('microsoft');
    expect(providerProfile('mail.contoso.com', 'google').name).toBe('generic');
  });

  it('carries the quirks the engine relies on', () => {
    expect(providerProfile('imap.strato.de').disableIMAP4rev2).toBe(true);
    expect(providerProfile('imap.purelymail.com').idleKeepaliveMs).toBe(240_000);
    expect(providerProfile('imap.gmail.com').skipFolderNames).toEqual(['[gmail]']);
    const yahoo = providerProfile('imap.mail.yahoo.com');
    expect(effectivePoolSize(yahoo, 4)).toBe(1);
    expect(yahoo.poolPrewarm).toBe(false);
    expect(effectivePoolSize(providerProfile('imap.zoho.eu'), 4)).toBe(4);
    expect(providerProfile('imap.zoho.eu').usesIdle).not.toBe(false);
  });
});

describe('OAuth providers', () => {
  // Gmail ends an IDLE after about 29 minutes, Exchange Online drops an idle session after 30.
  it.each(['google', 'microsoft'] as const)('%s re-issues IDLE before the server drops it', (name) => {
    expect(profiles[name].usesIdle).not.toBe(false);
    expect(idleOptions(profiles[name], defaultTimings).maxIdleTime).toBeLessThan(29 * 60_000);
  });

  // Gmail allows 15 simultaneous IMAP sessions per account: persistent + pool + background stays well below.
  it('stays under the Gmail session cap', () => {
    const sessions =
      1 +
      effectivePoolSize(profiles.google, defaultTimings.poolSize) +
      defaultTimings.backgroundConnMaxPerHost;
    expect(sessions).toBeLessThanOrEqual(15);
  });

  it('gmail folders are label views: All Mail, Starred, Important and the [Gmail] container are not backfilled', () => {
    const g = providerProfile('imap.gmail.com', 'google');
    expect(g.labelStore).toBe(true);
    expect(g.pushesFlags).toBe(false);
    const skipped = (path: string) => {
      const lower = path.toLowerCase();
      return g.skipFolderPatterns.some((p) => lower.includes(p)) || g.skipFolderNames.includes(lower);
    };
    for (const path of ['[Gmail]/All Mail', '[Gmail]/Starred', '[Gmail]/Important', '[Gmail]'])
      expect(skipped(path), path).toBe(true);
    for (const path of ['INBOX', '[Gmail]/Drafts', '[Gmail]/Sent Mail', '[Gmail]/Trash', 'Work/Clients'])
      expect(skipped(path), path).toBe(false);
  });

  it('googlemail hosts are google; Microsoft OAuth on a custom host keeps the Microsoft quirks', () => {
    expect(providerProfile('imap.googlemail.com', 'google').name).toBe('google');
    const ms = providerProfile('outlook.office365.com', 'microsoft');
    expect(ms.labelStore).not.toBe(true);
    expect(ms.connectStaggerMs).toBe(200);
  });
});
