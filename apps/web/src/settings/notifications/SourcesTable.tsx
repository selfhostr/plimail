// The table at the top of Réglages > Notifications: a line per source, a column per place it notifies. Each cell is the
// setting the source has elsewhere too (« Couper les notifications » of an account, the menu of a conversation, the
// reminders of a calendar account): one value, two places.
import { route } from '@plimail/client';
import type { NotificationPlaces } from '@plimail/contract';
import { IconChevronDown } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { type Account, api, useAccounts, useFolders } from '../../app/api.ts';
import {
  type ChatConversation,
  conversationsKey,
  meKey,
  useChatEnabled,
  useConversations,
} from '../../screens/chat/api.ts';
import { useConversationSettings } from '../../screens/chat/mute.tsx';
import { folderLabel, folderTree } from '../../shell/folders.ts';
import { Toggle } from '../Controls.tsx';
import {
  accountSwitch,
  byAccountOf,
  useCalendars,
  useUpdate,
  useUpdateAccount,
} from '../calendar/CalendarSection.tsx';
import kit from '../kit/Kit.module.css';
import { Check, Empty, ErrorText, Group, Loading, Swatch } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import r from './Rules.module.css';
import { notifiedFolders, toggleFolder } from './rules.ts';
import s from './SourcesTable.module.css';
import { n } from './strings.ts';
import { useSetFolders } from './useRules.ts';

const COLUMNS = 3;
const ACCOUNTS_KEY = ['accounts.list'] as const;

/** The name of a line. `unfold`: the button beside it that shows the lines or the folders under it. */
function Source({
  lead,
  name,
  hint,
  unfold,
}: {
  lead?: ReactNode;
  name: string;
  hint?: ReactNode;
  unfold?: ReactNode;
}) {
  return (
    <th scope="row" className={s.source}>
      <span className={s.sourceLine}>
        {lead}
        <span className={s.text}>
          <span className={s.name}>{name}</span>
          {hint && <span className={s.hint}>{hint}</span>}
        </span>
        {unfold}
      </span>
    </th>
  );
}

/** The arrow beside a name: `label` says what it shows. */
function Unfold({
  label,
  open,
  controls,
  onPress,
}: {
  label: string;
  open: boolean;
  controls?: string;
  onPress: () => void;
}) {
  return (
    <AriaButton
      className={s.unfold}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={label}
      onPress={onPress}
    >
      <IconChevronDown size="sm" aria-hidden="true" />
    </AriaButton>
  );
}

/** The four choices of an account or a conversation as two switches, and back. */
export const placesOf = (choice: NotificationPlaces) => ({
  computer: choice === 'all' || choice === 'computer',
  phone: choice === 'all' || choice === 'phone',
});
export const choiceOf = (places: { computer: boolean; phone: boolean }): NotificationPlaces =>
  places.computer ? (places.phone ? 'all' : 'computer') : places.phone ? 'phone' : 'none';

/** The computer and the phone of a source, each with its switch. */
function Places({
  name,
  value,
  onChange,
}: {
  name: string;
  value: NotificationPlaces;
  onChange: (value: NotificationPlaces) => void;
}) {
  const places = placesOf(value);
  return (['computer', 'phone'] as const).map((place) => (
    <td key={place}>
      <Toggle
        aria-label={n.table.cell(name, n.table[place])}
        checked={places[place]}
        onChange={(on) => onChange(choiceOf({ ...places, [place]: on }))}
      />
    </td>
  ));
}

/**
 * The reminders of an account or of a calendar: the server knows on and off, for every device at once. Both switches show
 * it, and either changes it.
 */
function Everywhere({ name, on, onChange }: { name: string; on: boolean; onChange: (on: boolean) => void }) {
  return (['computer', 'phone'] as const).map((place) => (
    <td key={place}>
      <Toggle aria-label={n.table.cell(name, n.table[place])} checked={on} onChange={onChange} />
    </td>
  ));
}

function GroupLine({ name }: { name: string }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={COLUMNS} className={s.group}>
        {name}
      </th>
    </tr>
  );
}

/** Where an account notifies is its own (`notifications`): its pushes and its sound. « Nowhere » is the mute. */
function useAccountPlaces() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; notifications: NotificationPlaces }) =>
      api.call(route('accounts.update'), { params: { id }, body }),
    onMutate: async ({ id, notifications }) => {
      await queryClient.cancelQueries({ queryKey: ACCOUNTS_KEY });
      const previous = queryClient.getQueryData(ACCOUNTS_KEY);
      queryClient.setQueryData(ACCOUNTS_KEY, (old: Account[] | undefined) =>
        old?.map((a) =>
          a.id === id ? { ...a, notifications, notifications_muted: notifications === 'none' } : a,
        ),
      );
      return { previous };
    },
    onError: (_err, _v, ctx) => queryClient.setQueryData(ACCOUNTS_KEY, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
  });
}

/** An older server knows on and off only. */
const placesOfAccount = (a: Account): NotificationPlaces =>
  a.notifications ?? (a.notifications_muted ? 'none' : 'all');

function AccountLine({
  account,
  onPlaces,
  onFolders,
}: {
  account: Account;
  onPlaces: (value: NotificationPlaces) => void;
  onFolders: (folders: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const folders = useFolders(account.id, true);
  const chosen = notifiedFolders(account);
  const labels = (folders.data ?? []).filter((f) => chosen.includes(f.path)).map(folderLabel);
  const usual = chosen.length === 1 && chosen[0]?.toUpperCase() === 'INBOX';
  const value = placesOfAccount(account);
  const on = value !== 'none';
  const panel = `notify-folders-${account.id}`;
  return (
    <>
      <tr>
        <Source
          lead={<Swatch color={account.color} />}
          name={account.name}
          // The inbox alone goes without saying.
          hint={on && !usual ? n.foldersSummary(labels) : undefined}
          unfold={
            on && (
              <Unfold
                label={`${n.foldersToggle(account.name)} : ${n.foldersSummary(labels)}`}
                open={open}
                controls={panel}
                onPress={() => setOpen(!open)}
              />
            )
          }
        />
        <Places name={account.name} value={value} onChange={onPlaces} />
      </tr>
      {on && open && (
        <tr>
          <td colSpan={COLUMNS}>
            <fieldset id={panel} className={r.folders}>
              <legend className={r.legend}>{n.foldersLabel(account.name)}</legend>
              {folders.isPending && <Loading />}
              {folders.isError && <ErrorText>{n.foldersError}</ErrorText>}
              {folders.data &&
                folderTree(folders.data, new Set())
                  .filter((f) => !f.folder.no_select)
                  .map(({ folder, depth }) => (
                    <span key={folder.id} className={r.folder} style={{ paddingLeft: depth * 18 }}>
                      <Check
                        label={folderLabel(folder)}
                        checked={chosen.includes(folder.path)}
                        onChange={(v) => onFolders(toggleFolder(chosen, folder.path, v))}
                      />
                    </span>
                  ))}
            </fieldset>
          </td>
        </tr>
      )}
    </>
  );
}

function Mail() {
  const accounts = useAccounts();
  const places = useAccountPlaces();
  const setFolders = useSetFolders();
  return (
    <tbody>
      <GroupLine name={n.table.mail} />
      {(accounts.data ?? []).map((a) => (
        <AccountLine
          key={a.id}
          account={a}
          onPlaces={(notifications) => places.mutate({ id: a.id, notifications })}
          onFolders={(folders) => setFolders.mutate({ id: a.id, folders })}
        />
      ))}
      {accounts.data?.length === 0 && (
        <tr>
          <td colSpan={COLUMNS}>
            <Empty>{n.accountsEmpty}</Empty>
          </td>
        </tr>
      )}
      {(accounts.isError || places.isError || setFolders.isError) && (
        <tr>
          <td colSpan={COLUMNS} className={s.error}>
            <ErrorText>{accounts.isError ? k.loadError : k.saveError}</ErrorText>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/**
 * The whole chat, then the conversations that differ from it; the arrow of the line shows the others.
 * One changed here stays in sight whatever it becomes: a line that leaves under the pointer cannot be put back.
 */
function Chat() {
  const queryClient = useQueryClient();
  const conversations = useConversations();
  const { mutate } = useConversationSettings();
  const prefs = usePreferencesQuery().data;
  const patch = usePatchPreferences();
  const [all, setAll] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const usual = prefs?.chatNotifications ?? 'all';
  const list = (conversations.data?.conversations ?? []).filter((c) => !c.hidden);
  const own = (c: ChatConversation) => (c.notifications ?? 'all') !== usual || touched.has(c.id);
  const shown = all ? list : list.filter(own);
  const others = list.length - list.filter(own).length;
  return (
    <tbody>
      <GroupLine name={n.table.chat} />
      <tr>
        <Source
          name={n.table.everyChat}
          unfold={
            (all || others > 0) && (
              <Unfold label={n.table.all(list.length)} open={all} onPress={() => setAll(!all)} />
            )
          }
        />
        <Places
          name={n.table.chat}
          value={usual}
          onChange={(chatNotifications) =>
            patch.mutate(
              { chatNotifications },
              {
                // The conversations that follow it change with it, and what they count.
                onSettled: () => {
                  void queryClient.invalidateQueries({ queryKey: conversationsKey });
                  void queryClient.invalidateQueries({ queryKey: meKey });
                },
              },
            )
          }
        />
      </tr>
      {shown.map((c) => (
        <tr key={c.id}>
          <Source name={c.kind === 'team' ? `# ${c.name}` : c.name} />
          <Places
            name={c.name}
            value={c.notifications ?? 'all'}
            onChange={(notifications) => {
              setTouched((old) => new Set(old).add(c.id));
              mutate({ id: c.id, notifications });
            }}
          />
        </tr>
      ))}
      {patch.isError && (
        <tr>
          <td colSpan={COLUMNS} className={s.error}>
            <ErrorText>{k.saveError}</ErrorText>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** The reminders, a line per calendar account (one alone is « Rappels »), and those of each calendar under it. */
function Calendar() {
  const calendars = useCalendars();
  const updateAccount = useUpdateAccount();
  const update = useUpdate();
  const [open, setOpen] = useState<string | null>(null);
  const accounts = byAccountOf(calendars.data ?? []).flatMap(([id, g]) => {
    const own = accountSwitch(g.items);
    return own ? [{ id, name: g.name, on: own.on, items: g.items }] : [];
  });
  if (accounts.length === 0) return null;
  return (
    <tbody>
      <GroupLine name={n.table.calendar} />
      {accounts.map((a) => {
        const own = a.items.filter((cal) => !cal.ignored && cal.reminders !== undefined);
        const name = accounts.length > 1 ? n.table.reminders(a.name) : n.table.remindersAll;
        return (
          <Fragment key={a.id}>
            <tr>
              <Source
                name={name}
                unfold={
                  a.on &&
                  own.length > 1 && (
                    <Unfold
                      label={n.table.eachCalendar(a.name)}
                      open={open === a.id}
                      onPress={() => setOpen(open === a.id ? null : a.id)}
                    />
                  )
                }
              />
              <Everywhere
                name={name}
                on={a.on}
                onChange={(reminders) => updateAccount.mutate({ id: a.id, reminders })}
              />
            </tr>
            {a.on &&
              open === a.id &&
              own.map((cal) => (
                <tr key={cal.id}>
                  <Source lead={<Swatch color={cal.color} />} name={cal.name} />
                  <Everywhere
                    name={n.table.reminders(cal.name)}
                    on={cal.reminders === true}
                    onChange={(reminders) => update.mutate({ id: cal.id, patch: { reminders } })}
                  />
                </tr>
              ))}
          </Fragment>
        );
      })}
      {(update.isError || updateAccount.isError) && (
        <tr>
          <td colSpan={COLUMNS} className={s.error}>
            <ErrorText>{k.saveError}</ErrorText>
          </td>
        </tr>
      )}
    </tbody>
  );
}

export function SourcesTable() {
  const chat = useChatEnabled();
  return (
    <Group title={n.table.title} span={3}>
      <table className={`${kit.flush} ${s.table}`}>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">{n.table.source}</span>
            </th>
            <th scope="col">{n.table.computer}</th>
            <th scope="col">{n.table.phone}</th>
          </tr>
        </thead>
        <Mail />
        {chat && <Chat />}
        <Calendar />
      </table>
    </Group>
  );
}
