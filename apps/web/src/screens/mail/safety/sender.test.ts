import { describe, expect, it } from 'vitest';
import { attachmentRisk, plainName } from './attachments.ts';
import { authSummary, impersonation, isExternal, nameKey, ownDomains, searchWord } from './sender.ts';

const self = { names: ['Noé Martin'], addresses: new Set(['noe@selfhostr.test', 'noe@perso.test']) };
const contacts = [
  { name: 'Mathieu Roux', emails: ['mathieu@selfhostr.test'] },
  { name: 'Ann Lee', emails: ['ann@example.org', 'ann.lee@work.test'] },
];

describe('authentication', () => {
  const a = (dmarc: string | null, rest: object = {}) =>
    ({ authservId: 'mx.test', spf: null, dkim: null, dmarc, arc: null, ...rest }) as Parameters<
      typeof authSummary
    >[0];

  it('shows nothing without results the server trusts', () => {
    expect(authSummary(null)).toBeNull();
    expect(authSummary(undefined)).toBeNull();
  });

  it('passes on DMARC, fails on DMARC unless a relay vouches for it', () => {
    expect(authSummary(a('pass'))).toBe('pass');
    expect(authSummary(a('fail'))).toBe('fail');
    expect(authSummary(a('fail', { arc: 'pass' }))).toBe('relayed');
  });

  it('without DMARC, fails only when SPF and DKIM both fail', () => {
    expect(authSummary(a(null, { spf: 'fail', dkim: 'fail' }))).toBe('fail');
    expect(authSummary(a('none', { spf: 'softfail', dkim: 'permerror' }))).toBe('fail');
    expect(authSummary(a(null, { spf: 'pass', dkim: 'fail' }))).toBe('unverified');
    expect(authSummary(a(null))).toBe('unverified');
  });
});

describe('external sender', () => {
  const own = ownDomains(['noe@selfhostr.test', 'noe@gmail.com', 'contact@societe.test']);

  it('is said for a domain none of the accounts or aliases is on', () => {
    expect(isExternal('ship@vercel.com', own)).toBe(true);
    expect(isExternal('mathieu@selfhostr.test', own)).toBe(false);
    expect(isExternal('ci@build.selfhostr.test', own)).toBe(false);
    expect(isExternal('mathieu@societe.test', own)).toBe(false);
  });

  it('counts a mail provider as outside, even when an account is on it', () => {
    expect(isExternal('ann@gmail.com', own)).toBe(true);
  });

  it('is never said when every account is on a mail provider', () => {
    expect(isExternal('ann@example.org', ownDomains(['noe@gmail.com', 'noe@outlook.com']))).toBe(false);
  });
});

describe('names', () => {
  it('compares without case, accents, punctuation or look-alike letters', () => {
    expect(nameKey('Noé  Martin')).toBe(nameKey('noe martin'));
    expect(nameKey('"Roux, Mathieu"')).toBe('roux mathieu');
    expect(nameKey('Аnn Lее')).toBe(nameKey('Ann Lee')); // Cyrillic А and е
    expect(searchWord('Mаthieu Roux')).toBe('Mathieu');
  });
});

describe('impersonation', () => {
  it('catches an address in the display name that is not the sender', () => {
    expect(impersonation('service@paypal.com', 'x@evil.test', [], self)).toEqual({
      kind: 'addressInName',
      shown: 'service@paypal.com',
    });
    expect(impersonation('ann@example.org', 'ann@example.org', [], self)).toBeNull();
  });

  it("catches a contact's name from an address that is not theirs", () => {
    expect(impersonation('Mathieu Roux', 'mathieu.roux@freemail.test', contacts, self)).toEqual({
      kind: 'contact',
      name: 'Mathieu Roux',
      emails: ['mathieu@selfhostr.test'],
    });
    expect(impersonation('Mаthieu Roux', 'boss@evil.test', contacts, self)?.kind).toBe('contact');
    expect(impersonation('Ann Lee', 'ann.lee@work.test', contacts, self)).toBeNull();
  });

  it("catches the user's own name from an address that is not theirs", () => {
    expect(impersonation('Noe Martin', 'ceo@evil.test', contacts, self)).toEqual({
      kind: 'self',
      name: 'Noé Martin',
    });
    expect(impersonation('Noé Martin', 'noe@perso.test', contacts, self)).toBeNull();
  });

  it('leaves one-word names alone: too common to mean someone', () => {
    expect(
      impersonation('Mathieu', 'mathieu@other.test', [{ name: 'Mathieu', emails: ['m@x.test'] }], self),
    ).toBeNull();
  });
});

describe('attachments', () => {
  it('follows the server risk and keeps the real extension', () => {
    expect(attachmentRisk({ filename: 'Facture.pdf.exe', risk: 'block' })).toEqual({
      level: 'block',
      ext: 'EXE',
    });
    expect(attachmentRisk({ filename: 'releve.docm', risk: 'warn' })).toEqual({ level: 'warn', ext: 'DOCM' });
    expect(attachmentRisk({ filename: 'rapport.pdf', risk: null })).toBeNull();
    // Without the server's word, an ordinary name is not guessed at.
    expect(attachmentRisk({ filename: 'setup.exe' })).toBeNull();
  });

  it('treats a name with direction controls as disguised, and shows its real order', () => {
    const name = 'photo\u202egpj.exe';
    expect(plainName(name)).toBe('photogpj.exe');
    expect(attachmentRisk({ filename: name })).toEqual({ level: 'warn', ext: 'EXE' });
    expect(attachmentRisk({ filename: name, risk: 'block' })?.level).toBe('block');
  });
});
