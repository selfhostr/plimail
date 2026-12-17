// The top of the left column on the Discussions screen: the organisation's name, a search, its teams with their
// unread counters, then the direct messages with a presence dot. An organisation admin creates teams from here.
import { Button, cx, IconButton, IconCompose, IconPlus, NavItem } from '@plimail/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { Avatar } from './Avatar.tsx';
import {
  type ChatConversation,
  type ChatMember,
  useChatMe,
  useConversations,
  useMembers,
  useOpenDirect,
} from './api.ts';
import s from './Chat.module.css';
import { DirectDialog, TeamDialog } from './Dialogs.tsx';
import { IconHash } from './icons.tsx';
import { SelfMenu } from './SelfMenu.tsx';
import { tc } from './strings.ts';

const nameOf = (m: Pick<ChatMember, 'displayName' | 'username'>) => m.displayName ?? m.username;

/** A conversation's row: its name over the newest message (`lastMessage` of the conversation), when there is one. */
function RowText({ c, selfId }: { c: ChatConversation; selfId: string }) {
  const last = c.lastMessage;
  if (!last) return <>{c.name}</>;
  const who = last.authorId === selfId ? tc.youPrefix : c.kind === 'team' ? `${last.authorName}: ` : '';
  return (
    <span className={s.rowStack}>
      <span className={s.rowTitle}>{c.name}</span>
      <span className={s.rowPreview}>
        {who}
        {last.excerpt}
      </span>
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
  const [query, setQuery] = useState('');
  const [newTeam, setNewTeam] = useState(false);
  const [newDirect, setNewDirect] = useState(false);
  if (!me?.org) return null;

  const q = query.trim().toLowerCase();
  const match = (text: string) => !q || text.toLowerCase().includes(q);
  const teams = conversations.filter((c) => c.kind === 'team' && match(c.name));
  const directs = conversations.filter(
    (c) => c.kind === 'direct' && (match(c.name) || (c.peer && match(c.peer.username))),
  );
  const withDirect = new Set(conversations.flatMap((c) => (c.peer ? [c.peer.id] : [])));
  const people = q
    ? members.filter(
        (m) => m.id !== me.userId && !withDirect.has(m.id) && (match(nameOf(m)) || match(m.username)),
      )
    : [];
  const isAdmin = me.role === 'admin';

  const open = (id: string) => void navigate({ to: '/chat', search: { c: id } });
  const startDirect = (userId: string) =>
    openDirect.mutate(userId, { onSuccess: ({ conversation }) => open(conversation.id) });

  return (
    <>
      <Button
        variant="primary"
        icon={<IconCompose />}
        className={s.newMessage}
        data-create
        onPress={() => setNewDirect(true)}
      >
        {tc.newMessage}
      </Button>
      <div className={s.navHead}>
        <h2 className={s.orgName}>{me.org.name}</h2>
        <input
          type="search"
          className={s.search}
          aria-label={tc.search}
          placeholder={tc.searchPlaceholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <nav aria-label={tc.nav} className={s.nav}>
        <div className={s.sectionHead}>
          <h3 className={s.sectionTitle}>{tc.teams}</h3>
          {isAdmin && (
            <IconButton
              size="sm"
              icon={<IconPlus size="sm" />}
              aria-label={tc.newTeam}
              onPress={() => setNewTeam(true)}
            />
          )}
        </div>
        {teams.map((c) => (
          <NavItem
            key={c.id}
            href={`/chat?c=${c.id}`}
            icon={<IconHash />}
            isActive={search.c === c.id}
            count={c.unread}
            countLabel={(n) => (c.mentioned ? `${tc.unread(n)}, ${tc.mentioned}` : tc.unread(n))}
            className={cx(
              c.unread > 0 && s.unreadItem,
              c.mentioned && s.mentionItem,
              c.lastMessage && s.withPreview,
            )}
          >
            <RowText c={c} selfId={me.userId} />
          </NavItem>
        ))}
        {teams.length === 0 && <p className={s.navEmpty}>{q ? tc.noMatch : tc.noTeams}</p>}
        <div className={s.sectionHead}>
          <h3 className={s.sectionTitle}>{tc.directs}</h3>
        </div>
        {directs.map((c) => (
          <NavItem
            key={c.id}
            href={`/chat?c=${c.id}`}
            icon={<Avatar name={c.name} userId={c.peer?.id} online={c.peer?.online ?? false} small />}
            isActive={search.c === c.id}
            count={c.unread}
            countLabel={tc.unread}
            className={cx(c.unread > 0 && s.unreadItem, c.lastMessage && s.withPreview)}
          >
            <RowText c={c} selfId={me.userId} />
          </NavItem>
        ))}
        {directs.length === 0 && people.length === 0 && (
          <p className={s.navEmpty}>{q ? tc.noMatch : tc.noDirects}</p>
        )}
        {people.length > 0 && (
          <div className={s.people}>
            <h3 className={s.sectionTitle}>{tc.people}</h3>
            {people.map((m) => (
              <button key={m.id} type="button" className={s.personButton} onClick={() => startDirect(m.id)}>
                <Avatar name={nameOf(m)} userId={m.id} online={m.online} small />
                <span className={s.personName}>{nameOf(m)}</span>
              </button>
            ))}
          </div>
        )}
      </nav>
      <SelfMenu />
      {newTeam && (
        <TeamDialog
          members={members}
          onClose={() => setNewTeam(false)}
          onSaved={(id) => open(id)}
          selfId={me.userId}
        />
      )}
      {newDirect && (
        <DirectDialog
          members={members.filter((m) => m.id !== me.userId)}
          selfId={me.userId}
          onClose={() => setNewDirect(false)}
          onPick={(id) => {
            setNewDirect(false);
            startDirect(id);
          }}
        />
      )}
    </>
  );
}
