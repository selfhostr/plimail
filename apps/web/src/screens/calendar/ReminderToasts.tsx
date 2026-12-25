import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { useMe } from '../../app/api.ts';
import { collectDue, type Due, loadSeen, type Seen, saveSeen, visibleNow } from './dueReminders.ts';
import { tr } from './moreStrings.ts';
import s from './ReminderToasts.module.css';
import { notifyEnv } from './reminderNotify.ts';
import { useReminderSources } from './reminderQueries.ts';
import { reminderWhen } from './reminderText.ts';
import { searchFor } from './week.ts';
import { browserZone, wall } from './zone.ts';

const SHOWN = 3;
const SNOOZES = [5, 15, 60] as const;

const when = (d: Due, now: Date) => reminderWhen(d.start, d.allDay, now);

/**
 * Offered beside a reminder while the browser has not been asked yet: desktop notifications ring for the next ones
 * when the page is in the background. The browser asks only on this click (never on its own at load).
 */
function DesktopOffer() {
  const env = notifyEnv();
  const [asked, setAsked] = useState(false);
  if (asked || !env.supported() || env.permission() !== 'default') return null;
  return (
    <div className={s.offer}>
      <p className={s.where}>{tr.notice.offerDesktop}</p>
      <AriaButton
        className={s.button}
        onPress={() => {
          setAsked(true);
          void env.requestPermission().catch(() => 'default');
        }}
      >
        {tr.notice.offerDesktopButton}
      </AriaButton>
    </div>
  );
}

/** Reminders that come due, in the corner of every screen: open the event, put the reminder off, or close it. */
export function ReminderToasts() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  // Mounted by the shell, for one signed-in user.
  const user = useMe().data?.user.id;
  const [seen, setSeen] = useState<Seen>(() => loadSeen(user, new Date()));
  const { events, due } = useReminderSources(now);
  const navigate = useNavigate();

  const update = (next: Seen) => {
    setSeen(next);
    saveSeen(user, next);
  };
  const close = (d: Due) => update({ ...seen, closed: { ...seen.closed, [d.key]: now.toISOString() } });
  const snooze = (d: Due, minutes: number) =>
    update({
      ...seen,
      snoozed: { ...seen.snoozed, [d.key]: new Date(now.getTime() + minutes * 60_000).toISOString() },
    });

  const list = visibleNow(collectDue(events, due), seen, now);
  if (list.length === 0) return null;

  return (
    <section className={s.region} aria-label={tr.notice.region} aria-live="polite">
      {list.slice(0, SHOWN).map((d) => (
        <article key={d.key} className={s.card} aria-label={d.summary}>
          <div className={s.text}>
            <h2 className={s.title}>{d.summary}</h2>
            <p className={s.when}>{when(d, now)}</p>
            {d.location && <p className={s.where}>{d.location}</p>}
          </div>
          <div className={s.actions}>
            <AriaButton
              className={s.primary}
              onPress={() => {
                close(d);
                void navigate({
                  to: '/calendar',
                  search: searchFor('week', wall(d.start, browserZone()).day),
                });
              }}
            >
              {tr.notice.open}
            </AriaButton>
            <MenuTrigger>
              <AriaButton className={s.button}>{tr.notice.snooze}</AriaButton>
              <Popover placement="top start" className={s.popover}>
                <Menu className={s.menu} onAction={(key) => snooze(d, Number(key))}>
                  {SNOOZES.map((m) => (
                    <MenuItem key={m} id={String(m)} className={s.item}>
                      {tr.notice.snoozeFor[m]}
                    </MenuItem>
                  ))}
                </Menu>
              </Popover>
            </MenuTrigger>
          </div>
          <AriaButton
            className={s.close}
            aria-label={tr.notice.dismissOf(d.summary)}
            onPress={() => close(d)}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </AriaButton>
        </article>
      ))}
      {list.length > SHOWN && <p className={s.more}>{`+ ${list.length - SHOWN}`}</p>}
      <DesktopOffer />
    </section>
  );
}
