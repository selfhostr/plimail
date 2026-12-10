// The message an action acts on, from a list row, a message of an open thread or the open message.
import type { Detail, Row, ThreadMsg } from '../cache.ts';
import type { Entry } from '../items.ts';
import { flag } from './patch.ts';

export type Target = {
  entry: Entry;
  fromName: string | null;
  fromEmail: string | null;
  subject: string | null;
  category: string | null;
  pinned: boolean;
  muted: boolean;
  /** The conversation, when the message has one: what muting acts on. */
  threadId: string | null;
  listUnsubscribe: string | null;
  /** The ids of the user's labels on the message. */
  labels: readonly string[];
};

type Source = Row | ThreadMsg | Detail;

export function targetOf(m: Source, entry: Entry, threadId: string | null): Target {
  const reply = 'reply_from_email' in m && m.reply_from_email ? m : null;
  return {
    entry,
    fromName: reply ? reply.reply_from_name : m.from_name,
    fromEmail: reply ? reply.reply_from_email : m.from_email,
    subject: reply && 'reply_subject' in reply ? (reply.reply_subject ?? m.subject) : m.subject,
    category: 'category' in m ? m.category : null,
    pinned: flag(m, 'is_pinned'),
    muted: flag(m, 'is_muted'),
    threadId,
    listUnsubscribe: 'list_unsubscribe' in m ? m.list_unsubscribe : null,
    labels: m.labels ?? [],
  };
}
