import { EmptyState, IconChevronRight, IconStar, Skeleton } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { Button as AriaButton, GridList, GridListItem, useDragAndDrop } from 'react-aria-components';
import { useGeneral } from '../../settings/prefs.ts';
import { t } from '../../strings.ts';
import { SyncButton } from '../../syncbutton/SyncButton.tsx';
import { useAllTasks, useTaskWrites } from './api.ts';
import type { Task } from './contract.ts';
import { TaskDetail } from './Detail.tsx';
import { ListMenu } from './ListActions.tsx';
import { MailChip } from './MailChip.tsx';
import {
  isDone,
  isSmartView,
  isStarred,
  longDate,
  metaLabel,
  placed,
  reorder,
  type SmartView,
  sections as sectionsOf,
  subtasksOf,
  viewCount,
} from './model.ts';
import { QuickAdd } from './QuickAdd.tsx';
import { taskIdOf, useTaskShortcuts } from './shortcuts.ts';
import s from './TasksPage.module.css';
import { ToastHost } from './ToastHost.tsx';
import { undoCurrentToast } from './toasts.ts';

const smartTitle: Record<SmartView, string> = {
  today: t.tasksScreen.today,
  planned: t.tasksScreen.planned,
  mail: t.tasksScreen.mail,
  all: t.tasksScreen.all,
};

type Search = { list?: string; task?: string };
type Writes = ReturnType<typeof useTaskWrites>;

export function TasksPage({ now = new Date() }: { now?: Date }) {
  const search = useSearch({ strict: false }) as Search;
  const navigate = useNavigate();
  const view = search.list ?? 'today';
  const { lists, tasks, isPending, failedLists, refetch } = useAllTasks();
  const writes = useTaskWrites();
  const { general } = useGeneral();
  const [doneOpen, setDoneOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const doneId = useId();
  const scroller = useRef<HTMLDivElement>(null);

  const listName = new Map((lists.data?.lists ?? []).map((l) => [l.id, l.name]));
  const grouped = sectionsOf(tasks, view, now);
  const shown = grouped.overdue.length + grouped.today.length + grouped.later.length;

  const current = isSmartView(view) ? undefined : lists.data?.lists.find((l) => l.id === view);
  const title = isSmartView(view) ? smartTitle[view] : (current?.name ?? t.tasks);
  const subtitle = view === 'today' ? longDate(now) : t.tasksScreen.count(viewCount(tasks, view, now));

  const openId = search.task ?? null;
  const open = openId ? tasks.find((x) => x.id === openId) : undefined;
  const setOpen = (id: string | null) =>
    void navigate({
      to: '/tasks',
      search: (prev: Search) => ({ ...(prev.list ? { list: prev.list } : {}), ...(id ? { task: id } : {}) }),
    });
  const closeDetail = () => {
    const id = openId;
    setOpen(null);
    // The row gives the focus back to where the user was.
    requestAnimationFrame(() => {
      scroller.current
        ?.querySelector<HTMLElement>(`[data-task-id="${id}"]`)
        ?.closest<HTMLElement>('[role="row"]')
        ?.focus();
    });
  };

  // Ctrl+Z takes back what the notice at the bottom offers, unless a field has its own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key !== 'z' || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('input, textarea')) return;
      if (undoCurrentToast()) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const byId = (id: string | null) => (id ? tasks.find((x) => x.id === id) : undefined);

  useTaskShortcuts(general.shortcuts, (shortcut) => {
    const rows = [...(scroller.current?.querySelectorAll<HTMLElement>('[role="row"]') ?? [])];
    const focused =
      document.activeElement instanceof Element
        ? document.activeElement.closest<HTMLElement>('[role="row"]')
        : null;
    const at = focused ? rows.indexOf(focused) : -1;
    if (shortcut === 'next') return void rows[Math.min(at + 1, rows.length - 1)]?.focus();
    if (shortcut === 'previous') return void rows[Math.max(at - 1, 0)]?.focus();
    const task = byId(taskIdOf(focused));
    if (!task) return;
    if (shortcut === 'open') setOpen(task.id);
    else if (shortcut === 'star') writes.follow(task);
    else {
      // The row leaves the list: the one after (or before) takes the focus it leaves.
      (rows[at + 1] ?? rows[at - 1])?.focus();
      if (shortcut === 'delete') writes.remove(task, subtasksOf(tasks, task));
      else (isDone(task) ? writes.reopen : writes.complete)(task);
    }
  });

  /** Moves `ids` next to `target` in `rows` and saves the new order. */
  function move(rows: Task[], ids: string[], target: string, position: 'before' | 'after') {
    for (const change of reorder(rows, ids, target, position)) {
      const task = rows.find((x) => x.id === change.id);
      if (task) void writes.update(task, { sortOrder: change.sortOrder });
    }
    const next = placed(rows, ids, target, position);
    const first = byId(ids[0] ?? null);
    if (next && first) {
      setAnnouncement(
        t.tasksScreen.moved(first.summary, next.findIndex((x) => x.id === first.id) + 1, next.length),
      );
    }
  }

  const rowProps = { listName, now, writes, openId, onOpen: setOpen };

  return (
    <div className={s.page}>
      <div className={s.scroller} ref={scroller}>
        <div className={s.column}>
          {current ? (
            <div className={s.titleRow}>
              <h1 className={s.title}>{title}</h1>
              <ListMenu list={current} taskCount={tasks.filter((x) => x.listId === current.id).length} />
              <SyncButton kind="tasks" className={s.sync} />
            </div>
          ) : (
            <div className={s.titleRow}>
              <h1 className={s.title}>{title}</h1>
              <SyncButton kind="tasks" className={s.sync} />
            </div>
          )}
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
                <EmptyState
                  level={2}
                  title={t.tasksScreen.emptyTitle}
                  description={t.tasksScreen.emptyHint}
                />
              )}
              <Section
                id="overdue"
                title={t.tasksScreen.overdue}
                tone="late"
                first
                rows={grouped.overdue}
                onMove={move}
                {...rowProps}
              />
              <Section
                id="today"
                title={view === 'today' ? t.tasksScreen.dueToday : t.tasksScreen.today}
                first={grouped.overdue.length === 0}
                rows={grouped.today}
                onMove={move}
                {...rowProps}
              />
              <Section
                id="later"
                title={t.tasksScreen.later}
                rows={grouped.later}
                onMove={move}
                {...rowProps}
              />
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
                    <div id={doneId}>
                      <TaskGrid label={t.tasksScreen.doneSection} rows={grouped.done} done {...rowProps} />
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      {open && (
        <TaskDetail
          key={open.id}
          task={open}
          tasks={tasks}
          list={lists.data?.lists.find((l) => l.id === open.listId)}
          writes={writes}
          onClose={closeDetail}
        />
      )}
      <ToastHost />
      <p id={MOVE_HINT_ID} className={s.srOnly}>
        {t.tasksScreen.moveHint}
      </p>
      <p className={s.srOnly} role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

type RowContext = {
  listName: Map<string, string>;
  now: Date;
  writes: Writes;
  openId: string | null;
  onOpen: (id: string) => void;
};

function Section(
  props: RowContext & {
    id: string;
    title: string;
    tone?: 'late';
    first?: boolean;
    rows: Task[];
    onMove: (rows: Task[], ids: string[], target: string, position: 'before' | 'after') => void;
  },
) {
  const { id, title, tone, first, rows, onMove, ...ctx } = props;
  if (rows.length === 0) return null;
  const headingId = `tasks-${id}`;
  return (
    <section aria-labelledby={headingId} className={s.section}>
      <h2
        id={headingId}
        className={`${s.heading} ${first ? s.headingFirst : ''} ${tone === 'late' ? s.late : ''}`}
      >
        {title}
      </h2>
      <TaskGrid labelledBy={headingId} rows={rows} sectionId={id} onMove={onMove} {...ctx} />
    </section>
  );
}

/** The rows of one section. They are reordered by drag and drop, or with Alt + the arrows. */
function TaskGrid(
  props: RowContext & {
    rows: Task[];
    label?: string;
    labelledBy?: string;
    done?: boolean;
    sectionId?: string;
    onMove?: (rows: Task[], ids: string[], target: string, position: 'before' | 'after') => void;
  },
) {
  const { rows, label, labelledBy, done, sectionId, onMove, ...ctx } = props;
  // A task only goes where its own section is: the type of what is dragged names the section.
  const type = `application/x-plimail-task-${sectionId ?? 'none'}`;
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) =>
      [...keys].map((key) => ({
        [type]: String(key),
        'text/plain': rows.find((x) => x.id === key)?.summary ?? '',
      })),
    acceptedDragTypes: [type],
    getDropOperation: () => 'move',
    onReorder: (e) => {
      onMove?.(
        rows,
        [...e.keys].map(String),
        String(e.target.key),
        e.target.dropPosition === 'before' ? 'before' : 'after',
      );
    },
  });

  return (
    <div
      onKeyDownCapture={(e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || done || !onMove) return;
        const id = taskIdOf(e.target instanceof Element ? e.target : null);
        const at = rows.findIndex((x) => x.id === id);
        const neighbour = rows[at + (e.key === 'ArrowUp' ? -1 : 1)];
        e.preventDefault();
        e.stopPropagation();
        if (at >= 0 && neighbour)
          onMove(rows, [rows[at]?.id ?? ''], neighbour.id, e.key === 'ArrowUp' ? 'before' : 'after');
      }}
    >
      <GridList
        aria-label={label}
        aria-labelledby={labelledBy}
        className={s.list}
        items={rows}
        dragAndDropHooks={done ? undefined : dragAndDropHooks}
        onAction={(key) => ctx.onOpen(String(key))}
      >
        {(task) => <Row task={task} done={done} {...ctx} />}
      </GridList>
    </div>
  );
}

const MOVE_HINT_ID = 'tasks-move-hint';

function Row(props: RowContext & { task: Task; done?: boolean }) {
  const { task, listName, now, writes, done, openId } = props;
  const late = !done && isLate(task, now);
  return (
    <GridListItem
      id={task.id}
      textValue={task.summary}
      className={`${s.task} ${openId === task.id ? s.taskOpen : ''}`}
    >
      {!done && (
        <AriaButton
          slot="drag"
          className={s.handle}
          aria-describedby={MOVE_HINT_ID}
          aria-label={t.tasksScreen.dragHandle(task.summary)}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="9" cy="6" r="1.6" />
            <circle cx="15" cy="6" r="1.6" />
            <circle cx="9" cy="12" r="1.6" />
            <circle cx="15" cy="12" r="1.6" />
            <circle cx="9" cy="18" r="1.6" />
            <circle cx="15" cy="18" r="1.6" />
          </svg>
        </AriaButton>
      )}
      <AriaButton
        className={`${s.check} ${done ? s.checked : ''}`}
        data-kb-item
        aria-label={done ? t.tasksScreen.reopen(task.summary) : t.tasksScreen.complete(task.summary)}
        onPress={() => (done ? writes.reopen(task) : writes.complete(task))}
      />
      <span className={s.body} data-task-id={task.id}>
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
    </GridListItem>
  );
}

function isLate(task: Task, now: Date): boolean {
  const d = task.due;
  if (!d) return false;
  const day = d.value.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return day < `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
