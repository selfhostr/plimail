// Creating, renaming and deleting a task list: the pieces the left column and the list's title use.
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { t } from '../../strings.ts';
import { useListWrites, useTaskLists } from './api.ts';
import type { TaskList } from './contract.ts';
import { ConfirmDeleteList, NameDialog } from './ListDialogs.tsx';
import s from './Lists.module.css';

const viewOf = (id: string) => ({ to: '/tasks', search: { list: id } }) as const;

export function NewListDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const writes = useListWrites();
  const lists = useTaskLists();
  const navigate = useNavigate();
  // The accounts that already hold a list: the ones a new list can go to.
  const accounts = [...new Map((lists.data?.lists ?? []).map((l) => [l.accountId, l.accountName]))].map(
    ([id, name]) => ({ id, name }),
  );
  if (!open) return null;
  return (
    <NameDialog
      open
      title={t.tasksScreen.newListTitle}
      submitLabel={t.tasksScreen.create}
      accounts={accounts}
      onClose={onClose}
      onSubmit={async (name, accountId) => {
        try {
          const created = await writes.create.mutateAsync({
            name,
            ...(accountId && accounts.length > 1 ? { accountId } : {}),
          });
          await navigate(viewOf(created.id));
          return null;
        } catch (err) {
          return writes.errorOf(err, t.tasksScreen.listCreateError);
        }
      }}
    />
  );
}

/** The « … » beside the title of a list: rename it, delete it. */
export function ListMenu({ list, taskCount }: { list: TaskList; taskCount: number }) {
  const writes = useListWrites();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  return (
    <>
      <MenuTrigger>
        <AriaButton className={s.menuButton} aria-label={t.tasksScreen.listMenu(list.name)}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="5" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="19" cy="12" r="1.6" />
          </svg>
        </AriaButton>
        <Popover className={s.popover} placement="bottom start">
          <Menu
            className={s.menu}
            aria-label={t.tasksScreen.listMenu(list.name)}
            disabledKeys={list.readOnly ? ['rename', 'delete'] : []}
            onAction={(key) => {
              if (key === 'rename') setRenaming(true);
              else if (key === 'delete') setDeleting(true);
            }}
          >
            <MenuItem id="rename" className={s.menuItem}>
              {t.tasksScreen.renameList}
            </MenuItem>
            <MenuItem id="delete" className={s.menuItem}>
              {t.tasksScreen.deleteList}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      {renaming && (
        <NameDialog
          open
          title={t.tasksScreen.renameTitle}
          submitLabel={t.tasksScreen.save}
          initial={list.name}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            if (name === list.name) return null;
            try {
              await writes.rename.mutateAsync({ list, name });
              return null;
            } catch (err) {
              return writes.errorOf(err, t.tasksScreen.listRenameError);
            }
          }}
        />
      )}
      <ConfirmDeleteList
        list={deleting ? list : null}
        taskCount={taskCount}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          try {
            await writes.remove.mutateAsync(list);
            await navigate(viewOf('today'));
            return null;
          } catch (err) {
            return writes.errorOf(err, t.tasksScreen.listDeleteError);
          }
        }}
      />
    </>
  );
}
