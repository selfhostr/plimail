// What was done with a mail: a reply, a reply to all or a forward (IMAP \Answered, $ReplyAll, $Forwarded), drawn
// as a small arrow with its name for the screen reader and on hover. The list row and the reader share it.
import { xt } from './actions/strings.ts';
import s from './HandledMark.module.css';
import { IconForward, IconReply, IconReplyAll } from './icons.tsx';

export type Handled = 'reply' | 'replyAll' | 'forward';

type Flags = { is_answered?: boolean; is_replied_all?: boolean; is_forwarded?: boolean };

/** A forward over a reply, a reply to all over a plain reply: the row has room for one arrow. */
export function handledOf(m: Flags): Handled | null {
  if (m.is_forwarded) return 'forward';
  if (m.is_replied_all) return 'replyAll';
  return m.is_answered ? 'reply' : null;
}

export function handledLabel(kind: Handled): string {
  return kind === 'forward' ? xt.forwarded : kind === 'replyAll' ? xt.repliedAll : xt.answered;
}

export function HandledMark({ kind }: { kind: Handled | null }) {
  if (!kind) return null;
  const label = handledLabel(kind);
  return (
    <span className={s.mark} role="img" aria-label={label} title={label} data-handled={kind}>
      {kind === 'forward' ? (
        <IconForward size="sm" />
      ) : kind === 'replyAll' ? (
        <IconReplyAll size="sm" />
      ) : (
        <IconReply size="sm" />
      )}
    </span>
  );
}
