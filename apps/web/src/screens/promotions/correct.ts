// « Ce n'est pas une promotion » (specs/api/promotions.md#promotionsnotpromotion): the mail goes back to the inbox and,
// where Plimail sorts, its sender stays there; with « Annuler ».
import { ApiError, NetworkError, route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { xt } from '../mail/actions/strings.ts';
import { keys, removeMessage } from '../mail/cache.ts';
import { notify } from '../mail/Notices.tsx';
import { requireNetwork } from '../mail/queries.ts';
import { offerUndo } from '../mail/undo.ts';
import { pm } from './strings.ts';

/** Why a Promotions route refused, in words. */
export function refusalText(err: unknown): string {
  if (err instanceof NetworkError) return xt.errors.network;
  const code = err instanceof ApiError ? err.code : undefined;
  return (pm.errors as Record<string, string>)[code ?? ''] ?? pm.errors.other;
}

export function refreshMail(qc: QueryClient) {
  return Promise.all(
    [keys.lists, keys.threads, ['mail.getMessage'], ['mail.unreadCounts'], ['mail.listFolders']].map(
      (queryKey) => qc.invalidateQueries({ queryKey }),
    ),
  ).catch(() => {});
}

export async function notPromotion(
  qc: QueryClient,
  id: string,
  /** The sender's name, or nothing: the address the server answers then names it. */
  name: string,
) {
  if (!requireNetwork()) return;
  const putBack = removeMessage(qc, id);
  try {
    const res = await api.call(route('promotions.notPromotion'), { params: { id } });
    const who = name || res.sender?.address || pm.noSender;
    // No sender kept (the mail provider sorts): nothing is said about its next mails.
    const text = !res.moved ? pm.stays(who) : res.sender ? pm.back(who) : pm.moved;
    const newId = res.id;
    if (newId) offerUndo(text, () => void undo(qc, newId, res.moved));
    // The list brings it back under a new id the server did not say: there is nothing to undo it by.
    else notify(text, 'info');
  } catch (err) {
    putBack();
    notify(refusalText(err));
  }
  await refreshMail(qc);
}

async function undo(qc: QueryClient, id: string, refile: boolean) {
  try {
    await api.call(route('promotions.undoNotPromotion'), { params: { id }, body: { refile } });
  } catch (err) {
    notify(refusalText(err));
  }
  await refreshMail(qc);
}
