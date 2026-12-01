import { describe, expect, it } from 'vitest';
import { effectivePoolSize, providerProfile } from './profiles.ts';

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
