// The menu of a text team in the left column: where it notifies, and hiding it. A person's is PersonMenu.tsx, a voice
// room's RoomMenu.tsx. Its code comes with the first menu opened.
import { Menu } from 'react-aria-components';
import { type MenuPoint, PointPopover } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import type { ChatConversation } from './api.ts';
import m from './Menus.module.css';
import { settingsItems, useSettingsAction } from './mute.tsx';
import { tc } from './strings.ts';

export default function ConversationMenu({
  conversation,
  at,
  onClose,
}: {
  conversation: ChatConversation;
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
          act(conversation, String(key));
        }}
      >
        {settingsItems(conversation)}
      </Menu>
    </PointPopover>
  );
}
