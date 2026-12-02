import { describe, expect, it } from 'vitest';
import { validateFilters, validateRule, validateVacation } from './model.ts';

const rule = (over: Record<string, unknown> = {}) => ({
  name: 'r',
  conditions: [{ field: 'subject', operator: 'contains', value: 'x' }],
  actions: [{ type: 'discard' }],
  ...over,
});

describe('validateRule', () => {
  it('puts a rule in canonical form', () => {
    expect(
      validateRule(
        rule({
          name: '  Boss ',
          logic: 'nope',
          conditions: [{ field: 'from', operator: 'equals', value: ' a@b.c ', extra: 1 }],
          actions: [
            { type: 'addflag', flag: '\\seen' },
            { type: 'redirect', address: 'x@y.zz' },
          ],
          stop: 'yes',
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        name: 'Boss',
        logic: 'all',
        conditions: [{ field: 'from', operator: 'equals', value: 'a@b.c' }],
        actions: [
          { type: 'addflag', flag: '\\Seen' },
          { type: 'redirect', address: 'x@y.zz', copy: false },
        ],
        stop: false,
      },
    });
  });

  it('writes a header condition that is really a field as that field', () => {
    const header = (headerName: string, operator: string) =>
      validateRule(rule({ conditions: [{ field: 'header', operator, value: 'v', headerName }] }));
    expect(header('Subject', 'equals')).toMatchObject({ value: { conditions: [{ field: 'subject' }] } });
    expect(header('FROM', 'contains')).toMatchObject({ value: { conditions: [{ field: 'from' }] } });
    // equals on From compares the address when it is the from field: kept as a header test
    expect(header('From', 'equals')).toMatchObject({
      value: { conditions: [{ field: 'header', headerName: 'from' }] },
    });
    expect(header('X-Spam', 'contains')).toMatchObject({
      value: { conditions: [{ field: 'header', headerName: 'x-spam' }] },
    });
  });

  it('refuses what the script could not hold safely', () => {
    const bad = [
      rule({ conditions: [] }),
      rule({ actions: [] }),
      rule({ name: 'a\nb' }),
      rule({ conditions: [{ field: 'body', operator: 'contains', value: 'x' }] }),
      rule({ conditions: [{ field: 'subject', operator: 'regex', value: 'x' }] }),
      rule({ conditions: [{ field: 'subject', operator: 'contains', value: '  ' }] }),
      rule({ conditions: [{ field: 'subject', operator: 'contains', value: 'a\r\nb' }] }),
      rule({ conditions: [{ field: 'header', operator: 'contains', value: 'x', headerName: 'a b' }] }),
      rule({ conditions: [{ field: 'header', operator: 'contains', value: 'x', headerName: 'a:b' }] }),
      rule({ actions: [{ type: 'fileinto', folder: 'X\nY' }] }),
      rule({ actions: [{ type: 'addflag', flag: '\\Seen \\Deleted' }] }),
      rule({ actions: [{ type: 'addflag', flag: '\\Deleted' }] }),
      rule({ actions: [{ type: 'redirect', address: 'a@b.c"' }] }),
      rule({ actions: [{ type: 'reject' }] }),
    ];
    for (const r of bad) expect(validateRule(r).ok, JSON.stringify(r)).toBe(false);
  });
});

describe('validateVacation', () => {
  it('checks dates, days, message and addresses', () => {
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

describe('validateVacation, loose types as the old backend', () => {
  it('reads any falsy date as none', () => {
    for (const none of [null, undefined, '', 0, false]) {
      expect(validateVacation({ body: 'x', start: none, end: none })).toMatchObject({
        ok: true,
        value: { start: null, end: null },
      });
    }
    expect(validateVacation({ body: 'x', start: 20260301 }).ok).toBe(false);
  });
});

describe('validateFilters', () => {
  it('points at the rule at fault', () => {
    expect(validateFilters({ rules: [rule(), rule({ actions: [] })] })).toMatchObject({
      ok: false,
      index: 1,
    });
  });

  it('drops a reply that is off and empty', () => {
    expect(validateFilters({ rules: [], vacation: { enabled: false, body: '' } })).toEqual({
      ok: true,
      value: { rules: [], vacation: null },
    });
  });
});
