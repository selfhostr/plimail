// What "Extraire les tâches" and "Ajouter à l'agenda" propose. Nothing is written until the user confirms,
// and what is written goes through the Tasks and Agenda routes, as if typed there.
import { route } from '@plimail/client';
import type { ProposedEvent, ProposedTask } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useCalendars } from '../../app/api.ts';
import { timeOptions } from '../../i18n/core.ts';
import { swissLocale } from '../../shell/swissLocale.ts';
import { useTaskLists } from '../tasks/api.ts';
import { taskRoutes } from '../tasks/contract.ts';
import s from './Ai.module.css';
import { ta } from './strings.ts';

function dueLabel(due: ProposedTask['due']): string | null {
  if (!due) return null;
  const d = due.dateOnly ? new Date(`${due.value}T12:00:00`) : new Date(due.value);
  if (Number.isNaN(d.getTime())) return due.value;
  return due.dateOnly
    ? d.toLocaleDateString(swissLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
    : d.toLocaleString(swissLocale(), {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
        ...timeOptions(),
      });
}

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

export function TasksProposal({
  tasks,
  messageId,
}: {
  tasks: readonly ProposedTask[];
  messageId: string | null;
}) {
  const lists = useTaskLists();
  const qc = useQueryClient();
  const writable = (lists.data?.lists ?? []).filter((l) => !l.readOnly);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(tasks.map((_, i) => i)));
  const [listId, setListId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ created: number; failed: number } | null>(null);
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
    setOutcome({ created, failed: results.length - created });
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
          <Button isDisabled={busy || !target || chosen.size === 0} onPress={() => void create()}>
            {ta.tasks.create(chosen.size)}
          </Button>
        </div>
      )}
    </>
  );
}

export function EventProposal({ event }: { event: ProposedEvent | null }) {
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
  const [calendarId, setCalendarId] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'added' | 'failed'>('idle');
  const target = calendarId ?? writable[0]?.id ?? null;

  if (!event || !form) return <p className={s.ok}>{ta.event.none}</p>;

  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const add = async () => {
    if (!target) return;
    setState('busy');
    try {
      await api.call(route('calendar.createEvent'), {
        body: {
          calendarId: target,
          summary: form.summary,
          allDay: form.allDay,
          start: form.allDay ? form.start : new Date(form.start).toISOString(),
          end: form.allDay ? form.end : new Date(form.end).toISOString(),
          timezone: form.allDay ? null : Intl.DateTimeFormat().resolvedOptions().timeZone,
          location: form.location.trim() || null,
          description: event.description,
        },
      });
      setState('added');
      void qc.invalidateQueries({ queryKey: [route('calendar.listEvents').id] });
    } catch {
      setState('failed');
    }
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
          {state === 'failed' ? (
            <p role="alert" className={s.error}>
              {ta.event.failed}
            </p>
          ) : (
            <span className={s.disclaimer} />
          )}
          <Button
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
