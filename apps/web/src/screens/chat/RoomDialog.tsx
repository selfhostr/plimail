// A voice room's dialog: a new one, or (`room`) one to rename, to open to others or close, or to delete.
import { ApiError } from '@plimail/client';
import { CHAT_ROOM_LIMIT_MAX, CHAT_ROOM_NAME_MAX } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { Heading } from 'react-aria-components';
import { type ChatMember, type ChatRoom, type ChatRoomAccess, useDeleteRoom, useSaveRoom } from './api.ts';
import s from './Chat.module.css';
import { ChatModal, ConfirmDialog } from './Dialogs.tsx';
import { useAddable } from './ExternalTag.tsx';
import { PeoplePicker, withAdmins } from './PeoplePicker.tsx';
import { tc } from './strings.ts';

const ACCESS: readonly ChatRoomAccess[] = ['org', 'members', 'hidden'];

export function RoomDialog(props: {
  members: readonly ChatMember[];
  room?: ChatRoom;
  /** Opens on the question of the deletion. */
  deleting?: boolean;
  selfId: string;
  onClose: () => void;
  onSaved?: (room: ChatRoom) => void;
  onDeleted?: () => void;
}) {
  const r = tc.rooms;
  const [name, setName] = useState(props.room?.name ?? '');
  const [access, setAccess] = useState<ChatRoomAccess>(props.room?.access ?? 'org');
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(props.room?.memberIds.length ? props.room.memberIds : [props.selfId]),
  );
  const [limit, setLimit] = useState(props.room?.limit ? String(props.room.limit) : '');
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(props.deleting === true);
  const people = useAddable(props.members, props.room?.memberIds ?? []);
  const { admins, value } = withAdmins(props.members, picked);
  const save = useSaveRoom();
  const remove = useDeleteRoom();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError(r.nameRequired);
    const n = limit.trim() === '' ? null : Number(limit);
    if (n !== null && !(Number.isInteger(n) && n >= 2 && n <= CHAT_ROOM_LIMIT_MAX))
      return setError(r.limitInvalid);
    try {
      const { room } = await save.mutateAsync({
        id: props.room?.id,
        name: name.trim(),
        access,
        memberIds: access === 'org' ? [] : value,
        limit: n,
      });
      props.onSaved?.(room);
      props.onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(
        code === 'chat_room_exists'
          ? r.exists
          : code === 'chat_room_limit'
            ? r.tooMany
            : code === 'chat_room_manager_required'
              ? r.managerRequired
              : r.saveFailed,
      );
    }
  }

  if (confirmDelete && props.room) {
    const room = props.room;
    return (
      <ConfirmDialog
        title={r.deleteRoom}
        text={r.deleteRoomConfirm(room.name)}
        action={tc.delete}
        onClose={props.onClose}
        onConfirm={() => remove.mutateAsync(room.id).then(() => props.onDeleted?.())}
        failure={(err) =>
          err instanceof ApiError && err.code === 'chat_room_manager_required'
            ? r.managerRequired
            : r.saveFailed
        }
      />
    );
  }

  const label: Record<ChatRoomAccess, [string, string]> = {
    org: [r.accessOrg, r.accessOrgHint],
    members: [r.accessMembers, r.accessMembersHint],
    hidden: [r.accessHidden, r.accessHiddenHint],
  };
  return (
    <ChatModal onClose={props.onClose} wide>
      <form onSubmit={submit} className={s.form}>
        <Heading slot="title" className={s.dialogTitle}>
          {props.room ? r.editRoom : r.newRoom}
        </Heading>
        <label className={s.field}>
          {r.name}
          <input
            className={s.input}
            value={name}
            // biome-ignore lint/a11y/noAutofocus: the first field of the dialog
            autoFocus
            maxLength={CHAT_ROOM_NAME_MAX}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </label>
        <fieldset className={s.radioGroup}>
          <legend className={s.field}>{r.access}</legend>
          {ACCESS.map((a) => (
            <label key={a} className={s.radioRow}>
              <input
                type="radio"
                name="room-access"
                value={a}
                checked={access === a}
                onChange={() => setAccess(a)}
              />
              <span className={s.radioText}>
                <span>{label[a][0]}</span>
                <span className={s.radioHint}>{label[a][1]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {access !== 'org' && (
          <div className={s.field}>
            <span>{r.members}</span>
            <PeoplePicker
              mode="multi"
              members={people}
              selfId={props.selfId}
              label={r.members}
              value={value}
              locked={admins}
              onChange={(ids) => setPicked(new Set(ids))}
            />
          </div>
        )}
        <label className={s.field}>
          {r.limit}
          <input
            className={s.input}
            inputMode="numeric"
            value={limit}
            maxLength={2}
            aria-describedby="room-limit-help"
            onChange={(e) => {
              setLimit(e.target.value.replace(/\D/g, ''));
              setError(null);
            }}
          />
          <span id="room-limit-help">{r.limitHelp}</span>
        </label>
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
        <div className={s.actions}>
          {props.room && (
            <Button className={s.dangerLeft} onPress={() => setConfirmDelete(true)}>
              {r.deleteRoom}
            </Button>
          )}
          <Button onPress={props.onClose}>{tc.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={save.isPending}>
            {props.room ? tc.save : tc.create}
          </Button>
        </div>
      </form>
    </ChatModal>
  );
}
