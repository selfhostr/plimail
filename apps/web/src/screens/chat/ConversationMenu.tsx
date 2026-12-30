// The menu of a text team in the left column: where it notifies, its place, and hiding it. A person's is PersonMenu.tsx, a voice
// room's RoomMenu.tsx. Its code comes with the first menu opened.
import { Menu, Separator } from 'react-aria-components';
import { type MenuPoint, PointPopover } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import type { ChatConversation } from './api.ts';
import type { ConversationActions } from './conversationActions.tsx';
import m from './Menus.module.css';
import { HideItem, MoveItems, settingsItems, useSettingsAction } from './mute.tsx';
import { tc } from './strings.ts';

export default function ConversationMenu({
  conversation,
  canUp,
  canDown,
  onMove,
  actions,
  at,
  onClose,
}: {
  conversation: ChatConversation;
  canUp: boolean;
  canDown: boolean;
  onMove: (by: -1 | 1) => void;
  actions: ConversationActions;
  at: MenuPoint;
  onClose: () => void;
}) {
  const act = useSettingsAction();
  const label = tc.rooms.personMenu(conversation.name);
  return (
    <PointPopover point={at} onClose={onClose} label={label} className={m.popover}>
      <Menu
        aria-label={label}
        className={p.menu}
        autoFocus="first"
        onAction={(key) => {
          onClose();
          if (key === 'up' || key === 'down') onMove(key === 'up' ? -1 : 1);
          else if (!actions.run(conversation, String(key))) act(conversation, String(key));
        }}
      >
        {settingsItems(conversation, false)}
        <Separator className={p.separator} />
        {actions.readItem(conversation)}
        {actions.unreadItem(conversation)}
        <MoveItems canUp={canUp} canDown={canDown} />
        <HideItem />
        {actions.removeItems(conversation)}
      </Menu>
    </PointPopover>
  );
}
