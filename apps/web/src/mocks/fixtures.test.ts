import { route } from '@plimail/client';
import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import * as cx from './compose.ts';
import * as fx from './fixtures.ts';
import * as mail from './mailFixtures.ts';

const now = new Date(2026, 10, 30, 9, 0); // a Monday

// The 200 body each mocked route answers, parsed with the contract's schema for that route.
const answers: [Parameters<typeof route>[0], unknown][] = [
  ['auth.me', { user: fx.me }],
  ['auth.getPreferences', fx.preferences],
  ['accounts.list', fx.accounts],
  ['mail.unreadCounts', fx.unreadCounts],
  ...Object.values(fx.folders).map((list): [Parameters<typeof route>[0], unknown] => [
    'mail.listFolders',
    list,
  ]),
  ['calendar.listCalendars', fx.calendars],
  ['calendar.listEvents', { events: fx.upcomingEvents(now) }],
  ['search.contacts', { contacts: cx.contacts }],
  ['mail.getMessage', cx.message],
  ['mail.getBody', cx.messageBody],
  ['calendar.listEvents', { events: fx.mockupWeekEvents() }],
  ['calendar.listEvents', { events: fx.mockupDecemberEvents() }],
  ['mail.listMessages', mail.threadedList(now, {})],
  ['mail.getThread', mail.thread(now, '<g3@selfhostr.test>')],
  ...[7001, 7002, 7003, 7101].flatMap((n): [Parameters<typeof route>[0], unknown][] => {
    const m = mail.findMail(fx.id(n));
    if (!m) throw new Error(`no mail ${n}`);
    return [
      ['mail.getMessage', mail.detail(now, m)],
      ['mail.getBody', mail.body(m)],
    ];
  }),
  ...[7901, 7908].map((n): [Parameters<typeof route>[0], unknown] => {
    const m = mail.findMail(fx.id(n));
    if (!m) throw new Error(`no mail ${n}`);
    return ['mail.getAttachmentScan', mail.attachmentScan(m)];
  }),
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

describe('a task linked to a mail', () => {
  it('opens a mail the mail fixtures hold, in its account and folder', async () => {
    const tasks = await import('./tasksFixtures.ts');
    for (const messageId of Object.keys(tasks.mailSubjects)) {
      const found = tasks.mailLookup(messageId);
      const m = found ? mail.findMail(found.id) : undefined;
      expect(m, messageId).toBeDefined();
      expect(m?.account.id).toBe(found?.accountId);
      expect(m?.folder).toBe(found?.folder);
    }
  });
});
