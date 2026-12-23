import { route } from '@plimail/client';
import { EVENT_REMINDER_MINUTES } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../../app/api.ts';
import { ColorChoice } from '../../screens/calendar/ColorChoice.tsx';
import { notifyEnv } from '../../screens/calendar/reminderNotify.ts';
import { hourLabel } from '../../screens/calendar/zone.ts';
import { Row as ControlRow, Select, Toggle } from '../Controls.tsx';
import {
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Grid,
  Group,
  List,
  Loading,
  PrimaryButton,
  Row,
  RowMenu,
  Status,
  Swatch,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { browserTimezone, useCalendarPrefs, useSetCalendarPref, type WeekStart } from './calendarPrefs.ts';
import { c } from './strings.ts';

type Cal = {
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

function useUpdate() {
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

function Calendars() {
  const calendars = useCalendars();
  const update = useUpdate();
  const [editing, setEditing] = useState<Cal | null>(null);

  const byAccount = useMemo(() => byAccountOf(calendars.data ?? []), [calendars.data]);

  if (calendars.isPending)
    return (
      <Group title={c.calendarsTitle} wide>
        <Loading />
      </Group>
    );
  if (calendars.isError)
    return (
      <Group title={c.calendarsTitle} wide>
        <ErrorText>{k.loadError}</ErrorText>
      </Group>
    );
  if (byAccount.length === 0)
    return (
      <Group title={c.calendarsTitle} wide>
        <Empty>{c.empty}</Empty>
      </Group>
    );

  return (
    <>
      {byAccount.map(([accountId, g]) => (
        <Group key={accountId} title={byAccount.length > 1 ? g.name : c.calendarsTitle}>
          <List label={c.listLabel(g.name)}>
            {g.items.map((cal) => (
              <li key={cal.id}>
                <Row
                  lead={<Swatch color={cal.color} />}
                  label={cal.name}
                  hint={
                    cal.subscription?.lastError
                      ? c.subscriptionFailed(cal.subscription.lastError)
                      : cal.readOnly
                        ? c.readOnly
                        : undefined
                  }
                >
                  {!cal.ignored &&
                    cal.reminders !== undefined &&
                    (cal.accountReminders === false ? (
                      <Status tone="muted">{c.accountRemindersOff}</Status>
                    ) : (
                      <Status tone={cal.reminders ? 'ok' : 'muted'}>
                        {cal.reminders ? c.remindersOn : c.remindersOff}
                      </Status>
                    ))}
                  {cal.ignored ? (
                    <Status tone="muted">{c.ignored}</Status>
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
                      ...(cal.ignored || cal.reminders === undefined || cal.accountReminders === false
                        ? []
                        : [
                            {
                              id: 'reminders',
                              label: cal.reminders ? c.turnRemindersOff : c.turnRemindersOn,
                              onAction: () =>
                                update.mutate({ id: cal.id, patch: { reminders: !cal.reminders } }),
                            },
                          ]),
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
        </Group>
      ))}
      {update.isError && <ErrorText>{k.saveError}</ErrorText>}
      {editing && <EditDialog key={editing.id} cal={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function hours(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, i) => ({ value: from + i, label: hourLabel(from + i) }));
}

function Display() {
  const prefs = useCalendarPrefs();
  const writable = (useCalendars().data ?? []).filter((cal) => !cal.readOnly && !cal.ignored);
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
      <ControlRow label={c.timezone}>
        {(aria) => <Select {...aria} value={prefs.timezone} options={zones} onChange={save.setTimezone} />}
      </ControlRow>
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
      </Row>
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
      <ControlRow label={c.upcoming}>
        {(aria) => <Toggle {...aria} checked={prefs.upcomingEnabled} onChange={save.setUpcoming} />}
      </ControlRow>
      {prefs.upcomingEnabled && (
        <ControlRow label={c.upcomingSource}>
          {(aria) => (
            <Select
              {...aria}
              value={
                visible.some((cal) => cal.id === prefs.upcomingCalendarId) ? prefs.upcomingCalendarId : ''
              }
              onChange={save.setUpcomingCalendar}
              options={[
                { value: '', label: c.allCalendars },
                ...visible.map((cal) => ({ value: cal.id, label: cal.name })),
              ]}
            />
          )}
        </ControlRow>
      )}
      {save.error && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

type Desktop = NotificationPermission | 'unsupported';

const desktopState = (): Desktop => {
  const env = notifyEnv();
  return env.supported() ? env.permission() : 'unsupported';
};

/** The default reminder of every event, whether this browser may show them, and the reminders of each account. */
function Reminders() {
  const prefs = useCalendarPrefs();
  const save = useSetCalendarPref();
  const [desktop, setDesktop] = useState<Desktop>(desktopState);
  const calendars = useCalendars();
  const updateAccount = useUpdateAccount();
  return (
    <Group title={c.remindersTitle}>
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
      <Row label={c.desktop} hint={desktop === 'denied' ? c.desktopDeniedHelp : undefined}>
        <Status tone={desktop === 'granted' ? 'ok' : desktop === 'denied' ? 'warn' : 'muted'} text>
          {c.desktopStates[desktop]}
        </Status>
        {desktop === 'default' && (
          <PrimaryButton
            onPress={() =>
              void notifyEnv()
                .requestPermission()
                .catch(() => 'default' as const)
                .then(() => setDesktop(desktopState()))
            }
          >
            {c.desktopAllow}
          </PrimaryButton>
        )}
      </Row>
      {byAccountOf(calendars.data ?? []).map(([id, g]) => {
        const own = accountSwitch(g.items);
        return (
          own && (
            <Row key={id} label={c.accountReminders(g.name)} setting={c.remindersTitle}>
              <Toggle
                aria-label={c.accountReminders(g.name)}
                checked={own.on}
                onChange={(reminders) => updateAccount.mutate({ id, reminders })}
              />
            </Row>
          )
        );
      })}
      {(save.error || updateAccount.isError) && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

/** Réglages > Agenda. */
export function CalendarSection() {
  return (
    <Grid>
      <Display />
      <Reminders />
      <Calendars />
    </Grid>
  );
}
