import { ApiError, buildPath } from '@plimail/client';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
  Button as AriaButton,
  Dialog,
  Heading,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
} from 'react-aria-components';
import type { Calendar } from '../../app/api.ts';
import { useCalendars } from '../../app/api.ts';
import { plainError } from '../../app/plain/plain.ts';
import d from './CalendarManage.module.css';
import { ColorChoice } from './ColorChoice.tsx';
import { type MenuPoint, PointPopover } from './ContextMenu.tsx';
import { SWATCHES } from './color.ts';
import { DefaultReminderDialog } from './DefaultReminderDialog.tsx';
import { writeError } from './errors.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { More, Plus } from './icons.tsx';
import { icsRoute } from './localRoutes.ts';
import { useCreateCalendar, useDeleteCalendar, useEditCalendar, useSubscribeIcs } from './manageQueries.ts';
import { tc, ti, tr } from './moreStrings.ts';
import { ScopeDialog } from './ScopeDialog.tsx';
import { ShareDialog } from './ShareDialog.tsx';

/** The calendar as an .ics file: the browser downloads what the server sends. */
function exportCalendar(calendar: Calendar) {
  const link = document.createElement('a');
  link.href = buildPath(icsRoute.export.path, { id: calendar.id });
  link.download = `${(calendar.displayName ?? calendar.name).replace(/[^\w.-]+/g, '-')}.ics`;
  document.body.append(link);
  link.click();
  link.remove();
}

type Dialogue =
  | { kind: 'rename'; calendar: Calendar }
  | { kind: 'color'; calendar: Calendar }
  | { kind: 'delete'; calendar: Calendar }
  | { kind: 'share'; calendar: Calendar }
  | { kind: 'reminders'; calendar: Calendar }
  | { kind: 'import'; calendar?: Calendar }
  | { kind: 'create' }
  | { kind: 'subscribe' };

function errorText(err: unknown): string {
  if (err instanceof ApiError && (err.code === 'caldav_read_only' || err.status === 503))
    return tc.manage.readOnlyServer;
  if (err instanceof ApiError && err.status === 400) return plainError(err, tc.manage.badUrl);
  if (err instanceof ApiError && err.status === 502) return tc.manage.unreachable;
  return writeError(err);
}

/** The menu of one calendar of the left column: rename, color, hide, delete. */
export function CalendarMenu({
  calendar,
  point,
  onPointClose,
  onRename,
}: {
  calendar: Calendar;
  /** Where a right-click on the calendar asks for this same menu. */
  point?: MenuPoint | null;
  onPointClose?: () => void;
  /** Renames in place, where the list shows the name; without it, a dialog asks. */
  onRename?: () => void;
}) {
  const [dialogue, setDialogue] = useState<Dialogue | null>(null);
  const edit = useEditCalendar();
  const name = calendar.displayName ?? calendar.name;
  const menu = (
    <Menu
      className={d.menu}
      aria-label={tc.manage.menu(name)}
      autoFocus={point ? 'first' : undefined}
      onAction={(key) => {
        onPointClose?.();
        if (key === 'hide') edit.mutate({ id: calendar.id, ignored: true });
        else if (key === 'export') exportCalendar(calendar);
        else if (key === 'rename' && onRename) onRename();
        else
          setDialogue({
            kind: key as 'rename' | 'color' | 'delete' | 'share' | 'reminders' | 'import',
            calendar,
          });
      }}
    >
      <MenuItem id="rename" className={d.item}>
        {tc.manage.rename}
      </MenuItem>
      <MenuItem id="color" className={d.item}>
        {tc.manage.color}
      </MenuItem>
      {!calendar.readOnly && (
        <MenuItem id="share" className={d.item}>
          {tc.share.menu}
        </MenuItem>
      )}
      {!calendar.readOnly && (
        <MenuItem id="reminders" className={d.item}>
          {tr.defaultMenu}
        </MenuItem>
      )}
      {!calendar.readOnly && (
        <MenuItem id="import" className={d.item}>
          {ti.menuImportHere}
        </MenuItem>
      )}
      <MenuItem id="export" className={d.item}>
        {ti.menuExport}
      </MenuItem>
      <MenuItem id="hide" className={d.item}>
        {tc.manage.hide}
      </MenuItem>
      <MenuItem id="delete" className={d.item} data-danger>
        {calendar.subscription ? tc.manage.unsubscribe : tc.manage.remove}
      </MenuItem>
    </Menu>
  );
  return (
    <>
      <MenuTrigger>
        <AriaButton className={d.more} aria-label={tc.manage.menu(name)}>
          <More />
        </AriaButton>
        <Popover placement="bottom end" className={d.popover}>
          {menu}
        </Popover>
      </MenuTrigger>
      {point && onPointClose && (
        <PointPopover point={point} onClose={onPointClose} label={tc.manage.menu(name)}>
          {menu}
        </PointPopover>
      )}
      {dialogue && <ManageDialogs dialogue={dialogue} close={() => setDialogue(null)} />}
    </>
  );
}

/** The "+" of the calendars heading: a new calendar, or a subscription to an ICS address. */
export function NewCalendarMenu() {
  const [dialogue, setDialogue] = useState<Dialogue | null>(null);
  return (
    <>
      <MenuTrigger>
        <AriaButton className={d.more} aria-label={tc.manage.newCalendar}>
          <Plus />
        </AriaButton>
        <Popover placement="bottom end" className={d.popover}>
          <Menu
            className={d.menu}
            onAction={(key) => setDialogue({ kind: key as 'create' | 'subscribe' | 'import' })}
          >
            <MenuItem id="create" className={d.item}>
              {tc.manage.newCalendar}
            </MenuItem>
            <MenuItem id="subscribe" className={d.item}>
              {tc.manage.subscribe}
            </MenuItem>
            <MenuItem id="import" className={d.item}>
              {ti.menuImport}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      {dialogue && <ManageDialogs dialogue={dialogue} close={() => setDialogue(null)} />}
    </>
  );
}

/** Calendars the user hid, to bring back. */
export function HiddenCalendars() {
  const hidden = (useCalendars().data ?? []).filter((c) => c.ignored);
  const edit = useEditCalendar();
  if (hidden.length === 0) return null;
  return (
    <ul className={d.hidden} aria-label={tc.manage.show}>
      {hidden.map((c) => (
        <li key={c.id}>
          <AriaButton className={d.show} onPress={() => edit.mutate({ id: c.id, ignored: false })}>
            {tc.manage.show} {c.displayName ?? c.name}
          </AriaButton>
        </li>
      ))}
    </ul>
  );
}

function ManageDialogs({ dialogue, close }: { dialogue: Dialogue; close: () => void }) {
  const edit = useEditCalendar();
  const create = useCreateCalendar();
  const remove = useDeleteCalendar();
  const subscribe = useSubscribeIcs();
  const accounts = useCalendars().data ?? [];
  const [error, setError] = useState<string | null>(null);

  const run = async (job: Promise<unknown>) => {
    setError(null);
    try {
      await job;
      close();
    } catch (err) {
      setError(errorText(err));
    }
  };

  if (dialogue.kind === 'import')
    return <ImportDialog source={{ kind: 'file' }} calendarId={dialogue.calendar?.id} close={close} />;
  if (dialogue.kind === 'reminders')
    return <DefaultReminderDialog calendar={dialogue.calendar} close={close} />;
  if (dialogue.kind === 'share') return <ShareDialog calendar={dialogue.calendar} close={close} />;

  if (dialogue.kind === 'delete') {
    const name = dialogue.calendar.displayName ?? dialogue.calendar.name;
    const sub = dialogue.calendar.subscription !== undefined;
    return (
      <ScopeDialog
        title={sub ? tc.manage.unsubscribeTitle : tc.manage.deleteTitle}
        text={sub ? tc.manage.unsubscribeText(name) : tc.manage.deleteText(name)}
        note={error ?? undefined}
        busy={remove.isPending}
        choices={[
          { key: 'delete', label: sub ? tc.manage.unsubscribe : tc.manage.deleteConfirm, danger: true },
        ]}
        onCancel={close}
        onChoose={() => void run(remove.mutateAsync(dialogue.calendar.id))}
      />
    );
  }

  // A subscribed calendar is its own account, and nothing can be created in it.
  const accountList = [
    ...new Map(accounts.filter((c) => !c.subscription).map((c) => [c.accountId, c.accountName])).entries(),
  ];
  return (
    <FormDialog
      title={
        dialogue.kind === 'rename'
          ? tc.manage.rename
          : dialogue.kind === 'color'
            ? tc.manage.color
            : dialogue.kind === 'create'
              ? tc.manage.newCalendar
              : tc.manage.subscribe
      }
      kind={dialogue.kind}
      calendar={'calendar' in dialogue ? dialogue.calendar : undefined}
      accounts={accountList}
      error={error}
      busy={edit.isPending || create.isPending || subscribe.isPending}
      onCancel={close}
      onSubmit={(v) => {
        if (dialogue.kind === 'rename')
          void run(edit.mutateAsync({ id: dialogue.calendar.id, displayName: v.name.trim() || null }));
        else if (dialogue.kind === 'color')
          void run(edit.mutateAsync({ id: dialogue.calendar.id, color: v.color }));
        else if (dialogue.kind === 'create')
          void run(create.mutateAsync({ accountId: v.accountId, name: v.name.trim(), color: v.color }));
        else
          void run(
            subscribe.mutateAsync({
              url: v.url.trim(),
              ...(v.name.trim() ? { name: v.name.trim() } : {}),
              color: v.color,
            }),
          );
      }}
    />
  );
}

type Values = { name: string; url: string; color: string; accountId: string };

function FormDialog(props: {
  title: string;
  kind: 'rename' | 'color' | 'create' | 'subscribe';
  calendar: Calendar | undefined;
  accounts: [string, string][];
  error: string | null;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (v: Values) => void;
}) {
  const { kind, calendar } = props;
  const navigate = useNavigate();
  // A calendar is created in an account: with none, the button below stays grey, and this says why and leads there.
  const noAccount = kind === 'create' && props.accounts.length === 0;
  const [v, setV] = useState<Values>({
    name: calendar ? (calendar.displayName ?? calendar.name) : '',
    url: '',
    color: calendar?.color ?? SWATCHES[0] ?? '#4b6bff',
    accountId: props.accounts[0]?.[0] ?? '',
  });
  const needsName = kind === 'rename' || kind === 'create';
  const showColor = kind !== 'rename';
  const valid =
    (!needsName || v.name.trim() !== '') &&
    (kind !== 'subscribe' || /^(https?|webcal):\/\/\S+$/i.test(v.url.trim())) &&
    (kind !== 'create' || v.accountId !== '');
  return (
    <ModalOverlay
      className={d.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
      UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
    >
      <Modal className={d.modal}>
        <Dialog aria-label={props.title} className={d.dialog}>
          <form
            className={d.form}
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !props.busy) props.onSubmit({ ...v, url: v.url.replace(/^webcal:/i, 'https:') });
            }}
          >
            <Heading slot="title" className={d.title}>
              {props.title}
            </Heading>
            {kind === 'subscribe' && (
              <label className={d.field}>
                <span>{tc.manage.url}</span>
                <input
                  className={d.input}
                  type="url"
                  autoFocus
                  value={v.url}
                  placeholder="https://"
                  onChange={(e) => setV({ ...v, url: e.currentTarget.value })}
                />
              </label>
            )}
            {(needsName || kind === 'subscribe') && (
              <label className={d.field}>
                <span>{tc.manage.name}</span>
                <input
                  className={d.input}
                  autoFocus={kind !== 'subscribe'}
                  value={v.name}
                  onChange={(e) => setV({ ...v, name: e.currentTarget.value })}
                />
              </label>
            )}
            {kind === 'create' && props.accounts.length > 1 && (
              <label className={d.field}>
                <span>{tc.manage.account}</span>
                <select
                  className={d.input}
                  value={v.accountId}
                  onChange={(e) => setV({ ...v, accountId: e.currentTarget.value })}
                >
                  {props.accounts.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {showColor && (
              <ColorChoice
                legend={tc.manage.color}
                value={v.color}
                onChange={(color) => setV({ ...v, color })}
              />
            )}
            {noAccount && (
              <p role="status" className={d.note}>
                {tc.manage.noAccount}{' '}
                <AriaButton
                  className={d.link}
                  onPress={() => {
                    props.onCancel();
                    void navigate({ to: '/settings/$section', params: { section: 'accounts' } });
                  }}
                >
                  {tc.manage.noAccountGo}
                </AriaButton>
              </p>
            )}
            {props.error && (
              <p role="alert" className={d.error}>
                {props.error}
              </p>
            )}
            <div className={d.buttons}>
              <AriaButton type="submit" className={d.primary} isDisabled={!valid || props.busy}>
                {kind === 'create'
                  ? tc.manage.create
                  : kind === 'subscribe'
                    ? tc.manage.subscribeAction
                    : tc.manage.save}
              </AriaButton>
              <AriaButton className={d.button} onPress={props.onCancel}>
                {tc.manage.cancel}
              </AriaButton>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
