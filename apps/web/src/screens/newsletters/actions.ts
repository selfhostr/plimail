// What the page does: unsubscribe (the same code as from a mail), the old mails in batches, « C'est fait », block.
import { route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { notify } from '../mail/Notices.tsx';
import { holdAction } from '../mail/undo.ts';
import { markDone, unsubscribe } from '../mail/unsubscribe.tsx';
import type { Sender } from './model.ts';
import { tn } from './strings.ts';

export const NEWSLETTERS_KEY = ['mail.newsletters'];

export type OldMails = 'keep' | 'archive' | 'trash';

/** The mail `unsubscribe` speaks of: the last one of the sender, and who received it. */
const lastMail = (s: Sender) => ({
  id: s.lastMessageId as string,
  account_id: s.accountId,
  to_addresses: s.recipients.map((email) => ({ email })),
  cc_addresses: [],
});

const idsOf = async (s: Sender, to: 'archive' | 'trash') =>
  (
    await api.call(route('mail.newsletterMessages'), {
      query: { accountId: s.accountId, address: s.address, to },
    })
  ).ids;

const refresh = (qc: QueryClient) =>
  Promise.all(
    [NEWSLETTERS_KEY, ['mail.listThreads'], ['mail.listMessages'], ['mail.unreadCounts']].map((queryKey) =>
      qc.invalidateQueries({ queryKey }),
    ),
  );

/** Moves every mail of the sender the server names, a batch at a time, until it names none that is new. */
async function moveAll(qc: QueryClient, s: Sender, to: 'archive' | 'trash', first: string[]) {
  const tried = new Set<string>();
  try {
    for (let ids = first; ids.length > 0; ids = (await idsOf(s, to)).filter((id) => !tried.has(id))) {
      for (const id of ids) tried.add(id);
      if (to === 'trash') {
        await api.call(route('mail.bulkDelete'), { body: { ids } });
      } else {
        const res = await api.call(route('mail.bulkArchive'), { body: { ids } });
        if (res.noArchiveFolder.length > 0) {
          notify(tn.noArchive);
          return;
        }
      }
    }
    if ((await idsOf(s, to)).length > 0) notify(tn.moveFailed);
  } catch {
    notify(tn.moveFailed);
  } finally {
    await refresh(qc);
  }
}

/** The old mails leave after the « Annuler » bar, as every move of the mail screen does. */
async function moveOld(qc: QueryClient, s: Sender, to: 'archive' | 'trash') {
  let ids: string[];
  try {
    ids = await idsOf(s, to);
  } catch {
    notify(tn.moveFailed);
    return;
  }
  if (ids.length === 0) return;
  holdAction({
    label: to === 'archive' ? tn.archiving : tn.trashing,
    ids,
    apply: () => {},
    revert: () => {},
    commit: () => moveAll(qc, s, to, ids),
  });
}

/** Asked by the person, never ahead. The old mails move only once the request went through. */
export async function leave(qc: QueryClient, s: Sender, old: OldMails) {
  if (!(await unsubscribe(qc, lastMail(s)))) return;
  if (old !== 'keep') await moveOld(qc, s, old);
}

export const again = (qc: QueryClient, s: Sender) => unsubscribe(qc, lastMail(s), true);

export const finish = (qc: QueryClient, s: Sender) => markDone(qc, s.lastMessageId as string);

export async function block(qc: QueryClient, s: Sender) {
  try {
    await api.call(route('blockList.add'), { body: { emailAddress: s.address } });
    notify(tn.blockedDone(s.name), 'info');
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['blockList.list'] }),
      qc.invalidateQueries({ queryKey: NEWSLETTERS_KEY }),
    ]);
  } catch {
    notify(tn.blockError);
  }
}
