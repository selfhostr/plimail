// The round avatar of the chat: the member's chat photo or their initials, and the dot of what they show.
import { cx } from '@plimail/ui';
import { useState } from 'react';
import { avatarStyle } from '../../avatarStyle.ts';
import { statusOfMember, useMember } from './api.ts';
import s from './Chat.module.css';
import { Decoration, decorationRoot } from './decorations/Decoration.tsx';
import { initials, type Status } from './model.ts';
import { tc } from './strings.ts';

/**
 * The dot on an avatar. The four statuses differ by shape as well as by colour: a full dot (online), a dot with
 * a notch (away), a dot with a bar (do not disturb), a hollow ring (offline, only in the list of statuses to pick).
 */
export function Presence({ status }: { status: Status }) {
  return (
    <span
      className={cx(s.presence, s[`presence_${status}`])}
      role="img"
      aria-label={tc.statuses[status]}
      data-status={status}
    />
  );
}

/**
 * A round avatar: the member's chat photo when they have one, else the initials on the colour the server gave them. With `userId` it carries the
 * member's status; photo and status come from the member list (`chat.members`), `online` standing in for a
 * member who is not in it. Someone offline has no mark at all.
 */
export function Avatar({
  name,
  userId,
  online,
  small,
  plain,
  fill,
  noPhoto,
  noDecoration,
  bigDecoration,
}: {
  name: string;
  userId?: string | undefined;
  online?: boolean | undefined;
  small?: boolean;
  /** The photo or the initials only, no status dot. */
  plain?: boolean;
  /** Fills its parent (the app bar sizes it). */
  fill?: boolean;
  /** The initials even when the member has a photo: the chat photo is shown in the chat only. */
  noPhoto?: boolean;
  /** No decoration around it (where the frame would sit on its neighbours). */
  noDecoration?: boolean;
  /** The 480 px decoration, for a photo of more than ~60 px. */
  bigDecoration?: boolean;
}) {
  const member = useMember(userId);
  const photo = noPhoto ? null : member?.photoUrl || null;
  const shown = member ? statusOfMember(member) : online === undefined ? null : online ? 'online' : 'offline';
  const status = plain || shown === 'offline' ? null : shown;
  const [failed, setFailed] = useState<string | null>(null);
  const showPhoto = photo && failed !== photo;
  return (
    <span
      className={cx(s.avatar, decorationRoot, small && s.avatarSmall, fill && s.avatarFill)}
      aria-hidden={status === null}
      style={showPhoto ? undefined : avatarStyle(member?.avatarColor)}
    >
      {showPhoto ? (
        <img src={photo} alt="" className={s.avatarImg} onError={() => setFailed(photo)} />
      ) : small ? (
        initials(name).slice(0, 1)
      ) : (
        initials(name)
      )}
      {!noDecoration && <Decoration id={member?.decoration} big={bigDecoration} />}
      {status && <Presence status={status} />}
    </span>
  );
}
