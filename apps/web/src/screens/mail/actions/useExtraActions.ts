// The second round of mail actions. Each one changes the cache at once and, when the server refuses or is
// unreachable, puts back exactly what it changed and says so: there is no state that looks done and is not.
// Moving to the junk folder goes through the undo bar like archive and delete (the message leaves the list
// now and the server hears of it when the bar lets go).
import { ApiError, NetworkError, route } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../app/api.ts';
import { keys, removeMessage } from '../cache.ts';
import { notify } from '../Notices.tsx';
import { holdAction } from '../undo.ts';
import { categoryOf } from './categories.ts';
import { patchExtra } from './patch.ts';
import { xt } from './strings.ts';
import type { Target } from './target.ts';

const pinRoute = route('mail.pinMessage');
const muteRoute = route('mail.muteThread');

type Kind = 'pin' | 'mute' | 'category' | 'block' | 'junk' | 'notJunk';

/** The text for a failed action. A 404 that says the message is gone is told apart from a route the server lacks. */
export function extraError(kind: Kind, err: unknown): string {
  const e = xt.errors;
  if (err instanceof NetworkError) return e.network;
  if (err instanceof ApiError) {
    if (err.status === 422 && (kind === 'junk' || kind === 'notJunk')) return e.noJunkFolder;
    if (err.status === 404) {
      if (/(message|thread) not found/i.test(err.message)) return e.notFound;
      if (kind === 'pin' || kind === 'mute') return e.unavailable;
    }
  }
  return e[kind];
}

function settle(qc: QueryClient, ids: string[]) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.lists }),
    qc.invalidateQueries({ queryKey: keys.threads }),
    ...ids.map((id) => qc.invalidateQueries({ queryKey: keys.message(id) })),
    qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] }),
    qc.invalidateQueries({ queryKey: ['mail.listFolders'] }),
  ]).catch(() => {});
}

export function useExtraActions() {
  const qc = useQueryClient();

  const pin = (target: Target, pinned: boolean) => {
    const id = target.entry.id;
    const undo = patchExtra(qc, { id }, { is_pinned: pinned });
    void api
      .call(pinRoute, { params: { id }, body: { pinned } })
      .then(
        () => notify(pinned ? xt.done.pinned : xt.done.unpinned, 'info'),
        (err) => {
          undo();
          notify(extraError('pin', err));
        },
      )
      .finally(() => void settle(qc, [id]));
  };

  /** Muting acts on the conversation: every cached message of the thread shows it. */
  const mute = (target: Target, muted: boolean) => {
    const threadId = target.threadId;
    if (!threadId) return;
    const undo = patchExtra(qc, { threadId }, { is_muted: muted });
    void api
      .call(muteRoute, { params: { threadId }, body: { muted } })
      .then(
        () => notify(muted ? xt.done.muted : xt.done.unmuted, 'info'),
        (err) => {
          undo();
          notify(extraError('mute', err));
        },
      )
      .finally(() => void settle(qc, [target.entry.id]));
  };

  const setCategory = (target: Target, category: string) => {
    const id = target.entry.id;
    const next = categoryOf(category);
    if (categoryOf(target.category) === next) return;
    const undo = patchExtra(qc, { id }, { category: next });
    void api
      .call(route('mail.setCategory'), { params: { id }, body: { category: next } })
      .then(
        () => notify(xt.done.category(xt.categories[next] ?? next), 'info'),
        (err) => {
          undo();
          notify(extraError('category', err));
        },
      )
      .finally(() => {
        // The category chip of the search field exists only while some mail has a category.
        void qc.invalidateQueries({ queryKey: ['mail.categoryCounts'] });
        return settle(qc, [id]);
      });
  };

  /** `spam`: to the junk folder; otherwise back from it. The caller moves the cursor first (`leave`). */
  const junk = (target: Target, spam: boolean) => {
    const id = target.entry.id;
    let putBack = () => {};
    holdAction({
      label: spam ? xt.done.junk : xt.done.notJunk,
      ids: [id],
      apply: () => {
        putBack = removeMessage(qc, id);
      },
      revert: () => putBack(),
      commit: async () => {
        try {
          await api.call(route(spam ? 'mail.markSpam' : 'mail.markHam'), { params: { id } });
        } catch (err) {
          putBack();
          notify(extraError(spam ? 'junk' : 'notJunk', err));
        } finally {
          await settle(qc, [id]);
        }
      },
    });
  };

  const block = async (address: string, who: string): Promise<boolean> => {
    try {
      await api.call(route('blockList.add'), { body: { emailAddress: address } });
      void qc.invalidateQueries({ queryKey: ['blockList.list'] });
      notify(xt.done.blocked(who), 'info');
      return true;
    } catch (err) {
      notify(extraError('block', err));
      return false;
    }
  };

  return { pin, mute, setCategory, junk, block };
}

export type ExtraActions = ReturnType<typeof useExtraActions>;
