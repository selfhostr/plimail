import { describe, expect, it } from 'vitest';
import { columnChanges } from './db.ts';
import { judgeConfigCheck, NEW_BACKEND_HEALTH_TOKEN } from './stack.ts';

describe('columnChanges', () => {
  const before = [
    'messages.id uuid NO gen_random_uuid()',
    'messages.is_deleted boolean YES false',
    'users.recovery_email character varying YES ',
  ];

  it('accepts is_deleted becoming NOT NULL (#110) and lists new tables apart', () => {
    const after = [
      'messages.id uuid NO gen_random_uuid()',
      'messages.is_deleted boolean NO false',
      'sessions.id text NO ',
      'users.recovery_email character varying YES ',
    ];
    const c = columnChanges(before, after);
    expect(c.tablesAdded).toEqual(['sessions']);
    expect(c.added).toEqual([]);
    expect(c.removed).toEqual([]);
    expect(c.altered).toEqual(['messages.is_deleted: boolean YES false -> boolean NO false']);
    expect(c.unexpected).toEqual([]);
  });

  it('flags any other alteration and removed columns', () => {
    const after = ['messages.id text NO ', 'messages.is_deleted boolean NO true', 'messages.extra text YES '];
    const c = columnChanges(before, after);
    expect(c.added).toEqual(['messages.extra']);
    expect(c.removed).toEqual(['users.recovery_email']);
    expect(c.unexpected).toHaveLength(2);
  });
});

describe('new backend environment', () => {
  it('gives a HEALTH_TOKEN the new backend accepts (at least 32 characters)', () => {
    expect(NEW_BACKEND_HEALTH_TOKEN.length).toBeGreaterThanOrEqual(32);
  });
});

describe('judgeConfigCheck', () => {
  it('accepts exit 0 with config ok as the last line only', () => {
    expect(judgeConfigCheck({ exitCode: 0, output: 'config ok\n' }).accepted).toBe(true);
    expect(judgeConfigCheck({ exitCode: 0, output: 'config ok\nlistening\n' }).accepted).toBe(false);
    expect(judgeConfigCheck({ exitCode: 1, output: 'config ok\n' }).accepted).toBe(false);
  });

  it('expects schema ok as the last line for the schema mode', () => {
    const run = { exitCode: 0, output: 'config ok\nschema ok\n' };
    expect(judgeConfigCheck(run, [], 'schema ok').accepted).toBe(true);
    expect(judgeConfigCheck({ exitCode: 0, output: 'config ok\n' }, [], 'schema ok').accepted).toBe(false);
    expect(
      judgeConfigCheck({ exitCode: 1, output: 'config ok\nschema ok\n' }, [], 'schema ok').accepted,
    ).toBe(false);
  });

  it('lists the problems and reports a leaked value', () => {
    const run = {
      exitCode: 1,
      output:
        'Invalid configuration:\n  - SESSION_SECRET: too short\n  - HEALTH_TOKEN is too short (5 characters)\n',
    };
    const judged = judgeConfigCheck(run, ['abcde']);
    expect(judged).toEqual({
      accepted: false,
      leaked: false,
      detail: 'exit 1: SESSION_SECRET: too short; HEALTH_TOKEN is too short (5 characters)',
    });
    expect(judgeConfigCheck(run, ['too short']).leaked).toBe(true);
  });

  it('says so when the backend has no --check-config (killed, no exit code)', () => {
    expect(judgeConfigCheck({ exitCode: null, output: 'listening on 33100' }).detail).toMatch(
      /no --check-config/,
    );
  });
});
