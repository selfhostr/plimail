// The icon of a team of the chat: a white `#` (or the sign of a posts channel, which also says so in words) on a
// small square of the channel's own colour, the same on every client (`channelColorIndex`). One for every place
// that shows it, so that it follows the mode when that changes. A channel not made yet has no id: the bare sign.
// The whole mark is one `svg`: the folded left column hides the `span`s of a row.
import { avatarText, avatarVar, channelColorIndex } from '@plimail/tokens';
import { cx } from '@plimail/ui';
import s from './Chat.module.css';
import { IconHash, IconPosts } from './icons.tsx';
import { tc } from './strings.ts';

export function ChannelIcon({
  id,
  posts,
  muted,
  size = 20,
}: {
  id?: string | undefined;
  posts: boolean | undefined;
  muted?: boolean;
  size?: number;
}) {
  const sign = posts ? <IconPosts size={size} /> : <IconHash size={size} />;
  const icon = id ? (
    <svg
      className={cx(s.channelMark, muted && s.channelMuted)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      data-channel-color={channelColorIndex(id)}
    >
      <rect width="24" height="24" rx="6" fill={avatarVar(channelColorIndex(id))} />
      <g
        transform="translate(3.6 3.6) scale(0.7)"
        fill="none"
        stroke={avatarText}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {posts ? (
          <path d="M5 4h14a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7l-4.5 3.5V17H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 8.5h8M8 12.5h5" />
        ) : (
          <path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16" />
        )}
      </g>
    </svg>
  ) : (
    sign
  );
  if (!posts) return icon;
  return (
    <span className={s.channelIcon} role="img" aria-label={tc.teamPosts} title={tc.teamPosts}>
      {icon}
    </span>
  );
}
