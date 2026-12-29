// Muting and hiding (specs/api/chat.md#mute-and-hide): what the user chooses for a conversation or a voice room of
// their left column, the entries of its menus, and how its row says it.
import { type CallResult, type RouteById, route } from '@plimail/client';
import type { ChatConversationSettings, ChatNotifications } from '@plimail/contract';
import { cx, IconButton, IconChevronDown, IconChevronUp } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Header, MenuItem, MenuSection, Separator } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { showToast } from '../../toast/store.ts';
import type { MenuPoint } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import { type ChatConversation, conversationsKey, meKey, roomsKey } from './api.ts';
import { IconBellOff, IconCheck, IconHide, IconMore } from './icons.tsx';
import { tb } from './moreStrings.ts';
import q from './mute.module.css';
import { tc } from './strings.ts';

type Conversations = CallResult<RouteById<'chat.conversations'>>;
type Rooms = CallResult<RouteById<'chat.rooms'>>;

const failed = () =>
  void showToast({ text: tc.rooms.actionFailed, tone: 'error', close: { label: tc.rooms.dismiss } });

/** Muted everywhere: the row is grey and counts nothing. */
export const isMuted = (c: Pick<ChatConversation, 'notifications'>) => c.notifications === 'none';

/** What the row will say, before the server has answered: it counts what is unread again on its own. */
function withSettings(c: ChatConversation, change: Partial<ChatConversationSettings>): ChatConversation {
  const next = { ...c, ...change };
  const silent = next.hidden || isMuted(next);
  return silent
    ? { ...next, unread: 0, mentioned: false, isNew: false, hasNew: c.hasNew || c.unread > 0 }
    : next;
}

/** Changes it at once on the screen; the server's answer, or its refusal, reads the lists again. */
export function useConversationSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string } & Partial<ChatConversationSettings>) => {
      const { id, ...body } = v;
      return api.call(route('chat.setConversationSettings'), { params: { id }, body });
    },
    onMutate: async ({ id, ...change }) => {
      await qc.cancelQueries({ queryKey: conversationsKey });
      qc.setQueryData<Conversations>(
        conversationsKey,
        (old) =>
          old && { conversations: old.conversations.map((c) => (c.id === id ? withSettings(c, change) : c)) },
      );
    },
    onError: failed,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: conversationsKey });
      void qc.invalidateQueries({ queryKey: meKey });
    },
  });
}

export function useRoomSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, hidden }: { id: string; hidden: boolean }) =>
      api.call(route('chat.setRoomSettings'), { params: { id }, body: { hidden } }),
    onMutate: async ({ id, hidden }) => {
      await qc.cancelQueries({ queryKey: roomsKey });
      qc.setQueryData<Rooms>(
        roomsKey,
        (old) => old && { rooms: old.rooms.map((r) => (r.id === id ? { ...r, hidden } : r)) },
      );
    },
    onError: failed,
    onSettled: () => void qc.invalidateQueries({ queryKey: roomsKey }),
  });
}

/** Takes a conversation or a room off the list; the one on screen gives way to another conversation. */
export function useHide() {
  const conversation = useConversationSettings();
  const room = useRoomSettings();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { c?: string; room?: string };
  return (kind: 'c' | 'room', id: string) => {
    if (kind === 'c') conversation.mutate({ id, hidden: true });
    else room.mutate({ id, hidden: true });
    if (search[kind] === id) void navigate({ to: '/chat' });
  };
}

const CHOICES = ['all', 'computer', 'phone', 'none'] as const satisfies readonly ChatNotifications[];

/** The entries of the menu of a conversation; `useSettingsAction` does what they say. */
export function settingsItems(c: ChatConversation, hides = true): ReactNode[] {
  const t = tb.menu;
  return [
    <MenuSection
      key="notifications"
      className={p.section}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[`notify:${c.notifications ?? 'all'}`]}
    >
      <Header className={p.sectionHeader}>{t.notifications}</Header>
      {CHOICES.map((choice) => (
        <MenuItem key={choice} id={`notify:${choice}`} textValue={t[choice]} className={p.item}>
          {({ isSelected }) => (
            <>
              <span className={q.check}>{isSelected && <IconCheck size={16} />}</span>
              {t[choice]}
            </>
          )}
        </MenuItem>
      ))}
    </MenuSection>,
    ...(hides ? [<Separator key="line" className={p.separator} />, <HideItem key="hide" />] : []),
  ];
}

/** « Monter » and « Descendre », in the user's own order (channelOrder.ts): only where there is a place to go. */
export const MoveItems = ({ canUp, canDown }: { canUp: boolean; canDown: boolean }) => (
  <>
    {canUp && (
      <MenuItem id="up" className={p.item}>
        <IconChevronUp size="md" />
        {tc.moveUp}
      </MenuItem>
    )}
    {canDown && (
      <MenuItem id="down" className={p.item}>
        <IconChevronDown size="md" />
        {tc.moveDown}
      </MenuItem>
    )}
  </>
);

/** « Masquer », in the menu of a conversation and in that of a voice room. */
export const HideItem = () => (
  <MenuItem id="hide" textValue={tb.menu.hide} className={p.item}>
    <IconHide size={16} />
    {tb.menu.hide}
  </MenuItem>
);

/** Does the entry `key` of `settingsItems`; false when it is another entry's. */
export function useSettingsAction() {
  const { mutate } = useConversationSettings();
  const hide = useHide();
  return (c: ChatConversation, key: string): boolean => {
    if (key === 'hide') {
      hide('c', c.id);
      return true;
    }
    if (!key.startsWith('notify:')) return false;
    mutate({ id: c.id, notifications: key.slice(7) as ChatNotifications });
    return true;
  };
}

/** The name of a muted conversation: with a bell struck through, and a dot when there is something new. */
export function MutedName({ hasNew, children }: { hasNew: boolean | undefined; children: ReactNode }) {
  return (
    <span className={q.name}>
      <span className={q.clip}>{children}</span>
      <span className={q.bell} role="img" aria-label={tb.menu.muted} title={tb.menu.muted}>
        <IconBellOff size={14} />
      </span>
      {hasNew && <NewDot className={q.end} />}
    </span>
  );
}

/** The name of a channel someone else put the reader in, until they open it (specs/api/chat.md#new-channels). */
export function NewChannelName({ children }: { children: ReactNode }) {
  return (
    <span className={q.newName}>
      <span className={q.clip}>{children}</span>
      <span className={cx(q.dot, q.newDot, q.end)} aria-hidden="true" title={tb.menu.newChannel} />
      <span className="sr-only">{tb.menu.newChannel}</span>
    </span>
  );
}

export const NewDot = ({ className }: { className?: string | undefined }) => (
  <span className={cx(q.dot, className)} role="img" aria-label={tb.menu.news} title={tb.menu.news} />
);

/** « … » over the end of a row, for whom has no right click: the row's own menu, under the button. */
export const MoreButton = ({ name, open }: { name: string; open: (at: MenuPoint) => void }) => (
  <IconButton
    size="sm"
    icon={<IconMore />}
    aria-label={tc.rooms.personMenu(name)}
    aria-haspopup="dialog"
    className={q.more}
    onPress={(e) => {
      const box = e.target.getBoundingClientRect();
      open({ x: box.left, y: box.bottom });
    }}
  />
);
