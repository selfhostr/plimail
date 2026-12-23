// The top of the left column on the Discussions screen: « Nouveau message » (a menu: message, team, voice room), the search, the text teams with their
// unread counters, the voice rooms, then the people: the bots, and those the user has a conversation with.
import { Button, cx, IconCompose, IconSearch, NavItem } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { menuOn } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import { Avatar } from './Avatar.tsx';
import { type ChatMember, useChatMe, useConversations, useMembers, useOpenDirect, useRooms } from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import { useBots } from './botsApi.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import s from './Chat.module.css';
import n from './ChatNav.module.css';
import { sortByOrder, useChannelOrder, useSortable } from './channelOrder.ts';
import { DirectDialog, TeamDialog } from './Dialogs.tsx';
import { MarkedName } from './ExternalTag.tsx';
import { IconHash, IconMessage, IconRoom } from './icons.tsx';
import m from './Menus.module.css';
import { tb } from './moreStrings.ts';
import { usePersonMenu } from './PersonMenu.tsx';
import { RoomDialog } from './RoomDialog.tsx';
import { RoomsNav } from './RoomsNav.tsx';
import { tc } from './strings.ts';

const nameOf = (m: Pick<ChatMember, 'displayName' | 'username'>) => m.displayName ?? m.username;

/** A bot's row: its name, and that it is a bot. */
function BotName({ name }: { name: string }) {
  return (
    <span className={n.botName}>
      <span className={n.clip}>{name}</span>
      <span className={n.botTag}>{tb.badge}</span>
    </span>
  );
}

export function ChatNav() {
  const search = useSearch({ strict: false }) as { c?: string };
  const navigate = useNavigate();
  const me = useChatMe().data;
  const conversations = useConversations(!!me?.org).data?.conversations ?? [];
  const members = useMembers(!!me?.org).data?.members ?? [];
  const openDirect = useOpenDirect();
  const { openPerson, personMenu } = usePersonMenu();
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<'message' | 'team' | 'room' | null>(null);
  // An older server has no bots: the query fails once and the nav shows nothing of them.
  const bots = useBots(!!me?.org).data?.bots ?? [];
  const [pickedBot, setPickedBot] = useState<string | null>(null);
  // The user's own order of the teams (Chat order, kept in the preferences); a search turns dragging off.
  const allTeams = conversations.filter((c) => c.kind === 'team' && !c.bots);
  const orderedTeams = sortByOrder(allTeams, useChannelOrder('teams').stored);
  const sort = useSortable(
    'teams',
    orderedTeams.map((c) => c.id),
    new Set(allTeams.map((c) => c.id)),
    query.trim() === '',
  );
  const rooms = me?.features.rooms === true;
  const roomsReady = useRooms(rooms).isSuccess;
  if (!me?.org) return null;
  // Someone who makes no team or room is not shown an empty list of them, nor a button that would open nothing.
  const creates = me.features.createChannels !== false;
  const teamsShown = creates || conversations.some((c) => c.kind === 'team' && !c.bots);

  const q = query.trim().toLowerCase();
  const match = (text: string) => !q || text.toLowerCase().includes(q);
  const teams = orderedTeams.filter((c) => match(c.name));
  const directs = conversations.filter(
    (c) => c.kind === 'direct' && (match(c.name) || (c.peer && match(c.peer.username))),
  );
  const withDirect = new Set(conversations.flatMap((c) => (c.peer ? [c.peer.id] : [])));
  const people = q
    ? members.filter(
        (x) => x.id !== me.userId && !withDirect.has(x.id) && (match(nameOf(x)) || match(x.username)),
      )
    : [];

  // The bots share one conversation (specs/api/chat-bots.md#the-bot-channel): each is a way into it. What waits in it
  // is said once, on the first; its count is only of the messages that mention the reader.
  const channel = conversations.find((c) => c.bots);
  const known = bots.filter((b) => b.enabled);
  const botRows = channel
    ? (known.length > 0 ? known : [{ id: channel.id, name: channel.name, online: false }]).filter(
        (b) => match(b.name) || match(channel.name),
      )
    : [];
  const shownBot = botRows.find((b) => b.id === pickedBot) ?? botRows[0];

  const open = (id: string) => void navigate({ to: '/chat', search: { c: id } });
  const startDirect = (userId: string) =>
    openDirect.mutate(userId, { onSuccess: ({ conversation }) => open(conversation.id) });

  return (
    <>
      {(creates || members.length > 1) && (
        <MenuTrigger>
          <Button variant="primary" icon={<IconCompose />} className={n.primary} data-create>
            {tc.newMessage}
          </Button>
          <Popover placement="bottom start" offset={6} className={m.popover} aria-label={tb.menu.create}>
            <Menu className={p.menu} onAction={(key) => setCreating(key as 'message' | 'team' | 'room')}>
              <MenuItem id="message" className={p.item}>
                <IconMessage size={16} />
                {tc.newMessage}
              </MenuItem>
              {creates && (
                <MenuItem id="team" className={p.item}>
                  <IconHash size={16} />
                  {tc.newTeam}
                </MenuItem>
              )}
              {creates && roomsReady && (
                <MenuItem id="room" className={p.item}>
                  <IconRoom size={16} />
                  {tc.rooms.newRoom}
                </MenuItem>
              )}
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
      <search className={n.top}>
        <label className={n.field}>
          <IconSearch size="sm" />
          <input
            type="search"
            className={n.input}
            aria-label={tc.search}
            placeholder={tc.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </search>
      <nav aria-label={tc.nav} className={n.nav}>
        {teamsShown && (
          <h3 className={n.title} id="chat-teams">
            {tc.teams}
          </h3>
        )}
        {teamsShown && (
          <ul className={n.list} aria-labelledby="chat-teams">
            {teams.map((c) => (
              // biome-ignore lint/a11y/noNoninteractiveElementInteractions: dragging is a mouse shortcut, Alt + arrows reorder
              <li key={c.id} {...sort.row(c.id)}>
                <NavItem
                  href={`/chat?c=${c.id}`}
                  icon={<ChannelIcon posts={c.posts} />}
                  isActive={search.c === c.id}
                  count={c.unread}
                  countLabel={(x) => (c.mentioned ? `${tc.unread(x)}, ${tc.mentioned}` : tc.unread(x))}
                  className={cx(n.row, c.unread > 0 && n.unread, c.mentioned && n.mention)}
                >
                  {c.name}
                </NavItem>
              </li>
            ))}
          </ul>
        )}
        {teamsShown && teams.length === 0 && <p className={s.navEmpty}>{q ? tc.noMatch : tc.noTeams}</p>}
        <RoomsNav members={members} selfId={me.userId} enabled={rooms} openPerson={openPerson} />
        <h3 className={n.title} id="chat-people">
          {tc.people}
        </h3>
        <ul className={cx(n.list, n.people)} aria-labelledby="chat-people">
          {channel &&
            botRows.map((b) => (
              // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the menu of the link inside
              <li key={b.id} {...menuOn(openPerson({ name: b.name, userId: null }))}>
                <NavItem
                  href={`/chat?c=${channel.id}`}
                  icon={
                    <div className={n.face}>
                      <BotAvatar small online={b.online} />
                    </div>
                  }
                  isActive={search.c === channel.id && b === shownBot}
                  onPress={() => setPickedBot(b.id)}
                  count={b === botRows[0] ? channel.unread : 0}
                  countLabel={(x) => `${tc.unread(x)}, ${tc.mentioned}`}
                  className={cx(n.row, b === botRows[0] && channel.unread > 0 && cx(n.unread, n.mention))}
                >
                  <BotName name={b.name} />
                </NavItem>
              </li>
            ))}
          {directs.map((c) => (
            // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the menu of the link inside
            <li
              key={c.id}
              {...(c.peer && menuOn(openPerson({ name: c.name, userId: c.peer.id, conversation: c })))}
            >
              <NavItem
                href={`/chat?c=${c.id}`}
                icon={
                  <div className={n.face}>
                    <Avatar name={c.name} userId={c.peer?.id} online={c.peer?.online ?? false} small />
                  </div>
                }
                isActive={search.c === c.id}
                count={c.unread}
                countLabel={tc.unread}
                className={cx(n.row, c.unread > 0 && n.unread)}
              >
                <MarkedName name={c.name} of={c.peer} />
              </NavItem>
            </li>
          ))}
          {people.map((x) => (
            <li key={x.id}>
              <button type="button" className={cx(n.row, n.person)} onClick={() => startDirect(x.id)}>
                <div className={n.face}>
                  <Avatar name={nameOf(x)} userId={x.id} online={x.online} small />
                </div>
                <MarkedName name={nameOf(x)} of={x} />
              </button>
            </li>
          ))}
        </ul>
        {botRows.length + directs.length + people.length === 0 && (
          <p className={s.navEmpty}>{q ? tc.noMatch : tc.noDirects}</p>
        )}
      </nav>
      {personMenu}
      {creating === 'team' && (
        <TeamDialog
          members={members}
          onClose={() => setCreating(null)}
          onSaved={(id) => open(id)}
          selfId={me.userId}
        />
      )}
      {creating === 'room' && (
        <RoomDialog
          members={members}
          selfId={me.userId}
          onClose={() => setCreating(null)}
          onSaved={(room) => void navigate({ to: '/chat', search: { room: room.id } })}
        />
      )}
      {creating === 'message' && (
        <DirectDialog
          members={members.filter((x) => x.id !== me.userId)}
          selfId={me.userId}
          onClose={() => setCreating(null)}
          onPick={(id) => {
            setCreating(null);
            startDirect(id);
          }}
        />
      )}
    </>
  );
}
