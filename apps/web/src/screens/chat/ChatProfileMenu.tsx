// The profile menu of the app bar (pages/ProfileMenu.tsx) for a user in an organisation, as the validated mockup:
// the head has the photo (a pencil on hover opens « Change » and « Remove ») and the name and job title (a click
// edits them in place); then « Set a custom status » (the editor of ProfileDialog), the status in one line that
// unfolds (automatic, online, away, do not disturb, offline, and « do not disturb during my events »), then the
// pages. The one place the user sets their chat presence, on every page. Loaded apart from the shell (lazy in
// shell/BottomBar.tsx) so the main bundle does not carry the chat's queries.
import { ApiError } from '@plimail/client';
import { CHAT_JOB_TITLE_MAX } from '@plimail/contract';
import { cx, IconChevronDown, IconContacts, IconSettings } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useMe } from '../../app/api.ts';
import { IconHelp, IconLogout } from '../../pages/icons.tsx';
import { ProfileMenu } from '../../pages/ProfileMenu.tsx';
import { p as ps } from '../../pages/strings.ts';
import { useSignOut } from '../auth/queries.ts';
import { Avatar, Presence } from './Avatar.tsx';
import {
  type ChatMember,
  type ChatPresenceStatus,
  statusOfMember,
  useChatMe,
  useDeletePhoto,
  useMember,
  usePresenceSettings,
  useSaveProfile,
  useUpdatePresenceSettings,
} from './api.ts';
import s from './Chat.module.css';
import { PhotoDialog } from './PhotoDialog.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import m from './ProfileMenuPanel.module.css';
import { useChatPush } from './PushBanner.tsx';
import { activeStatus, graphemes } from './profile.ts';
import { tc } from './strings.ts';

const STATUSES: readonly ChatPresenceStatus[] = ['online', 'away', 'dnd', 'offline'];
const NAME_MAX = 100;

function Pencil({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function IconSmile() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14a4 4 0 0 0 7 0" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </svg>
  );
}

/** Arrow keys, Home and End move between the entries of the panel; the fields of the in-place form keep theirs. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key) || e.target instanceof HTMLInputElement) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-nav]')].filter((x) => !x.hidden);
  if (all.length === 0) return;
  const at = all.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? all.length - 1
        : e.key === 'ArrowDown'
          ? (at + 1) % all.length
          : (at <= 0 ? all.length : at) - 1;
  e.preventDefault();
  all[next]?.focus();
}

type Actions = {
  onPhoto: () => void;
  onRemove: () => void;
  onCustom: () => void;
};

function Panel({
  close,
  name,
  userId,
  self,
  displayName,
  actions,
  inChat,
}: {
  close: () => void;
  name: string;
  userId: string;
  self: ChatMember | undefined;
  displayName: string | null;
  actions: Actions;
  inChat: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const who = useRef<HTMLButtonElement>(null);
  const goTo = useNavigate();
  const signOut = useSignOut();
  const settings = usePresenceSettings();
  const update = useUpdatePresenceSettings();
  const save = useSaveProfile();
  const push = useChatPush();
  const me = useChatMe().data;
  const [photoOpen, setPhotoOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [wasEditing, setWasEditing] = useState(false);
  const [nameValue, setNameValue] = useState('');
  const [jobValue, setJobValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  // The keyboard starts on the first entry; back from the in-place form, on the name that was edited.
  useEffect(() => {
    if (wasEditing && !editing) who.current?.focus();
    else if (!wasEditing) root.current?.querySelector<HTMLElement>('[data-nav]')?.focus();
  }, [wasEditing, editing]);

  // The chat photo is the chat's: on every other page the head wears the initials and offers no photo actions.
  const photo = inChat ? self?.photoUrl || null : null;
  const custom = activeStatus(self);
  const chosen = settings.data?.status ?? null;
  const effective = self ? statusOfMember(self) : (settings.data?.effective.status ?? 'online');
  const dnd = (me?.calendarDnd ?? settings.data?.calendarDnd) !== false;
  const change = (patch: Parameters<typeof update.mutate>[0]) => {
    setError(null);
    update.mutate(patch, { onError: () => setError(tc.statusFailed) });
  };
  const go = (to: string) => {
    close();
    void goTo({ to } as never);
  };

  const startEdit = () => {
    setNameValue(displayName ?? name);
    setJobValue(self?.jobTitle ?? '');
    setError(null);
    setWasEditing(true);
    setEditing(true);
  };
  const stopEdit = () => setEditing(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const nextName = nameValue.trim();
    const nextJob = jobValue.trim();
    if (graphemes(nextName) > NAME_MAX) return setError(tc.custom.displayNameTooLong);
    if (graphemes(nextJob) > CHAT_JOB_TITLE_MAX) return setError(tc.custom.errors.chat_job_title_too_long);
    const body: Parameters<typeof save.mutateAsync>[0] = {};
    if (nextJob !== (self?.jobTitle ?? '')) body.chat = { jobTitle: nextJob === '' ? null : nextJob };
    if (nextName !== (displayName ?? name)) body.displayName = nextName === '' ? null : nextName;
    if (!body.chat && body.displayName === undefined) return stopEdit();
    try {
      await save.mutateAsync(body);
      stopEdit();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(
        code && code in tc.custom.errors
          ? tc.custom.errors[code as keyof typeof tc.custom.errors]
          : tc.custom.errors.other,
      );
    }
  }

  const label = chosen === null ? tc.statuses[effective] : tc.statuses[chosen];
  const photoLabel = photo ? tc.profile.photoChange : tc.profile.photoAdd;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys of the entries inside, which are the buttons
    <div
      ref={root}
      className={m.panel}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && editing) {
          e.stopPropagation();
          stopEdit();
        } else moveFocus(e);
      }}
    >
      <div className={m.head}>
        {inChat ? (
          <button
            type="button"
            className={m.photo}
            data-nav=""
            aria-label={tc.profile.editPhoto}
            aria-expanded={photoOpen}
            aria-controls="profile-menu-photo"
            onClick={() => setPhotoOpen(!photoOpen)}
          >
            <Avatar name={name} userId={userId} online fill />
            <span className={m.pen} aria-hidden="true">
              <Pencil size={18} />
            </span>
          </button>
        ) : (
          <span className={m.photo} data-plain="">
            <Avatar name={name} userId={userId} online fill noPhoto />
          </span>
        )}
        {editing ? (
          <form className={m.edit} onSubmit={submit} noValidate>
            <label className={m.field}>
              {tc.custom.displayName}
              <input
                className={m.input}
                value={nameValue}
                autoComplete="name"
                // biome-ignore lint/a11y/noAutofocus: the form replaces the name the user clicked
                autoFocus
                onChange={(e) => {
                  setNameValue(e.target.value);
                  setError(null);
                }}
              />
            </label>
            <label className={m.field}>
              {tc.custom.jobTitle}
              <input
                className={m.input}
                value={jobValue}
                placeholder={tc.custom.jobTitlePlaceholder}
                onChange={(e) => {
                  setJobValue(e.target.value);
                  setError(null);
                }}
              />
            </label>
            <span className={m.editActions}>
              <button type="submit" className={cx(m.row, m.save)} disabled={save.isPending}>
                {tc.save}
              </button>
            </span>
          </form>
        ) : (
          <button
            ref={who}
            type="button"
            className={m.who}
            data-nav=""
            aria-label={`${displayName ?? name}, ${self?.jobTitle || tc.profile.addJob}. ${tc.profile.editIdentity}`}
            onClick={startEdit}
          >
            <span className={m.whoText}>
              <span className={m.name}>{displayName ?? name}</span>
              <span className={m.job}>{self?.jobTitle || tc.profile.addJob}</span>
            </span>
            <span className={m.pencil}>
              <Pencil />
            </span>
          </button>
        )}
      </div>
      {inChat && photoOpen && (
        <div className={m.photoActions} id="profile-menu-photo">
          <button type="button" className={m.row} data-nav="" onClick={actions.onPhoto}>
            {photoLabel}
          </button>
          {photo && (
            <button type="button" className={cx(m.row, m.danger)} data-nav="" onClick={actions.onRemove}>
              {tc.profile.photoRemove}
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className={cx(m.row, m.custom, custom && m.customSet)}
        data-nav=""
        onClick={actions.onCustom}
      >
        <IconSmile />
        <span className={m.grow}>
          {custom
            ? `${custom.emoji ? `${custom.emoji} ` : ''}${custom.text}`.trim()
            : tc.profile.customStatus}
        </span>
      </button>
      <div role="menu" aria-label={ps.menu.label} className={m.menu}>
        <button
          type="button"
          role="menuitem"
          className={m.row}
          data-nav=""
          aria-expanded={statusOpen}
          aria-controls="profile-menu-status"
          onClick={() => setStatusOpen(!statusOpen)}
        >
          <span className={m.dotBox} aria-hidden="true">
            <span style={{ position: 'relative', display: 'inline-flex', width: 10, height: 10 }}>
              <Presence status={effective} />
            </span>
          </span>
          <span className={m.grow}>{label}</span>
          {chosen === null && <span className={m.hint}>{tc.profile.autoHint}</span>}
          <span className={cx(m.chevron, statusOpen && m.chevronOpen)}>
            <IconChevronDown size="sm" />
          </span>
        </button>
        {statusOpen && (
          // biome-ignore lint/a11y/useSemanticElements: a group of menu entries
          <div role="group" aria-label={tc.statusSection} id="profile-menu-status" className={m.sub}>
            {(['auto', ...STATUSES] as const).map((st) => {
              const on = (chosen ?? 'auto') === st;
              return (
                <button
                  key={st}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  className={m.row}
                  data-nav=""
                  onClick={() => change({ status: st === 'auto' ? null : st })}
                >
                  <span className={m.dotBox} aria-hidden="true">
                    {st !== 'auto' && (
                      <span style={{ position: 'relative', display: 'inline-flex', width: 8, height: 8 }}>
                        <Presence status={st} />
                      </span>
                    )}
                  </span>
                  <span className={m.grow}>
                    {st === 'auto' ? tc.statusAuto : tc.statuses[st]}
                    {st === 'auto' && chosen === null ? ` · ${tc.statuses[effective]}` : ''}
                  </span>
                  <span className={m.check} aria-hidden="true">
                    {on && (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path d="m5 12 5 5 9-10" />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={dnd}
              className={cx(m.row, m.dnd)}
              data-nav=""
              onClick={() => change({ calendarDnd: !dnd })}
            >
              <span className={m.grow} style={{ whiteSpace: 'normal' }}>
                {tc.calendarDnd}
              </span>
              <span className={cx(m.switch, dnd && m.switchOn)} aria-hidden="true" />
            </button>
          </div>
        )}
        <hr className={m.separator} />
        <button type="button" role="menuitem" className={m.row} data-nav="" onClick={() => go('/settings')}>
          <IconSettings />
          {ps.menu.settings}
        </button>
        <button type="button" role="menuitem" className={m.row} data-nav="" onClick={() => go('/contacts')}>
          <IconContacts />
          {ps.menu.contacts}
        </button>
        <button type="button" role="menuitem" className={m.row} data-nav="" onClick={() => go('/help')}>
          <IconHelp />
          {ps.menu.help}
        </button>
        {push.canEnable && (
          <button
            type="button"
            role="menuitem"
            className={cx(m.row, m.quiet)}
            data-nav=""
            onClick={() => {
              push.enable();
              close();
            }}
          >
            {tc.push.menu}
          </button>
        )}
        <hr className={m.separator} />
        <button
          type="button"
          role="menuitem"
          className={cx(m.row, m.danger)}
          data-nav=""
          onClick={() => {
            close();
            void signOut();
          }}
        >
          <IconLogout />
          {ps.menu.logout}
        </button>
      </div>
      {error && (
        <p className={m.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default function ChatProfileMenu({
  inChat = false,
  ...props
}: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  nameClass?: string | undefined;
  /** On the Messagerie page: only there does the chat photo show. */
  inChat?: boolean | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const me = useChatMe().data;
  const self = useMember(me?.userId);
  const removePhoto = useDeletePhoto();
  const account = useMe().data?.user;
  const push = useChatPush();
  const [photoDialog, setPhotoDialog] = useState(false);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me?.org) return <ProfileMenu {...props} />;

  return (
    <>
      <ProfileMenu
        {...props}
        avatar={<Avatar name={props.name} userId={me.userId} online fill noPhoto={!inChat} />}
        panelClass={m.popover}
        panel={(close) => (
          <Panel
            close={close}
            name={props.name}
            userId={me.userId}
            self={self}
            displayName={account?.displayName ?? null}
            inChat={inChat}
            actions={{
              onPhoto: () => {
                close();
                setPhotoDialog(true);
              },
              onRemove: () => {
                close();
                removePhoto.mutate(undefined, { onError: () => setError(tc.profile.errors.other) });
              },
              onCustom: () => {
                close();
                setCustom(true);
              },
            }}
          />
        )}
      />
      {(error ?? push.error) && (
        <p className={s.selfError} role="alert">
          {error ?? push.error}
        </p>
      )}
      {custom && (
        <ProfileDialog
          member={self}
          displayName={account?.displayName ?? null}
          onClose={() => setCustom(false)}
        />
      )}
      {photoDialog && (
        <PhotoDialog
          name={props.name}
          current={self?.photoUrl || null}
          onClose={() => setPhotoDialog(false)}
        />
      )}
    </>
  );
}
