// The profile menu of the app bar (pages/ProfileMenu.tsx) for a user in an organisation: the avatar shows the chat
// photo and what the user shows, and the menu starts with their profile (photo, name), the status (automatic,
// online, away, do not disturb, offline), « do not disturb during my events » and « Edit profile », then the
// usual pages. The one place the user sets their chat presence, on every page. Loaded apart from the shell
// (lazy in shell/BottomBar.tsx) so the main bundle does not carry the chat's queries.
import { cx } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Header, MenuItem, MenuSection, type Selection } from 'react-aria-components';
import { ProfileMenu } from '../../pages/ProfileMenu.tsx';
import { Avatar, Presence } from './Avatar.tsx';
import {
  type ChatPresenceStatus,
  statusOfMember,
  useChatMe,
  useDeletePhoto,
  useMember,
  usePresenceSettings,
  useUpdatePresenceSettings,
} from './api.ts';
import s from './Chat.module.css';
import { PhotoDialog } from './PhotoDialog.tsx';
import { tc } from './strings.ts';

const STATUSES: readonly ChatPresenceStatus[] = ['online', 'away', 'dnd', 'offline'];

export default function ChatProfileMenu(props: {
  name: string;
  label: string;
  className?: string | undefined;
  avatarClass?: string | undefined;
  nameClass?: string | undefined;
}) {
  const me = useChatMe().data;
  const self = useMember(me?.userId);
  const settings = usePresenceSettings();
  const update = useUpdatePresenceSettings();
  const removePhoto = useDeletePhoto();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me?.org) return <ProfileMenu {...props} />;

  const photo = self?.photoUrl || null;
  const chosen = settings.data?.status ?? null;
  const effective = self ? statusOfMember(self) : (settings.data?.effective.status ?? 'online');
  const change = (patch: Parameters<typeof update.mutate>[0]) => {
    setError(null);
    update.mutate(patch, { onError: () => setError(tc.statusFailed) });
  };

  const lead = (
    <>
      <MenuSection aria-label={tc.profile.photo}>
        <Header className={s.profileCard}>
          <Avatar name={props.name} userId={me.userId} online plain />
          <span className={s.profileName}>{props.name}</span>
        </Header>
        <MenuItem
          id="photo"
          textValue={photo ? tc.profile.change : tc.profile.add}
          className={cx(s.menuItem, s.menuPlain)}
          onAction={() => setDialog(true)}
        >
          <span className={s.menuLabel}>{photo ? tc.profile.change : tc.profile.add}</span>
        </MenuItem>
        {photo && (
          <MenuItem
            id="removePhoto"
            textValue={tc.profile.remove}
            className={cx(s.menuItem, s.menuPlain)}
            onAction={() =>
              removePhoto.mutate(undefined, { onError: () => setError(tc.profile.errors.other) })
            }
          >
            <span className={s.menuLabel}>{tc.profile.remove}</span>
          </MenuItem>
        )}
        <MenuItem
          id="editProfile"
          textValue={tc.profile.edit}
          className={cx(s.menuItem, s.menuPlain)}
          onAction={() => void navigate({ to: '/settings/$section', params: { section: 'accounts' } })}
        >
          <span className={s.menuLabel}>{tc.profile.edit}</span>
        </MenuItem>
      </MenuSection>
      <MenuSection
        aria-label={tc.statusSection}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={new Set([chosen ?? 'auto'])}
        onSelectionChange={(keys: Selection) => {
          const key = keys === 'all' ? null : [...keys][0];
          if (key) change({ status: key === 'auto' ? null : (key as ChatPresenceStatus) });
        }}
      >
        <Header className={s.menuHeader}>{tc.statusSection}</Header>
        <MenuItem id="auto" textValue={tc.statusAuto} className={s.menuItem}>
          <span className={s.menuCheck} aria-hidden="true" />
          <span className={s.menuLabel}>
            {tc.statusAuto}
            {chosen === null ? ` · ${tc.statuses[effective]}` : ''}
          </span>
        </MenuItem>
        {STATUSES.map((st) => (
          <MenuItem key={st} id={st} textValue={tc.statuses[st]} className={s.menuItem}>
            <span className={s.menuCheck} aria-hidden="true" />
            <span className={s.menuDot} aria-hidden="true">
              <Presence status={st} />
            </span>
            <span className={s.menuLabel}>{tc.statuses[st]}</span>
          </MenuItem>
        ))}
      </MenuSection>
      <MenuSection
        aria-label={tc.calendarDnd}
        selectionMode="multiple"
        selectedKeys={
          new Set((me.calendarDnd ?? settings.data?.calendarDnd) === false ? [] : ['calendarDnd'])
        }
        onSelectionChange={(keys: Selection) =>
          change({ calendarDnd: keys === 'all' || keys.has('calendarDnd') })
        }
      >
        <MenuItem id="calendarDnd" textValue={tc.calendarDnd} className={s.menuItem}>
          <span className={s.menuCheck} aria-hidden="true" />
          <span className={s.menuLabel}>{tc.calendarDnd}</span>
        </MenuItem>
      </MenuSection>
    </>
  );

  return (
    <>
      <ProfileMenu
        {...props}
        lead={lead}
        avatar={<Avatar name={props.name} userId={me.userId} online fill />}
      />
      {error && (
        <p className={s.selfError} role="alert">
          {error}
        </p>
      )}
      {dialog && <PhotoDialog name={props.name} current={photo} onClose={() => setDialog(false)} />}
    </>
  );
}
