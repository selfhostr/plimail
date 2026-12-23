// The menu of a voice room (a right click, the menu key or Shift+F10 on its row, or its « … »): enter or leave it, for
// those who manage it change or delete it, and take it off one's own list.
import { IconTrash } from '@plimail/ui';
import { Menu, MenuItem, Separator } from 'react-aria-components';
import { type MenuPoint, PointPopover } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import type { ChatRoom } from './api.ts';
import { IconEdit, IconOut, IconRoom } from './icons.tsx';
import m from './Menus.module.css';
import { HideItem } from './mute.tsx';
import { tc } from './strings.ts';

export type RoomAction = 'join' | 'leave' | 'edit' | 'delete' | 'hide';

export function RoomMenu({
  room,
  inIt,
  at,
  onAction,
  onClose,
}: {
  room: ChatRoom;
  /** The user is in this room now. */
  inIt: boolean;
  at: MenuPoint;
  onAction: (action: RoomAction) => void;
  onClose: () => void;
}) {
  const r = tc.rooms;
  const enters = inIt || room.canJoin;
  return (
    <PointPopover point={at} onClose={onClose} label={room.name} className={m.popover}>
      <Menu
        aria-label={room.name}
        className={p.menu}
        autoFocus="first"
        onAction={(key) => {
          onClose();
          onAction(key as RoomAction);
        }}
      >
        {enters && (
          <MenuItem id={inIt ? 'leave' : 'join'} className={p.item}>
            {inIt ? <IconOut size={16} /> : <IconRoom size={16} />}
            {inIt ? r.leave : r.join}
          </MenuItem>
        )}
        {enters && room.canManage && <Separator className={p.separator} />}
        {room.canManage && (
          <MenuItem id="edit" className={p.item}>
            <IconEdit size={16} />
            {r.editRoom}
          </MenuItem>
        )}
        {room.canManage && (
          <MenuItem id="delete" className={`${p.item} ${p.itemDanger}`}>
            <IconTrash size="md" />
            {r.deleteRoom}
          </MenuItem>
        )}
        {(enters || room.canManage) && <Separator className={p.separator} />}
        <HideItem />
      </Menu>
    </PointPopover>
  );
}
