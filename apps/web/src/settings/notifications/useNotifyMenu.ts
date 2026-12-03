// The two notification choices of a message's "…" menu: mute its thread, always notify for its sender.
import { notify } from '../../screens/mail/Notices.tsx';
import { addVip, isMuted, muteThread, normalizeAddress, removeVip, unmuteThread } from './rules.ts';
import { n } from './strings.ts';
import { usePatchRules, useRules } from './useRules.ts';

export type NotifyMenuKey = 'notifyThread' | 'notifyVip';

export function useNotifyMenu(m: {
  threadId: string | null;
  subject: string | null;
  fromEmail: string | null;
  /** The user's own message: "always notify" for yourself makes no sense. */
  own: boolean;
}) {
  const rules = useRules();
  const patch = usePatchRules();
  const threads = rules.data?.mutedThreads ?? [];
  const vips = rules.data?.notifyVips ?? [];
  const address = m.fromEmail ? normalizeAddress(m.fromEmail) : null;
  const muted = isMuted(threads, m.threadId);
  const vip = !!address && vips.includes(address);

  const items: { id: NotifyMenuKey; text: string }[] = [];
  // Until the rules are read, a choice could undo one made on another device: none is offered.
  if (rules.data) {
    if (m.threadId) items.push({ id: 'notifyThread', text: muted ? n.unmuteThread : n.muteThread });
    if (address && !m.own) items.push({ id: 'notifyVip', text: vip ? n.vipDrop : n.vipAdd });
  }

  const run = (key: NotifyMenuKey) => {
    if (key === 'notifyThread' && m.threadId) {
      const next = muted
        ? unmuteThread(threads, m.threadId)
        : muteThread(threads, { id: m.threadId, subject: m.subject ?? '' });
      patch.mutate(
        { mutedThreads: next },
        {
          onSuccess: () => notify(muted ? n.threadUnmuted : n.threadMuted, 'info'),
          onError: () => notify(n.saveFailed),
        },
      );
    }
    if (key === 'notifyVip' && address) {
      patch.mutate(
        { notifyVips: vip ? removeVip(vips, address) : addVip(vips, address) },
        {
          onSuccess: () => notify(vip ? n.vipRemoved(address) : n.vipAdded(address), 'info'),
          onError: () => notify(n.saveFailed),
        },
      );
    }
  };

  return { items, run };
}
