import { EmptyState, IconChevronRight, IconPlus, IconStar, Skeleton } from '@plimail/ui';
import { useSearch } from '@tanstack/react-router';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button as AriaButton, Link } from 'react-aria-components';
import { t } from '../../strings.ts';
import { useAllTasks, useOriginMail, useTaskWrites } from './api.ts';
import type { Task } from './contract.ts';
import {
  isSmartView,
  isStarred,
  longDate,
  metaLabel,
  type SmartView,
  sections as sectionsOf,
  viewCount,
} from './model.ts';
import { parseQuickAdd } from './quickAdd.ts';
import { QUICK_ADD_ID } from './TasksNav.tsx';
import s from './TasksPage.module.css';

const smartTitle: Record<SmartView, string> = {
  today: t.tasksScreen.today,
  planned: t.tasksScreen.planned,
  mail: t.tasksScreen.mail,
  all: t.tasksScreen.all,
};

export function TasksPage({ now = new Date() }: { now?: Date }) {
  const search = useSearch({ strict: false }) as { list?: string };
  const view = search.list ?? 'today';
  const { lists, tasks, isPending, failedLists, refetch } = useAllTasks();
  const writes = useTaskWrites();
  const [doneOpen, setDoneOpen] = useState(false);
  const doneId = useId();

  const listName = new Map((lists.data?.lists ?? []).map((l) => [l.id, l.name]));
  const grouped = sectionsOf(tasks, view, now);
  const shown = grouped.overdue.length + grouped.today.length + grouped.later.length;

  const current = isSmartView(view) ? undefined : lists.data?.lists.find((l) => l.id === view);
  const title = isSmartView(view) ? smartTitle[view] : (current?.name ?? t.tasks);
  const subtitle = view === 'today' ? longDate(now) : t.tasksScreen.count(viewCount(tasks, view, now));

  return (
    <div className={s.page}>
      <div className={s.column}>
        <h1 className={s.title}>{title}</h1>
        <p className={s.subtitle}>{subtitle}</p>

        <QuickAdd
          now={now}
          view={view}
          lists={lists.data?.lists ?? []}
          disabled={!lists.data || lists.data.lists.length === 0}
          onAdd={writes.create}
        />

        {writes.error && (
          <p role="alert" className={s.alert}>
            {writes.error}
          </p>
        )}
        {lists.data?.errors.map((e) => (
          <p key={e.accountId} className={s.alert} role="status">
            {t.tasksScreen.listsError(e.accountName)}
          </p>
        ))}
        {failedLists.length > 0 && (
          <p className={s.alert} role="alert">
            {t.tasksScreen.loadError}{' '}
            <button type="button" className={s.retry} onClick={refetch}>
              {t.retry}
            </button>
          </p>
        )}

        {lists.isError ? (
          <p className={s.alert} role="alert">
            {t.tasksScreen.loadError}{' '}
            <button type="button" className={s.retry} onClick={refetch}>
              {t.retry}
            </button>
          </p>
        ) : isPending ? (
          <div role="status" aria-label={t.loading} className={s.skeletons}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={s.skeletonRow}>
                <Skeleton width={i % 2 ? 220 : 300} height={14} />
              </div>
            ))}
          </div>
        ) : lists.data && lists.data.lists.length === 0 ? (
          <EmptyState level={2} title={t.tasksScreen.noLists} description={t.tasksScreen.noListsHint} />
        ) : (
          <>
            {shown === 0 && grouped.done.length === 0 && (
              <EmptyState level={2} title={t.tasksScreen.emptyTitle} description={t.tasksScreen.emptyHint} />
            )}
            <Section id="overdue" title={t.tasksScreen.overdue} tone="late" first>
              {grouped.overdue.map((x) => (
                <Row key={x.id} task={x} listName={listName} now={now} writes={writes} />
              ))}
            </Section>
            <Section id="today" title={t.tasksScreen.today} first={grouped.overdue.length === 0}>
              {grouped.today.map((x) => (
                <Row key={x.id} task={x} listName={listName} now={now} writes={writes} />
              ))}
            </Section>
            <Section id="later" title={t.tasksScreen.later}>
              {grouped.later.map((x) => (
                <Row key={x.id} task={x} listName={listName} now={now} writes={writes} />
              ))}
            </Section>
            {grouped.done.length > 0 && (
              <>
                <AriaButton
                  className={s.doneToggle}
                  aria-expanded={doneOpen}
                  aria-controls={doneOpen ? doneId : undefined}
                  onPress={() => setDoneOpen(!doneOpen)}
                >
                  <IconChevronRight size="sm" className={doneOpen ? s.chevronOpen : undefined} />
                  {t.tasksScreen.done(grouped.done.length)}
                </AriaButton>
                {doneOpen && (
                  <ul id={doneId} className={s.list}>
                    {grouped.done.map((x) => (
                      <Row key={x.id} task={x} listName={listName} now={now} writes={writes} done />
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Section(props: {
  id: string;
  title: string;
  tone?: 'late';
  first?: boolean;
  children: React.ReactNode[];
}) {
  if (props.children.length === 0) return null;
  const headingId = `tasks-${props.id}`;
  return (
    <section aria-labelledby={headingId} className={s.section}>
      <h2
        id={headingId}
        className={`${s.heading} ${props.first ? s.headingFirst : ''} ${props.tone === 'late' ? s.late : ''}`}
      >
        {props.title}
      </h2>
      <ul className={s.list}>{props.children}</ul>
    </section>
  );
}

type Writes = ReturnType<typeof useTaskWrites>;

function Row(props: {
  task: Task;
  listName: Map<string, string>;
  now: Date;
  writes: Writes;
  done?: boolean;
}) {
  const { task, listName, now, writes, done } = props;
  const late = !done && isLate(task, now);
  return (
    <li className={s.task}>
      <button
        type="button"
        className={`${s.check} ${done ? s.checked : ''}`}
        data-kb-item
        aria-label={done ? t.tasksScreen.reopen(task.summary) : t.tasksScreen.complete(task.summary)}
        onClick={() => (done ? writes.reopen(task) : writes.complete(task))}
      />
      <span className={s.body}>
        <span className={done ? s.titleDone : undefined}>{task.summary}</span>
        <span className={s.metas}>
          <span className={`${s.meta} ${late ? s.metaLate : ''}`}>
            {metaLabel(task, listName.get(task.listId) ?? '', now)}
          </span>
          {task.messageId && <MailChip messageId={task.messageId} />}
        </span>
      </span>
      {done ? (
        <span />
      ) : (
        <AriaButton
          className={s.iconBtn}
          aria-label={isStarred(task) ? t.tasksScreen.unfollow : t.tasksScreen.follow}
          aria-pressed={isStarred(task)}
          onPress={() => writes.follow(task)}
        >
          <IconStar size="sm" className={isStarred(task) ? s.starOn : undefined} />
        </AriaButton>
      )}
    </li>
  );
}

function isLate(task: Task, now: Date): boolean {
  const d = task.due;
  if (!d) return false;
  const day = d.value.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return day < `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The chip that opens the mail a task came from. Its label is the mail's subject once it is known. */
function MailChip({ messageId }: { messageId: string }) {
  const mail = useOriginMail(messageId);
  const found = mail.data;
  const label = found?.subject || t.tasksScreen.mailChip;
  const href = found
    ? `/mail/${encodeURIComponent(found.accountId)}/${encodeURIComponent(found.folder)}?m=${encodeURIComponent(found.id)}`
    : `/mail?messageId=${encodeURIComponent(messageId)}`;
  return (
    <Link href={href} className={s.mailChip} aria-label={t.tasksScreen.openMail(label)}>
      <svg className={s.chipIcon} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </svg>
      {label}
    </Link>
  );
}

function QuickAdd(props: {
  now: Date;
  view: string;
  lists: { id: string; name: string }[];
  disabled: boolean;
  onAdd: Writes['create'];
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  // A list view adds to that list; the other views add to the first list.
  const target = props.lists.find((l) => l.id === props.view) ?? props.lists[0];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!target || !text.trim()) return;
    const parsed = parseQuickAdd(text, props.now);
    const before = text;
    setText('');
    try {
      await props.onAdd({ listId: target.id, summary: parsed.summary, due: parsed.due });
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
          placeholder={t.tasksScreen.addPlaceholder}
          value={text}
          disabled={props.disabled}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
    </form>
  );
}
