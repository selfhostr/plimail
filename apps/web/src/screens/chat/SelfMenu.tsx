// The foot of the left column: who the user is in the chat and the status they show. The menu picks the status
// (automatic, online, away, do not disturb, offline), turns on or off « do not disturb during my events », and
// opens the photo dialog. The photo belongs to the chat only.
import { cx } from '@plimail/ui';
import { useState } from 'react';
import {
  Button,
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  type Selection,
} from 'react-aria-components';
import { Avatar, Presence } from './Avatar.tsx';
import {
  type ChatPresenceStatus,
  useChatMe,
  useDeletePhoto,
  useMembers,
  usePhotoUrl,
  usePresenceSettings,
  useUpdatePresenceSettings,
} from './api.ts';
import s from './Chat.module.css';
import { PhotoDialog } from './PhotoDialog.tsx';
import { tc } from './strings.ts';

const STATUSES: readonly ChatPresenceStatus[] = ['online', 'away', 'dnd', 'offline'];

export function SelfMenu() {
  const me = useChatMe().data;
  const members = useMembers().data?.members;
  const settings = usePresenceSettings();
  const update = useUpdatePresenceSettings();
  const removePhoto = useDeletePhoto();
  const photo = usePhotoUrl(me?.userId);
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me?.org) return null;

  const self = members?.find((m) => m.id === me.userId);
  const name = self ? (self.displayName ?? self.username) : '';
  const chosen = settings.data?.status ?? null;
  const effective = settings.data?.effective.status ?? 'online';
  const label = tc.statuses[effective];
  const change = (patch: Parameters<typeof update.mutate>[0]) => {
    setError(null);
    update.mutate(patch, { onError: () => setError(tc.statusFailed) });
  };

  return (
    <div className={s.selfBar}>
      <MenuTrigger>
        <Button className={s.selfButton} aria-label={tc.statusMenuLabel(label)}>
          <Avatar name={name} userId={me.userId} online />
          <span className={s.selfText}>
            <span className={s.selfName}>{name}</span>
            <span className={s.selfStatus}>{chosen === null ? tc.statusAuto : label}</span>
          </span>
        </Button>
        <Popover placement="top start" offset={6} className={s.menuPopover}>
          <Menu aria-label={tc.statusMenu} className={s.menu}>
            <MenuSection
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
                <span className={s.menuLabel}>{tc.statusAuto}</span>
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
              selectionMode="multiple"
              selectedKeys={new Set(settings.data?.calendarDnd === false ? [] : ['calendarDnd'])}
              onSelectionChange={(keys: Selection) =>
                change({ calendarDnd: keys === 'all' || keys.has('calendarDnd') })
              }
            >
              <MenuItem id="calendarDnd" textValue={tc.calendarDnd} className={s.menuItem}>
                <span className={s.menuCheck} aria-hidden="true" />
                <span className={s.menuLabel}>{tc.calendarDnd}</span>
              </MenuItem>
            </MenuSection>
            <MenuSection>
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
                  id="remove"
                  textValue={tc.profile.remove}
                  className={cx(s.menuItem, s.menuPlain)}
                  onAction={() =>
                    removePhoto.mutate(undefined, { onError: () => setError(tc.profile.errors.other) })
                  }
                >
                  <span className={s.menuLabel}>{tc.profile.remove}</span>
                </MenuItem>
              )}
            </MenuSection>
          </Menu>
        </Popover>
      </MenuTrigger>
      {error && (
        <p className={s.selfError} role="alert">
          {error}
        </p>
      )}
      {dialog && <PhotoDialog name={name} current={photo} onClose={() => setDialog(false)} />}
    </div>
  );
}
