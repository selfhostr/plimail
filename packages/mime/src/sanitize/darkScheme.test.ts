import { describe, expect, it } from 'vitest';
import { splitDarkScheme, withoutDarkScheme } from './darkScheme.ts';
import { sanitizeEmail } from './email.ts';

const clean = (html: string) => sanitizeEmail(html, { onWarning: () => {} });
const DARK = '<style data-mf-dark-scheme media="not all">';

describe('the sender’s dark design, set aside at store time', () => {
  it('moves dark @media blocks into one switched-off style at the end, keeping other conditions', () => {
    const out = clean(
      '<style>@media screen and (max-width:600px){.c{width:100%}}.a{b:c}@media (prefers-color-scheme: dark) and (max-width: 600px){.a{b:d}}</style><p>x</p><style>@media screen and (prefers-color-scheme:dark){.b{color:#eee}}</style>',
    );
    expect(out).toBe(
      `<style>@media screen and (max-width:600px){.c{width:100%}}.a{b:c}</style><p>x</p><style></style>${DARK}@media (min-width: 0px) and (max-width: 600px){.a{b:d}}\n@media screen and (min-width: 0px){.b{color:#eee}}</style>`,
    );
  });

  it('removes Outlook dark rules, color-scheme and invert() everywhere, the moved CSS included', () => {
    expect(
      clean(
        '<style>a[href]{x:y}[data-ogsc] .h{color:#fff}img{filter:invert(1)}.k{color:red}:root{color-scheme:light dark}</style>',
      ),
    ).toBe('<style>a[href]{x:y}img{}.k{color:red}:root{}</style>');
    expect(
      clean(
        '<style>@media (prefers-color-scheme: dark){img{filter:invert(1)}[data-ogsc] .h{x:y}.k{color-scheme:dark;color:#fff}}</style>',
      ),
    ).toBe(`<style></style>${DARK}@media (min-width: 0px){img{}.k{color:#fff}}</style>`);
  });

  it('marks a message that asks to stay light, in a meta tag or its CSS, and keeps no dark CSS', () => {
    for (const html of [
      '<html><head><meta name="color-scheme" content="only light"></head><body><style>@media (prefers-color-scheme: dark){.a{b:d}}</style><p>z</p></body></html>',
      '<meta content="light only" name="supported-color-schemes"><p>z</p>',
      '<style>:root{color-scheme: light only}</style><p>z</p>',
    ]) {
      const out = clean(html);
      expect(out.startsWith('<!--mf-light-only-->'), html).toBe(true);
      expect(out, html).not.toContain('data-mf-dark-scheme');
    }
    expect(clean('<meta name="color-scheme" content="light dark"><p>z</p>')).toBe('<p>z</p>');
  });

  it('cannot be faked from an email’s own CSS', () => {
    const out = clean(
      '<p>secret</p><style>/* <style data-mf-dark-scheme media="not all"> */ p{color:red}</style>',
    );
    expect(splitDarkScheme(out)).toEqual({ html: out, darkCss: null, lightOnly: false });
  });
});

describe('splitDarkScheme', () => {
  it('reads the stored format back as its three parts', () => {
    expect(splitDarkScheme(`<p>x</p>${DARK}.a{b:c}</style>`)).toEqual({
      html: '<p>x</p>',
      darkCss: '.a{b:c}',
      lightOnly: false,
    });
    expect(splitDarkScheme('<!--mf-light-only--><p>x</p>')).toEqual({
      html: '<p>x</p>',
      darkCss: null,
      lightOnly: true,
    });
    expect(withoutDarkScheme(`<!--mf-light-only--><p>x</p>${DARK}.a{}</style>`)).toBe('<p>x</p>');
  });
});
