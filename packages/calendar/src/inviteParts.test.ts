import { describe, expect, it } from 'vitest';
import { detectInviteParts, MAX_INVITE_PART_BYTES } from './inviteParts.ts';

describe('detectInviteParts', () => {
  it('finds the text/calendar part of an iMIP message first, then the .ics beside it', () => {
    // Outlook: multipart/mixed > [multipart/alternative > text/plain, text/html, text/calendar], invite.ics
    const structure = {
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'application/ics',
          encoding: 'base64',
          size: 1800,
          parameters: { name: 'invite.ics' },
        },
        {
          type: 'multipart/alternative',
          childNodes: [
            { part: '2.1', type: 'text/plain', size: 300 },
            { part: '2.2', type: 'text/html', size: 900 },
            {
              part: '2.3',
              type: 'TEXT/CALENDAR',
              encoding: 'QUOTED-PRINTABLE',
              size: '1700',
              parameters: { charset: 'UTF-8', method: 'request' },
            },
          ],
        },
      ],
    };
    expect(detectInviteParts(structure)).toEqual([
      {
        part: '2.3',
        type: 'text/calendar',
        encoding: 'quoted-printable',
        charset: 'utf-8',
        method: 'REQUEST',
      },
      { part: '1', type: 'application/ics', encoding: 'base64', charset: 'utf-8', method: null },
    ]);
  });

  it('skips a part too large to be an invitation, and messages without one', () => {
    expect(detectInviteParts({ type: 'text/calendar', size: MAX_INVITE_PART_BYTES + 1 })).toBeNull();
    expect(detectInviteParts({ type: 'text/plain', part: '1' })).toBeNull();
    expect(detectInviteParts(null)).toBeNull();
  });

  it('keeps at most two parts, and a single-part message is part 1', () => {
    const many = {
      type: 'multipart/mixed',
      childNodes: ['1', '2', '3'].map((part) => ({ part, type: 'text/calendar' })),
    };
    expect(detectInviteParts(many)).toHaveLength(2);
    expect(detectInviteParts({ type: 'text/calendar' })?.[0]?.part).toBe('1');
  });
});
