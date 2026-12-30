// The menu of a person: in a voice room (the left column, a tile) their volume here, a message, and for those who
// manage the room their microphone and their place in it; in the list of people what makes sense outside a call.
// Opened by a right click, the menu key or Shift+F10, and in a room by a click. Never opened on the user themselves.
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import { Menu, MenuItem, Separator } from 'react-aria-components';
import { setVolume, useCall } from '../../rooms/controller.ts';
import { showToast } from '../../toast/store.ts';
import { type MenuPoint, PointPopover } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import { Avatar } from './Avatar.tsx';
import {
  type ChatConversation,
  useConversations,
  useMember,
  useMuteParticipant,
  useOpenDirect,
  useRemoveParticipant,
} from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import { type ConversationActions, useConversationActions } from './conversationActions.tsx';
import { ExternalTag } from './ExternalTag.tsx';
import { failureText } from './failure.ts';
import { IconCheck, IconMessage, IconMicOff, IconOut } from './icons.tsx';
import m from './Menus.module.css';
import { tb } from './moreStrings.ts';
import { settingsItems, useSettingsAction } from './mute.tsx';
import { tc } from './strings.ts';

export type MenuPerson = {
  name: string;
  /** Null: a bot. */
  userId: string | null;
  /** The voice room they are seen in, and whether the server lets the user act on them there. */
  room?: { id: string; identity: string; muted: boolean; canManage: boolean };
  /** Their conversation with the user, from the list of people. */
  conversation?: ChatConversation;
};

/** One menu for a list of people: `openPerson` puts it on screen, `personMenu` is what to render. */
export function usePersonMenu() {
  const [menu, setMenu] = useState<{ person: MenuPerson; at: MenuPoint } | null>(null);
  const openPerson = useCallback((person: MenuPerson) => (at: MenuPoint) => setMenu({ person, at }), []);
  // Held here and not by the menu, which is gone when its confirmation shows.
  const actions = useConversationActions();
  return {
    openPerson,
    personMenu: (
      <>
        {menu && (
          <PersonMenu person={menu.person} at={menu.at} actions={actions} onClose={() => setMenu(null)} />
        )}
        {actions.dialog}
      </>
    ),
  };
}

function Volume({ identity, name }: { identity: string; name: string }) {
  const volume = Math.round(useCall((c) => c.prefs.volumes[identity] ?? 1) * 100);
  return (
    <label className={m.volume}>
      <span className={m.volumeText}>
        <span>{tb.menu.volume}</span>
        <span>{volume} %</span>
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={volume}
        aria-label={tc.rooms.volume(name)}
        aria-valuetext={`${volume} %`}
        onChange={(e) => setVolume(identity, Number(e.target.value) / 100)}
      />
    </label>
  );
}

function PersonMenu({
  person,
  at,
  actions,
  onClose,
}: {
  person: MenuPerson;
  at: MenuPoint;
  actions: ConversationActions;
  onClose: () => void;
}) {
  const { name, userId, room, conversation } = person;
  const member = useMember(userId ?? undefined);
  const navigate = useNavigate();
  const openDirect = useOpenDirect();
  const setSettings = useSettingsAction();
  const mute = useMuteParticipant(room?.id ?? '');
  const remove = useRemoveParticipant(room?.id ?? '');
  const botChannel = useConversations().data?.conversations.find((c) => c.bots)?.id;
  const label = tc.rooms.personMenu(name);

  const open = (id: string) => void navigate({ to: '/chat', search: { c: id } });
  // The menu is gone by the time the server answers: these promises outlive it, a mutation's callbacks do not.
  const failed = (err: unknown) =>
    void showToast({
      text: failureText(err, tc.rooms.actionFailed),
      tone: 'error',
      close: { label: tc.rooms.dismiss },
    });
  const act = (key: string) => {
    onClose();
    if (conversation && setSettings(conversation, key)) return;
    if (key === 'message') {
      if (userId === null) return botChannel && open(botChannel);
      return void openDirect.mutateAsync(userId).then((d) => open(d.conversation.id), failed);
    }
    if (conversation && actions.run(conversation, key)) return;
    if (!room) return;
    if (key === 'mute') void mute.mutateAsync(room.identity).catch(failed);
    if (key === 'remove') void remove.mutateAsync(room.identity).catch(failed);
  };

  // The bots share one conversation: nothing is done to it from the row of one.
  const own = conversation && userId !== null ? conversation : undefined;

  const items = [
    ...(userId !== null || botChannel
      ? [
          <MenuItem key="message" id="message" className={p.item}>
            <IconMessage size={16} />
            {tb.menu.message}
          </MenuItem>,
        ]
      : []),
    ...(conversation && (conversation.unread > 0 || conversation.hasNew) && conversation.lastMessage
      ? [
          <MenuItem key="read" id="read" className={p.item}>
            <IconCheck size={16} />
            {tb.menu.read}
          </MenuItem>,
        ]
      : []),
    ...(own ? actions.unreadItem(own) : []),
    // A bot has no microphone to close: it is taken out.
    ...(room?.canManage && userId !== null
      ? [
          <MenuItem key="mute" id="mute" className={p.item} isDisabled={room.muted}>
            <IconMicOff size={16} />
            {tc.rooms.muteThem}
          </MenuItem>,
        ]
      : []),
    ...(room?.canManage
      ? [
          <MenuItem key="remove" id="remove" className={`${p.item} ${p.itemDanger}`}>
            <IconOut size={16} />
            {tc.rooms.removeThem}
          </MenuItem>,
        ]
      : []),
    // The bots share one conversation: hiding it from the row of one would take them all away.
    ...(conversation
      ? [
          <Separator key="settings" className={p.separator} />,
          ...settingsItems(conversation, userId !== null),
        ]
      : []),
    ...(own ? actions.removeItems(own) : []),
  ];

  return (
    <PointPopover point={at} onClose={onClose} label={label} className={m.popover}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the browser's own menu stays off this one */}
      <div className={m.panel} onContextMenu={(e) => e.preventDefault()}>
        <div className={m.head}>
          {userId === null ? <BotAvatar small /> : <Avatar name={name} userId={userId} plain small />}
          <span className={m.name}>{name}</span>
          <ExternalTag of={member} />
        </div>
        {room && <Volume identity={room.identity} name={name} />}
        {items.length > 0 && (
          <>
            <Separator className={p.separator} />
            <Menu aria-label={label} className={p.menu} autoFocus="first" onAction={(k) => act(String(k))}>
              {items}
            </Menu>
          </>
        )}
      </div>
    </PointPopover>
  );
}
