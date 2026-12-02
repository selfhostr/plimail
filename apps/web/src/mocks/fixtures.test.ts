import { route } from '@plimail/client';
import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import * as cx from './compose.ts';
import * as fx from './fixtures.ts';

const now = new Date(2026, 10, 30, 9, 0); // a Monday

// The 200 body each mocked route answers, parsed with the contract's schema for that route.
const answers: [Parameters<typeof route>[0], unknown][] = [
  ['auth.me', { user: fx.me }],
  ['accounts.list', fx.accounts],
  ['mail.unreadCounts', fx.unreadCounts],
  ...Object.values(fx.folders).map((list): [Parameters<typeof route>[0], unknown] => [
    'mail.listFolders',
    list,
  ]),
  ['calendar.listCalendars', fx.calendars],
  ['calendar.listEvents', { events: fx.upcomingEvents(now) }],
  ['auth.getPreferences', cx.preferences],
  ['search.contacts', { contacts: cx.contacts }],
  ['mail.getMessage', cx.message],
  ['mail.getBody', cx.messageBody],
];

describe('mock fixtures', () => {
  it.each(answers)('%s matches the contract', (id, body) => {
    const r: RouteContract = route(id);
    const schema = r.responses[200];
    if (!schema) throw new Error(`${id} documents no 200`);
    const parsed = schema.safeParse(body);
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it('match the unread counts of the mockup', () => {
    expect(fx.unreadCounts.total).toBe(12);
  });

  it('put the events tomorrow 10:00 and on the next Thursday 14:30', () => {
    const [a, b] = fx.upcomingEvents(now).map((e) => new Date(e.start));
    expect([a?.getDate(), a?.getHours()]).toEqual([1, 10]); // Tuesday 1 December
    expect([b?.getDay(), b?.getHours(), b?.getMinutes()]).toEqual([4, 14, 30]);
    const wednesday = new Date(2026, 11, 2, 9, 0);
    const [, c] = fx.upcomingEvents(wednesday).map((e) => new Date(e.start));
    expect(c?.getDate()).toBe(10); // not tomorrow: a week later
  });
});
