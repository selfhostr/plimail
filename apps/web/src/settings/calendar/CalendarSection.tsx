import { route } from '@plimail/client';
import { EVENT_REMINDER_MINUTES } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../../app/api.ts';
import { NewCalendarMenu } from '../../screens/calendar/CalendarManage.tsx';
import { ColorChoice } from '../../screens/calendar/ColorChoice.tsx';
import { hourLabel } from '../../screens/calendar/zone.ts';
import { Row as ControlRow, Select, Toggle } from '../Controls.tsx';
import {
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  kit,
  List,
  Loading,
  Row,
  RowMenu,
  Status,
  Swatch,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { browserTimezone, useCalendarPrefs, useSetCalendarPref, type WeekStart } from './calendarPrefs.ts';
import { c } from './strings.ts';

export type Cal = {
  id: string;
  accountId: string;
  accountName: string;
  name: string;
  serverName: string;
  displayName: string | null;
  ignored: boolean;
  color: string;
  visible: boolean;
  readOnly: boolean;
  /** Absent on a subscribed or shared calendar: it has no reminders to switch. */
  reminders?: boolean | undefined;
  accountReminders?: boolean | undefined;
  subscription?: { lastError: string | null };
};

const LIST_KEY = 'calendar.listCalendars';

export function useCalendars() {
  return useQuery({
    queryKey: [LIST_KEY, { query: { all: '1' } }],
    queryFn: ({ signal }) => api.call(route('calendar.listCalendars'), { query: { all: '1' } }, { signal }),
  });
}

export function useUpdate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      id: string;
      patch: {
        visible?: boolean;
        color?: string;
        displayName?: string | null;
        ignored?: boolean;
        reminders?: boolean;
      };
    }) => api.call(route('calendar.updateCalendar'), { params: { id: v.id }, body: v.patch }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [LIST_KEY] }),
  });
}

export function useUpdateAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; reminders: boolean }) =>
      api.call(route('calendar.updateAccount'), { params: { id: v.id }, body: { reminders: v.reminders } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [LIST_KEY] }),
  });
}

function EditDialog({ cal, onClose }: { cal: Cal; onClose: () => void }) {
  const update = useUpdate();
  const [name, setName] = useState(cal.displayName ?? '');
  const [color, setColor] = useState(cal.color);
  return (
    <FormDialog
      open
      title={c.editTitle}
      submitLabel={k.save}
      pending={update.isPending}
      error={update.isError ? k.saveError : null}
      onClose={onClose}
      onSubmit={() =>
        update.mutate(
          { id: cal.id, patch: { displayName: name.trim() === '' ? null : name.trim(), color } },
          { onSuccess: onClose },
        )
      }
    >
      <Field
        label={c.nameLabel}
        hint={c.nameHint}
        value={name}
        onChange={setName}
        placeholder={cal.serverName}
      />
      <ColorChoice legend={c.colorLabel} value={color} onChange={setColor} />
    </FormDialog>
  );
}

/** The accounts of the calendars, in their order, each with its calendars. */
export function byAccountOf(calendars: readonly Cal[]) {
  const groups = new Map<string, { name: string; items: Cal[] }>();
  for (const cal of calendars) {
    const g = groups.get(cal.accountId) ?? { name: cal.accountName, items: [] };
    g.items.push(cal);
    groups.set(cal.accountId, g);
  }
  return [...groups.entries()];
}

/** The account's reminders switch, when its calendars have one (a subscription or a share has none). */
export function accountSwitch(items: Cal[]): { on: boolean } | null {
  const own = items.filter((cal) => cal.reminders !== undefined);
  const first = own[0];
  return first ? { on: first.accountReminders !== false } : null;
}

/** Every calendar of every account, whether it shows and what it is called. Their reminders are in Notifications. */
export function Calendars() {
  const calendars = useCalendars();
  const update = useUpdate();
  const [editing, setEditing] = useState<Cal | null>(null);
  const byAccount = useMemo(() => byAccountOf(calendars.data ?? []), [calendars.data]);
  const hint = (cal: Cal) =>
    [
      byAccount.length > 1 && cal.accountName,
      cal.subscription?.lastError
        ? c.subscriptionFailed(cal.subscription.lastError)
        : cal.readOnly && c.readOnly,
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <>
      <Group title={c.calendarsTitle} at="calendar">
        {calendars.isPending ? (
          <Loading />
        ) : calendars.isError ? (
          <ErrorText>{k.loadError}</ErrorText>
        ) : byAccount.length === 0 ? (
          <Empty>{c.empty}</Empty>
        ) : (
          byAccount.map(([accountId, g]) => (
            <List key={accountId} label={c.listLabel(g.name)}>
              {g.items.map((cal) => (
                <li key={cal.id}>
                  <Row lead={<Swatch color={cal.color} />} label={cal.name} hint={hint(cal)}>
                    {cal.ignored ? (
                      <Status tone="muted" text>
                        {c.ignored}
                      </Status>
                    ) : (
                      <Toggle
                        aria-label={c.visible(cal.name)}
                        checked={cal.visible}
                        onChange={(visible) => update.mutate({ id: cal.id, patch: { visible } })}
                      />
                    )}
                    <RowMenu
                      label={k.more(cal.name)}
                      actions={[
                        ...(cal.ignored
                          ? []
                          : [{ id: 'edit', label: c.rename, onAction: () => setEditing(cal) }]),
                        {
                          id: 'ignore',
                          label: cal.ignored ? c.unignore : c.ignore,
                          onAction: () => update.mutate({ id: cal.id, patch: { ignored: !cal.ignored } }),
                        },
                      ]}
                    />
                  </Row>
                </li>
              ))}
            </List>
          ))
        )}
        <NewCalendarMenu />
      </Group>
      {update.isError && <ErrorText>{k.saveError}</ErrorText>}
      {editing && <EditDialog key={editing.id} cal={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function hours(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, i) => ({ value: from + i, label: hourLabel(from + i) }));
}

/** The hours, the week and what the Courrier shows of the agenda. */
export function CalendarDisplay() {
  const prefs = useCalendarPrefs();
  const visible = (useCalendars().data ?? []).filter((cal) => !cal.ignored);
  const save = useSetCalendarPref();
  const zones = useMemo(() => {
    let list: string[] = [];
    try {
      list = Intl.supportedValuesOf('timeZone');
    } catch {
      list = [];
    }
    for (const z of [browserTimezone(), prefs.timezone]) if (!list.includes(z)) list = [...list, z];
    return list.map((z) => ({ value: z, label: z }));
  }, [prefs.timezone]);
  return (
    <Group title={c.prefsTitle}>
      <ControlRow label={c.weekStart}>
        {(aria) => (
          <Select<WeekStart>
            {...aria}
            value={prefs.weekStart}
            onChange={save.setWeekStart}
            options={[
              { value: 'monday', label: c.weeks.monday },
              { value: 'saturday', label: c.weeks.saturday },
              { value: 'sunday', label: c.weeks.sunday },
            ]}
          />
        )}
      </ControlRow>
      <Row label={c.workHours}>
        <span className={kit.pair2}>
          <Select
            aria-label={c.workStart}
            value={prefs.workingHours.start}
            onChange={(start) => save.setWorkingHours({ ...prefs.workingHours, start })}
            options={hours(0, prefs.workingHours.end - 1)}
          />
          <Select
            aria-label={c.workEnd}
            value={prefs.workingHours.end}
            onChange={(end) => save.setWorkingHours({ ...prefs.workingHours, end })}
            options={hours(prefs.workingHours.start + 1, 24)}
          />
        </span>
      </Row>
      <ControlRow label={c.timezone}>
        {(aria) => <Select {...aria} value={prefs.timezone} options={zones} onChange={save.setTimezone} />}
      </ControlRow>
      <ControlRow label={c.upcoming}>
        {(aria) => (
          <Select
            {...aria}
            value={
              !prefs.upcomingEnabled
                ? HIDDEN
                : visible.some((cal) => cal.id === prefs.upcomingCalendarId)
                  ? prefs.upcomingCalendarId
                  : ''
            }
            // Hidden, it keeps the calendar it showed.
            onChange={(v) => (v === HIDDEN ? save.setUpcoming(false) : save.showUpcoming(v))}
            options={[
              { value: '', label: c.allCalendars },
              ...visible.map((cal) => ({ value: cal.id, label: cal.name })),
              { value: HIDDEN, label: c.upcomingHidden },
            ]}
          />
        )}
      </ControlRow>
      {save.error && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

/** The choice of « À venir » that is not a calendar. */
const HIDDEN = '-';

/** What a new event starts with. */
export function NewEvents() {
  const prefs = useCalendarPrefs();
  const writable = (useCalendars().data ?? []).filter((cal) => !cal.readOnly && !cal.ignored);
  const save = useSetCalendarPref();
  return (
    <Group title={c.newEvents}>
      <ControlRow label={c.defaultCalendar}>
        {(aria) => (
          <Select
            {...aria}
            value={writable.some((cal) => cal.id === prefs.defaultCalendarId) ? prefs.defaultCalendarId : ''}
            onChange={save.setDefaultCalendar}
            options={[
              { value: '', label: c.lastUsed },
              ...writable.map((cal) => ({ value: cal.id, label: `${cal.name} (${cal.accountName})` })),
            ]}
          />
        )}
      </ControlRow>
      <ControlRow label={c.defaultReminder}>
        {(aria) => (
          <Select
            {...aria}
            value={prefs.eventReminderMinutes}
            onChange={save.setEventReminder}
            options={EVENT_REMINDER_MINUTES.map((m) => ({ value: m, label: c.reminderChoices[m] ?? `${m}` }))}
          />
        )}
      </ControlRow>
      {save.error && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}
