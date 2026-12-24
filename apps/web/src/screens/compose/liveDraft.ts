// The message being written, as saves, sends and copies read it. The editor's text is turned into HTML only when
// one of them needs it: with pictures pasted in the text that costs tens of milliseconds, too much for each key.
// Whoever reads `current` gets the last character typed, always: there is no other way to the text.
import type { ComposeDraft } from './draft.ts';

export type Written = Pick<ComposeDraft, 'html' | 'text'>;

export type LiveDraft = {
  current: ComposeDraft;
  /** The text changed; `read` gives it, now or after the editor is gone. */
  typed: (read: () => Written) => void;
};

export function liveDraft(initial: ComposeDraft): LiveDraft {
  let draft = initial;
  let unread: (() => Written) | null = null;
  return {
    get current() {
      if (unread) {
        draft = { ...draft, ...unread() };
        unread = null;
      }
      return draft;
    },
    set current(next) {
      // What was typed since `next` was read still wins.
      draft = next;
    },
    typed(read) {
      unread = read;
    },
  };
}
