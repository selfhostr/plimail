// ⌘K / Ctrl+K, from anywhere: go to a mailbox, a folder, a screen or a setting, start an action, or search
// the mail. One text field filters the commands; the arrow keys move through them and Enter runs one.
import { route } from '@plimail/client';
import {
  IconCalendar,
  IconCompose,
  IconContacts,
  IconFolder,
  IconInbox,
  IconMail,
  IconPlus,
  IconSearch,
  IconSettings,
  IconTasks,
} from '@plimail/ui';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import {
  Autocomplete,
  Dialog,
  Header,
  Input,
  Menu,
  MenuItem,
  MenuSection,
  Modal,
  ModalOverlay,
  SearchField,
} from 'react-aria-components';
import { api, useAccounts } from '../app/api.ts';
import { IconHelp, IconInfo, IconSparkle } from '../pages/icons.tsx';
import { senderLabel } from '../screens/mail/format.ts';
import { foldersQuery } from '../screens/mail/queries.ts';
import { searchErrorText } from '../search/queries.ts';
import { useTasksEnabled } from '../settings/prefs.ts';
import { folderHref } from '../shell/MailNav.tsx';
import { SoonTag } from '../soon/Soon.tsx';
import { t } from '../strings.ts';
import { emitCommand } from './bus.ts';
import { buildCommands, type Command, type Group, matches } from './commands.ts';
import { GlobalHits, globalTarget, isGlobalId } from './GlobalHits.tsx';
import { closeLayer, showLayer, useLayer } from './openState.ts';
import s from './Palette.module.css';

const HITS = 5;
/** Where the Tasks screen's quick-add field lives; the sidebar's "Nouvelle tâche" focuses it too. */
const TASK_FIELD = 'task-quick-add';

export function CommandPalette() {
  const open = useLayer() === 'palette';
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) closeLayer();
      }}
    >
      <Modal className={s.modal}>
        <Dialog aria-label={t.palette.title} className={s.dialog}>
          <Body />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setShown(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return shown;
}

const groupIcon: Record<string, ReactNode> = {
  compose: <IconCompose />,
  newTask: <IconPlus />,
  newList: <IconPlus />,
  newEvent: <IconPlus />,
  'go:unified': <IconInbox />,
  'go:mail': <IconMail />,
  'go:calendar': <IconCalendar />,
  'go:contacts': <IconContacts />,
  'go:tasks': <IconTasks />,
  'go:help': <IconHelp />,
  'go:about': <IconInfo />,
  whatsnew: <IconSparkle />,
};

function iconOf(c: Command): ReactNode {
  return groupIcon[c.id] ?? (c.group === 'settings' ? <IconSettings /> : <IconFolder />);
}

/** What leads to the Tâches screen: left out while it is off. */
const TASK_COMMANDS = new Set(['go:tasks', 'newTask', 'newList']);

const order: Group[] = ['actions', 'go', 'settings'];

function Body() {
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const accounts = useAccounts();
  const folders = useQueries({ queries: (accounts.data ?? []).map((a) => foldersQuery(a.id)) });
  const byAccount = new Map((accounts.data ?? []).map((a, i) => [a.id, folders[i]?.data]));
  const tasksOn = useTasksEnabled();
  const commands = buildCommands(accounts.data ?? [], (id) => byAccount.get(id)).filter(
    (c) => tasksOn || !TASK_COMMANDS.has(c.id),
  );
  const shown = commands.filter((c) => matches(c, input));

  const q = input.trim();
  const typed = useDebounced(q, 250);
  const hits = useQuery({
    queryKey: ['search.messages', { palette: typed }],
    queryFn: ({ signal }) =>
      api.call(route('search.messages'), { query: { q: typed, limit: String(HITS) } }, { signal }),
    enabled: typed.length >= 2 && typed === q,
    retry: false,
  });
  const messages = typed === q ? (hits.data?.messages ?? []) : [];

  const run = (key: string | number) => {
    const id = String(key);
    closeLayer();
    if (id === 'mail:search') {
      void navigate({ to: '/mail', search: { q } } as never);
      return;
    }
    if (isGlobalId(id)) {
      const target = globalTarget(id);
      if (target) void navigate({ to: target.to, search: target.search } as never);
      return;
    }
    if (id.startsWith('mail:')) {
      const hit = messages.find((m) => m.id === id.slice(5));
      if (hit) void navigate({ to: folderHref(hit.account_id, hit.folder), search: { m: hit.id } } as never);
      return;
    }
    const command = commands.find((c) => c.id === id);
    if (!command) return;
    if (command.id === 'whatsnew') {
      showLayer('whatsnew');
      return;
    }
    void navigate({ to: command.to as never });
    if ('run' in command) requestAnimationFrame(() => emitCommand(command.run));
    if (command.id === 'newTask') focusWhenThere(TASK_FIELD);
  };

  const heading = (g: Group | 'mail') => (g === 'mail' ? t.palette.groups.mail : t.palette.groups[g]);

  return (
    <Autocomplete inputValue={input} onInputChange={setInput}>
      <SearchField autoFocus aria-label={t.palette.input} className={s.field}>
        <IconSearch />
        <Input className={s.input} placeholder={t.palette.placeholder} />
      </SearchField>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box must be focusable for a keyboard to reach all of it (axe: scrollable-region-focusable) */}
      <div className={s.scroll} tabIndex={0}>
        <Menu aria-label={t.palette.list} className={s.menu} onAction={run}>
          {order.map((g) => {
            const items = shown.filter((c) => c.group === g);
            if (items.length === 0) return null;
            return (
              <MenuSection key={g} className={s.section}>
                <Header className={s.heading}>{heading(g)}</Header>
                {items.map((c) => (
                  <MenuItem key={c.id} id={c.id} textValue={c.label} className={s.item} isDisabled={c.soon}>
                    <span className={s.glyph}>{iconOf(c)}</span>
                    <span className={s.text}>
                      <span className={s.label}>{c.label}</span>
                      {c.hint && <span className={s.hint}>{c.hint}</span>}
                    </span>
                    {c.soon && <SoonTag />}
                  </MenuItem>
                ))}
              </MenuSection>
            );
          })}
          {q.length > 0 && (
            <MenuSection className={s.section}>
              <Header className={s.heading}>{heading('mail')}</Header>
              <MenuItem id="mail:search" textValue={t.palette.searchMail(q)} className={s.item}>
                <span className={s.glyph}>
                  <IconSearch />
                </span>
                <span className={s.text}>
                  <span className={s.label}>{t.palette.searchMail(q)}</span>
                  <span className={s.hint}>{t.palette.searchHint}</span>
                </span>
              </MenuItem>
              {messages.map((m) => (
                <MenuItem
                  key={m.id}
                  id={`mail:${m.id}`}
                  textValue={`${m.subject ?? ''} ${m.from_name ?? m.from_email ?? ''}`}
                  className={s.item}
                >
                  <span className={s.glyph}>
                    <IconMail />
                  </span>
                  <span className={s.text}>
                    <span className={s.label}>{m.subject?.trim() || t.messages.noSubject}</span>
                    <span className={s.hint}>
                      {senderLabel({ name: m.from_name, email: m.from_email }, new Set())}
                    </span>
                  </span>
                </MenuItem>
              ))}
            </MenuSection>
          )}
          {q.length >= 2 && <GlobalHits q={q} typed={typed} />}
        </Menu>
      </div>
      {hits.isError && typed === q && (
        <p role="alert" className={`${s.note} ${s.error}`}>
          {searchErrorText(hits.error)}
        </p>
      )}
    </Autocomplete>
  );
}

/** The screen is still mounting when a command navigates to it: wait for its field, for about a second. */
function focusWhenThere(id: string) {
  let tries = 0;
  const look = () => {
    const el = document.getElementById(id);
    if (el) el.focus();
    else if (tries++ < 60) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
