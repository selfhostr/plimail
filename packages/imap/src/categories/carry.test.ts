import { describe, expect, it } from 'vitest';
import { CARRY_TTL_MS, type DroppedRow, MAX_CARRIES, MovedRowCarry } from './carry.ts';

const at = new Date('2026-12-01T10:00:00Z');
const dropped = (o: Partial<DroppedRow> = {}): DroppedRow => ({
  accountId: 'a',
  messageId: '<m@x>',
  date: at,
  category: 'newsletter',
  unsubscribedAt: null,
  unsubscribeState: null,
  bccAddresses: null,
  ...o,
});

describe('MovedRowCarry', () => {
  it('gives the state back once, to the same account, folder and Message-ID', () => {
    const carry = new MovedRowCarry();
    carry.remember('Archive', [dropped()]);
    expect(carry.take('a', 'INBOX', '<m@x>', at)).toBeNull();
    expect(carry.take('b', 'Archive', '<m@x>', at)).toBeNull();
    expect(carry.take('a', 'Archive', '<other@x>', at)).toBeNull();
    expect(carry.take('a', 'Archive', '<m@x>', at)).toEqual({
      category: 'newsletter',
      unsubscribedAt: null,
      unsubscribeState: null,
      bccAddresses: null,
    });
    // A second copy of the same message is new mail.
    expect(carry.take('a', 'Archive', '<m@x>', at)).toBeNull();
    expect(carry.size).toBe(0);
  });

  it('matches the date within a second, and keeps one entry per copy', () => {
    const carry = new MovedRowCarry();
    const later = new Date(at.getTime() + 60_000);
    carry.remember('Archive', [
      dropped({ category: 'social' }),
      dropped({ date: later, category: 'promotion' }),
    ]);
    expect(carry.take('a', 'Archive', '<m@x>', new Date(at.getTime() + 5000))).toBeNull();
    expect(carry.take('a', 'Archive', '<m@x>', new Date(later.getTime() + 400))?.category).toBe('promotion');
    expect(carry.take('a', 'Archive', '<m@x>', new Date(at.getTime() - 900))?.category).toBe('social');
  });

  it('matches any date when either side has none', () => {
    const carry = new MovedRowCarry();
    carry.remember('Archive', [dropped({ date: null })]);
    expect(carry.take('a', 'Archive', '<m@x>', at)?.category).toBe('newsletter');
    carry.remember('Archive', [dropped()]);
    expect(carry.take('a', 'Archive', '<m@x>', null)?.category).toBe('newsletter');
  });

  it('keeps nothing for a row without a Message-ID', () => {
    const carry = new MovedRowCarry();
    carry.remember('Archive', [dropped({ messageId: null })]);
    expect(carry.size).toBe(0);
    expect(carry.take('a', 'Archive', null, at)).toBeNull();
  });

  it('forgets a state after its time, and the oldest beyond the cap', () => {
    let now = 0;
    const carry = new MovedRowCarry({ now: () => now });
    carry.remember('Archive', [dropped()]);
    now = CARRY_TTL_MS + 1;
    expect(carry.take('a', 'Archive', '<m@x>', at)).toBeNull();

    carry.remember(
      'Archive',
      Array.from({ length: MAX_CARRIES + 2 }, (_, i) => dropped({ messageId: `<m${i}@x>` })),
    );
    expect(carry.size).toBe(MAX_CARRIES);
    expect(carry.take('a', 'Archive', '<m0@x>', at)).toBeNull();
    expect(carry.take('a', 'Archive', `<m${MAX_CARRIES + 1}@x>`, at)).not.toBeNull();
  });
});
