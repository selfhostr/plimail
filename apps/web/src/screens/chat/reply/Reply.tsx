// A reply on the screen: the small line above it that says what it answers, tied to the author's photo by a curve,
// and the bar above the field while one is written.
import type { ChatMessage } from '@plimail/contract';
import { cx, IconClose } from '@plimail/ui';
import { useState } from 'react';
import { Avatar } from '../Avatar.tsx';
import { BotAvatar } from '../BotAvatar.tsx';
import c from '../Chat.module.css';
import type { ShownReply } from '../model.ts';
import s from './Reply.module.css';
import { tr } from './moreStrings.ts';
import { tc } from '../strings.ts';

/** The message each conversation is answering, kept like its draft: a switch to another one and back keeps it. */
const answering = new Map<string, ChatMessage>();

/** The message being answered in this conversation, and how to change it. */
export function useAnswering(conversationId: string) {
  const [message, setMessage] = useState(() => answering.get(conversationId) ?? null);
  const set = (next: ChatMessage | null) => {
    if (next) answering.set(conversationId, next);
    else answering.delete(conversationId);
    setMessage(next);
  };
  return [message, set] as const;
}

/** The start of the original, or what stands for it when it has no text. */
function startOf(to: ShownReply): string {
  if (to.deleted) return tc.deleted;
  return to.excerpt || (to.attachment === 'voice' ? tr.voice : to.attachment === 'file' ? tr.file : '');
}

/** `onOpen` brings the original into view; without a `seq` it is not known where that is, and this is plain text. */
export function ReplyLine({ to, onOpen }: { to: ShownReply; onOpen: (seq: string) => void }) {
  const start = startOf(to);
  const { seq } = to;
  const content = (
    <>
      {to.botId ? (
        <BotAvatar small />
      ) : (
        <Avatar name={to.authorName} userId={to.authorId ?? undefined} small plain noDecoration />
      )}
      <span className={s.name}>{to.authorName}</span>
      <span className={cx(s.start, !to.excerpt && s.said)}>{start}</span>
    </>
  );
  return (
    <div className={s.line}>
      {seq ? (
        <button
          type="button"
          className={s.original}
          aria-label={tr.open(to.authorName, start)}
          onClick={() => onOpen(seq)}
        >
          {content}
        </button>
      ) : (
        <span className={s.original}>{content}</span>
      )}
    </div>
  );
}

export function ReplyBar({ to, onCancel }: { to: ShownReply; onCancel: () => void }) {
  return (
    <div className={s.bar}>
      <span className={s.barText}>
        {tr.to} <strong className={s.name}>{to.authorName}</strong>
        <span className={cx(s.barStart, !to.excerpt && s.said)}>{startOf(to)}</span>
      </span>
      <button type="button" className={c.pendingRemove} aria-label={tr.cancel} onClick={onCancel}>
        <IconClose size="sm" />
      </button>
    </div>
  );
}
