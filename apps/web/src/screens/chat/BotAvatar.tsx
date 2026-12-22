// A bot's avatar: the chat's round avatar with a bot icon instead of initials. A bot has no photo and no presence.
import { cx } from '@plimail/ui';
import s from './Chat.module.css';
import { IconBot } from './icons.tsx';

export function BotAvatar({ small = false, fill = false }: { small?: boolean; fill?: boolean }) {
  return (
    <span className={cx(s.avatar, small && s.avatarSmall, fill && s.avatarFill)} aria-hidden="true">
      <IconBot size={small ? 14 : fill ? 32 : 18} />
    </span>
  );
}
