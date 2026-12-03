// The panel at the right of the list: everything about one task, saved as it is changed.
import { IconClose, IconTrash } from '@plimail/ui';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { t } from '../../strings.ts';
import { trc } from '../calendar/moreStrings.ts';
import { RecurrenceEditor } from '../calendar/RecurrenceEditor.tsx';
import type { Rule } from '../calendar/recurrence.ts';
import type { useTaskWrites } from './api.ts';
import type { Task, TaskList } from './contract.ts';
import d from './Detail.module.css';
import { joinDue, splitDue } from './detailModel.ts';
import { MailChip } from './MailChip.tsx';
import { isDone, subtasksOf } from './model.ts';
import { anchorOf, dayNote, repeatProblem, rruleOfRule, ruleOfTask, type TaskRule } from './rrule.ts';

type Writes = ReturnType<typeof useTaskWrites>;

const REMINDERS = [0, 5, 15, 30, 60, 120, 1440, 2880];
const PRIORITIES: { value: number | null; label: string }[] = [
  { value: null, label: t.tasksScreen.priorityNone },
  { value: 1, label: t.tasksScreen.priorityHigh },
  { value: 5, label: t.tasksScreen.priorityMedium },
  { value: 9, label: t.tasksScreen.priorityLow },
];

/** A text the user is typing: it is sent when they leave the field, and given up on Escape. */
function useDraft(value: string, commit: (next: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value;
  return {
    text,
    onChange: (next: string) => setDraft(next),
    onBlur: () => {
      if (draft !== null && draft !== value) commit(draft);
      setDraft(null);
    },
    onKeyDown: (e: KeyboardEvent, multiline = false) => {
      if (e.key === 'Escape' && draft !== null) {
        e.stopPropagation();
        setDraft(null);
      } else if (e.key === 'Enter' && !multiline && !e.nativeEvent.isComposing) {
        (e.currentTarget as HTMLElement).blur();
      }
    },
  };
}

export function TaskDetail(props: {
  task: Task;
  tasks: readonly Task[];
  list: TaskList | undefined;
  writes: Writes;
  onClose: () => void;
}) {
  const { task, tasks, list, writes, onClose } = props;
  const title = useRef<HTMLInputElement>(null);
  const readOnly = list?.readOnly ?? false;

  // Opening a task puts the cursor on its title; closing it gives the row its focus back (the page does).
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a different task moves the focus
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [task.id]);

  const { date, time } = splitDue(task);
  const done = isDone(task);
  const subtasks = subtasksOf(tasks, task);

  const name = useDraft(task.summary, (next) => {
    if (next.trim()) void writes.update(task, { summary: next.trim() });
  });
  const notes = useDraft(task.description ?? '', (next) => {
    void writes.update(task, { description: next.trim() ? next : null });
  });

  const setDue = (nextDate: string, nextTime: string) => {
    const due = joinDue(nextDate, nextTime);
    if (due === undefined) return;
    // Without a day there is nothing to remind of or repeat.
    void writes.update(task, { due, ...(due === null ? { reminderMinutes: null, rrule: null } : {}) });
  };

  return (
    <aside
      className={d.aside}
      aria-label={t.tasksScreen.detail}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) onClose();
      }}
    >
      <div className={d.top}>
        <button
          type="button"
          className={`${d.check} ${done ? d.checked : ''}`}
          aria-label={done ? t.tasksScreen.reopen(task.summary) : t.tasksScreen.complete(task.summary)}
          onClick={() => (done ? writes.reopen(task) : writes.complete(task))}
        />
        <span className={d.grow} />
        <AriaButton
          className={d.iconBtn}
          aria-label={t.tasksScreen.deleteTask}
          onPress={() => writes.remove(task, subtasks)}
        >
          <IconTrash size="sm" />
        </AriaButton>
        <AriaButton className={d.iconBtn} aria-label={t.tasksScreen.close} onPress={onClose}>
          <IconClose size="sm" />
        </AriaButton>
      </div>

      <input
        ref={title}
        className={d.title}
        aria-label={t.tasksScreen.titleField}
        value={name.text}
        readOnly={readOnly}
        onChange={(e) => name.onChange(e.target.value)}
        onBlur={name.onBlur}
        onKeyDown={(e) => name.onKeyDown(e)}
      />

      <div className={d.fields}>
        <div className={d.row}>
          <span className={d.label}>{t.tasksScreen.due}</span>
          <div className={d.control}>
            <input
              type="date"
              className={d.input}
              aria-label={t.tasksScreen.dueDate}
              value={date}
              disabled={readOnly}
              onChange={(e) => setDue(e.target.value, time)}
            />
            <input
              type="time"
              className={d.input}
              aria-label={t.tasksScreen.dueTime}
              value={time}
              disabled={readOnly || !date}
              onChange={(e) => setDue(date, e.target.value)}
            />
            {date && !readOnly && (
              <AriaButton
                className={d.iconBtn}
                aria-label={t.tasksScreen.clearDue}
                onPress={() => setDue('', '')}
              >
                <IconClose size="sm" />
              </AriaButton>
            )}
          </div>
        </div>

        <div className={d.row}>
          <label className={d.label} htmlFor="task-reminder">
            {t.tasksScreen.reminder}
          </label>
          <div className={d.control}>
            <select
              id="task-reminder"
              className={d.input}
              value={task.reminderMinutes ?? ''}
              disabled={readOnly || !time}
              aria-describedby={time ? undefined : 'task-reminder-hint'}
              onChange={(e) =>
                void writes.update(task, {
                  reminderMinutes: e.target.value === '' ? null : Number(e.target.value),
                })
              }
            >
              <option value="">{t.tasksScreen.reminderNone}</option>
              {task.reminderMinutes !== null && !REMINDERS.includes(task.reminderMinutes) && (
                <option value={task.reminderMinutes}>{t.tasksScreen.reminderAt(task.reminderMinutes)}</option>
              )}
              {REMINDERS.map((m) => (
                <option key={m} value={m}>
                  {t.tasksScreen.reminderAt(m)}
                </option>
              ))}
            </select>
          </div>
          {!time && (
            <p id="task-reminder-hint" className={d.hint}>
              {t.tasksScreen.reminderNeedsTime}
            </p>
          )}
        </div>

        <div className={d.row}>
          <span className={d.label}>{t.tasksScreen.list}</span>
          <div className={d.control}>
            <span className={d.value}>
              {list?.name ?? ''}
              {readOnly ? ` · ${t.tasksScreen.listReadOnlyRow}` : ''}
            </span>
          </div>
        </div>

        <div className={d.row}>
          <label className={d.label} htmlFor="task-priority">
            {t.tasksScreen.priority}
          </label>
          <div className={d.control}>
            <select
              id="task-priority"
              className={d.input}
              value={task.priority ?? ''}
              disabled={readOnly}
              onChange={(e) =>
                void writes.update(task, { priority: e.target.value === '' ? null : Number(e.target.value) })
              }
            >
              {task.priority !== null && !PRIORITIES.some((p) => p.value === task.priority) && (
                <option value={task.priority}>{t.tasksScreen.priorityOther(task.priority)}</option>
              )}
              {PRIORITIES.map((p) => (
                <option key={p.label} value={p.value ?? ''}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <Repeat task={task} hasDue={date !== ''} readOnly={readOnly} writes={writes} />
      </div>

      {task.messageId && (
        <div className={d.block}>
          <MailChip messageId={task.messageId} className={d.mailLink} />
        </div>
      )}

      <div className={d.block}>
        <label className={d.blockTitle} htmlFor="task-notes">
          {t.tasksScreen.notes}
        </label>
        <textarea
          id="task-notes"
          className={d.notes}
          rows={4}
          placeholder={t.tasksScreen.notesPlaceholder}
          value={notes.text}
          readOnly={readOnly}
          onChange={(e) => notes.onChange(e.target.value)}
          onBlur={notes.onBlur}
          onKeyDown={(e) => notes.onKeyDown(e, true)}
        />
      </div>

      <Subtasks task={task} subtasks={subtasks} readOnly={readOnly} writes={writes} />
    </aside>
  );
}

function Repeat(props: { task: Task; hasDue: boolean; readOnly: boolean; writes: Writes }) {
  const { task, hasDue, readOnly, writes } = props;
  const date = task.due ?? task.start;
  const anchor = anchorOf(task);
  const parsed: TaskRule = anchor
    ? ruleOfTask(task.rrule, anchor)
    : { state: task.rrule ? 'unsupported' : 'none' };
  // What the editor holds before it is a rule the server can take (an interval being typed): kept here, sent
  // when it is complete, and dropped as soon as the task's own rule changes under it.
  const [draft, setDraft] = useState<{ base: string | null; rule: Rule | null } | null>(null);
  const value = draft && draft.base === task.rrule ? draft.rule : parsed.state === 'ok' ? parsed.rule : null;
  const problem = anchor && value ? repeatProblem(value, anchor) : null;
  const disabled = readOnly || !hasDue;

  const change = (next: Rule | null) => {
    setDraft({ base: task.rrule, rule: next });
    if (next === null) return void writes.update(task, { rrule: null });
    if (!anchor || !date || repeatProblem(next, anchor)) return;
    const rrule = rruleOfRule(next, anchor, date);
    if (rrule !== task.rrule) void writes.update(task, { rrule });
  };

  const note = value && anchor ? dayNote(value, anchor) : null;
  return (
    <div className={d.row}>
      <span className={d.label} id="task-repeat">
        {t.tasksScreen.repeat}
      </span>
      {parsed.state === 'unsupported' && !draft ? (
        <>
          <p className={d.hint}>{t.tasksScreen.repeatUnsupportedHint}</p>
          <output className={d.hint} aria-label={t.tasksScreen.repeatUnsupported}>
            {task.rrule}
          </output>
        </>
      ) : (
        <div className={d.control}>
          {anchor && (
            <RecurrenceEditor
              value={value}
              onChange={change}
              start={anchor}
              rulesSupported
              lenient
              disabled={disabled}
              describedBy={hasDue ? undefined : 'task-repeat-hint'}
            />
          )}
          {!anchor && <p className={d.hint}>{t.tasksScreen.repeatNeedsDue}</p>}
        </div>
      )}
      {!hasDue && anchor && (
        <p id="task-repeat-hint" className={d.hint}>
          {t.tasksScreen.repeatNeedsDue}
        </p>
      )}
      {problem && (
        <p role="alert" className={d.hint}>
          {trc.problems[problem]}
        </p>
      )}
      {note && <p className={d.hint}>{t.tasksScreen.dayNote[note]}</p>}
    </div>
  );
}

function Subtasks(props: { task: Task; subtasks: readonly Task[]; readOnly: boolean; writes: Writes }) {
  const { task, subtasks, readOnly, writes } = props;
  const [text, setText] = useState('');
  const done = subtasks.filter(isDone).length;

  async function add() {
    const summary = text.trim();
    if (!summary) return;
    setText('');
    try {
      await writes.create({ listId: task.listId, summary, due: null, parentUid: task.uid });
    } catch {
      setText(summary); // the error is shown by the page; what was typed is not lost
    }
  }

  return (
    <section className={d.block} aria-labelledby="task-subtasks">
      <h3 id="task-subtasks" className={d.blockTitle}>
        {t.tasksScreen.subtasks}
        {subtasks.length > 0 && (
          <span className={d.count}> {t.tasksScreen.subtaskProgress(done, subtasks.length)}</span>
        )}
      </h3>
      {subtasks.length > 0 && (
        <ul className={d.subs}>
          {subtasks.map((sub) => (
            <li key={sub.id} className={d.sub}>
              <button
                type="button"
                className={`${d.check} ${isDone(sub) ? d.checked : ''}`}
                aria-label={
                  isDone(sub) ? t.tasksScreen.reopen(sub.summary) : t.tasksScreen.complete(sub.summary)
                }
                onClick={() => (isDone(sub) ? writes.reopen(sub) : writes.complete(sub))}
              />
              <span className={isDone(sub) ? d.subDone : undefined}>{sub.summary}</span>
              {!readOnly && (
                <AriaButton
                  className={d.iconBtn}
                  aria-label={t.tasksScreen.deleteSubtask(sub.summary)}
                  onPress={() => writes.remove(sub)}
                >
                  <IconClose size="sm" />
                </AriaButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <input
          className={d.input}
          aria-label={t.tasksScreen.addSubtask}
          placeholder={t.tasksScreen.addSubtask}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void add();
            }
          }}
        />
      )}
    </section>
  );
}
