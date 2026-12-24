import { describe, expect, it } from 'vitest';
import { analyzeLink, decodePunycode, isLookalike, registrable, shownDomain, toUnicode } from './links.ts';

const reasons = (href: string, text: string) => analyzeLink(href, text)?.reasons;

describe('punycode', () => {
  it('decodes the RFC 3492 samples and known look-alikes', () => {
    expect(decodePunycode('mller-kva')).toBe('müller');
    expect(decodePunycode('pple-43d')).toBe('аpple');
    expect(decodePunycode('80ak6aa92e')).toBe('аррӏе');
    // RFC 3492 7.1 (L): Japanese
    expect(decodePunycode('3B-ww4c5e180e575a65lsy2b')).toBe('3年B組金八先生');
    expect(toUnicode('xn--pypal-4ve.com')).toBe('pаypal.com');
    expect(toUnicode('www.example.org')).toBe('www.example.org');
  });

  it('leaves a label that is not punycode as it is', () => {
    expect(decodePunycode('ab!c')).toBeNull();
    expect(toUnicode('xn--!!.com')).toBe('xn--!!.com');
  });
});

describe('look-alike domains', () => {
  it('flags mixed alphabets and letters that only look Latin', () => {
    expect(isLookalike('pаypal.com')).toBe(true); // Cyrillic а
    expect(isLookalike('аррӏе.com')).toBe(true); // all Cyrillic, every letter Latin-looking
    expect(isLookalike('ɡoogle.com')).toBe(true); // Latin script small g
    expect(isLookalike('paypaı.com')).toBe(true); // dotless i
    expect(isLookalike('gοοgle.com')).toBe(true); // Greek omicrons
  });

  it('leaves alone plain names, accented Latin and names in one other alphabet', () => {
    expect(isLookalike('example.com')).toBe(false);
    expect(isLookalike('müller.de')).toBe(false);
    expect(isLookalike('zürich-uni.ch')).toBe(false);
    expect(isLookalike('пример.рф')).toBe(false);
    expect(isLookalike('яндекс.рф')).toBe(false);
    expect(isLookalike('中文.com')).toBe(false);
  });
});

describe('the domain a link shows', () => {
  it('reads a URL, a bare domain or an address as the whole text', () => {
    expect(shownDomain('https://www.paypal.com/signin')).toBe('www.paypal.com');
    expect(shownDomain('www.paypal.com')).toBe('www.paypal.com');
    expect(shownDomain('PayPal.com.')).toBe('paypal.com');
    expect(shownDomain('<support@paypal.com>')).toBe('paypal.com');
    expect(shownDomain('pаypal.com')).toBe('xn--pypal-4ve.com');
  });

  it('sees no domain in words, versions or file names', () => {
    expect(shownDomain('Cliquez ici')).toBeNull();
    expect(shownDomain('Se connecter')).toBeNull();
    expect(shownDomain('v1.2')).toBeNull();
    expect(shownDomain('')).toBeNull();
  });

  it('is not fooled by invisible or direction characters', () => {
    for (const c of ['\u200b', '\u00ad', '\u034f', '\ufe0f', '\u2800', '\u061c', '\u{e0061}'])
      expect(shownDomain(`pay${c}pal.com${c}`), c.codePointAt(0)?.toString(16)).toBe('paypal.com');
    expect(shownDomain('www\u2024paypal\u2024com')).toBe('www.paypal.com');
    expect(shownDomain('ｐａｙｐａｌ．ｃｏｍ')).toBe('paypal.com');
  });

  it('finds an address among other words, and a domain with a note beside it', () => {
    expect(shownDomain('https://www.paypal.com/login (secure)')).toBe('www.paypal.com');
    expect(shownDomain('Ouvrir www.paypal.com maintenant')).toBe('www.paypal.com');
    expect(shownDomain('paypal.com (secure)')).toBe('paypal.com');
    expect(shownDomain('→ paypal.com')).toBe('paypal.com');
  });

  it('takes a name that is written like a domain in a sentence for words', () => {
    expect(shownDomain('Voir l’offre sur shop.ch')).toBeNull();
    expect(shownDomain('Télécharger rapport.pdf maintenant')).toBeNull();
    expect(shownDomain('Bonjour.Voici la suite')).toBeNull();
  });
});

describe('registrable domain', () => {
  it('keeps the last two labels, three under a country second level', () => {
    expect(registrable('www.paypal.com')).toBe('paypal.com');
    expect(registrable('a.b.example.co.uk')).toBe('example.co.uk');
    expect(registrable('shop.example.com.au')).toBe('example.com.au');
    expect(registrable('example.ch')).toBe('example.ch');
  });
});

describe('analyzeLink', () => {
  it('says nothing about an honest link', () => {
    expect(reasons('https://www.paypal.com/fr/help', 'www.paypal.com')).toEqual([]);
    expect(reasons('https://paypal.com/x', 'https://www.paypal.com')).toEqual([]);
    expect(reasons('https://example.org/a', 'Lire la suite')).toEqual([]);
    expect(reasons('mailto:ann@example.org', 'ann@example.org')).toEqual([]);
  });

  it('flags text that shows one domain over a link to another (classic phishing)', () => {
    expect(reasons('https://paypa1-secure.test/login', 'https://www.paypal.com/signin')).toEqual([
      'mismatch',
    ]);
    expect(reasons('https://paypal.com.evil.test/', 'paypal.com')).toEqual(['mismatch']);
    expect(reasons('https://evil.test/', 'support@paypal.com')).toEqual(['mismatch']);
    expect(reasons('mailto:help@evil.test', 'help@paypal.com')).toEqual(['mismatch']);
  });

  it('flags a look-alike target, shown in both forms', () => {
    const link = analyzeLink('https://pаypal.com/verify', 'Vérifier');
    expect(link?.host).toBe('xn--pypal-4ve.com');
    expect(link?.displayHost).toBe('pаypal.com');
    expect(link?.reasons).toEqual(['lookalike']);
    // The text writes the same look-alike: no mismatch, still a look-alike.
    expect(reasons('https://xn--pypal-4ve.com/', 'pаypal.com')).toEqual(['lookalike']);
  });

  it('flags a name hidden before an @ and a bare IP address', () => {
    const link = analyzeLink('https://www.paypal.com@203.0.113.7/confirm', 'Se connecter');
    expect(link?.host).toBe('203.0.113.7');
    expect(link?.reasons).toEqual(['userinfo', 'ip']);
  });

  it('reads a mail link whose address does not decode', () => {
    expect(analyzeLink('mailto:100%zz', 'write')).toBeNull();
    expect(analyzeLink('mailto:a%zz@b.example', 'write')?.host).toBe('b.example');
    expect(reasons('mailto:a%@evil.test', 'help@paypal.com')).toEqual(['mismatch']);
  });

  it('opens nothing but web and mail links', () => {
    for (const href of [
      'javascript:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'vbscript:x',
      'not a url',
    ]) {
      expect(analyzeLink(href, 'x')).toBeNull();
    }
  });
});
