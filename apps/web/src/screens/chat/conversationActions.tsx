// What the menu of a conversation does besides muting and hiding (mute.tsx): read or unread again, leaving or deleting a
// team, deleting a direct message for oneself (specs/api/chat.md#chatmarkunread and after). Its entries, what they do,
// and the confirmations. Offered where the server says it can (`features.conversationActions`).
import { ApiError, route } from '@plimail/client';
import { IconTrash } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { MenuItem, Separator } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { showToast } from '../../toast/store.ts';
import p from '../mail/Popover.module.css';
import {
  type ChatConversation,
  conversationsKey,
  dropConversation,
  meKey,
  teamsKey,
  useChatMe,
  useDeleteTeam,
  useMarkRead,
} from './api.ts';
import { ConfirmDialog } from './Dialogs.tsx';
import { drafts, titleDrafts } from './drafts.ts';
import { failureText } from './failure.ts';
import { IconCheck, IconOut } from './icons.tsx';
import { tb } from './moreStrings.ts';
import { tc } from './strings.ts';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The Messagerie with no conversation open, on purpose: none is opened by itself (ChatPage.tsx). */
    chatClosed?: boolean;
  }
}

type Removal = 'leave' | 'deleteTeam' | 'deleteDirect';
type Conversations = { conversations: ChatConversation[] };

const item = (id: string, label: string, icon: ReactNode, danger = false) => (
  <MenuItem key={id} id={id} textValue={label} className={danger ? `${p.item} ${p.itemDanger}` : p.item}>
    {icon}
    {label}
  </MenuItem>
);

const hasUnread = (c: ChatConversation) => c.unread > 0 || c.hasNew === true;

export function useConversationActions() {
  const me = useChatMe().data;
  const on = me?.features.conversationActions === true;
  const qc = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  const { mutateAsync: markRead } = useMarkRead();
  const { mutateAsync: deleteTeam } = useDeleteTeam();
  const [asking, setAsking] = useState<{ what: Removal; conversation: ChatConversation } | null>(null);

  // The menu is gone by the time the server answers: what follows does not depend on it.
  const failed = (err: unknown) =>
    void showToast({
      text: failureText(err, tc.rooms.actionFailed),
      tone: 'error',
      close: { label: tc.rooms.dismiss },
    });
  const counted = () => {
    void qc.invalidateQueries({ queryKey: conversationsKey });
    void qc.invalidateQueries({ queryKey: meKey });
  };
  /** Read at the time of asking, not of drawing. */
  const onScreen = (id: string) => {
    const { pathname, search } = router.state.location;
    return pathname === '/chat' && (search as { c?: string }).c === id;
  };

  const markUnread = async (c: ChatConversation) => {
    // Closed first: on screen it would be read again at once (useReadMark.ts).
    if (onScreen(c.id)) await navigate({ to: '/chat', state: { chatClosed: true }, replace: true });
    await api.call(route('chat.markUnread'), { params: { id: c.id } });
    counted();
  };

  /** The conversation is not the user's any more: off the list, off the screen, and nothing of it kept. */
  const gone = async (id: string) => {
    await qc.cancelQueries({ queryKey: conversationsKey });
    qc.setQueryData<Conversations>(
      conversationsKey,
      (old) => old && { conversations: old.conversations.filter((c) => c.id !== id) },
    );
    // Nothing typed there is waiting to be sent any more (a reply's draft is under `id:post`).
    for (const texts of [drafts, titleDrafts])
      for (const key of texts.keys()) if (key === id || key.startsWith(`${id}:`)) texts.delete(key);
    if (onScreen(id)) await navigate({ to: '/chat' });
    dropConversation(qc, id);
    void qc.invalidateQueries({ queryKey: teamsKey });
    counted();
  };

  const remove = async (what: Removal, id: string) => {
    if (what === 'deleteTeam') await deleteTeam(id);
    else if (what === 'leave') await api.call(route('chat.leaveTeam'), { params: { id } });
    else await api.call(route('chat.deleteDirect'), { params: { id } });
    await gone(id);
  };

  const dialog = (() => {
    if (!asking) return null;
    const { what, conversation } = asking;
    const words =
      what === 'deleteTeam'
        ? { title: tc.deleteTeam, text: tc.deleteTeamConfirm(conversation.name), action: tc.delete }
        : {
            title: tb[what].title,
            text: tb[what].text(conversation.name),
            action: tb[what].action,
          };
    return (
      <ConfirmDialog
        {...words}
        onClose={() => setAsking(null)}
        onConfirm={() => remove(what, conversation.id)}
        failure={(err) =>
          err instanceof ApiError && err.code === 'chat_team_manager_required'
            ? tc.teamManagerRequired
            : failureText(err, tc.rooms.actionFailed)
        }
      />
    );
  })();

  return {
    dialog,
    /** « Marquer comme lu », for the menu of a team (a person's menu has it on every server). */
    readItem: (c: ChatConversation): ReactNode[] =>
      on && hasUnread(c) && c.lastMessage ? [item('read', tb.menu.read, <IconCheck size={16} />)] : [],
    unreadItem: (c: ChatConversation): ReactNode[] =>
      on && !hasUnread(c) && c.lastMessage && c.lastMessage.authorId !== me?.userId
        ? [item('unread', tb.menu.unread, <IconCheck size={16} />)]
        : [],
    removeItems: (c: ChatConversation): ReactNode[] => {
      if (!on || c.bots) return [];
      const items =
        c.kind === 'direct'
          ? [item('deleteDirect', tb.menu.deleteDirect, <IconTrash size="md" />, true)]
          : [
              // An organisation admin stays in every team.
              ...(me?.role === 'admin' ? [] : [item('leave', tb.menu.leave, <IconOut size={16} />, true)]),
              ...(me?.role === 'admin' || c.createdBy === me?.userId
                ? [item('deleteTeam', tb.menu.deleteTeam, <IconTrash size="md" />, true)]
                : []),
            ];
      return items.length > 0 ? [<Separator key="remove" className={p.separator} />, ...items] : [];
    },
    /** Does the entry `key`; false when it is not one of these. */
    run: (c: ChatConversation, key: string): boolean => {
      if (key === 'read') {
        if (c.lastMessage) void markRead({ id: c.id, seq: c.lastMessage.seq }).catch(failed);
      } else if (key === 'unread') void markUnread(c).catch(failed);
      else if (key === 'leave' || key === 'deleteTeam' || key === 'deleteDirect')
        setAsking({ what: key, conversation: c });
      else return false;
      return true;
    },
  };
}

export type ConversationActions = ReturnType<typeof useConversationActions>;
