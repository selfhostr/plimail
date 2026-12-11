// The paperclip at the top of a mail with files: it stays in the first load, while the block it scrolls to
// comes with its own chunk.
import { IconAttachment } from '../actions/icons.tsx';
import j from './AttachmentJump.module.css';
import { at } from './strings.ts';

/** The id the paperclip at the top of the mail scrolls to. */
export const blockId = (messageId: string) => `files-${messageId}`;

/** The paperclip and the number of files, at the top of the mail: it takes the reader to the block. */
export function AttachmentJump({ messageId, count }: { messageId: string; count: number }) {
  if (count === 0) return null;
  return (
    <a
      className={j.jump}
      href={`#${blockId(messageId)}`}
      aria-label={at.jump(count)}
      title={at.count(count)}
      onClick={(e) => {
        e.preventDefault();
        const block = document.getElementById(blockId(messageId));
        if (!block) return;
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        block.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
        block.focus({ preventScroll: true });
      }}
    >
      <IconAttachment size={14} />
      {count}
    </a>
  );
}
