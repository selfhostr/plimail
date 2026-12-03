// Réglages > Notifications: which folders of each account notify, the senders that always do, the threads
// that never do, and the quiet hours. Every rule is kept by the server, which applies it before a push.
import { type FormEvent, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useFolders } from '../../app/api.ts';
import { folderLabel, folderTree } from '../../shell/folders.ts';
import { Select, Toggle } from '../Controls.tsx';
import {
  Check,
  Empty,
  ErrorText,
  Field,
  Group,
  List,
  Loading,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import s from './Rules.module.css';
import type { NotifyAccount } from './routes.ts';
import {
  ALL_DAYS,
  addVip,
  browserZone,
  defaultQuietHours,
  inQuietHours,
  normalizeAddress,
  notifiedFolders,
  removeVip,
  toggleFolder,
  unmuteThread,
} from './rules.ts';
import { n } from './strings.ts';
import { useNotifyAccounts, usePatchRules, useRules, useSetFolders } from './useRules.ts';

/** Per account: notifications on or off (`notifications_muted`), and the folders that notify. */
export function AccountRules({
  onMute,
  muteError,
}: {
  onMute: (id: string, muted: boolean) => void;
  muteError: boolean;
}) {
  const accounts = useNotifyAccounts();
  const setFolders = useSetFolders();
  return (
    <Group title={n.accountsTitle} hint={n.accountsHint} wide>
      {accounts.isPending && <Loading />}
      {accounts.isError && <ErrorText>{k.loadError}</ErrorText>}
      {accounts.data && accounts.data.length === 0 && <Empty>{n.accountsEmpty}</Empty>}
      {accounts.data && accounts.data.length > 0 && (
        <List label={n.accountsLabel}>
          {accounts.data.map((a) => (
            <li key={a.id}>
              <AccountRow
                account={a}
                onMute={(muted) => onMute(a.id, muted)}
                onFolders={(folders) => setFolders.mutate({ id: a.id, folders })}
              />
            </li>
          ))}
        </List>
      )}
      {(muteError || setFolders.isError) && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

function AccountRow({
  account,
  onMute,
  onFolders,
}: {
  account: NotifyAccount;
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
      <Row label={account.name} hint={account.email_address}>
        {on ? (
          <AriaButton
            className={s.disclose}
            aria-expanded={open}
            aria-controls={open ? panel : undefined}
            aria-label={`${n.foldersToggle(account.name)} : ${n.foldersSummary(labels)}`}
            onPress={() => setOpen(!open)}
          >
            {n.foldersSummary(labels)}
            <span aria-hidden="true">{open ? '▾' : '▸'}</span>
          </AriaButton>
        ) : null}
        <Toggle aria-label={n.muted(account.name)} checked={on} onChange={(v) => onMute(!v)} />
      </Row>
      {on && open ? (
        <fieldset id={panel} className={s.folders}>
          <legend className={s.legend}>{n.foldersLabel(account.name)}</legend>
          <p className={s.hint}>{n.foldersHint}</p>
          {folders.isPending && <Loading />}
          {folders.isError && <ErrorText>{n.foldersError}</ErrorText>}
          {folders.data
            ? folderTree(folders.data, new Set())
                .filter((r) => !r.folder.no_select)
                .map(({ folder, depth }) => (
                  <span key={folder.id} className={s.folder} style={{ paddingLeft: depth * 18 }}>
                    <Check
                      label={folderLabel(folder)}
                      checked={chosen.includes(folder.path)}
                      onChange={(v) => onFolders(toggleFolder(chosen, folder.path, v))}
                    />
                  </span>
                ))
            : null}
        </fieldset>
      ) : null}
    </>
  );
}

/** Senders whose mail always notifies. */
export function Vips() {
  const rules = useRules();
  const patch = usePatchRules();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const vips = rules.data?.notifyVips ?? [];
  const add = (e: FormEvent) => {
    e.preventDefault();
    const address = normalizeAddress(draft);
    if (!address) {
      setError(n.vipInvalid);
      return;
    }
    setError(null);
    setDraft('');
    patch.mutate({ notifyVips: addVip(vips, address) });
  };
  return (
    <Group title={n.vipsTitle} hint={n.vipsHint}>
      {rules.isPending && <Loading />}
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      {rules.data && vips.length === 0 && <Empty>{n.vipsEmpty}</Empty>}
      {vips.length > 0 && (
        <List label={n.vipsLabel}>
          {vips.map((address) => (
            <li key={address}>
              <Row label={address}>
                <TextButton
                  aria-label={n.vipRemove(address)}
                  onPress={() => patch.mutate({ notifyVips: removeVip(vips, address) })}
                >
                  {n.vipRemoveShort}
                </TextButton>
              </Row>
            </li>
          ))}
        </List>
      )}
      {rules.data && (
        <form className={s.add} onSubmit={add} noValidate>
          <Field
            label={n.vipAddress}
            type="email"
            value={draft}
            onChange={(v) => {
              setDraft(v);
              setError(null);
            }}
            placeholder={n.vipPlaceholder}
            error={error}
            autoComplete="off"
          />
          <TextButton type="submit">{k.add}</TextButton>
        </form>
      )}
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

/** Threads whose new mail does not notify; they are muted from the reading pane. */
export function MutedThreads() {
  const rules = useRules();
  const patch = usePatchRules();
  const threads = rules.data?.mutedThreads ?? [];
  return (
    <Group title={n.threadsTitle} hint={n.threadsHint}>
      {rules.isPending && <Loading />}
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      {rules.data && threads.length === 0 && <Empty>{n.threadsEmpty}</Empty>}
      {threads.length > 0 && (
        <List label={n.threadsLabel}>
          {threads.map((thread) => {
            const subject = thread.subject.trim() || n.noSubject;
            return (
              <li key={thread.id}>
                <Row label={subject}>
                  <TextButton
                    aria-label={n.threadUnmuteLabel(subject)}
                    onPress={() => patch.mutate({ mutedThreads: unmuteThread(threads, thread.id) })}
                  >
                    {n.threadUnmute}
                  </TextButton>
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
  return { value: t, label: t };
});

/** From when to when nothing notifies, and on which days. Kept in the zone the browser had when it was set. */
export function QuietHoursGroup({ now = new Date() }: { now?: Date }) {
  const rules = useRules();
  const patch = usePatchRules();
  const q = rules.data?.quietHours ?? defaultQuietHours();
  // A change is saved in this browser's zone: what the user sees is what the server applies.
  const save = (next: Partial<typeof q>) =>
    patch.mutate({ quietHours: { ...q, ...next, timezone: browserZone() } });
  // A time set elsewhere (07:15) stays choosable.
  const extra = [...new Set([q.start, q.end])].filter((v) => !TIMES.some((t) => t.value === v));
  const times = [...TIMES, ...extra.map((v) => ({ value: v, label: v }))].sort((a, b) =>
    a.value.localeCompare(b.value),
  );
  return (
    <Group title={n.quietTitle} hint={n.quietHint(q.timezone)}>
      {rules.isPending && <Loading />}
      {rules.isError && <ErrorText>{k.loadError}</ErrorText>}
      {rules.data && (
        <>
          <Row
            label={n.quietRow}
            hint={
              q.enabled ? (
                <Status tone={inQuietHours(q, now) ? 'warn' : 'ok'}>
                  {inQuietHours(q, now) ? n.quietNow : n.quietNotNow}
                </Status>
              ) : undefined
            }
          >
            <Toggle aria-label={n.quietRow} checked={q.enabled} onChange={(enabled) => save({ enabled })} />
          </Row>
          {q.enabled && (
            <>
              <Row label={n.quietFrom}>
                <Select
                  aria-label={n.quietFrom}
                  value={q.start}
                  options={times}
                  onChange={(start) => save({ start })}
                />
              </Row>
              <Row label={n.quietTo}>
                <Select
                  aria-label={n.quietTo}
                  value={q.end}
                  options={times}
                  onChange={(end) => save({ end })}
                />
              </Row>
              <fieldset className={s.days}>
                <legend className={s.legend}>{n.quietDays}</legend>
                <p className={s.hint}>{n.quietDaysHint}</p>
                <span className={s.dayList}>
                  {ALL_DAYS.map((d) => (
                    <Check
                      key={d}
                      label={n.days[d] ?? ''}
                      checked={q.days.includes(d)}
                      onChange={(on) =>
                        save({
                          days: on ? [...q.days.filter((x) => x !== d), d] : q.days.filter((x) => x !== d),
                        })
                      }
                    />
                  ))}
                </span>
              </fieldset>
            </>
          )}
        </>
      )}
      {patch.isError && <ErrorText>{k.saveError}</ErrorText>}
    </Group>
  );
}
