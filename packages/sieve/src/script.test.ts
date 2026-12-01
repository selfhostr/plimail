import { describe, expect, it } from 'vitest';
import { lex, preludeEnd } from './lexer.ts';
import {
  buildSection,
  type ManagedState,
  readManaged,
  requiredExtensions,
  SieveScriptError,
  sieveString,
  type Vacation,
  validateRules,
  validateVacation,
  writeManaged,
} from './script.ts';

const ALL = ['fileinto', 'imap4flags', 'vacation', 'date', 'relational'];
const opts = { extensions: ALL, trashFolder: 'Trash' };

const vacation: Vacation = {
  enabled: true,
  subject: 'Away',
  body: 'Back on Monday.\nRegards',
  start: '2026-12-20',
  end: '2027-01-03',
  days: 7,
  addresses: ['me@example.org'],
};
const state: ManagedState = {
  rules: [
    { field: 'from', contains: 'boss@example.org', action: 'move', folder: 'Work/Boss' },
    { field: 'subject', contains: '[list]', action: 'markRead' },
    { field: 'recipient', contains: 'spam', action: 'delete' },
    { field: 'from', contains: 'x@example.org', action: 'redirect', address: 'y@example.org' },
  ],
  vacation,
};

const USER_HEAD = 'require ["envelope", "fileinto"];  # mine\r\n';
const USER_TAIL = [
  '',
  '# my own rules, hand written',
  'if envelope :is "from" "a@b.c" {',
  '  fileinto "Mine";',
  '}',
  'if header :contains "subject" "# END PLIMAIL" { keep; }',
  '/* a bracket comment',
  '# BEGIN PLIMAIL inside a comment */',
  'keep;',
  '',
].join('\r\n');
const USER = USER_HEAD + USER_TAIL;

describe('sieveString', () => {
  it('escapes quotes and backslashes so user text cannot end the string', () => {
    const evil = 'x" { discard; } if true { redirect "a@evil.test';
    const out = sieveString(evil);
    expect(out).toBe('"x\\" { discard; } if true { redirect \\"a@evil.test"');
    const tokens = lex(out);
    expect(tokens).toEqual([{ type: 'string', start: 0, end: out.length, value: evil }]);
    expect(sieveString('a\\')).toBe('"a\\\\"');
    expect(lex(sieveString('a\\'))[0]).toMatchObject({ type: 'string', value: 'a\\' });
  });

  it('writes line breaks as CRLF inside the string', () => {
    expect(sieveString('a\nb\r\nc')).toBe('"a\r\nb\r\nc"');
  });
});

describe('validateRules / validateVacation', () => {
  it('refuses control characters, line breaks and bad addresses in one-line fields', () => {
    expect(validateRules([{ field: 'subject', contains: 'a\r\nb', action: 'markRead' }])).toMatchObject({
      ok: false,
      index: 0,
    });
    expect(validateRules([{ field: 'from', contains: 'a', action: 'move', folder: 'X\nY' }]).ok).toBe(false);
    expect(validateRules([{ field: 'from', contains: 'a', action: 'redirect', address: 'a@b.c"' }]).ok).toBe(
      false,
    );
    expect(validateRules([{ field: 'body', contains: 'a', action: 'markRead' }]).ok).toBe(false);
    expect(validateRules([{ field: 'from', contains: '  a  ', action: 'markRead', extra: 1 }])).toEqual({
      ok: true,
      value: [{ field: 'from', contains: 'a', action: 'markRead' }],
    });
  });

  it('checks the reply: dates, days, message, addresses', () => {
    expect(validateVacation({ enabled: true, body: '' }).ok).toBe(false);
    expect(validateVacation({ enabled: false, body: '' })).toMatchObject({ ok: true, value: { days: 7 } });
    expect(validateVacation({ enabled: true, body: 'x', start: '2026-02-30' }).ok).toBe(false);
    expect(validateVacation({ enabled: true, body: 'x', start: '2026-03-02', end: '2026-03-01' }).ok).toBe(
      false,
    );
    expect(validateVacation({ enabled: true, body: 'x', days: 31 }).ok).toBe(false);
    expect(validateVacation({ enabled: true, body: 'x', subject: 'a\nb' }).ok).toBe(false);
    expect(validateVacation({ enabled: true, body: 'x\u0007' }).ok).toBe(false);
    expect(
      validateVacation({ enabled: true, body: 'a\r\n\tb', addresses: ['a@b.c', 'a@b.c'] }),
    ).toMatchObject({
      ok: true,
      value: { body: 'a\n\tb', addresses: ['a@b.c'] },
    });
  });
});

describe('buildSection', () => {
  it('generates the reply before the rules, with the extensions they need', () => {
    const s = buildSection(state, opts);
    expect(s).toContain('require ["date", "fileinto", "imap4flags", "relational", "vacation"];');
    expect(s.indexOf('vacation :days 7')).toBeLessThan(s.indexOf('if header'));
    expect(s).toContain(
      'allof (currentdate :value "ge" "date" "2026-12-20", currentdate :value "le" "date" "2027-01-03")',
    );
    expect(s).toContain('if header :contains ["to", "cc"] "spam" {\r\n  fileinto "Trash";\r\n  stop;\r\n}');
    expect(s).toContain('addflag "\\\\Seen";');
    expect(s).toContain('"Back on Monday.\r\nRegards"');
    expect(s.endsWith('# END PLIMAIL\r\n')).toBe(true);
  });

  it('refuses what the server cannot run', () => {
    expect(() => buildSection(state, { extensions: ['fileinto'], trashFolder: 'Trash' })).toThrow(
      SieveScriptError,
    );
    expect(() => buildSection(state, { extensions: ALL })).toThrow(/Trash/);
    expect(requiredExtensions({ rules: [], vacation: { ...vacation, enabled: false } })).toEqual([]);
  });

  it('keeps an injected rule text inside its string', () => {
    const evil: ManagedState = {
      rules: [{ field: 'subject', contains: '"; } discard; if true { "', action: 'markRead' }],
      vacation: { ...vacation, start: null, end: null, body: 'Hi\n# END PLIMAIL\n"; discard; "\n.' },
    };
    const script = writeManaged(null, evil, opts);
    // the only top-level commands are the ones Plimail wrote: no "discard" word outside strings
    const words = lex(script)
      .filter((t) => t.type === 'word')
      .map((t) => (t.type === 'word' ? t.value : ''));
    expect(words).not.toContain('discard');
    expect(readManaged(script)).toMatchObject({ status: 'managed', state: evil });
  });
});

describe('readManaged / writeManaged', () => {
  it('round-trips the state', () => {
    const script = writeManaged(null, state, opts);
    expect(readManaged(script)).toEqual({ status: 'managed', state, range: [0, script.length] });
  });

  it('inserts its section after the user requires and keeps every other byte', () => {
    const script = writeManaged(USER, state, opts);
    expect(script.startsWith(USER_HEAD)).toBe(true);
    expect(script.endsWith(USER_TAIL)).toBe(true);
    const read = readManaged(script);
    expect(read.status).toBe('managed');
    expect(read.state).toEqual(state);
  });

  it('replaces only its own section on the next save, and removes it when emptied', () => {
    const first = writeManaged(USER, state, opts);
    const second = writeManaged(first, { rules: [], vacation: { ...vacation, enabled: false } }, opts);
    expect(second.startsWith(USER_HEAD)).toBe(true);
    expect(second.endsWith(USER_TAIL)).toBe(true);
    expect(second).not.toContain('vacation :days');
    expect(readManaged(second).state?.vacation?.body).toBe(vacation.body);
    expect(writeManaged(second, { rules: [], vacation: null }, opts)).toBe(USER);
  });

  it('accepts CRLF turned into LF by an editor', () => {
    const script = writeManaged(USER, state, opts).replace(/\r\n/g, '\n');
    expect(readManaged(script).status).toBe('managed');
  });

  it('notices a section edited by hand and replaces it only with force', () => {
    const script = writeManaged(USER, state, opts).replace('stop;', 'keep;');
    const read = readManaged(script);
    expect(read.status).toBe('edited');
    expect(read.state).toEqual(state);
    expect(() => writeManaged(script, state, opts)).toThrow(
      expect.objectContaining({ code: 'managed_edited' }),
    );
    const forced = writeManaged(script, state, { ...opts, force: true });
    expect(readManaged(forced).status).toBe('managed');
    expect(forced.endsWith(USER_TAIL)).toBe(true);
  });

  it('refuses to write when the END marker is gone', () => {
    const script = writeManaged(USER, state, opts).replace('# END PLIMAIL', '# end');
    expect(readManaged(script).status).toBe('broken');
    expect(() => writeManaged(script, state, { ...opts, force: true })).toThrow(
      expect.objectContaining({ code: 'managed_broken' }),
    );
  });

  it('ignores markers inside strings and bracket comments', () => {
    expect(readManaged(USER).status).toBe('absent');
  });

  it('reads a script written by the old backend and replaces it whole', () => {
    const meta = Buffer.from(JSON.stringify({ v: 1, rules: [state.rules[0]], vacation: null })).toString(
      'base64',
    );
    const legacy = `# Server filters written by Plimail.\r\n# plimail-meta: ${meta}\r\nrequire ["fileinto"];\r\n\r\nif header :contains "from" "boss@example.org" {\r\n  fileinto "Work/Boss";\r\n  stop;\r\n}\r\n`;
    expect(readManaged(legacy)).toMatchObject({
      status: 'legacy',
      state: { rules: [state.rules[0]], vacation: null },
    });
    const next = writeManaged(legacy, state, opts);
    expect(next).not.toContain('Server filters written by Plimail.');
    expect(readManaged(next).status).toBe('managed');
  });
});

describe('preludeEnd', () => {
  it('stops at the first command that is not require', () => {
    expect(preludeEnd('# hi\r\nrequire "a";\r\nrequire ["b", "c"]; # x\r\nkeep;\r\n')).toBe(
      '# hi\r\nrequire "a";\r\nrequire ["b", "c"]; # x\r\n'.length,
    );
    expect(preludeEnd('keep;\r\n')).toBe(0);
    expect(preludeEnd('require "a"; keep;')).toBe('require "a";'.length);
  });

  it('puts a section after a same-line require on its own line', () => {
    const out = writeManaged(
      'require "a"; keep;',
      { rules: [], vacation: { ...vacation, enabled: false } },
      opts,
    );
    expect(out.startsWith('require "a";\r\n# BEGIN PLIMAIL ')).toBe(true);
    expect(out.endsWith('# END PLIMAIL\r\n keep;')).toBe(true);
  });
});
