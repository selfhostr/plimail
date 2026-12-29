// The foot of the left column: the conversations and voice rooms the user took off it, folded, each with the way back.
import { cx, IconChevronDown, NavItem } from '@plimail/ui';
import { useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { Avatar } from './Avatar.tsx';
import { type ChatConversation, type ChatRoom, useRooms } from './api.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import n from './ChatNav.module.css';
import { IconRoom } from './icons.tsx';
import { tb } from './moreStrings.ts';
import q from './mute.module.css';
import { isMuted, NewDot, useConversationSettings, useRoomSettings } from './mute.tsx';

export function HiddenNav({
  conversations,
  rooms: roomsOn,
  match,
}: {
  conversations: readonly ChatConversation[];
  rooms: boolean;
  /** The search of the column. */
  match: (name: string) => boolean;
}) {
  const search = useSearch({ strict: false }) as { c?: string; room?: string };
  const [open, setOpen] = useState(false);
  const conversation = useConversationSettings();
  const room = useRoomSettings();
  const rooms: readonly ChatRoom[] = useRooms(roomsOn).data?.rooms ?? [];
  const rows = [
    ...conversations
      .filter((c) => c.hidden && match(c.name))
      .map((c) => ({
        id: c.id,
        name: c.name,
        href: `/chat?c=${c.id}`,
        active: search.c === c.id,
        hasNew: c.hasNew === true,
        icon:
          c.kind === 'direct' ? (
            <div className={n.face}>
              <Avatar name={c.name} userId={c.peer?.id} small plain />
            </div>
          ) : (
            <ChannelIcon id={c.id} posts={c.posts} muted={isMuted(c)} />
          ),
        show: () => conversation.mutate({ id: c.id, hidden: false }),
      })),
    ...rooms
      .filter((r) => r.hidden && match(r.name))
      .map((r) => ({
        id: r.id,
        name: r.name,
        href: `/chat?room=${r.id}`,
        active: search.room === r.id,
        hasNew: false,
        icon: <IconRoom size={20} />,
        show: () => room.mutate({ id: r.id, hidden: false }),
      })),
  ];
  if (rows.length === 0) return null;
  return (
    <>
      <button type="button" className={q.fold} aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconChevronDown size="sm" />
        {tb.menu.hidden(rows.length)}
      </button>
      {open && (
        <ul className={cx(n.list, q.hidden)} aria-label={tb.menu.hidden(rows.length)}>
          {rows.map((r) => (
            <li key={r.id} className={q.hiddenRow}>
              <NavItem href={r.href} icon={r.icon} isActive={r.active} className={n.row}>
                <span className={q.hiddenName}>
                  <span className={n.clip}>{r.name}</span>
                  {r.hasNew && <NewDot />}
                </span>
              </NavItem>
              <button type="button" className={q.show} aria-label={tb.menu.showName(r.name)} onClick={r.show}>
                {tb.menu.show}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
