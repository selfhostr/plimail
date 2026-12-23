// The table at the top of Réglages > Notifications: a line per source, a column per place it notifies. Each cell is the
// setting the source has elsewhere too (« Couper les notifications » of an account, the menu of a conversation, the
// reminders of a calendar account): one value, two places. A source the server switches as a whole has one switch
// across the columns, and what no setting is behind has no cell.
import { route } from '@plimail/client';
import type { NotificationPlaces } from '@plimail/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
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
import { accountSwitch, byAccountOf, useCalendars, useUpdateAccount } from '../calendar/CalendarSection.tsx';
import { Check, Empty, ErrorText, Group, Loading, Swatch } from '../kit/Kit.tsx';
import kit from '../kit/Kit.module.css';
import { k } from '../kit/strings.ts';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import r from './Rules.module.css';
import { notifiedFolders, toggleFolder } from './rules.ts';
import s from './SourcesTable.module.css';
import { n } from './strings.ts';
import { useSetFolders } from './useRules.ts';

const COLUMNS = 3;
const ACCOUNTS_KEY = ['accounts.list'] as const;

function Source({ lead, name, children }: { lead?: ReactNode; name: string; children?: ReactNode }) {
  return (
    <th scope="row" className={s.source}>
      <span className={s.sourceLine}>
        {lead}
        <span className={s.name}>{name}</span>
      </span>
      {children}
    </th>
  );
}

/** One switch for the computer and the phone together: the line between the columns says so. */
function Both({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <td colSpan={2} className={s.both}>
      <Toggle aria-label={label} checked={on} onChange={onChange} />
    </td>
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

function GroupLine({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={COLUMNS} className={s.group}>
        <span className={s.groupLine}>
          {name}
          {children}
        </span>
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
  const value = placesOfAccount(account);
  const on = value !== 'none';
  const panel = `notify-folders-${account.id}`;
  return (
    <>
      <tr>
        <Source lead={<Swatch color={account.color} />} name={account.name}>
          {on && (
            <AriaButton
              className={s.folders}
              aria-expanded={open}
              aria-controls={open ? panel : undefined}
              aria-label={`${n.foldersToggle(account.name)} : ${n.foldersSummary(labels)}`}
              onPress={() => setOpen(!open)}
            >
              {n.foldersSummary(labels)}
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            </AriaButton>
          )}
        </Source>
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
 * The default of the whole chat, then the conversations that differ from it; the button of the group shows the others.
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
      <GroupLine name={n.table.chat}>
        {(all || others > 0) && (
          <AriaButton className={s.more} aria-expanded={all} onPress={() => setAll(!all)}>
            {n.table.all(list.length)}
            <span aria-hidden="true">{all ? '▾' : '▸'}</span>
          </AriaButton>
        )}
      </GroupLine>
      <tr className={s.own}>
        <Source name={n.table.usual} />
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

function Calendar() {
  const calendars = useCalendars();
  const update = useUpdateAccount();
  const lines = byAccountOf(calendars.data ?? []).flatMap(([id, g]) => {
    const own = accountSwitch(g.items);
    return own ? [{ id, name: g.name, on: own.on, color: g.items[0]?.color ?? '' }] : [];
  });
  if (lines.length === 0) return null;
  return (
    <tbody>
      <GroupLine name={n.table.calendar} />
      {lines.map((l) => (
        <tr key={l.id}>
          <Source lead={<Swatch color={l.color} />} name={l.name} />
          <Both
            label={n.table.reminders(l.name)}
            on={l.on}
            onChange={(reminders) => update.mutate({ id: l.id, reminders })}
          />
        </tr>
      ))}
      {update.isError && (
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
    <Group title={n.table.title} wide>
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
