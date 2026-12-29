// The "Salons vocaux" section of the left column: each room with who is in it now, a lock on a room the user may
// not enter, n/limit on a limited one. A click enters the room; a right click opens its menu, and a person's theirs.
import { cx, IconButton, NavItem } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { getActiveCall, joinCall, leaveCall, useActiveCall, useCallLive } from '../../rooms/callStore.ts';
import type { RoomPerson } from '../../rooms/types.ts';
import { clickOpens, type MenuPoint, menuOn } from '../calendar/ContextMenu.tsx';
import { Avatar } from './Avatar.tsx';
import { type ChatMember, type ChatRoom, useRooms } from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import s from './Chat.module.css';
import n from './ChatNav.module.css';
import { sortByOrder, useChannelOrder, useSortable } from './channelOrder.ts';
import {
  IconCamera,
  IconEdit,
  IconHeadphones,
  IconLock,
  IconMicOff,
  IconRoom,
  IconScreen,
} from './icons.tsx';
import q from './mute.module.css';
import { MoreButton, useHide } from './mute.tsx';
import type { MenuPerson } from './PersonMenu.tsx';
import { RoomDialog } from './RoomDialog.tsx';
import { RoomMenu } from './RoomMenu.tsx';
import { tc } from './strings.ts';

/**
 * Who the call in progress knows, live: the buttons of the call answer at once, the server's list (webhook, event,
 * refetch) a moment later. Read from the call's own store, which loads with the call (never before); null when there
 * is no call to read.
 */
function useLivePeople(roomId: string | undefined): readonly RoomPerson[] | null {
  const [people, setPeople] = useState<readonly RoomPerson[] | null>(null);
  useEffect(() => {
    if (!roomId) {
      setPeople(null);
      return;
    }
    let off: (() => void) | undefined;
    let gone = false;
    void import('../../rooms/controller.ts').then(({ useCall }) => {
      if (gone) return;
      const read = () => {
        const c = useCall.getState();
        setPeople(c.phase === 'connected' || c.phase === 'reconnecting' ? c.people : null);
      };
      read();
      off = useCall.subscribe(read);
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [roomId]);
  return people;
}

type OpenPerson = (person: MenuPerson) => (at: MenuPoint) => void;
type Person = ChatRoom['participants'][number] & { speaking: boolean };

/**
 * The server's participants, with muted, sharing and who speaks from the call the user is in: same people, same order.
 * Nothing a person does in the room moves a row.
 */
export function withLive(
  participants: ChatRoom['participants'],
  live: readonly RoomPerson[] | null,
): readonly Person[] {
  return participants.map((p) => {
    const l = live?.find((x) => x.identity === p.identity);
    return l
      ? {
          ...p,
          muted: l.muted,
          // The user's own sound is the call's; the others' is the server's.
          deafened: l.local ? l.deafened === true : p.deafened === true,
          sharingScreen: l.sharing,
          camera: l.camera !== null,
          speaking: l.speaking,
        }
      : { ...p, speaking: false };
  });
}

function PersonRow({
  person,
  room,
  self,
  openPerson,
}: {
  person: Person;
  room: ChatRoom;
  self: boolean;
  openPerson: OpenPerson;
}) {
  const r = tc.rooms;
  const bot = person.kind === 'bot';
  const muted = person.muted && !bot;
  const deafened = person.deafened === true && !bot;
  const what = (
    <>
      <span className={cx(n.voiceFace, person.speaking && n.speaking)}>
        {bot ? (
          <BotAvatar small />
        ) : (
          <Avatar name={person.name} userId={person.userId ?? undefined} small plain />
        )}
      </span>
      <span className={n.voiceName}>{person.name}</span>
      {person.speaking && <span className="sr-only">{r.speaking}</span>}
      {person.camera && (
        <span className={n.live} role="img" aria-label={r.filmed} title={r.filmed}>
          <IconCamera size={15} />
        </span>
      )}
      {person.sharingScreen && (
        <span className={n.live} role="img" aria-label={r.sharing} title={r.sharing}>
          <IconScreen size={15} />
        </span>
      )}
      {deafened ? (
        <span className={n.muted} role="img" aria-label={r.deafened} title={r.deafened}>
          <IconHeadphones off size={15} />
        </span>
      ) : (
        muted && (
          <span className={n.muted} role="img" aria-label={r.muted} title={r.muted}>
            <IconMicOff size={15} />
          </span>
        )
      )}
    </>
  );
  // Nothing to do on oneself from here: the panel of the call has the buttons.
  if (self) return <div className={n.voice}>{what}</div>;
  const menu = openPerson({
    name: person.name,
    userId: bot ? null : person.userId,
    room: { id: room.id, identity: person.identity, muted, canManage: room.canManage },
  });
  return (
    <button
      type="button"
      className={cx(n.voice, n.voiceButton)}
      aria-haspopup="dialog"
      onClick={clickOpens(menu)}
      {...menuOn(menu)}
    >
      {what}
    </button>
  );
}

export function RoomsNav({
  members,
  selfId,
  enabled,
  openPerson,
}: {
  members: readonly ChatMember[];
  selfId: string;
  enabled: boolean;
  openPerson: OpenPerson;
}) {
  const r = tc.rooms;
  const search = useSearch({ strict: false }) as { room?: string };
  const navigate = useNavigate();
  const all = useRooms(enabled).data?.rooms ?? [];
  const every = sortByOrder(all, useChannelOrder('rooms').stored);
  // What the user hid is at the foot of the column (HiddenNav), and keeps its place here.
  const rooms = every.filter((x) => !x.hidden);
  const hide = useHide();
  const sort = useSortable(
    'rooms',
    every.map((x) => x.id),
    rooms.map((x) => x.id),
    true,
  );
  const activeId = useActiveCall()?.id;
  const live = useLivePeople(activeId);
  // A call that failed is still shown: its room is one to enter again, not to leave.
  const running = useCallLive();
  const [editing, setEditing] = useState<{ room: ChatRoom; deleting?: boolean } | null>(null);
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null);
  // Read again at each render: the menu follows a room that changes, and goes with one that is deleted.
  const menuRoom = menu && rooms.find((x) => x.id === menu.id);
  if (!enabled) return null;

  const enter = (room: ChatRoom) => {
    if (!room.canJoin || getActiveCall()?.id === room.id) return;
    joinCall(room.id, room.name);
  };

  return (
    <>
      <h3 className={n.title} id="rooms-title">
        {r.title}
      </h3>
      <ul className={n.list} aria-labelledby="rooms-title">
        {rooms.map((room) => {
          const participants =
            room.id === activeId ? withLive(room.participants, live) : withLive(room.participants, null);
          return (
            // biome-ignore lint/a11y/noNoninteractiveElementInteractions: dragging is a mouse shortcut, Alt + arrows and the menu reorder
            <li key={room.id} {...sort.row(room.id)}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the menu of the link inside */}
              <div className={cx(n.roomRow, q.holder)} {...menuOn((at) => setMenu({ id: room.id, at }))}>
                <NavItem
                  href={`/chat?room=${room.id}`}
                  icon={<IconRoom size={20} />}
                  isActive={search.room === room.id}
                  isDisabled={!room.canJoin}
                  onPress={() => enter(room)}
                  className={cx(n.row, n.roomLink, running && room.id === activeId && n.inRoom)}
                >
                  <span className={n.roomLabel}>
                    <span className={n.clip}>{room.name}</span>
                    {!room.canJoin && (
                      <span className={n.roomMeta} role="img" aria-label={r.locked} title={r.locked}>
                        <IconLock />
                      </span>
                    )}
                    {room.canJoin && room.limit !== null && (
                      <span className={n.roomMeta}>
                        {r.count(room.participants.filter((p) => p.kind !== 'bot').length, room.limit)}
                      </span>
                    )}
                  </span>
                </NavItem>
                {room.canManage && (
                  <IconButton
                    size="sm"
                    icon={<IconEdit size={16} />}
                    aria-label={`${r.editRoom} : ${room.name}`}
                    className={cx(n.roomEdit, q.before)}
                    onPress={() => setEditing({ room })}
                  />
                )}
                <MoreButton name={room.name} open={(at) => setMenu({ id: room.id, at })} />
              </div>
              {participants.length > 0 && (
                <ul className={cx(n.list, n.voices)} aria-label={r.inRoom(participants.length)}>
                  {participants.map((p) => (
                    <li key={p.identity}>
                      <PersonRow person={p} room={room} self={p.userId === selfId} openPerson={openPerson} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {all.length === 0 && <p className={s.navEmpty}>{r.noRooms}</p>}
      {menu && menuRoom && (
        <RoomMenu
          room={menuRoom}
          inIt={running && menuRoom.id === activeId}
          canUp={sort.can(menuRoom.id, -1)}
          canDown={sort.can(menuRoom.id, 1)}
          at={menu.at}
          onClose={() => setMenu(null)}
          onAction={(action) => {
            if (action === 'leave') return leaveCall();
            if (action === 'hide') return hide('room', menuRoom.id);
            if (action === 'up' || action === 'down') return sort.step(menuRoom.id, action === 'up' ? -1 : 1);
            if (action !== 'join') return setEditing({ room: menuRoom, deleting: action === 'delete' });
            joinCall(menuRoom.id, menuRoom.name);
            void navigate({ to: '/chat', search: { room: menuRoom.id } });
          }}
        />
      )}
      {editing && (
        <RoomDialog
          room={editing.room}
          deleting={editing.deleting === true}
          members={members}
          selfId={selfId}
          onClose={() => setEditing(null)}
          onDeleted={() => {
            if (search.room === editing.room.id) void navigate({ to: '/chat' });
          }}
        />
      )}
    </>
  );
}
