import { describe, expect, it } from 'vitest';
import {
  hasHeaderInjectionChars,
  normalizeAccountIcon,
  normalizeAddressList,
  passwordMissingForChange,
  ValidationError,
} from './validation.ts';

describe('normalizeAccountIcon', () => {
  it.each([
    [null, null],
    [undefined, null],
    ['', null],
    ['   ', null],
    ['🦊', '🦊'],
    [' 🦊 ', '🦊'],
    ['🇨🇭', '🇨🇭'],
    ['1️⃣', '1️⃣'],
    ['#️⃣', '#️⃣'],
    ['👩‍👩‍👧', '👩‍👩‍👧'],
    ['👍🏽', '👍🏽'],
    ['🏴󠁧󠁢󠁳󠁣󠁴󠁿', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'],
  ])('accepts %j', (input, value) => {
    expect(normalizeAccountIcon(input)).toEqual({ value });
  });

  it.each(['ab', '©', 'é', 'a1️⃣', '🦊🦊', '\u{E0041}', 'x'.repeat(40)])('refuses %j', (input) => {
    expect(normalizeAccountIcon(input)).toEqual({ error: 'icon must be a single emoji' });
  });

  it('refuses a non-string', () => {
    expect(normalizeAccountIcon(5)).toEqual({ error: 'icon must be a string' });
  });
});

describe('normalizeAddressList', () => {
  it('trims, drops blanks, dedupes case-insensitively keeping the first spelling', () => {
    expect(normalizeAddressList([' A@b.co ', '', 'a@B.CO', 'c@d.fr'], 'Automatic Cc')).toEqual([
      'A@b.co',
      'c@d.fr',
    ]);
    expect(normalizeAddressList(null, 'x')).toEqual([]);
    expect(normalizeAddressList(undefined, 'x')).toEqual([]);
  });

  it.each([
    ['not a list', 'Automatic Cc must be a list of email addresses'],
    [[5], 'Automatic Cc: entry 1 is not a string'],
    [['a@b'], 'Automatic Cc: "a@b" is not a single email address (use name@example.com)'],
    [['Bob <b@x.co>'], 'Automatic Cc: "Bob <b@x.co>" is not a single email address (use name@example.com)'],
    [['a,b@x.co'], 'Automatic Cc: "a,b@x.co" is not a single email address (use name@example.com)'],
    [['a@x.co\nBcc: z@x.co'], 'Automatic Cc: "a@x.co\\nBcc: z@x.co" contains invalid characters'],
  ])('refuses %j', (input, message) => {
    expect(() => normalizeAddressList(input, 'Automatic Cc')).toThrow(new ValidationError(message));
  });

  it('limits length and count', () => {
    expect(() => normalizeAddressList([`${'a'.repeat(250)}@x.co`], 'L')).toThrow(
      /longer than 254 characters/,
    );
    const eleven = Array.from({ length: 11 }, (_, i) => `a${i}@x.co`);
    expect(() => normalizeAddressList(eleven, 'L')).toThrow('L: at most 10 addresses are allowed');
    expect(normalizeAddressList(eleven.slice(0, 10), 'L')).toHaveLength(10);
  });
});

describe('hasHeaderInjectionChars', () => {
  it('flags CR, LF and NUL only', () => {
    expect(hasHeaderInjectionChars('a\rb')).toBe(true);
    expect(hasHeaderInjectionChars('a\nb')).toBe(true);
    expect(hasHeaderInjectionChars('a\0b')).toBe(true);
    expect(hasHeaderInjectionChars('a b')).toBe(false);
    expect(hasHeaderInjectionChars(null)).toBe(false);
  });
});

describe('passwordMissingForChange', () => {
  const stored = {
    email_address: 'me@a.org',
    imap_host: 'imap.a.org',
    imap_port: 993,
    imap_tls: true,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.a.org',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    auth_user: null,
    smtp_auth_user: null,
    smtp_auth_pass: null,
  };
  const own = { ...stored, smtp_auth_pass: 'enc' };

  it.each([
    { imap_host: 'imap.b.org' },
    { imap_port: 143 },
    { imap_tls: false },
    { imap_skip_tls_verify: true },
    { smtp_host: 'smtp.b.org' },
    { smtp_port: 465 },
    { smtp_tls: 'none' },
    { auth_user: 'other' },
    { smtp_auth_user: 'other' },
    { email_address: 'other@a.org' },
  ])('needs the password for %o', (change) => {
    expect(passwordMissingForChange(stored, change)).toBe('imap');
    expect(passwordMissingForChange(stored, { ...change, auth_pass: '' })).toBe('imap');
    expect(passwordMissingForChange(stored, { ...change, auth_pass: 'x' })).toBeNull();
  });

  it('needs nothing for what stays as it is, however it is written, nor to check the certificate again', () => {
    expect(
      passwordMissingForChange(stored, {
        name: 'x',
        imap_host: ' IMAP.A.ORG. ',
        imap_port: '993',
        smtp_host: 'smtp.a.org',
        smtp_port: 587,
        smtp_tls: 'STARTTLS',
        auth_user: 'me@a.org',
        smtp_auth_user: '',
      }),
    ).toBeNull();
    const unchecked = { ...stored, imap_skip_tls_verify: true };
    expect(passwordMissingForChange(unchecked, { imap_skip_tls_verify: false })).toBeNull();
    // No SMTP server: a port or an encryption a form sends for it means nothing.
    const alone = { ...stored, smtp_host: null, smtp_port: null, smtp_tls: null };
    expect(passwordMissingForChange(alone, { smtp_host: null, smtp_port: 465, smtp_tls: 'SSL' })).toBeNull();
  });

  it('needs both when the account has an SMTP password of its own, and one to take that password off', () => {
    const moved = { smtp_host: 'smtp.b.org' };
    expect(passwordMissingForChange(own, { ...moved, auth_pass: 'x' })).toBe('smtp');
    expect(passwordMissingForChange(own, { ...moved, auth_pass: 'x', smtp_auth_pass: 'y' })).toBeNull();
    expect(passwordMissingForChange(own, { ...moved, auth_pass: 'x', smtp_auth_pass: '' })).toBeNull();
    for (const smtp_auth_pass of ['', null]) {
      expect(passwordMissingForChange(own, { smtp_auth_pass })).toBe('imap');
      expect(passwordMissingForChange(own, { smtp_auth_pass, auth_pass: 'x' })).toBeNull();
    }
    expect(passwordMissingForChange(own, { smtp_auth_pass: 'new' })).toBeNull();
  });
});
