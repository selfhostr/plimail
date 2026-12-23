// The reactions to a message (`mail.getReactions`) and sending one (`mailSend.sendReaction`).
// A reaction is mail: the server sends it as a short reply (RFC 9078) and the Sent copy comes back in the list.
import { ApiError, NetworkError, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../app/api.ts';
import { t } from '../strings.ts';

export const reactionsKey = (id: string) => ['mail.getReactions', { id }] as const;

export type Reactions = { emoji: string; names: string[]; ownAddress: boolean }[];

type Reaction = { reaction_emoji: string; from_name: string | null; from_email: string | null };

/** One chip per emoji, in the order they first came, with who sent it. */
export function groupReactions(list: readonly Reaction[], own: ReadonlySet<string>): Reactions {
  const groups = new Map<string, Reactions[number]>();
  for (const r of list) {
    const g = groups.get(r.reaction_emoji) ?? { emoji: r.reaction_emoji, names: [], ownAddress: false };
    g.names.push(r.from_name?.trim() || r.from_email || '');
    if (r.from_email && own.has(r.from_email.toLowerCase())) g.ownAddress = true;
    groups.set(r.reaction_emoji, g);
  }
  return [...groups.values()];
}

export function reactionError(err: unknown): string {
  const e = t.reactions.errors;
  if (err instanceof NetworkError) return e.network;
  if (err instanceof ApiError && err.status === 503) return e.smtp;
  return e.generic;
}

export function useReactions(messageId: string) {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ kind: 'sent' | 'error'; text: string } | null>(null);
  const list = useQuery({
    queryKey: reactionsKey(messageId),
    queryFn: ({ signal }) => api.call(route('mail.getReactions'), { params: { id: messageId } }, { signal }),
    // A reaction does not stop the mail from reading: a failure here is told in place, not retried in a loop.
    retry: false,
  });
  const send = useMutation({
    mutationFn: (emoji: string) => api.call(route('mailSend.sendReaction'), { body: { messageId, emoji } }),
    onMutate: () => setNotice(null),
    onSuccess: (_res, emoji) => {
      setNotice({ kind: 'sent', text: t.reactions.sent(emoji) });
      void qc.invalidateQueries({ queryKey: reactionsKey(messageId) });
    },
    onError: (err) => setNotice({ kind: 'error', text: reactionError(err) }),
  });
  return { list, send, notice, messageId };
}
