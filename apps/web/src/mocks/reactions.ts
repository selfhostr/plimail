// Emoji reactions as API answers: `mail.getReactions` and `mailSend.sendReaction` (RFC 9078), on an in-memory
// list. The shadow run thread's middle message has three reactions; sending one adds the user's.
import type { Reaction } from '@plimail/contract';
import type { z } from 'zod';
import { accounts, id } from './fixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

function reaction(n: number, to: string, name: string, email: string, emoji: string): In<typeof Reaction> {
  const account = accounts[1];
  return {
    id: id(9000 + n),
    uid: String(9000 + n),
    folder: 'INBOX',
    account_id: account?.id ?? id(1),
    message_id: `<reaction-${n}@selfhostr.test>`,
    in_reply_to: `<${to}@selfhostr.test>`,
    from_name: name,
    from_email: email,
    date: '2026-11-30T08:30:00.000Z',
    is_read: true,
    reaction_emoji: emoji,
  };
}

const seed = (): Map<string, In<typeof Reaction>[]> =>
  new Map([
    [
      id(7002),
      [
        reaction(1, id(7002), 'Mathieu', 'mathieu@selfhostr.test', '👍'),
        reaction(2, id(7002), 'Camille', 'camille@selfhostr.test', '👍'),
        reaction(3, id(7002), 'Inès', 'ines@selfhostr.test', '🎉'),
      ],
    ],
  ]);

let store = seed();

export function resetReactionsMock() {
  store = seed();
}

export function reactionsOf(messageId: string): In<typeof Reaction>[] {
  return store.get(messageId) ?? [];
}

/** The user's own reaction, as the Sent copy the next `getReactions` would return. */
export function addReaction(messageId: string, emoji: string) {
  const mine = reaction(
    store.size + 100 + (store.get(messageId)?.length ?? 0),
    messageId,
    'Noé',
    'noe@selfhostr.test',
    emoji,
  );
  store.set(messageId, [...reactionsOf(messageId), mine]);
}
