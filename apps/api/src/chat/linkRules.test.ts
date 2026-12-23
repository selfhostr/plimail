import { describe, expect, it } from 'vitest';
import { isPublicWebAddress, looksSecret, withoutTracking } from './linkRules.ts';

describe('looksSecret', () => {
  it.each([
    'https://app.example.com/reset-password?u=3',
    'https://app.example.com/password/reset/abc',
    'https://app.example.com/users/confirmEmail/12',
    'https://app.example.com/verify?x=1',
    'https://app.example.com/accept/12',
    'https://app.example.com/invite/AbC123',
    'https://app.example.com/join/team',
    'https://app.example.com/magic-link/9',
    'https://app.example.com/magic/link/x?token=1',
    'https://app.example.com/sign-in?next=/',
    'https://app.example.com/auth/callback',
    'https://login.example.com/',
    'https://accounts.google.com/ServiceLogin?x=1',
    'https://news.example.com/unsubscribe/5',
    'https://news.example.com/d%C3%A9sabonnement',
    'https://news.example.com/newsletter/abmelden',
    'https://example.com/mot-de-passe',
    'https://example.com/compte/mot-de-passe-oublie-client-web',
    'https://example.com/confirm-your-email-address',
    'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?token=1',
    'https://example.com/r%C3%A9initialiser',
    'https://example.com/?access_token=1',
    'https://example.com/x?code=123456',
    'https://example.com/x?email=ann%40example.com',
    'https://example.com/x?sig=ab',
    'https://example.com/i/3f0f5a36-6d0b-4c57-9b58-5dd9d6c5a0f1',
    'https://example.com/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
    'https://example.com/x?d=9f86d081884c7d659a2feaa0c55ad015',
    'https://example.com/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b',
  ])('refuses %s', (url) => expect(looksSecret(new URL(url))).toBe(true));

  it.each([
    'https://example.com/',
    'https://en.wikipedia.org/wiki/Zermatt',
    'https://example.com/blog/how-to-reset-your-router-at-home',
    'https://example.com/authors/ann',
    'https://example.com/presets/warm',
    'https://www.digitec.ch/fr/s1/product/apple-iphone-15-pro-256-go-titane-naturel-610-38600000',
    'https://github.com/nodejs/node/commit/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b',
    'https://www.linkedin.com/posts/ann_activity-7123456789012345678-AbCd',
    'https://example.com/a?utm_source=x&fbclid=IwAR0aaaaaaaaaaaa1111111111bbbbbbbb',
    'https://example.com/search?q=velo&page=2',
    'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=0a1b2c3d4e5f6a7b',
  ])('reads %s', (url) => expect(looksSecret(new URL(url))).toBe(false));
});

describe('isPublicWebAddress', () => {
  const own = new Set(['mail.example.test']);
  it.each([
    'ftp://example.com/',
    'https://example.com:8443/',
    'http://example.com:22/',
    'https://ann:pw@example.com/',
    'https://ann@example.com/',
    'https://93.184.216.34/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[2606:4700::1111]/',
    'http://[::ffff:93.184.216.34]/',
    'http://localhost/',
    'http://postgres/',
    'https://mail.example.test/chat',
    'https://mail.example.test./chat',
    'https://MAIL.example.test/chat',
  ])('refuses %s', (url) => expect(isPublicWebAddress(new URL(url), own)).toBe(false));
  it.each([
    'https://example.com/',
    'http://example.com:80/',
    'https://example.com:443/a',
    'http://example.com:443/',
  ])('accepts %s', (url) => expect(isPublicWebAddress(new URL(url), own)).toBe(true));
});

it('drops the fragment and what only tracks the reader', () => {
  const url = new URL('https://example.com/a?id=3&utm_source=chat&si=AbC&gclid=1#part');
  expect(withoutTracking(url).href).toBe('https://example.com/a?id=3');
});
