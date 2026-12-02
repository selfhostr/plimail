import { describe, expect, it } from 'vitest';
import { columnChanges } from './db.ts';
import { NEW_BACKEND_HEALTH_TOKEN } from './stack.ts';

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
