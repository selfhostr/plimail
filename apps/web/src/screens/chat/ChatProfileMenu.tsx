// The profile menu of the rail (pages/ProfileMenu.tsx) on the Messagerie, for a user in an organisation: laid out
// as every other menu, with on top the chat photo (a click opens « Change » and « Remove ») beside the name, then the
// status in one line that unfolds (automatic, online, away, do not disturb, offline, and « do not disturb during my
// events »), then the notifications of this browser, Contacts, Réglages, Se déconnecter and the theme switch. The one
// place the user sets their chat presence: elsewhere the plain menu shows. Loaded
// apart from the shell (lazy in shell/Rail.tsx) so the main bundle does not carry the chat's queries.
import { cx, IconChevronDown, IconContacts, IconSettings } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { IconLogout } from '../../pages/icons.tsx';
import { ProfileMenu } from '../../pages/ProfileMenu.tsx';
import { p as ps } from '../../pages/strings.ts';
import { ThemeSwitch } from '../../pages/ThemeSwitch.tsx';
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
  useUpdatePresenceSettings,
} from './api.ts';
import s from './Chat.module.css';
import { Frame } from './decorations/Decoration.tsx';
import { DecorationPicker } from './decorations/DecorationPicker.tsx';
import { tdc } from './decorations/moreStrings.ts';
import { IconBell } from './icons.tsx';
import { useDecorationsFeature } from './me.ts';
import { PhotoDialog } from './PhotoDialog.tsx';
import m from './ProfileMenuPanel.module.css';
import { bannerOpen, PushAnswer, useChatPush } from './PushBanner.tsx';
import { tc } from './strings.ts';

const STATUSES: readonly ChatPresenceStatus[] = ['online', 'away', 'dnd', 'offline'];

function Pencil() {
  return (
    <svg
      width={14}
      height={14}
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

/** Arrow keys, Home and End move between the entries of the panel. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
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
  onDecoration: () => void;
  onPhoto: () => void;
  onRemove: () => void;
};

function Panel({
  close,
  name,
  userId,
  self,
  actions,
}: {
  close: () => void;
  name: string;
  userId: string;
  self: ChatMember | undefined;
  actions: Actions;
}) {
  const root = useRef<HTMLDivElement>(null);
  const goTo = useNavigate();
  const signOut = useSignOut();
  const settings = usePresenceSettings();
  const update = useUpdatePresenceSettings();
  const push = useChatPush();
  // `open`: Web Push does not work here, Plimail notifies by itself: on, as far as the switch goes.
  const pushOn = push.state.kind === 'on' || push.state.kind === 'open';
  const me = useChatMe().data;
  const decorationsOn = useDecorationsFeature() !== null;
  const [photoOpen, setPhotoOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The keyboard starts on the first entry.
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[data-nav]')?.focus();
  }, []);

  const photo = self?.photoUrl || null;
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

  const label = chosen === null ? tc.statuses[effective] : tc.statuses[chosen];
  const photoLabel = photo ? tc.profile.photoChange : tc.profile.photoAdd;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys of the entries inside, which are the buttons
    <div ref={root} className={m.panel} onKeyDown={moveFocus}>
      <button
        type="button"
        className={cx(m.row, m.head)}
        data-nav=""
        aria-expanded={photoOpen}
        aria-controls="profile-menu-photo"
        onClick={() => setPhotoOpen(!photoOpen)}
      >
        <Frame userId={userId} size={36}>
          <span className={m.photo} aria-hidden="true">
            <Avatar name={name} userId={userId} fill plain noDecoration />
          </span>
        </Frame>
        <span className={cx(m.grow, m.name)}>{name}</span>
        <span className="sr-only">{tc.profile.editPhoto}</span>
        <span className={m.pencil}>
          <Pencil />
        </span>
      </button>
      {photoOpen && (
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
              <span className={cx(m.grow, m.wraps)}>{tc.calendarDnd}</span>
              <span className={cx(m.switch, dnd && m.switchOn)} aria-hidden="true" />
            </button>
          </div>
        )}
        {decorationsOn && (
          <button type="button" role="menuitem" className={m.row} data-nav="" onClick={actions.onDecoration}>
            <span className={m.grow}>{tdc.menu}</span>
            {self?.decoration && <span className={m.hint}>{tdc.names[self.decoration]}</span>}
          </button>
        )}
        <hr className={m.separator} />
        {push.state.kind !== 'unsupported' && push.state.kind !== 'loading' && (
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={pushOn}
            className={m.row}
            data-nav=""
            disabled={push.pending}
            onClick={() => {
              if (pushOn) return push.disable();
              // The permission prompt and a possible error are the page's: the menu would hide them.
              push.enable();
              close();
            }}
          >
            <IconBell />
            <span className={cx(m.grow, m.wraps)}>{tc.push.menu}</span>
            <span className={cx(m.switch, pushOn && m.switchOn)} aria-hidden="true" />
          </button>
        )}
        <button type="button" role="menuitem" className={m.row} data-nav="" onClick={() => go('/contacts')}>
          <IconContacts />
          {ps.menu.contacts}
        </button>
        <button type="button" role="menuitem" className={m.row} data-nav="" onClick={() => go('/settings')}>
          <IconSettings />
          {ps.menu.settings}
        </button>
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
      <ThemeSwitch />
      {error && (
        <p className={m.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default function ChatProfileMenu(props: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  color?: number | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const me = useChatMe().data;
  const self = useMember(me?.userId);
  const removePhoto = useDeletePhoto();
  const push = useChatPush();
  const [photoDialog, setPhotoDialog] = useState(false);
  const [decorationDialog, setDecorationDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me?.org) return <ProfileMenu {...props} />;

  return (
    <>
      <ProfileMenu
        {...props}
        avatar={<Avatar name={props.name} userId={me.userId} online fill noDecoration />}
        panelClass={m.popover}
        panel={(close) => (
          <Panel
            close={close}
            name={props.name}
            userId={me.userId}
            self={self}
            actions={{
              onDecoration: () => {
                close();
                setDecorationDialog(true);
              },
              onPhoto: () => {
                close();
                setPhotoDialog(true);
              },
              onRemove: () => {
                close();
                removePhoto.mutate(undefined, { onError: () => setError(tc.profile.errors.other) });
              },
            }}
          />
        )}
      />
      {error ? (
        <p className={s.selfError} role="alert">
          {error}
        </p>
      ) : push.error && !bannerOpen(push) ? (
        <div className={s.selfPush}>
          <PushAnswer push={push} />
        </div>
      ) : null}
      {decorationDialog && (
        <DecorationPicker userId={me.userId} name={props.name} onClose={() => setDecorationDialog(false)} />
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
