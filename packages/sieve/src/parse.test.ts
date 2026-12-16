import { describe, expect, it } from 'vitest';
import { generateScript, requiredExtensions } from './generate.ts';
import {
  CONDITION_FIELDS,
  OPERATORS,
  type SieveAction,
  type SieveCondition,
  type SieveFilters,
  type SieveRule,
  validateFilters,
} from './model.ts';
import { parseScript, readScript } from './parse.ts';

const ALL = ['fileinto', 'imap4flags', 'copy', 'vacation', 'date', 'relational'];

// a small seeded generator, so a failure can be replayed
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const PIECES = [
  'a',
  'Z',
  ' ',
  '"',
  '\\',
  '*',
  '?',
  '#',
  ';',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
  ',',
  'é',
  '日',
  '😀',
  '/*',
  '*/',
  'text:',
  '.',
];

function randomFilters(seed: number): SieveFilters {
  const r = rng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
  const text = () => {
    let s = '';
    const n = 1 + Math.floor(r() * 12);
    for (let i = 0; i < n; i++) s += pick(PIECES);
    return s.trim() || 'x';
  };
  const condition = (): SieveCondition => {
    const field = pick(CONDITION_FIELDS);
    const c: SieveCondition = { field, operator: pick(OPERATORS), value: text() };
    if (field === 'header') c.headerName = pick(['x-spam', 'list-id', 'x-"odd\\name', 'reply-to']);
    return c;
  };
  const action = (): SieveAction =>
    pick<SieveAction>([
      { type: 'fileinto', folder: text() },
      { type: 'addflag', flag: pick(['\\Seen', '\\Flagged', '$Label1']) },
      { type: 'discard' },
      { type: 'redirect', address: 'a.b+c@example.org', copy: r() < 0.5 },
    ]);
  const rule = (): SieveRule => ({
    name: r() < 0.3 ? '' : text(),
    logic: r() < 0.5 ? 'all' : 'any',
    conditions: Array.from({ length: 1 + Math.floor(r() * 3) }, condition),
    actions: Array.from({ length: 1 + Math.floor(r() * 3) }, action),
    stop: r() < 0.5,
  });
  const vacation =
    r() < 0.3
      ? null
      : {
          enabled: r() < 0.5,
          subject: r() < 0.3 ? '' : text(),
          body: `${text()}\n\t\n${text()}\n.\n..`,
          start: r() < 0.5 ? '2026-12-20' : null,
          end: r() < 0.5 ? '2027-01-03' : null,
          days: 1 + Math.floor(r() * 30),
          addresses: r() < 0.5 ? [] : ['me@example.org', 'alias@example.org'],
        };
  const checked = validateFilters({ rules: Array.from({ length: Math.floor(r() * 5) }, rule), vacation });
  if (!checked.ok) throw new Error(`seed ${seed}: ${checked.error}`);
  return checked.value;
}

describe('parseScript / readScript', () => {
  it('reads back exactly what was generated, for hostile text in every field', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const filters = randomFilters(seed);
      const script = generateScript(filters, { extensions: ALL });
      expect(parseScript(script), `seed ${seed}`).toEqual(filters);
      expect(readScript(script), `seed ${seed}`).toEqual({ status: 'managed', filters });
      // and the minimal set of extensions is enough to write it again, identically
      expect(generateScript(filters, { extensions: requiredExtensions(filters) })).toBe(script);
    }
  });

  it('reads back the include and mailbox forms (return, fileinto :create) as managed', () => {
    const more = [...ALL, 'include', 'mailbox'];
    for (let seed = 1; seed <= 100; seed++) {
      const filters = randomFilters(seed);
      const script = generateScript(filters, { extensions: more });
      expect(readScript(script), `seed ${seed}`).toEqual({ status: 'managed', filters });
      expect(generateScript(filters, { extensions: requiredExtensions(filters, more) })).toBe(script);
    }
    const one = {
      rules: [
        {
          name: 'a',
          logic: 'all' as const,
          conditions: [{ field: 'subject' as const, operator: 'equals' as const, value: 'x' }],
          actions: [{ type: 'fileinto' as const, folder: 'News' }],
          stop: true,
        },
      ],
      vacation: null,
    };
    const script = generateScript(one, { extensions: more });
    // a form Plimail never mixes still counts as an edit
    expect(readScript(script.replace('return;', 'stop;')).status).toBe('edited');
    expect(readScript(script.replace(':create ', '')).status).toBe('edited');
    // a script written before (stop, no :create) stays managed on such a server
    expect(readScript(generateScript(one, { extensions: ALL })).status).toBe('managed');
  });

  it('reads an empty set of filters', () => {
    const script = generateScript({ rules: [], vacation: null }, { extensions: [] });
    expect(readScript(script)).toEqual({ status: 'managed', filters: { rules: [], vacation: null } });
  });

  it('calls any change by hand an edit, and still reads the rules when it can', () => {
    const filters = randomFilters(7);
    const script = generateScript(filters, { extensions: ALL });
    expect(readScript(script.replace('\r\n\r\n', '\r\n\r\n# mine\r\n'))).toEqual({
      status: 'edited',
      filters,
    });
    expect(readScript(script.replaceAll('\r\n', '\n'))).toEqual({ status: 'edited', filters });
    expect(readScript(`${script}keep;\r\n`)).toEqual({ status: 'edited', filters: null });
    expect(readScript(`${script}if true { keep; }\r\n`)).toEqual({ status: 'edited', filters: null });
    expect(
      readScript('require "fileinto";\r\nif header :regex "subject" "a+" { fileinto "x"; }\r\n'),
    ).toEqual({
      status: 'edited',
      filters: null,
    });
    expect(readScript('if allof (header :matches "subject" "a*b") { discard; }\r\n').status).toBe('edited');
  });

  it('says absent for no script', () => {
    expect(readScript(null)).toEqual({ status: 'absent', filters: null });
  });

  it("reads the old backend's script and hands back its rules in the old form", () => {
    const meta = Buffer.from(
      JSON.stringify({
        v: 1,
        rules: [{ field: 'from', contains: 'boss@example.org', action: 'move', folder: 'Work/Boss' }],
        vacation: {
          enabled: true,
          subject: '',
          body: 'Away',
          start: null,
          end: null,
          days: 7,
          addresses: [],
        },
      }),
    ).toString('base64');
    const legacy = `# Server filters written by Plimail.\r\n# plimail-meta: ${meta}\r\nrequire ["fileinto"];\r\n\r\nif header :contains "from" "boss@example.org" {\r\n  fileinto "Work/Boss";\r\n  stop;\r\n}\r\n`;
    expect(readScript(legacy)).toEqual({
      status: 'legacy',
      filters: {
        rules: [],
        vacation: {
          enabled: true,
          subject: '',
          body: 'Away',
          start: null,
          end: null,
          days: 7,
          addresses: [],
        },
      },
      legacyRules: [{ field: 'from', contains: 'boss@example.org', action: 'move', folder: 'Work/Boss' }],
    });
  });
});
