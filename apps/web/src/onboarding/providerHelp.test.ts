import { describe, expect, it } from 'vitest';
import { helpProviderOf, portHint, providerHelpOf } from './providerHelp.ts';

describe('helpProviderOf', () => {
  it.each([
    ['a@gmail.com', 'google'],
    ['a@googlemail.com', 'google'],
    ['a@outlook.fr', 'microsoft'],
    ['a@hotmail.com', 'microsoft'],
    ['a@icloud.com', 'icloud'],
    ['a@proton.me', 'proton'],
    ['a@pm.me', 'proton'],
    ['a@yahoo.fr', 'yahoo'],
  ])('%s is %s', (email, provider) => expect(helpProviderOf(email)).toBe(provider));

  it('knows no help for an own domain or an unfinished address', () => {
    expect(helpProviderOf('a@exemple.ch')).toBeNull();
    expect(helpProviderOf('a@')).toBeNull();
    expect(helpProviderOf('gmail.com')).toBeNull();
    expect(providerHelpOf('a@exemple.ch')).toBeNull();
  });

  it('gives each provider at least one help link over https', () => {
    for (const e of ['a@gmail.com', 'a@outlook.com', 'a@icloud.com', 'a@proton.me']) {
      const help = providerHelpOf(e);
      expect(help?.links.length).toBeGreaterThan(0);
      for (const [, href] of help?.links ?? []) expect(href.startsWith('https://')).toBe(true);
    }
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
