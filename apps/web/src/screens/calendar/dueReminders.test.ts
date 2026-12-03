import { describe, expect, it } from 'vitest';
import { collectDue, type Seen, visibleNow } from './dueReminders.ts';

const event = {
  eventId: 'e1',
  recurrenceId: null,
  summary: 'Point shadow run',
  location: null,
  allDay: false,
  start: '2026-12-02T10:00:00.000Z',
  end: '2026-12-02T11:00:00.000Z',
  reminderMinutes: 15 as number | null,
};
const none: Seen = { closed: {}, snoozed: {} };
const at = (s: string) => new Date(`2026-12-02T${s}:00.000Z`);

describe('due reminders', () => {
  it('is due from its time: start minus the minutes', () => {
    const all = collectDue([event], []);
    expect(visibleNow(all, none, at('09:44'))).toHaveLength(0);
    expect(visibleNow(all, none, at('09:45'))).toHaveLength(1);
  });

  it('ignores an event without reminder', () => {
    expect(collectDue([{ ...event, reminderMinutes: null }], [])).toHaveLength(0);
  });

  it('counts the same reminder once when the events and the server both say it', () => {
    const server = [
      {
        key: 'x',
        eventId: 'e1',
        calendarId: 'c',
        recurrenceId: null,
        summary: 'Point shadow run',
        location: null,
        allDay: false,
        start: event.start,
        end: event.end,
        at: '2026-12-02T09:45:00.000Z',
      },
      {
        key: 'y',
        eventId: 'e1',
        calendarId: 'c',
        recurrenceId: null,
        summary: 'Point shadow run',
        location: null,
        allDay: false,
        start: event.start,
        end: event.end,
        at: '2026-12-02T09:00:00.000Z',
      },
    ];
    expect(collectDue([event], server)).toHaveLength(2);
  });

  it('hides a reminder that was closed, and shows a put-off one again when its time comes', () => {
    const [d] = collectDue([event], []);
    if (!d) throw new Error('no reminder');
    expect(
      visibleNow([d], { closed: { [d.key]: '2026-12-02T09:50:00.000Z' }, snoozed: {} }, at('09:51')),
    ).toHaveLength(0);
    const snoozed = { closed: {}, snoozed: { [d.key]: '2026-12-02T10:00:00.000Z' } };
    expect(visibleNow([d], snoozed, at('09:59'))).toHaveLength(0);
    expect(visibleNow([d], snoozed, at('10:00'))).toHaveLength(1);
  });

  it('drops a reminder that is long late, or whose event is over', () => {
    const [d] = collectDue([event], []);
    if (!d) throw new Error('no reminder');
    expect(visibleNow([d], none, at('11:46'))).toHaveLength(0);
    const [far] = collectDue([{ ...event, reminderMinutes: 4000, end: '2026-12-02T10:30:00.000Z' }], []);
    if (!far) throw new Error('no reminder');
    expect(visibleNow([far], none, at('11:10'))).toHaveLength(0);
  });
});
