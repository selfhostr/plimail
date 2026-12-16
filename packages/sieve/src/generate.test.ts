import { describe, expect, it } from 'vitest';
import {
  generateScript,
  matchLiteral,
  requiredExtensions,
  SieveScriptError,
  sieveString,
} from './generate.ts';
import { lex } from './lexer.ts';
import type { SieveFilters } from './model.ts';

const ALL = ['fileinto', 'imap4flags', 'copy', 'vacation', 'date', 'relational'];

describe('sieveString', () => {
  it('escapes quotes and backslashes so user text cannot end the string', () => {
    const evil = 'x" { discard; } if true { redirect "a@evil.test';
    const out = sieveString(evil);
    expect(out).toBe('"x\\" { discard; } if true { redirect \\"a@evil.test"');
    expect(lex(out)).toEqual([{ type: 'string', start: 0, end: out.length, value: evil }]);
    expect(sieveString('a\\')).toBe('"a\\\\"');
    expect(lex(sieveString('a\\'))[0]).toMatchObject({ type: 'string', value: 'a\\' });
  });

  it('writes line breaks as CRLF inside the string', () => {
    expect(sieveString('a\nb\r\nc')).toBe('"a\r\nb\r\nc"');
  });

  it('escapes the wildcards of a :matches pattern', () => {
    expect(matchLiteral('a*b?c\\d')).toBe('a\\*b\\?c\\\\d');
  });
});

describe('generateScript', () => {
  const filters: SieveFilters = {
    rules: [
      {
        name: 'Boss',
        logic: 'any',
        conditions: [
          { field: 'from', operator: 'contains', value: 'boss@example.org' },
          { field: 'recipient', operator: 'not_contains', value: 'list' },
          { field: 'to', operator: 'equals', value: 'me@example.org' },
          { field: 'subject', operator: 'starts_with', value: '[a*]' },
          { field: 'header', operator: 'ends_with', value: 'yes', headerName: 'x-spam' },
        ],
        actions: [
          { type: 'addflag', flag: '\\Seen' },
          { type: 'redirect', address: 'a@b.cd', copy: true },
          { type: 'fileinto', folder: 'Work/Boss' },
        ],
        stop: true,
      },
      {
        name: '',
        logic: 'all',
        conditions: [{ field: 'subject', operator: 'equals', value: 'x' }],
        actions: [{ type: 'discard' }],
        stop: false,
      },
    ],
    vacation: {
      enabled: true,
      subject: 'Away',
      body: 'Back on Monday.\nRegards',
      start: '2026-12-20',
      end: null,
      days: 7,
      addresses: ['me@example.org'],
    },
  };

  it('writes the reply first, then each rule with its name, tests and actions', () => {
    expect(generateScript(filters, { extensions: ALL })).toBe(
      [
        '# Plimail filters. Plimail writes this script and replaces it each time they are saved there.',
        'require ["copy", "date", "fileinto", "imap4flags", "relational", "vacation"];',
        '',
        '# vacation',
        'if currentdate :value "ge" "date" "2026-12-20" {',
        '  vacation :days 7 :subject "Away" :addresses ["me@example.org"] "Back on Monday.\r\nRegards";',
        '}',
        '',
        '# rule "Boss"',
        'if anyof (header :contains "from" "boss@example.org", not header :contains ["to", "cc"] "list", ' +
          'address :is "to" "me@example.org", header :matches "subject" "[a\\\\*]*", header :matches "x-spam" "*yes") {',
        '  addflag "\\\\Seen";',
        '  redirect :copy "a@b.cd";',
        '  fileinto "Work/Boss";',
        '  stop;',
        '}',
        '',
        '# rule ""',
        'if allof (header :is "subject" "x") {',
        '  discard;',
        '}',
        '',
      ].join('\r\n'),
    );
  });

  it('keeps a reply that is off behind `false`', () => {
    const off = {
      rules: [],
      vacation: {
        ...(filters.vacation as NonNullable<SieveFilters['vacation']>),
        enabled: false,
        start: null,
      },
    };
    expect(generateScript(off, { extensions: ALL })).toContain('if false {\r\n  vacation :days 7');
    expect(requiredExtensions(off)).toEqual(['vacation']);
  });

  it('leaves a reply that is off out when the server has no vacation', () => {
    const off = {
      rules: [],
      vacation: {
        ...(filters.vacation as NonNullable<SieveFilters['vacation']>),
        enabled: false,
        start: null,
      },
    };
    expect(generateScript(off, { extensions: ['fileinto'] })).not.toContain('vacation');
    expect(requiredExtensions(off, ['fileinto'])).toEqual([]);
    // turned on, it still needs the extension
    expect(() =>
      generateScript({ ...off, vacation: { ...off.vacation, enabled: true } }, { extensions: [] }),
    ).toThrow(SieveScriptError);
  });

  it('uses return and fileinto :create when the server has include and mailbox', () => {
    const out = generateScript(filters, { extensions: [...ALL, 'include', 'mailbox'] });
    expect(out).toContain(
      'require ["copy", "date", "fileinto", "imap4flags", "include", "mailbox", "relational", "vacation"];',
    );
    expect(out).toContain('  fileinto :create "Work/Boss";\r\n  return;\r\n}');
    expect(out).not.toContain('stop;');
    expect(requiredExtensions(filters, [...ALL, 'INCLUDE'])).toContain('include');
    // no stopping rule, no fileinto: neither is required
    const plain = { rules: [filters.rules[1] as SieveFilters['rules'][number]], vacation: null };
    expect(requiredExtensions(plain, ['include', 'mailbox'])).toEqual([]);
  });

  it("refuses a rule with more redirects than the server's MAXREDIRECTS", () => {
    const two = {
      rules: [
        {
          ...(filters.rules[1] as SieveFilters['rules'][number]),
          name: 'fan',
          actions: [
            { type: 'redirect' as const, address: 'a@b.cd', copy: false },
            { type: 'redirect' as const, address: 'e@f.gh', copy: false },
          ],
        },
      ],
      vacation: null,
    };
    expect(() => generateScript(two, { extensions: [], maxRedirects: 1 })).toThrow(
      expect.objectContaining({ code: 'invalid' }),
    );
    expect(generateScript(two, { extensions: [], maxRedirects: 2 })).toContain('redirect "e@f.gh";');
    expect(generateScript(two, { extensions: [], maxRedirects: null })).toContain('redirect "e@f.gh";');
  });

  it('refuses what the server cannot run, naming the missing extensions', () => {
    const err = (() => {
      try {
        generateScript(filters, { extensions: ['fileinto', 'VACATION'] });
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(SieveScriptError);
    expect(err).toMatchObject({
      code: 'extension_missing',
      missing: ['copy', 'date', 'imap4flags', 'relational'],
    });
  });

  it('keeps hostile text inside its strings', () => {
    const evil = '"; discard; # \\" } if true { redirect "x@evil.test"; }';
    const script = generateScript(
      {
        rules: [
          {
            name: `${evil} */`,
            logic: 'all',
            conditions: [{ field: 'subject', operator: 'contains', value: evil }],
            actions: [{ type: 'fileinto', folder: evil }],
            stop: false,
          },
        ],
        vacation: null,
      },
      { extensions: ALL },
    );
    const words = lex(script)
      .filter((t) => t.type === 'word')
      .map((t) => (t as { value: string }).value);
    expect(words).toEqual(['require', 'if', 'allof', 'header', ':contains', 'fileinto']);
  });
});
