// The "Salons vocaux" section of the left column: each room with who is in it now, a lock on a room the user may
// not enter, n/limit on a limited one, and a + to create. A click enters the room.
import { cx, IconButton, IconPlus, NavItem } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { getActiveCall, joinCall } from '../../rooms/callStore.ts';
import { Avatar } from './Avatar.tsx';
import { type ChatMember, type ChatRoom, useRooms } from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import s from './Chat.module.css';
import { IconEdit, IconLock, IconMicOff, IconRoom, IconScreen } from './icons.tsx';
import { RoomDialog } from './RoomDialog.tsx';
import { tc } from './strings.ts';

export function RoomsNav({
  members,
  selfId,
  enabled,
}: {
  members: readonly ChatMember[];
  selfId: string;
  enabled: boolean;
}) {
  const r = tc.rooms;
  const search = useSearch({ strict: false }) as { room?: string };
  const navigate = useNavigate();
  const rooms = useRooms(enabled).data?.rooms ?? [];
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ChatRoom | null>(null);
  if (!enabled) return null;

  const enter = (room: ChatRoom) => {
    if (!room.canJoin || getActiveCall()?.id === room.id) return;
    joinCall(room.id, room.name);
  };

  return (
    <>
      <div className={s.sectionHead}>
        <h3 className={s.sectionTitle} id="rooms-title">
          {r.title}
        </h3>
        <IconButton
          size="sm"
          icon={<IconPlus size="sm" />}
          aria-label={r.newRoom}
          onPress={() => setCreating(true)}
        />
      </div>
      <ul className={s.roomList} aria-labelledby="rooms-title">
        {rooms.map((room) => (
          <li key={room.id} className={s.roomItem}>
            <div className={s.roomRow}>
              <NavItem
                href={`/chat?room=${room.id}`}
                icon={<IconRoom />}
                isActive={search.room === room.id}
                isDisabled={!room.canJoin}
                onPress={() => enter(room)}
                className={s.roomLink}
              >
                <span className={s.roomLabel}>
                  <span className={s.roomName}>{room.name}</span>
                  {!room.canJoin && (
                    <span className={s.roomMeta} role="img" aria-label={r.locked} title={r.locked}>
                      <IconLock />
                    </span>
                  )}
                  {room.canJoin && room.limit !== null && (
                    <span className={s.roomMeta}>
                      {r.count(room.participants.filter((p) => p.kind !== 'bot').length, room.limit)}
                    </span>
                  )}
                </span>
              </NavItem>
              {room.canManage && (
                <IconButton
                  size="sm"
                  icon={<IconEdit />}
                  aria-label={`${r.editRoom} : ${room.name}`}
                  className={s.roomEdit}
                  onPress={() => setEditing(room)}
                />
              )}
            </div>
            {room.participants.length > 0 && (
              <ul className={s.roomPeople} aria-label={r.inRoom(room.participants.length)}>
                {room.participants.map((p) => (
                  <li key={p.identity} className={s.roomPerson}>
                    {p.kind === 'bot' ? (
                      <BotAvatar small />
                    ) : (
                      <Avatar name={p.name} userId={p.userId ?? undefined} small plain />
                    )}
                    <span className={s.roomPersonName}>{p.name}</span>
                    {p.muted && p.kind !== 'bot' && (
                      <span className={s.roomFlag} role="img" aria-label={r.muted} title={r.muted}>
                        <IconMicOff size={14} />
                      </span>
                    )}
                    {p.sharingScreen && (
                      <span
                        className={cx(s.roomFlag, s.roomLive)}
                        role="img"
                        aria-label={r.sharing}
                        title={r.sharing}
                      >
                        <IconScreen size={14} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {rooms.length === 0 && <p className={s.navEmpty}>{r.noRooms}</p>}
      {creating && (
        <RoomDialog
          members={members}
          selfId={selfId}
          onClose={() => setCreating(false)}
          onSaved={(room) => void navigate({ to: '/chat', search: { room: room.id } })}
        />
      )}
      {editing && (
        <RoomDialog
          room={editing}
          members={members}
          selfId={selfId}
          onClose={() => setEditing(null)}
          onDeleted={() => {
            if (search.room === editing.id) void navigate({ to: '/chat' });
          }}
        />
      )}
    </>
  );
}
