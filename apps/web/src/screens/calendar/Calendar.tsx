import { IconChevronDown, IconSearch } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { type Occurrence, useCalendars } from '../../app/api.ts';
import { NoAnswerError } from '../../app/createOnce.ts';
import { useCommand } from '../../palette/bus.ts';
import {
  lastCalendarId,
  pickCalendar,
  rememberCalendar,
  useCalendarPrefs,
} from '../../settings/calendar/calendarPrefs.ts';
import { LoadError } from '../../status/StateViews.tsx';
import { t } from '../../strings.ts';
import p from '../mail/Popover.module.css';
import { type Actions, ActionsContext, type Answer } from './actions.ts';
import s from './Calendar.module.css';
import { type EventCreation, newEventCreation } from './create.ts';
import { DateJump } from './DateJump.tsx';
import {
  calendarBody,
  createBody,
  type Draft,
  draftFromOccurrence,
  draftProblem,
  duplicateBody,
  isUnchanged,
  moveBody,
  needsWireRule,
  newDraft,
  ruleStartOf,
  type Scope,
  updateBody,
} from './draft.ts';
import { EventForm } from './EventForm.tsx';
import { answerError, sayLate, sayUntoldLate, writeError } from './errors.ts';
import { Next, Prev, Printer } from './icons.tsx';
import { useAgendaKeys } from './keys.ts';
import { ListView } from './ListView.tsx';
import { mergeSame } from './merge.ts';
import { tc, tr, trc } from './moreStrings.ts';
import { useEventReminders, useReminderDefaults, useSetEventReminders } from './reminderQueries.ts';
import { fitsLegacy, type Reminder, sameReminders } from './reminders.ts';
import './print.css';
import { MonthGrid } from './MonthGrid.tsx';
import { useNow } from './now.ts';
import {
  useCreateEvent,
  useDeleteEvent,
  useMoveEvent,
  useRangeEvents,
  useReplyEvent,
  useUpdateEvent,
} from './queries.ts';
import { fromWire, sameRule, toWire } from './recurrence.ts';
import { useEventRecurrence, useRecurrenceSupport, useSetEventRecurrence } from './recurrenceQueries.ts';
import { ScopeDialog } from './ScopeDialog.tsx';
import { SearchResults } from './SearchPanel.tsx';
import { shiftBody } from './shift.ts';
import { NOW_LINE, TimeGrid } from './TimeGrid.tsx';
import { anchorOf, searchFor, stepAnchor, useAgendaSearch, type View, viewDays } from './week.ts';
import {
  addDays,
  browserZone,
  dayMonth,
  monthTitle,
  parseIsoDay,
  sameDay,
  startOfMonth,
  wall,
  weekTitle,
} from './zone.ts';

type Form = {
  /** Which opening of the form this is: the end of a save touches no other. */
  id: number;
  draft: Draft;
  initial: Draft | null;
  /** What makes the event, once however many times it is sent; null for one that exists. */
  creation: EventCreation | null;
  busy: boolean;
  /** What the server said about the last attempt to save. */
  error: string | null;
};
let formsOpened = 0;
const openForm = (draft: Draft, creation: EventCreation | null): Form => ({
  id: ++formsOpened,
  draft,
  initial: creation ? null : draft,
  creation,
  busy: false,
  error: null,
});

type Target = {
  eventId: string;
  recurrenceId: string | null;
  isRecurring: boolean;
  title: string;
  guests: boolean;
  /** Some came with an imported file: they are not told. */
  imported?: boolean;
};
type Pending = { kind: 'save' } | { kind: 'delete'; target: Target; fromForm: number | null };

const VIEWS: { view: View; label: string }[] = [
  { view: 'week', label: t.agenda.week },
  { view: 'month', label: t.agenda.month },
  { view: 'list', label: tc.list },
];

function periodTitle(view: View, anchor: Date, first: Date, today: Date): string {
  if (view === 'month') return monthTitle(anchor);
  if (view === 'list') return sameDay(anchor, today) ? tc.upcoming : tc.listFrom(dayMonth(anchor));
  return weekTitle(first);
}

const LABELS: Record<View, { previous: string; next: string }> = {
  week: { previous: t.agenda.previousWeek, next: t.agenda.nextWeek },
  month: { previous: t.agenda.previousMonth, next: t.agenda.nextMonth },
  list: { previous: tc.previous, next: tc.next },
};

function targetOf(o: Occurrence): Target {
  return {
    eventId: o.eventId,
    recurrenceId: o.recurrenceId,
    isRecurring: o.isRecurring,
    title: o.summary || t.agenda.untitled,
    guests: o.attendees.length > 0,
    imported: o.guestsImported,
  };
}

/** The agenda: week, month and list views, search, and the creation and edition of events. */
export function CalendarScreen({ zone = browserZone(), firstDay = 1 }: { zone?: string; firstDay?: number }) {
  const now = useNow();
  const params = useAgendaSearch();
  const view: View = params.view ?? 'week';
  const anchor = anchorOf(params.week, now, zone);
  const { first, count } = viewDays(view, anchor, firstDay);
  const navigate = useNavigate();
  const events = useRangeEvents(first, count, zone);
  const calendarsQuery = useCalendars();
  const calendars = calendarsQuery.data ?? [];

  const queryClient = useQueryClient();
  const create = useCreateEvent();
  const update = useUpdateEvent();
  const moveEvent = useMoveEvent();
  const remove = useDeleteEvent();
  const replyEvent = useReplyEvent();
  const setReminders = useSetEventReminders();
  const setRecurrence = useSetEventRecurrence();
  const support = useRecurrenceSupport();
  const defaults = useReminderDefaults().data;
  const defaultsOf = (calendarId: string): Reminder[] => defaults?.get(calendarId) ?? [];

  const [form, setForm] = useState<Form | null>(null);
  /** Changes the form of this number, if it is still the one open. */
  const patchForm = (id: number, patch: Partial<Form>) =>
    setForm((open) => (open?.id === id ? { ...open, ...patch } : open));
  const closeForm = (id: number) => setForm((open) => (open?.id === id ? null : open));
  /** The form on screen: null once it is closed, or the page left. */
  const onScreen = useRef<Form | null>(null);
  useEffect(() => {
    onScreen.current = form;
  }, [form]);
  useEffect(
    () => () => {
      onScreen.current?.creation?.stop();
      onScreen.current = null;
    },
    [],
  );
  /** False once the page is left: a notice on it would be read by nobody. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const isOpen = (id: number) => onScreen.current?.id === id;
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [replying, setReplying] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';

  const go = (nextView: View, day: Date | null) =>
    void navigate({ to: '/calendar', search: searchFor(nextView, day) });
  const step = (n: number) => go(view, stepAnchor(view, anchor, n));
  /** Changing view keeps what the user is looking at: today when the period shown holds it, else its middle. */
  const switchTo = (next: View) => {
    const today = wall(now, zone).day;
    const holdsToday =
      today.getTime() >= first.getTime() && today.getTime() <= addDays(first, count - 1).getTime();
    const middle = view === 'week' && next === 'month' ? addDays(first, 3) : anchor;
    go(next, next === view ? anchor : holdsToday ? today : middle);
  };

  // On the period that holds today, going to it would change nothing: today is brought into view instead,
  // the current-time line in the week and the list, today's cell (focused) in the month. The list leaves the free days
  // out: with nothing today it has no line, and starts from today instead.
  const goToday = () => {
    const today = wall(now, zone).day;
    if (today.getTime() < first.getTime() || today.getTime() > addDays(first, count - 1).getTime()) {
      go(view, null);
      return;
    }
    if (view === 'month') document.querySelector<HTMLElement>('main [aria-current="date"]')?.focus();
    else {
      const line = document.getElementById(NOW_LINE);
      if (line) line.scrollIntoView({ block: 'center' });
      else go(view, null);
    }
  };

  // A calendar the user hid shows no events; before the list loads, everything shows.
  const hidden = new Set(calendars.filter((c) => !c.visible || c.ignored).map((c) => c.id));
  // The same event held by several calendars is shown as one, in every view.
  const apart = (events.data?.events ?? []).filter((e) => !hidden.has(e.calendarId));
  const calendarIds = calendars.map((c) => c.id);
  const shown = mergeSame(apart, calendarIds);
  const calendarById = new Map(calendars.map((c) => [c.id, c]));

  const writable = calendars.filter((c) => !c.readOnly && !c.ignored);
  const calendarPrefs = useCalendarPrefs();
  const defaultCalendar = pickCalendar(writable, calendarPrefs.defaultCalendarId, lastCalendarId());

  const openNew = (slot: { day: Date; start: number; end: number }) => {
    const draft = {
      ...newDraft({ ...slot, calendarId: defaultCalendar }),
      reminders: defaultsOf(defaultCalendar),
    };
    setForm(openForm(draft, newEventCreation(queryClient)));
  };

  // "Nouvel événement" of the left column asks through `?new=1`: the next full hour of today, else 9:00.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once per request, whatever else changes
  useEffect(() => {
    if (!params.new) return;
    const today = wall(now, zone);
    const lastShown = addDays(first, count - 1);
    // Today when the period shown holds it, else the day the agenda is on.
    const day =
      today.day.getTime() >= first.getTime() && today.day.getTime() <= lastShown.getTime()
        ? today.day
        : anchor;
    const start =
      day.getTime() === today.day.getTime()
        ? Math.min((Math.floor(today.minutes / 60) + 1) * 60, 22 * 60)
        : 9 * 60;
    openNew({ day, start, end: start + 60 });
    void navigate({
      to: '/calendar',
      search: searchFor(view, parseIsoDay(params.week ?? '')),
      replace: true,
    });
  }, [params.new]);

  // « Nouvel événement » of the command palette, which brings the agenda up first: the same as the button.
  useCommand('newEvent', () => {
    void navigate({
      to: '/calendar',
      search: { ...searchFor(view, parseIsoDay(params.week ?? '')), new: '1' },
    });
  });

  // The calendar list may load after the form opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `defaultsOf` reads the defaults, which are not a reason to run again
  useEffect(() => {
    if (form && form.draft.calendarId === '' && defaultCalendar) {
      setForm({
        ...form,
        draft: { ...form.draft, calendarId: defaultCalendar, reminders: defaultsOf(defaultCalendar) },
      });
    }
  }, [form, defaultCalendar]);

  // The other reminders of an event being edited are read when its form opens.
  const loading = form?.initial && !form.draft.remindersLoaded ? form.draft.eventId : null;
  const extras = useEventReminders(loading ?? undefined, form?.draft.recurrenceId ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per answer of the read
  useEffect(() => {
    if (!form || !loading || form.draft.eventId !== loading) return;
    if (!extras.isSuccess && !extras.isError) return;
    // A route that is not there (404) leaves the reminder the event carries.
    const list = extras.isSuccess ? extras.data.reminders : form.draft.reminders;
    const mark = (d: Draft): Draft => ({ ...d, reminders: list, remindersLoaded: true });
    setForm({
      ...form,
      draft: sameReminders(form.draft.reminders, form.initial?.reminders ?? [])
        ? mark(form.draft)
        : { ...form.draft, remindersLoaded: true },
      initial: form.initial ? mark(form.initial) : null,
    });
  }, [extras.isSuccess, extras.isError, loading]);

  // A series the contract's rule cannot say (weekdays, "the second Thursday") is read in full when its form opens.
  const rulePending =
    form?.initial && form.draft.recurrenceCustom && !form.draft.recurrenceLoaded && support.rules
      ? form.draft.eventId
      : null;
  const fullRule = useEventRecurrence(rulePending ?? undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per answer of the read
  useEffect(() => {
    if (!form || !rulePending || form.draft.eventId !== rulePending) return;
    if (!fullRule.isSuccess && !fullRule.isError) return;
    const start = ruleStartOf(form.draft);
    // A rule the editor cannot show without changing it stays "custom, kept as it is".
    const rule = fullRule.isSuccess && start ? fromWire(fullRule.data.rule, start) : null;
    const mark = (d: Draft): Draft =>
      rule
        ? { ...d, recurrence: rule, recurrenceInitial: rule, recurrenceCustom: false, recurrenceLoaded: true }
        : { ...d, recurrenceLoaded: true };
    setForm({ ...form, draft: mark(form.draft), initial: form.initial ? mark(form.initial) : null });
  }, [fullRule.isSuccess, fullRule.isError, rulePending]);

  const finishWrite = (
    title: string,
    result: { inviteError?: string | undefined; inviteErrorCode?: string | undefined },
  ) => {
    const unsure = result.inviteErrorCode === 'check_sent';
    if (!unsure && !result.inviteError) return;
    const why = unsure ? null : (result.inviteError ?? null);
    if (!here.current) sayUntoldLate(title, why);
    else setNotice(why === null ? t.agenda.errors.inviteUnsure : t.agenda.errors.inviteFailed(why));
  };

  /** The failure of a write made without a form: on the page, or outside of it once it is left. */
  const failWrite = (
    what: 'change' | 'copy' | 'delete',
    title: string,
    err: unknown,
    say: { text?: string; mayBeThere?: boolean } = {},
  ) => {
    if (here.current) setNotice(say.text ?? writeError(err));
    else sayLate(what, title, err, say.mayBeThere);
  };

  async function save(scope: Scope) {
    if (!form) return;
    const { id, draft, initial, creation } = form;
    let eventId: string | null = draft.eventId;
    // What the reminders and the rule are written for, after the event itself.
    let followUp: Scope = scope;
    try {
      if (creation) {
        const body = createBody(draft, zone);
        if (!body) return;
        patchForm(id, { busy: true, error: null });
        const made = await create.mutateAsync({ creation, body });
        rememberCalendar(draft.calendarId);
        eventId = made.eventId;
        finishWrite(draft.summary, made);
      } else {
        if (!draft.eventId || !initial) return;
        const body = updateBody(draft, initial, zone, scope);
        if (!body) return;
        patchForm(id, { busy: true, error: null });
        // A change of reminders alone has nothing for this route to write.
        const nothing = scope === 'all' && Object.keys(body).every((k) => k === 'lang' || k === 'scope');
        if (!nothing) {
          const done = await update.mutateAsync({ eventId: draft.eventId, body });
          finishWrite(draft.summary, done);
          // "This and the following" split the series: the edited occurrences are the new one's, all of it.
          if (scope === 'following') {
            eventId = done.eventId ?? eventId;
            followUp = 'all';
          }
        }
      }
    } catch (err) {
      if (isOpen(id)) patchForm(id, { busy: false, error: writeError(err) });
      else sayLate('save', draft.summary, err, creation?.mayBeThere);
      return;
    }
    // The first relative reminder went with the event; anything more goes by its own route, and its failure is
    // said, because the event itself is saved.
    const before = initial?.reminders ?? [];
    const extra =
      !sameReminders(draft.reminders, before) && !(fitsLegacy(draft.reminders) && fitsLegacy(before));
    if (extra && eventId) {
      try {
        await setReminders.mutateAsync({
          eventId,
          reminders: draft.reminders,
          scope: followUp,
          recurrenceId: followUp === 'all' ? null : draft.recurrenceId,
        });
      } catch (err) {
        if (isOpen(id)) setNotice(tr.extraFailed);
        else sayLate('save', draft.summary, err, true);
      }
    }
    // The contract's rule carries the step and the end; the weekdays, or "the second Thursday", go by their own
    // route, and its failure is said as well.
    const ruleStart = ruleStartOf(draft);
    if (eventId && ruleStart && draft.recurrence && needsWireRule(draft, initial)) {
      try {
        await setRecurrence.mutateAsync({
          eventId,
          rule: toWire(draft.recurrence, ruleStart),
          scope: followUp,
          recurrenceId: followUp === 'all' ? null : draft.recurrenceId,
        });
      } catch (err) {
        if (isOpen(id)) setNotice(trc.extraFailed);
        else sayLate('save', draft.summary, err, true);
      }
    }
    closeForm(id);
  }

  const submit = () => {
    if (!form) return;
    if (form.initial && isUnchanged(form.draft, form.initial, zone)) {
      setForm(null);
      return;
    }
    if (form.initial && form.draft.isRecurring) setPending({ kind: 'save' });
    else void save('all');
  };

  async function doMove(o: Occurrence, start: Date, end: Date) {
    try {
      const body = moveBody(o, start, end, zone);
      finishWrite(o.summary, await moveEvent.mutateAsync({ eventId: o.eventId, body }));
    } catch (err) {
      failWrite('change', o.summary, err);
    }
  }

  async function doShift(o: Occurrence, move: number, grow: number) {
    const body = shiftBody(o, move, grow, zone);
    if (!body) return;
    try {
      finishWrite(o.summary, await moveEvent.mutateAsync({ eventId: o.eventId, body }));
    } catch (err) {
      failWrite('change', o.summary, err);
    }
  }

  async function doDelete(target: Target, scope: Scope, fromForm: number | null) {
    if (fromForm !== null) patchForm(fromForm, { busy: true, error: null });
    try {
      finishWrite(
        target.title,
        await remove.mutateAsync({ eventId: target.eventId, scope, recurrenceId: target.recurrenceId }),
      );
      if (fromForm !== null) closeForm(fromForm);
    } catch (err) {
      if (fromForm !== null && !isOpen(fromForm)) sayLate('delete', target.title, err);
      else if (fromForm !== null) patchForm(fromForm, { busy: false, error: writeError(err) });
      else failWrite('delete', target.title, err);
    }
  }

  // The details an occurrence is asked to show (from a search or the palette) come up once, on the first of its drawings.
  const claimed = useRef<string | null>(null);
  // The address no longer asks: the same occurrence may be asked for again.
  useEffect(() => {
    if (!params.open) claimed.current = null;
  }, [params.open]);
  const claimOpen = (id: string): boolean => {
    if (params.open !== id || claimed.current === id) return false;
    claimed.current = id;
    // The address keeps no trace of it: a reload does not open it again.
    void navigate({ to: '/calendar', search: { ...params, open: undefined }, replace: true });
    return true;
  };

  /** The copies whose answer was lost, by the occurrence copied. */
  const copies = useRef(new Map<string, EventCreation>());

  const actions: Actions = {
    zone,
    calendarOf: (id) => calendarById.get(id),
    replying,
    asked: params.open,
    claimOpen,
    create: openNew,
    edit: (o) => {
      setForm(openForm(draftFromOccurrence(o, zone), null));
    },
    duplicate: (o) => {
      setNotice(null);
      const body = duplicateBody(o, zone);
      if (!body) return;
      // Asked again after a lost answer, it is the same copy: the first one may be there.
      const creation = copies.current.get(o.id) ?? newEventCreation(queryClient);
      copies.current.delete(o.id);
      create.mutateAsync({ creation, body }).then(
        (made) => {
          rememberCalendar(body.calendarId);
          finishWrite(o.summary, made);
        },
        (err) => {
          if (err instanceof NoAnswerError) copies.current.set(o.id, creation);
          failWrite('copy', o.summary, err, { mayBeThere: creation.mayBeThere });
        },
      );
    },
    changeCalendar: (o, calendarId) => {
      setNotice(null);
      update.mutateAsync({ eventId: o.eventId, body: calendarBody(calendarId) }).then(
        (done) => finishWrite(o.summary, done),
        (err) => failWrite('change', o.summary, err),
      );
    },
    remove: (o) => setPending({ kind: 'delete', target: targetOf(o), fromForm: null }),
    move: (o, start, end) => {
      setNotice(null);
      void doMove(o, start, end);
    },
    moveDays: (o, move, grow) => {
      setNotice(null);
      void doShift(o, move, grow);
    },
    reply: async (o: Occurrence, answer: Answer) => {
      setNotice(null);
      setReplying(o.id);
      try {
        const done = await replyEvent.mutateAsync({ eventId: o.eventId, status: answer, zone });
        finishWrite(o.summary, done);
      } catch (err) {
        failWrite('change', o.summary, err, { text: answerError(err) });
      } finally {
        setReplying(null);
      }
    },
  };

  useAgendaKeys(
    {
      today: () => go(view, null),
      next: () => step(1),
      previous: () => step(-1),
      view: (v) => {
        setQuery('');
        switchTo(v);
      },
    },
    !form && !pending && !searching,
  );

  // Printing (the button, or the browser's own) shows the agenda alone.
  useEffect(() => {
    const on = () => document.body.setAttribute('data-agenda-print', '');
    const off = () => document.body.removeAttribute('data-agenda-print');
    window.addEventListener('beforeprint', on);
    window.addEventListener('afterprint', off);
    return () => {
      window.removeEventListener('beforeprint', on);
      window.removeEventListener('afterprint', off);
      off();
    };
  }, []);

  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const ghost =
    form &&
    !form.initial &&
    !form.draft.allDay &&
    form.draft.startDay === form.draft.endDay &&
    !draftProblem(form.draft, zone)
      ? (() => {
          const d = form.draft;
          const day = parseIsoDay(d.startDay);
          const [sh, sm] = d.startTime.split(':').map(Number);
          const [eh, em] = d.endTime.split(':').map(Number);
          if (!day) return null;
          return {
            day,
            start: (sh ?? 0) * 60 + (sm ?? 0),
            end: (eh ?? 0) * 60 + (em ?? 0),
            label: d.summary || t.agenda.untitled,
          };
        })()
      : null;

  const deleting = pending?.kind === 'delete' ? pending : null;
  const ruleChanged =
    !!form?.initial &&
    !form.draft.recurrenceCustom &&
    !sameRule(form.draft.recurrence, form.initial.recurrence);

  return (
    <ActionsContext.Provider value={actions}>
      <div className={s.page}>
        <header className={s.header} data-print-header>
          <h1 className={s.title}>
            <DateJump
              title={periodTitle(view, anchor, first, wall(now, zone).day)}
              anchor={anchor}
              today={wall(now, zone).day}
              firstDay={firstDay}
              onPick={(day) => {
                setQuery('');
                go(view, day);
              }}
            />
          </h1>
          <AriaButton className={s.icon} aria-label={LABELS[view].previous} onPress={() => step(-1)}>
            <Prev />
          </AriaButton>
          <AriaButton className={s.icon} aria-label={LABELS[view].next} onPress={() => step(1)}>
            <Next />
          </AriaButton>
          <AriaButton className={s.print} data-noprint aria-label={tc.print} onPress={() => window.print()}>
            <Printer />
          </AriaButton>
          <AriaButton className={s.today} onPress={goToday}>
            {t.agenda.today}
          </AriaButton>
          <label className={s.search}>
            <IconSearch size="sm" />
            <input
              type="search"
              className={s.searchInput}
              aria-label={t.agenda.searchLabel}
              placeholder={t.agenda.searchPlaceholder}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                setQuery('');
                e.currentTarget.blur();
              }}
            />
          </label>
          <fieldset className={s.views}>
            <legend className="sr-only">{t.agenda.view}</legend>
            {VIEWS.map((v) => (
              <AriaButton
                key={v.view}
                className={s.view}
                data-current={view === v.view || undefined}
                aria-pressed={view === v.view}
                onPress={() => {
                  setQuery('');
                  switchTo(v.view);
                }}
              >
                {v.label}
              </AriaButton>
            ))}
          </fieldset>
          {/* A narrow page: the same choice as a menu that names the view shown (Calendar.module.css swaps them). */}
          <MenuTrigger>
            <AriaButton
              className={s.viewMenu}
              aria-label={`${t.agenda.view} : ${VIEWS.find((v) => v.view === view)?.label}`}
            >
              {VIEWS.find((v) => v.view === view)?.label}
              <IconChevronDown size="sm" />
            </AriaButton>
            <Popover placement="bottom end" className={p.popover}>
              <Menu
                className={p.menu}
                aria-label={t.agenda.view}
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[view]}
                onSelectionChange={(keys) => {
                  const picked = [...keys][0] as View | undefined;
                  if (!picked) return;
                  setQuery('');
                  switchTo(picked);
                }}
              >
                {VIEWS.map((v) => (
                  <MenuItem
                    key={v.view}
                    id={v.view}
                    className={`${p.item} ${s.viewItem}`}
                    textValue={v.label}
                  >
                    {v.label}
                  </MenuItem>
                ))}
              </Menu>
            </Popover>
          </MenuTrigger>
        </header>
        {events.isError && <LoadError message={t.agenda.unavailable} onRetry={() => void events.refetch()} />}
        {notice && (
          <div role="alert" className={s.error}>
            <span>{notice}</span>
            <AriaButton className={s.dismiss} onPress={() => setNotice(null)}>
              {t.agenda.errors.dismiss}
            </AriaButton>
          </div>
        )}
        {searching ? (
          <SearchResults
            query={query}
            zone={zone}
            calendars={calendars}
            onOpen={(e) => {
              const day = e.allDay ? parseIsoDay(e.start) : wall(new Date(e.start), zone).day;
              setQuery('');
              // The week, not the month, where an event cannot be crowded out of its cell; then its details open.
              const next = view === 'month' ? 'week' : view;
              claimed.current = null;
              void navigate({ to: '/calendar', search: { ...searchFor(next, day), open: e.id } });
            }}
          />
        ) : (
          // Another view (week, month, list) fades in; moving along the same one does not.
          <div key={view} className={`${s.viewPane} motion-fade-in`}>
            {view === 'list' ? (
              <ListView days={days} now={now} zone={zone} events={shown} />
            ) : view === 'month' ? (
              <MonthGrid
                days={days}
                month={startOfMonth(anchor)}
                now={now}
                events={shown}
                onOpenDay={(d) => go('week', d)}
              />
            ) : (
              <TimeGrid
                days={days}
                now={now}
                zone={zone}
                events={shown}
                apart={apart}
                calendars={calendarIds}
                ghost={ghost}
                workingHours={calendarPrefs.workingHours}
              />
            )}
          </div>
        )}
      </div>

      {form && (
        <EventForm
          draft={form.draft}
          onChange={(draft) =>
            setForm({
              ...form,
              // A new event follows the default reminders of the calendar chosen, until they were edited.
              draft:
                !form.initial &&
                draft.calendarId !== form.draft.calendarId &&
                sameReminders(form.draft.reminders, defaultsOf(form.draft.calendarId))
                  ? { ...draft, reminders: defaultsOf(draft.calendarId) }
                  : draft,
            })
          }
          calendars={calendars}
          zone={zone}
          error={form.error}
          busy={form.busy}
          onSubmit={submit}
          onCancel={() => {
            form.creation?.stop();
            closeForm(form.id);
          }}
          onDelete={
            form.initial && form.draft.eventId
              ? () =>
                  setPending({
                    kind: 'delete',
                    fromForm: form.id,
                    target: {
                      eventId: form.draft.eventId ?? '',
                      recurrenceId: form.draft.recurrenceId,
                      isRecurring: form.draft.isRecurring,
                      title: form.draft.summary || t.agenda.untitled,
                      guests: form.draft.attendees.length > 0,
                      imported: form.draft.guestsImported,
                    },
                  })
              : undefined
          }
        />
      )}

      {pending && pending.kind !== 'delete' && (
        <ScopeDialog
          title={t.agenda.scope.save}
          text={support.following ? trc.scope.followingEdit : t.agenda.scope.saveText}
          note={ruleChanged ? trc.scope.ruleChanged : undefined}
          choices={[
            // One occurrence cannot take another rule: the choice is not offered when the rule was changed.
            ...(ruleChanged ? [] : [{ key: 'this', label: t.agenda.scope.this, primary: true }]),
            ...(support.following
              ? [{ key: 'following', label: trc.scope.following, primary: ruleChanged }]
              : []),
            { key: 'all', label: t.agenda.scope.all },
          ]}
          onCancel={() => setPending(null)}
          onChoose={(key) => {
            setPending(null);
            void save(key === 'this' ? 'this' : key === 'following' ? 'following' : 'all');
          }}
        />
      )}

      {deleting && (
        <ScopeDialog
          title={deleting.target.isRecurring ? t.agenda.scope.remove : t.agenda.scope.confirmTitle}
          text={
            deleting.target.isRecurring
              ? support.following
                ? trc.scope.followingDelete
                : t.agenda.scope.removeText
              : t.agenda.scope.confirmText(deleting.target.title)
          }
          note={
            deleting.target.imported
              ? tc.guestsUntold
              : deleting.target.guests
                ? t.agenda.scope.confirmGuests
                : undefined
          }
          choices={
            deleting.target.isRecurring
              ? [
                  { key: 'this', label: t.agenda.scope.this, danger: true },
                  ...(support.following
                    ? [{ key: 'following', label: trc.scope.following, danger: true }]
                    : []),
                  { key: 'all', label: t.agenda.scope.all, danger: true },
                ]
              : [{ key: 'all', label: t.agenda.delete, danger: true }]
          }
          onCancel={() => setPending(null)}
          onChoose={(key) => {
            const current = deleting;
            setPending(null);
            void doDelete(
              current.target,
              key === 'this' ? 'this' : key === 'following' ? 'following' : 'all',
              current.fromForm,
            );
          }}
        />
      )}
    </ActionsContext.Provider>
  );
}
