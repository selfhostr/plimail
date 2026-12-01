// The synthetic corpus (test/corpus/*.eml: hostile HTML, broken MIME, many charsets; no real mail),
// with what must hold whatever the old backend did: parsing never throws, and no sanitized body
// keeps anything that could run script.
import { describe, expect, it } from 'vitest';
import { parseHeadersOnly, parseMessage } from '../src/parse/index.ts';
import { sanitizeEmail } from '../src/sanitize/index.ts';
import { corpusFiles, readCorpus } from './compare.ts';
import { scriptProblems } from './security.ts';

describe('corpus', () => {
  it('has the hard cases', () => {
    expect(corpusFiles.length).toBeGreaterThanOrEqual(60);
  });

  it.each(corpusFiles)('%s parses and sanitizes to markup that runs no script', async (file) => {
    const raw = readCorpus(file);
    expect(() => parseHeadersOnly(raw)).not.toThrow();
    const parsed = await parseMessage(raw);
    if (parsed.html) {
      const html = sanitizeEmail(parsed.html, { onWarning: () => {} });
      expect(scriptProblems(html)).toEqual([]);
    }
  });

  // So that a sanitizer letting everything through could not pass the test above.
  it.each([
    'html-script-handlers.eml',
    'html-javascript-urls.eml',
    'html-css-expression.eml',
    'html-svg.eml',
    'html-mathml.eml',
    'html-forms.eml',
    'html-meta-base-link.eml',
    'html-iframe-object-embed.eml',
    'html-attribute-breakouts.eml',
  ])('%s is hostile before sanitizing', async (file) => {
    const parsed = await parseMessage(readCorpus(file));
    expect(scriptProblems(parsed.html ?? '')).not.toEqual([]);
  });

  it('the security check sees what it must reject', () => {
    expect(
      scriptProblems(
        '<p onclick="x()">a</p><a href=" jav&#x09;ascript:alert(1)">b</a><svg></svg><img src="data:text/html,x">' +
          '<img src="data:image/svg+xml;base64,PHN2Zz4=">' +
          '<div style="width:expression(1)"></div>',
      ),
    ).toEqual([
      'onclick on <p>',
      'javascript: in href of <a>',
      '<svg>',
      'data: in src of <img>',
      'script in the style of <div>',
    ]);
  });
});
