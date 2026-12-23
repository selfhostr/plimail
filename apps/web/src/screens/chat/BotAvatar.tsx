// A bot's avatar: the chat's round avatar with a bot icon instead of initials. A bot has no photo; `online` says
// whether its program is connected, with the dot of the people's status.
import { cx } from '@plimail/ui';
import { Presence } from './Avatar.tsx';
import s from './Chat.module.css';
import { IconBot } from './icons.tsx';

export function BotAvatar({
  small = false,
  fill = false,
  online,
}: {
  small?: boolean;
  fill?: boolean;
  online?: boolean;
}) {
  return (
    <span
      className={cx(s.avatar, small && s.avatarSmall, fill && s.avatarFill)}
      aria-hidden={online === undefined}
    >
      <IconBot size={small ? 14 : fill ? 32 : 18} />
      {online !== undefined && <Presence status={online ? 'online' : 'offline'} />}
    </span>
  );
}
