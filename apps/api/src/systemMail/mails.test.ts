import { describe, expect, it } from 'vitest';
import { MAIL_LANGUAGES, type MailLanguage } from './language.ts';
import {
  deletionMail,
  inviteMail,
  pageTexts,
  recoveryChangedMail,
  recoveryConfirmMail,
  resetMail,
  securityMail,
  signedOutMail,
  signInCodeMail,
  verificationCodeIn,
  verificationMail,
} from './mails.ts';
import type { RenderedMail } from './render.ts';

const LINK = 'https://mail.example.com/?reset_token=abc&x=1';
const USER = 'ann <b>';
const MAILS: Record<string, (l: MailLanguage) => RenderedMail> = {
  'sign-in code': (l) => signInCodeMail(l, '123456'),
  verification: (l) => verificationMail(l, 'ann@example.org', '12345678', 30),
  reset: (l) => resetMail(l, LINK),
  'recovery confirm': (l) => recoveryConfirmMail(l, LINK),
  'recovery changed': (l) => recoveryChangedMail(l, USER, 'n*w@example.org'),
  'recovery removed': (l) => recoveryChangedMail(l, USER, null),
  'password changed': (l) => securityMail(l, USER, 'password_changed', '203.0.113.7'),
  'passkey added': (l) => securityMail(l, USER, 'passkey_added', null),
  'two-factor on': (l) => securityMail(l, USER, 'totp_enabled', null),
  'two-factor off': (l) => securityMail(l, USER, 'totp_disabled', null),
  'signed out, reset': (l) => signedOutMail(l, USER, 'reset'),
  'signed out, password': (l) => signedOutMail(l, USER, 'password'),
  'signed out, revoked': (l) => signedOutMail(l, USER, 'revoked'),
  deletion: (l) => deletionMail(l, USER, new Date('2026-12-31T10:00:00Z')),
  'invite, a day': (l) => inviteMail(l, LINK, 1),
  'invite, a week': (l) => inviteMail(l, LINK, 7),
};

/** What a reader of the HTML sees, tags out and entities decoded. */
const seen = (html: string) =>
  html
    .slice(html.indexOf('<body'))
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const words = (s: string) =>
  s
    .replace(/[\s ]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== ':');

describe.each(MAIL_LANGUAGES)('mails in %s', (lang) => {
  it('read as reviewed', async () => {
    const all = Object.entries(MAILS)
      .map(([name, make]) => {
        const m = make(lang);
        return `=== ${name}\n${m.subject}\n---\n${m.text}\n`;
      })
      .join('\n');
    await expect(all).toMatchFileSnapshot(`./fixtures/mails.${lang}.txt`);
  });

  it.each(Object.keys(MAILS))('%s: the HTML says what the text says, and fetches nothing', (name) => {
    const m = (MAILS[name] as (l: MailLanguage) => RenderedMail)(lang);
    expect(m.subject).not.toMatch(/[\r\n]/);
    // A button carries no colon: the text puts one before the address.
    const plain = (s: string) => words(s).map((w) => w.replace(/:$/, ''));
    expect(plain(seen(m.html))).toEqual(plain(m.text));
    expect(m.html).toContain(`<html lang="${lang}">`);
    expect(m.html).not.toMatch(/<img|<script|<link|src=|url\(|@import/i);
    for (const [, href] of m.html.matchAll(/href="([^"]*)"/g))
      expect(href?.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))).toBe(LINK);
    expect(m.html).not.toContain('<b>');
  });

  it.each(Object.keys(MAILS))('%s: is translated', (name) => {
    const make = MAILS[name] as (l: MailLanguage) => RenderedMail;
    for (const other of MAIL_LANGUAGES) {
      if (other === lang) continue;
      expect(make(lang).subject).not.toBe(make(other).subject);
      const theirs = new Set(make(other).text.split('\n\n'));
      expect(
        make(lang)
          .text.split('\n\n')
          .filter((p) => theirs.has(p) && p.length > 20),
      ).toEqual([]);
    }
  });

  it('puts a code first, where it can be copied', () => {
    expect(signInCodeMail(lang, '123456').text.split('\n')[0]).toMatch(/: 123456$/);
    expect(signInCodeMail(lang, '123456').html).toContain('>123456</td>');
    const v = verificationMail(lang, 'ann@example.org', '12345678', 30);
    expect(v.subject).toMatch(/: 12345678$/);
    expect(v.text.split('\n')[0]).toMatch(/: 12345678$/);
    expect(verificationCodeIn(v.text)).toBe('12345678');
    expect(verificationCodeIn(v.text.replaceAll('\n', '\r\n'))).toBe('12345678');
  });

  it('names no account to somebody who may be a stranger', () => {
    for (const m of [recoveryConfirmMail(lang, LINK), verificationMail(lang, 'a@b.example', '12345678', 30)])
      expect(m.text).not.toContain(USER);
    expect(pageTexts(lang).invalid.text).toBeTruthy();
  });
});

it('still reads the code of a mail sent before the translation', () => {
  expect(verificationCodeIn('Someone asked to use a@b.example in Plimail.\n\nCode: 87654321\n\nIt is')).toBe(
    '87654321',
  );
  expect(verificationCodeIn('call 12345678 now')).toBeNull();
  expect(verificationCodeIn(null)).toBeNull();
});
