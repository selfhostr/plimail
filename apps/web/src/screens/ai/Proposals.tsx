// What "Extraire les tâches" and "Ajouter à l'agenda" propose. Nothing is written until the user confirms,
// and what is written goes through the Tasks and Agenda routes, as if typed there.
import { route } from '@plimail/client';
import type { ProposedEvent, ProposedOverlap, ProposedTask } from '@plimail/contract';
import { Button, IconCalendar } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-aria-components';
import { api, useCalendars } from '../../app/api.ts';
import { CannotTellError, CreateGoneError, CreateRemovedError, NoAnswerError } from '../../app/createOnce.ts';
import {
  lastCalendarId,
  pickCalendar,
  rememberCalendar,
  useCalendarPrefs,
  useCalendarView,
} from '../../settings/calendar/calendarPrefs.ts';
import { newEventCreation } from '../calendar/create.ts';
import { sayLate, writeError } from '../calendar/errors.ts';
import { whenText } from '../calendar/whenText.ts';
import { useTaskLists } from '../tasks/api.ts';
import { taskRoutes } from '../tasks/contract.ts';
import s from './Ai.module.css';
import { eventHref, eventTitle } from './about.tsx';
import { dueLabel } from './proposed.ts';
import { ta } from './strings.ts';

/** A proposed due date as the task routes take it: a day, or a UTC instant to the second. */
export function taskDue(due: ProposedTask['due']) {
  if (!due) return null;
  if (due.dateOnly) return { value: due.value.slice(0, 10), dateOnly: true, tzid: null };
  const d = new Date(due.value);
  if (Number.isNaN(d.getTime())) return null;
  return { value: d.toISOString().replace(/\.\d{3}Z$/, 'Z'), dateOnly: false, tzid: null };
}

/** `YYYY-MM-DDTHH:mm` in the browser's zone, what `<input type="datetime-local">` takes. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export type Outcome = { created: number; failed: number };

export function TasksProposal({
  tasks,
  messageId,
  settled = null,
  onSettled,
}: {
  tasks: readonly ProposedTask[];
  messageId: string | null;
  /** What was created already, when the proposal is shown again. */
  settled?: Outcome | null;
  onSettled?: (outcome: Outcome) => void;
}) {
  const lists = useTaskLists();
  const qc = useQueryClient();
  const writable = (lists.data?.lists ?? []).filter((l) => !l.readOnly);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(tasks.map((_, i) => i)));
  const [listId, setListId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(settled);
  const target = listId ?? writable[0]?.id ?? null;

  if (tasks.length === 0) return <p className={s.ok}>{ta.tasks.none}</p>;

  const create = async () => {
    if (!target) return;
    setBusy(true);
    const picked = tasks.filter((_, i) => chosen.has(i));
    const results = await Promise.allSettled(
      picked.map((task) =>
        api.call(taskRoutes.createTask, {
          params: { id: target },
          body: { summary: task.summary, description: task.description, due: taskDue(task.due), messageId },
        }),
      ),
    );
    const created = results.filter((r) => r.status === 'fulfilled').length;
    const all = { created, failed: results.length - created };
    setOutcome(all);
    onSettled?.(all);
    setBusy(false);
    void qc.invalidateQueries({ queryKey: [taskRoutes.listTasks.id, { id: target }] });
  };

  return (
    <>
      <ul className={s.tasks} aria-label={ta.panel.tasks}>
        {tasks.map((task, i) => {
          const due = dueLabel(task.due);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: proposals have no id and never reorder.
            <li key={i}>
              <label className={s.task}>
                <input
                  type="checkbox"
                  checked={chosen.has(i)}
                  disabled={busy || outcome !== null}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(i);
                    else next.delete(i);
                    setChosen(next);
                  }}
                />
                <span className={s.taskText}>
                  {task.summary}
                  {due ? <span className={s.taskHint}>{ta.tasks.due(due)}</span> : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {outcome ? (
        <p role="status" className={outcome.failed ? s.error : s.ok}>
          {[
            outcome.created ? ta.tasks.created(outcome.created) : '',
            outcome.failed ? ta.tasks.failed(outcome.failed) : '',
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : lists.isSuccess && writable.length === 0 ? (
        <p className={s.error}>{ta.tasks.noList}</p>
      ) : (
        <div className={s.panelFoot}>
          <label className={s.check}>
            {ta.tasks.list}
            <select
              className={s.smallSelect}
              value={target ?? ''}
              disabled={busy || !lists.isSuccess}
              onChange={(e) => setListId(e.target.value)}
            >
              {writable.map((l) => (
                <option key={l.id} value={l.id}>
                  {writable.some((o) => o.id !== l.id && o.name === l.name)
                    ? `${l.name} (${l.accountName})`
                    : l.name}
                </option>
              ))}
            </select>
          </label>
          <span className={s.disclaimer} />
          <Button
            variant="primary"
            isDisabled={busy || !target || chosen.size === 0}
            onPress={() => void create()}
          >
            {ta.tasks.create(chosen.size)}
          </Button>
        </div>
      )}
    </>
  );
}

export function EventProposal({
  event,
  overlaps,
  settled = false,
  onSettled,
}: {
  event: ProposedEvent | null;
  /** What the calendar has at the proposed time already: said while that time is kept. */
  overlaps: readonly ProposedOverlap[];
  /** Added already, when the proposal is shown again. */
  settled?: boolean;
  onSettled?: () => void;
}) {
  const calendars = useCalendars();
  const qc = useQueryClient();
  const writable = (calendars.data ?? []).filter((c) => !c.readOnly && !c.ignored);
  const [form, setForm] = useState(() =>
    event
      ? {
          summary: event.summary,
          allDay: event.allDay,
          start: event.allDay ? event.start.slice(0, 10) : toLocalInput(event.start),
          end: event.allDay ? event.end.slice(0, 10) : toLocalInput(event.end),
          location: event.location ?? '',
        }
      : null,
  );
  const { zone } = useCalendarView();
  const [proposed] = useState(form);
  const [calendarId, setCalendarId] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'added'>(settled ? 'added' : 'idle');
  const [failure, setFailure] = useState<string | null>(null);
  // One event for this proposal, however many times it is asked.
  const [creation] = useState(newEventCreation);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    creation.resume();
    return () => {
      shown.current = false;
      creation.stop();
    };
  }, [creation]);
  const { defaultCalendarId } = useCalendarPrefs();
  const target = calendarId ?? (pickCalendar(writable, defaultCalendarId, lastCalendarId()) || null);

  if (!event || !form) return <p className={s.ok}>{ta.event.none}</p>;

  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const add = async () => {
    if (!target) return;
    setState('busy');
    setFailure(null);
    try {
      await creation.save({
        calendarId: target,
        summary: form.summary,
        allDay: form.allDay,
        start: form.allDay ? form.start : new Date(form.start).toISOString(),
        end: form.allDay ? form.end : new Date(form.end).toISOString(),
        timezone: form.allDay ? null : Intl.DateTimeFormat().resolvedOptions().timeZone,
        location: form.location.trim() || null,
        description: event.description,
      });
      rememberCalendar(target);
      setState('added');
      onSettled?.();
    } catch (err) {
      if (!shown.current) sayLate('save', form.summary, err, creation.mayBeThere);
      const told =
        err instanceof NoAnswerError ||
        err instanceof CreateGoneError ||
        err instanceof CreateRemovedError ||
        err instanceof CannotTellError;
      setFailure(told ? writeError(err) : ta.event.failed);
      setState('idle');
    }
    void qc.invalidateQueries({ queryKey: [route('calendar.listEvents').id] });
  };

  const type = form.allDay ? 'date' : 'datetime-local';
  const locked = state === 'busy' || state === 'added';
  return (
    <>
      <fieldset className={s.fields} disabled={locked}>
        <label className={`${s.field} ${s.fieldWide}`}>
          {ta.event.title}
          <input
            className={s.input}
            value={form.summary}
            onChange={(e) => set({ summary: e.target.value })}
          />
        </label>
        <label className={s.field}>
          {ta.event.start}
          <input
            className={s.input}
            type={type}
            value={form.start}
            onChange={(e) => set({ start: e.target.value })}
          />
        </label>
        <label className={s.field}>
          {ta.event.end}
          <input
            className={s.input}
            type={type}
            value={form.end}
            onChange={(e) => set({ end: e.target.value })}
          />
        </label>
        <label className={`${s.field} ${s.fieldWide}`}>
          {ta.event.location}
          <input
            className={s.input}
            value={form.location}
            onChange={(e) => set({ location: e.target.value })}
          />
        </label>
      </fieldset>
      {overlaps.length && form.start === proposed?.start && form.end === proposed.end ? (
        <p className={s.overlaps}>
          {ta.event.overlaps}
          {overlaps.map((o) => (
            <Link key={`${o.eventId}:${o.recurrenceId}`} className={s.cite} href={eventHref(o, zone)}>
              <IconCalendar size="sm" />
              <span className={s.citeSubject}>{eventTitle(o)}</span>
              <span className={s.citeDate}>{whenText(o, zone)}</span>
            </Link>
          ))}
        </p>
      ) : null}
      {state === 'added' ? (
        <p role="status" className={s.ok}>
          {ta.event.added}
        </p>
      ) : calendars.isSuccess && writable.length === 0 ? (
        <p className={s.error}>{ta.event.noCalendar}</p>
      ) : (
        <div className={s.panelFoot}>
          <label className={s.check}>
            {ta.event.calendar}
            <select
              className={s.smallSelect}
              value={target ?? ''}
              disabled={locked || !calendars.isSuccess}
              onChange={(e) => setCalendarId(e.target.value)}
            >
              {writable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName ?? c.name}
                </option>
              ))}
            </select>
          </label>
          {failure ? (
            <p role="alert" className={s.error}>
              {failure}
            </p>
          ) : (
            <span className={s.disclaimer} />
          )}
          <Button
            variant="primary"
            isDisabled={locked || !target || !form.summary.trim() || !form.start || !form.end}
            onPress={() => void add()}
          >
            {ta.event.add}
          </Button>
        </div>
      )}
    </>
  );
}
