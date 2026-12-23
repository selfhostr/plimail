import { describe, expect, it } from 'vitest';
import { typedPassword } from '../settings/accounts/useAccountForm.ts';
import { t } from '../strings.ts';
import { helpProviderOf, portHint } from './providerHelp.ts';

describe('helpProviderOf', () => {
  it.each([
    ['a@gmail.com', 'google'],
    ['a@googlemail.com', 'google'],
    ['a@icloud.com', 'icloud'],
    ['a@proton.me', 'proton'],
    ['a@pm.me', 'proton'],
    ['a@yahoo.fr', 'yahoo'],
  ])('%s is %s', (email, provider) => expect(helpProviderOf(email)).toBe(provider));

  it('knows no help for an own domain or an unfinished address', () => {
    expect(helpProviderOf('a@exemple.ch')).toBeNull();
    expect(helpProviderOf('a@')).toBeNull();
    expect(helpProviderOf('gmail.com')).toBeNull();
    // Microsoft takes no password at all: there is none to help with.
    expect(helpProviderOf('a@outlook.fr')).toBeNull();
    // A company's domain at Google.
    expect(helpProviderOf('a@exemple.ch', 'google')).toBe('google');
    expect(helpProviderOf('a@exemple.ch', 'imap')).toBeNull();
  });

  it('gives each provider at least one step, over https', () => {
    for (const p of ['google', 'icloud', 'proton', 'yahoo'] as const) {
      const { links } = t.providerHelp[p];
      expect(links.length).toBeGreaterThan(0);
      for (const [, href] of links) expect(href.startsWith('https://')).toBe(true);
    }
  });
});

describe('typedPassword', () => {
  it('takes the spaces out of an app password of Google, and of nothing else', () => {
    expect(typedPassword(' abcd efgh ijkl mnop ', 'imap.gmail.com')).toBe('abcdefghijklmnop');
    expect(typedPassword('my own pass word', 'imap.gmail.com')).toBe('my own pass word');
    expect(typedPassword('abcd efgh ijkl mnop', 'imap.exemple.ch')).toBe('abcd efgh ijkl mnop');
  });
});

describe('portHint', () => {
  it('flags the usual mismatches and only them', () => {
    expect(portHint('imap', '143', 'SSL')).toMatch(/143.*STARTTLS/);
    expect(portHint('imap', '993', 'STARTTLS')).toMatch(/993.*SSL/);
    expect(portHint('smtp', '587', 'SSL')).toMatch(/587.*STARTTLS/);
    expect(portHint('smtp', '465', 'STARTTLS')).toMatch(/465.*SSL/);
    expect(portHint('imap', '993', 'SSL')).toBeNull();
    expect(portHint('imap', '1143', 'STARTTLS')).toBeNull();
  });
});
