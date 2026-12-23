// The icon of a team of the chat: `#`, or its own for a posts channel, which also says so in words. One for every
// place that shows it, so that it follows the mode when that changes.
import s from './Chat.module.css';
import { IconHash, IconPosts } from './icons.tsx';
import { tc } from './strings.ts';

export function ChannelIcon({ posts, size = 18 }: { posts: boolean | undefined; size?: number }) {
  if (!posts) return <IconHash size={size} />;
  return (
    <span className={s.channelIcon} role="img" aria-label={tc.teamPosts} title={tc.teamPosts}>
      <IconPosts size={size} />
    </span>
  );
}
