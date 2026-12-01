import { describe, expect, it } from 'vitest';
import {
  hasHeaderInjectionChars,
  normalizeAccountIcon,
  normalizeAddressList,
  passwordMissingForNewHost,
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

describe('passwordMissingForNewHost', () => {
  const stored = { imap_host: 'imap.a.org', smtp_host: 'smtp.a.org', smtp_auth_pass: null };
  it('needs auth_pass for a new IMAP host, not for the same host', () => {
    expect(passwordMissingForNewHost(stored, { imap_host: 'imap.b.org' })).toBe('imap');
    expect(passwordMissingForNewHost(stored, { imap_host: 'imap.b.org', auth_pass: '' })).toBe('imap');
    expect(passwordMissingForNewHost(stored, { imap_host: 'imap.b.org', auth_pass: 'x' })).toBeNull();
    expect(passwordMissingForNewHost(stored, { imap_host: 'IMAP.A.ORG.' })).toBeNull();
  });
  it('needs the SMTP password when the account has its own, else the IMAP one', () => {
    expect(passwordMissingForNewHost(stored, { smtp_host: 'smtp.b.org' })).toBe('imap');
    expect(passwordMissingForNewHost(stored, { smtp_host: 'smtp.b.org', auth_pass: 'x' })).toBeNull();
    const own = { ...stored, smtp_auth_pass: 'enc' };
    expect(passwordMissingForNewHost(own, { smtp_host: 'smtp.b.org', auth_pass: 'x' })).toBe('smtp');
    expect(passwordMissingForNewHost(own, { smtp_host: 'smtp.b.org', smtp_auth_pass: 'y' })).toBeNull();
    // Clearing the own password in the same request: the IMAP one is used.
    expect(
      passwordMissingForNewHost(own, { smtp_host: 'smtp.b.org', smtp_auth_pass: '', auth_pass: 'x' }),
    ).toBeNull();
  });
});
