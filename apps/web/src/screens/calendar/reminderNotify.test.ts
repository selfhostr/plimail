import { afterEach, describe, expect, it } from 'vitest';
import {
  browserNotifyEnv,
  type NotifyEnv,
  notifyReminder,
  setNotifyEnv,
  type WsReminder,
} from './reminderNotify.ts';

const event: WsReminder = {
  type: 'calendar_reminder',
  key: 'e1||29956380',
  eventId: 'e1',
  recurrenceId: null,
  summary: 'Dentiste',
  location: 'Berne',
  allDay: false,
  start: '2026-12-17T09:00:00.000Z',
  end: '2026-12-17T09:30:00.000Z',
  at: '2026-12-17T08:00:00.000Z',
  url: '/calendar?view=day&week=2026-12-17&open=e1',
};
const NOW = new Date('2026-12-17T08:00:00.000Z');

type Shown = { title: string; options: NotificationOptions & { data: { path: string } }; click: () => void };

function fake(over: Partial<NotifyEnv> = {}) {
  const shown: Shown[] = [];
  setNotifyEnv({
    supported: () => true,
    permission: () => 'granted',
    requestPermission: async () => 'granted',
    watching: () => false,
    hideContent: async () => false,
    show: (title, options, click) => void shown.push({ title, options, click }),
    ...over,
  });
  return shown;
}

afterEach(() => setNotifyEnv(browserNotifyEnv));

describe('notifyReminder', () => {
  it('shows the title, the time and the place, tagged as the Web Push of the same reminder', async () => {
    const shown = fake();
    expect(await notifyReminder(event, () => {}, NOW)).toBe(true);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.title).toBe('Agenda · Dentiste');
    expect(shown[0]?.options.tag).toBe('reminder:e1||29956380');
    expect(shown[0]?.options.body).toMatch(/^Commence dans 60 minutes \(.+\) · Berne$/);
    expect(shown[0]?.options.data).toEqual({ path: event.url });
  });

  it('opens the agenda on the event on a click', async () => {
    const shown = fake();
    const opened: string[] = [];
    await notifyReminder(event, (url) => opened.push(url), NOW);
    shown[0]?.click();
    expect(opened).toEqual([event.url]);
  });

  it('shows nothing while the user looks at the page, without the permission, or without the API', async () => {
    for (const over of [
      { watching: () => true },
      { permission: () => 'denied' as const },
      { permission: () => 'default' as const },
      { supported: () => false },
    ]) {
      const shown = fake(over);
      expect(await notifyReminder(event, () => {}, NOW)).toBe(false);
      expect(shown).toEqual([]);
    }
  });

  it('keeps the title and the place off the screen with « masquer le contenu »', async () => {
    const shown = fake({ hideContent: async () => true });
    await notifyReminder(event, () => {}, NOW);
    expect(shown[0]?.title).toBe('Agenda');
    expect(shown[0]?.options.body).not.toContain('Berne');
  });

  it('names an untitled event and says the day of an all-day one', async () => {
    const shown = fake();
    await notifyReminder(
      { ...event, summary: '', allDay: true, start: '2026-12-18', end: '2026-12-19' },
      () => {},
      NOW,
    );
    expect(shown[0]?.title).toBe('Agenda · Sans titre');
    expect(shown[0]?.options.body).toMatch(/^Commence vendredi 18 décembre · Berne$/);
  });
});
