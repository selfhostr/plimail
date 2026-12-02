import { Button, IconButton, IconCalendar, IconMail, IconPlus, NavItem } from '@plimail/ui';
import { useSearch } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { t } from '../../strings.ts';
import { useAllTasks } from './api.ts';
import { IconLines, IconSun } from './icons.tsx';
import { NewListDialog } from './ListActions.tsx';
import { type SmartView, viewCount } from './model.ts';
import s from './TasksNav.module.css';
import { useTasksCommand } from './tasksBus.ts';

export const QUICK_ADD_ID = 'task-quick-add';

const smart: { view: SmartView; label: string; icon: ReactNode }[] = [
  { view: 'today', label: t.tasksScreen.today, icon: <IconSun /> },
  { view: 'planned', label: t.tasksScreen.planned, icon: <IconCalendar /> },
  { view: 'mail', label: t.tasksScreen.mail, icon: <IconMail /> },
  { view: 'all', label: t.tasksScreen.all, icon: <IconLines /> },
];

export const viewHref = (view: string) => `/tasks?list=${encodeURIComponent(view)}`;

/** The top of the left column on the Tasks screen: new task, the views, then the lists. */
export function TasksNav({ now = new Date() }: { now?: Date }) {
  const search = useSearch({ strict: false }) as { list?: string };
  const current = search.list ?? 'today';
  const { lists, tasks } = useAllTasks();
  const count = (key: string) => (lists.data ? viewCount(tasks, key, now) : null);
  const label = (n: number) => t.tasksScreen.openCount(n);
  const [newList, setNewList] = useState(false);
  useTasksCommand('newList', () => setNewList(true));

  return (
    <>
      <Button
        variant="primary"
        icon={<IconPlus />}
        className={s.primary}
        onPress={() => document.getElementById(QUICK_ADD_ID)?.focus()}
      >
        {t.newTask}
      </Button>
      <nav aria-label={t.tasksScreen.views} className={s.nav}>
        {smart.map((v) => (
          <NavItem
            key={v.view}
            href={viewHref(v.view)}
            icon={v.icon}
            isActive={current === v.view}
            count={count(v.view)}
            countLabel={label}
          >
            {v.label}
          </NavItem>
        ))}
        <div className={s.listsHeader}>
          <h2 className={s.listsTitle}>{t.tasksScreen.lists}</h2>
          <IconButton
            size="sm"
            icon={<IconPlus size="sm" />}
            aria-label={t.tasksScreen.newList}
            isDisabled={!lists.data}
            onPress={() => setNewList(true)}
          />
        </div>
        {lists.data?.lists.map((l) => (
          <NavItem
            key={l.id}
            href={viewHref(l.id)}
            isActive={current === l.id}
            count={count(l.id)}
            countLabel={label}
          >
            {l.name}
          </NavItem>
        ))}
        <p className={s.note}>{t.tasksScreen.listsNote}</p>
      </nav>
      <NewListDialog open={newList} onClose={() => setNewList(false)} />
    </>
  );
}
