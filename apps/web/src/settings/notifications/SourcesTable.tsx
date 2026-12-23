// The table at the top of Réglages > Notifications: a line per source, a column per place it notifies. Each cell is the
// setting the source has elsewhere too (« Couper les notifications » of an account, the menu of a conversation, the
// reminders of a calendar account): one value, two places. A source the server switches as a whole has one switch
// across the columns, and what no setting is behind has no cell.
import { route } from '@plimail/client';
import type { ChatNotifications } from '@plimail/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { type Account, api, useAccounts, useFolders } from '../../app/api.ts';
import { type ChatConversation, useChatEnabled, useConversations } from '../../screens/chat/api.ts';
import { useConversationSettings } from '../../screens/chat/mute.tsx';
import { folderLabel, folderTree } from '../../shell/folders.ts';
import { Toggle } from '../Controls.tsx';
import { accountSwitch, byAccountOf, useCalendars, useUpdateAccount } from '../calendar/CalendarSection.tsx';
import { Check, Empty, ErrorText, Group, Loading, Swatch } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import r from './Rules.module.css';
import { notifiedFolders, toggleFolder } from './rules.ts';
import s from './SourcesTable.module.css';
import { n } from './strings.ts';
import { useSetFolders } from './useRules.ts';

const COLUMNS = 3;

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

/** Muting an account is the account's own flag: its pushes, its toasts and its sound. */
function useMuteAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; muted: boolean }) =>
      api.call(route('accounts.update'), { params: { id: v.id }, body: { notifications_muted: v.muted } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
}

function AccountLine({
  account,
  onMute,
  onFolders,
}: {
  account: Account;
  onMute: (muted: boolean) => void;
  onFolders: (folders: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const folders = useFolders(account.id, true);
  const chosen = notifiedFolders(account);
  const labels = (folders.data ?? []).filter((f) => chosen.includes(f.path)).map(folderLabel);
  const on = !account.notifications_muted;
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
        <Both label={n.muted(account.name)} on={on} onChange={(v) => onMute(!v)} />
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
  const mute = useMuteAccount();
  const setFolders = useSetFolders();
  return (
    <tbody>
      <GroupLine name={n.table.mail} />
      {(accounts.data ?? []).map((a) => (
        <AccountLine
          key={a.id}
          account={a}
          onMute={(muted) => mute.mutate({ id: a.id, muted })}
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
      {(accounts.isError || mute.isError || setFolders.isError) && (
        <tr>
          <td colSpan={COLUMNS} className={s.error}>
            <ErrorText>{accounts.isError ? k.loadError : k.saveError}</ErrorText>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** The four choices of a conversation as two switches, and back. */
export const placesOf = (choice: ChatNotifications) => ({
  computer: choice === 'all' || choice === 'computer',
  phone: choice === 'all' || choice === 'phone',
});
export const choiceOf = (places: { computer: boolean; phone: boolean }): ChatNotifications =>
  places.computer ? (places.phone ? 'all' : 'computer') : places.phone ? 'phone' : 'none';

/**
 * The conversations that do not notify everywhere; the button of the group shows the others. One changed here stays in
 * sight whatever it becomes: a line that leaves under the pointer cannot be put back.
 */
function Chat() {
  const conversations = useConversations();
  const { mutate } = useConversationSettings();
  const [all, setAll] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const list = (conversations.data?.conversations ?? []).filter((c) => !c.hidden);
  const own = (c: ChatConversation) => (c.notifications ?? 'all') !== 'all' || touched.has(c.id);
  const shown = all ? list : list.filter(own);
  const others = list.length - list.filter(own).length;
  return (
    <tbody>
      <GroupLine name={n.table.chat}>
        {(all || others > 0) && (
          <AriaButton className={s.more} aria-expanded={all} onPress={() => setAll(!all)}>
            {all ? n.table.fewer : n.table.all(list.length)}
          </AriaButton>
        )}
      </GroupLine>
      {shown.map((c) => {
        const places = placesOf(c.notifications ?? 'all');
        const name = c.kind === 'team' ? `# ${c.name}` : c.name;
        const change = (patch: Partial<typeof places>) => {
          setTouched((old) => new Set(old).add(c.id));
          mutate({ id: c.id, notifications: choiceOf({ ...places, ...patch }) });
        };
        return (
          <tr key={c.id}>
            <Source name={name} />
            <td>
              <Toggle
                aria-label={n.table.cell(c.name, n.table.computer)}
                checked={places.computer}
                onChange={(computer) => change({ computer })}
              />
            </td>
            <td>
              <Toggle
                aria-label={n.table.cell(c.name, n.table.phone)}
                checked={places.phone}
                onChange={(phone) => change({ phone })}
              />
            </td>
          </tr>
        );
      })}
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
      <table className={s.table}>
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
