import { describe, expect, it } from 'vitest';
import { calendarPartsOf } from './calendarParts.ts';

describe('calendarPartsOf', () => {
  it('finds text/calendar and application/ics parts with method, charset and encoded size', () => {
    const structure = {
      type: 'multipart/mixed',
      childNodes: [
        {
          type: 'multipart/alternative',
          childNodes: [
            { part: '1.1', type: 'text/plain', size: 10 },
            {
              part: '1.2',
              type: 'TEXT/CALENDAR',
              parameters: { METHOD: 'request', charset: 'utf-8' },
              size: 900,
            },
          ],
        },
        { part: '2', type: 'application/ics', parameters: { name: 'invite.ics' }, size: 1200 },
        { part: '3', type: 'message/rfc822', childNodes: [{ part: '3.1', type: 'text/calendar' }] },
      ],
    };
    expect(calendarPartsOf(structure)).toEqual([
      { partId: '1.2', method: 'REQUEST', charset: 'utf-8', size: 900 },
      { partId: '2', method: null, charset: null, size: 1200 },
    ]);
  });

  it('a single-part invitation is part 1; mail without one has none', () => {
    expect(calendarPartsOf({ type: 'text/calendar', parameters: { method: 'CANCEL' } })).toEqual([
      { partId: '1', method: 'CANCEL', charset: null },
    ]);
    expect(calendarPartsOf({ part: '1', type: 'text/plain' })).toEqual([]);
    expect(calendarPartsOf(undefined)).toEqual([]);
  });
});
