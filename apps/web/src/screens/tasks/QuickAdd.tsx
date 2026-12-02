// The field at the top of the list. What it understood of the date and the repeat is shown under it before
// anything is created, and can be turned off: the text is then the title as typed.
import { IconPlus } from '@plimail/ui';
import { type FormEvent, useId, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import type { useTaskWrites } from './api.ts';
import { describeQuickAdd, parseQuickAdd } from './quickAdd.ts';
import { QUICK_ADD_ID } from './TasksNav.tsx';
import s from './TasksPage.module.css';
import { useTasksCommand } from './tasksBus.ts';

type Writes = ReturnType<typeof useTaskWrites>;

export function QuickAdd(props: {
  now: Date;
  view: string;
  lists: { id: string; name: string; readOnly: boolean }[];
  disabled: boolean;
  onAdd: Writes['create'];
}) {
  const [text, setText] = useState('');
  // The user turned the understanding off for this text.
  const [literal, setLiteral] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const previewId = useId();
  useTasksCommand('newTask', () => input.current?.focus());

  // A list view adds to that list; the other views add to the first list that can be written to.
  const writable = props.lists.filter((l) => !l.readOnly);
  const target = writable.find((l) => l.id === props.view) ?? writable[0];

  const parsed = parseQuickAdd(text, props.now);
  const understood = literal ? [] : describeQuickAdd(parsed, props.now);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!target || !text.trim()) return;
    const result = literal ? { summary: text.trim(), due: null, rrule: null } : parsed;
    const before = text;
    setText('');
    setLiteral(false);
    try {
      await props.onAdd({ listId: target.id, summary: result.summary, due: result.due, rrule: result.rrule });
    } catch {
      setText(before); // the error is shown by the page; what was typed is not lost
    }
    input.current?.focus();
  }

  return (
    <form onSubmit={submit} className={s.add}>
      <label className={s.addLabel}>
        <IconPlus />
        <input
          ref={input}
          id={QUICK_ADD_ID}
          className={s.addInput}
          aria-label={t.tasksScreen.addLabel}
          aria-describedby={understood.length > 0 ? previewId : undefined}
          placeholder={t.tasksScreen.addPlaceholder}
          value={text}
          disabled={props.disabled}
          onChange={(e) => {
            setText(e.target.value);
            setLiteral(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && text) {
              e.stopPropagation();
              setText('');
              setLiteral(false);
            }
          }}
        />
      </label>
      <div className={s.preview} id={previewId} role="status" aria-live="polite">
        {understood.length > 0 && (
          <>
            <span className={s.previewLabel}>{t.tasksScreen.understood}</span>
            <span className={s.previewChip}>{t.tasksScreen.understoodTitle(parsed.summary)}</span>
            {understood.map((u) => (
              <span key={u} className={s.previewChip}>
                {u}
              </span>
            ))}
            <button
              type="button"
              className={s.previewOff}
              onClick={() => {
                setLiteral(true);
                input.current?.focus();
              }}
            >
              {t.tasksScreen.keepText}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
