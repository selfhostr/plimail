// The top of the left column on the Discussions screen: « Nouveau message » (a menu: message, team, voice room), the search, the text teams with their
// unread counters and the voice rooms, and the people: those the user has a conversation with, the others, and last the
// bots. The people come before the teams and rooms, unless the user chose otherwise (`chatFirst`).
import { Button, cx, IconPlus, IconSearch, NavItem } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { type CSSProperties, Fragment, type ReactNode, Suspense, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { lazy } from '../../app/lazyFile.tsx';
import { usePreferencesQuery } from '../../settings/prefs.ts';
import { showToast } from '../../toast/store.ts';
import { type MenuPoint, menuOn } from '../calendar/ContextMenu.tsx';
import p from '../mail/Popover.module.css';
import { Avatar } from './Avatar.tsx';
import {
  type ChatConversation,
  type ChatMember,
  useChatMe,
  useConversations,
  useMembers,
  useOpenDirect,
  useRooms,
} from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import { useBots } from './botsApi.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import s from './Chat.module.css';
import n from './ChatNav.module.css';
import { sortByOrder, useChannelOrder, useSortable } from './channelOrder.ts';
import { useConversationActions } from './conversationActions.tsx';
import { DirectDialog, TeamDialog } from './Dialogs.tsx';
import { MarkedName } from './ExternalTag.tsx';
import { failureText } from './failure.ts';
import { HiddenNav } from './HiddenNav.tsx';
import { IconHash, IconMessage, IconRoom } from './icons.tsx';
import m from './Menus.module.css';
import { tb } from './moreStrings.ts';
import q from './mute.module.css';
import { isMuted, MoreButton, MutedName, NewChannelName } from './mute.tsx';
import { usePersonMenu } from './PersonMenu.tsx';
import { RoomDialog } from './RoomDialog.tsx';
import { RoomsNav } from './RoomsNav.tsx';
import { tc } from './strings.ts';
import { TypingName } from './Typing.tsx';

const ConversationMenu = lazy(() => import('./ConversationMenu.tsx'));

/** More people than this without a conversation: the first ones, then a button for everyone. */
const PEOPLE_FIRST = 50;

const nameOf = (m: Pick<ChatMember, 'displayName' | 'username'>) => m.displayName ?? m.username;

/** The band behind a person's name, in the colour of their avatar; none without one (an old server, a bot). */
const bandOf = (index: number | undefined) =>
  index === undefined ? undefined : ({ '--band': `var(--a${index})` } as CSSProperties);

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
  const listed = useConversations(!!me?.org);
  const conversations = listed.data?.conversations ?? [];
  const members = useMembers(!!me?.org).data?.members ?? [];
  const colorOf = (userId: string | undefined) => members.find((x) => x.id === userId)?.avatarColor;
  const openDirect = useOpenDirect();
  const { openPerson, personMenu } = usePersonMenu();
  const actions = useConversationActions();
  // The people first, or the text teams and voice rooms (Réglages › Général › Messagerie).
  const channelsFirst = usePreferencesQuery().data?.chatFirst === 'channels';
  const [query, setQuery] = useState('');
  const [everyone, setEveryone] = useState(false);
  const [creating, setCreating] = useState<'message' | 'team' | 'room' | null>(null);
  // An older server has no bots: the query fails once and the nav shows nothing of them.
  const bots = useBots(!!me?.org).data?.bots ?? [];
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null);
  const [pickedBot, setPickedBot] = useState<string | null>(null);
  // The user's own order of the teams (Chat order, kept in the preferences); a search turns dragging off.
  const allTeams = conversations.filter((c) => c.kind === 'team' && !c.bots);
  const everyTeam = sortByOrder(allTeams, useChannelOrder('teams').stored);
  const orderedTeams = everyTeam.filter((c) => !c.hidden);
  const sort = useSortable(
    'teams',
    everyTeam.map((c) => c.id),
    orderedTeams.map((c) => c.id),
    query.trim() === '',
  );
  const rooms = me?.features.rooms === true;
  const roomsReady = useRooms(rooms).isSuccess;
  if (!me?.org) return null;
  // Someone who makes no team or room is not shown an empty list of them; writing to someone is for everyone.
  const creates = me.features.createChannels !== false;
  const teamsShown = creates || conversations.some((c) => c.kind === 'team' && !c.bots);

  const typed = query.trim().toLowerCase();
  const match = (text: string) => !typed || text.toLowerCase().includes(typed);
  // What the user hid is at the foot of the column (HiddenNav), whole.
  // A direct message nobody wrote in yet (the server lists it to whoever opened it) is no conversation: its person is
  // among the others below, unless it is the one open now.
  const shown = conversations.filter(
    (c) => !c.hidden && (c.kind !== 'direct' || c.lastMessage || search.c === c.id),
  );
  const teams = orderedTeams.filter((c) => match(c.name));
  const directs = shown.filter(
    (c) => c.kind === 'direct' && (match(c.name) || (c.peer && match(c.peer.username))),
  );
  // Everyone else of the organisation, A to Z, as the server lets this person see them (chat.members). Someone whose
  // conversation the user hid stays out of the list and is found by the search; writing to them shows it again.
  const withDirect = new Set(
    (typed
      ? shown
      : conversations.filter((c) => c.kind !== 'direct' || c.lastMessage || search.c === c.id)
    ).flatMap((c) => (c.peer ? [c.peer.id] : [])),
  );
  const others = members
    .filter(
      (x) => x.id !== me.userId && !withDirect.has(x.id) && (!typed || match(nameOf(x)) || match(x.username)),
    )
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  // Not before the conversations: until they are known, someone already written to, or hidden, would show here.
  const people = listed.isPending ? [] : typed || everyone ? others : others.slice(0, PEOPLE_FIRST);

  // The bots share one conversation (specs/api/chat-bots.md#the-bot-channel): each is a way into it. What waits in it
  // is said once, on the first; its count is only of the messages that mention the reader.
  const channel = shown.find((c) => c.bots);
  const known = bots.filter((b) => b.enabled);
  const botRows = channel
    ? (known.length > 0 ? known : [{ id: channel.id, name: channel.name, online: false }]).filter(
        (b) => match(b.name) || match(channel.name),
      )
    : [];
  const shownBot = botRows.find((b) => b.id === pickedBot) ?? botRows[0];

  // Read again at each render: the menu follows a team that changes, and goes with one that is no longer there.
  const menuTeam = menu && teams.find((c) => c.id === menu.id);
  const muted = (c: ChatConversation, name: ReactNode) =>
    isMuted(c) ? <MutedName hasNew={c.hasNew}>{name}</MutedName> : name;
  // A channel not opened yet has a dot; once something is unread in it, the count says it.
  const marked = (c: ChatConversation, name: ReactNode) =>
    c.isNew && c.unread === 0 && !isMuted(c) ? <NewChannelName>{name}</NewChannelName> : muted(c, name);

  const open = (id: string) => void navigate({ to: '/chat', search: { c: id } });
  const startDirect = (userId: string) =>
    openDirect.mutate(userId, {
      onSuccess: ({ conversation }) => open(conversation.id),
      onError: (err) =>
        void showToast({
          text: failureText(err, tc.rooms.actionFailed),
          tone: 'error',
          close: { label: tc.rooms.dismiss },
        }),
    });

  // Two blocks, in the order chosen: the DOM follows it, so the keyboard does too.
  const channelsBlock = (
    <Fragment key="channels">
      {teamsShown && (
        <>
          <h3 className={n.title} id="chat-teams">
            {tc.teams}
          </h3>
          <ul className={n.list} aria-labelledby="chat-teams">
            {teams.map((c) => (
              // biome-ignore lint/a11y/noNoninteractiveElementInteractions: dragging is a mouse shortcut, Alt + arrows and the menu reorder
              <li key={c.id} {...sort.row(c.id)}>
                {/* biome-ignore lint/a11y/noStaticElementInteractions: the menu of the link inside */}
                <div className={q.holder} {...menuOn((at) => setMenu({ id: c.id, at }))}>
                  <NavItem
                    href={`/chat?c=${c.id}`}
                    icon={<ChannelIcon id={c.id} posts={c.posts} muted={isMuted(c)} />}
                    isActive={search.c === c.id}
                    count={c.unread}
                    countLabel={(x) => (c.mentioned ? `${tc.unread(x)}, ${tc.mentioned}` : tc.unread(x))}
                    className={cx(n.row, c.unread > 0 && n.unread, c.mentioned && n.mention)}
                  >
                    {marked(c, c.name)}
                  </NavItem>
                  <MoreButton name={c.name} open={(at) => setMenu({ id: c.id, at })} />
                </div>
              </li>
            ))}
          </ul>
          {teams.length === 0 && (typed || !conversations.some((c) => c.kind === 'team' && !c.bots)) && (
            <p className={s.navEmpty}>{typed ? tc.noMatch : tc.noTeams}</p>
          )}
        </>
      )}
      <RoomsNav members={members} selfId={me.userId} enabled={rooms} openPerson={openPerson} />
    </Fragment>
  );
  const peopleBlock = (
    <Fragment key="people">
      <h3 className={n.title} id="chat-people">
        {tc.people}
      </h3>
      <ul className={cx(n.list, n.people)} aria-labelledby="chat-people">
        {directs.map((c) => (
          // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the menu of the link inside
          <li
            key={c.id}
            className={q.holder}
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
              className={cx(n.row, c.unread > 0 && n.unread, bandOf(colorOf(c.peer?.id)) && n.band)}
              style={bandOf(colorOf(c.peer?.id)) ?? {}}
            >
              <TypingName conversationId={c.id}>
                {muted(c, <MarkedName name={c.name} of={c.peer} />)}
              </TypingName>
            </NavItem>
            {c.peer && (
              <MoreButton
                name={c.name}
                open={openPerson({ name: c.name, userId: c.peer.id, conversation: c })}
              />
            )}
          </li>
        ))}
        {people.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              className={cx(n.row, n.person, bandOf(x.avatarColor) && n.band)}
              style={bandOf(x.avatarColor)}
              onClick={() => startDirect(x.id)}
            >
              <div className={n.face}>
                <Avatar name={nameOf(x)} userId={x.id} online={x.online} small />
              </div>
              <MarkedName name={nameOf(x)} of={x} />
            </button>
          </li>
        ))}
        {channel &&
          botRows.map((b) => (
            // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the menu of the link inside
            <li key={b.id} {...menuOn(openPerson({ name: b.name, userId: null, conversation: channel }))}>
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
                {(b === botRows[0] ? marked : muted)(channel, <BotName name={b.name} />)}
              </NavItem>
            </li>
          ))}
      </ul>
      {!typed && !everyone && people.length < others.length && !listed.isPending && (
        <button type="button" className={n.seeAll} onClick={() => setEveryone(true)}>
          {tc.seeEveryone(others.length)}
        </button>
      )}
      {!listed.isPending && botRows.length + directs.length + people.length === 0 && (
        <p className={s.navEmpty}>{typed ? tc.noMatch : tc.noDirects}</p>
      )}
    </Fragment>
  );

  return (
    <>
      <MenuTrigger>
        <Button variant="primary" icon={<IconPlus />} className={n.primary} data-create>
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
        {channelsFirst ? [channelsBlock, peopleBlock] : [peopleBlock, channelsBlock]}
        <HiddenNav conversations={conversations} rooms={rooms} match={match} />
      </nav>
      {personMenu}
      {actions.dialog}
      {menu && menuTeam && (
        <Suspense fallback={null}>
          <ConversationMenu
            conversation={menuTeam}
            canUp={sort.can(menuTeam.id, -1)}
            canDown={sort.can(menuTeam.id, 1)}
            onMove={(by) => sort.step(menuTeam.id, by)}
            actions={actions}
            at={menu.at}
            onClose={() => setMenu(null)}
          />
        </Suspense>
      )}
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
