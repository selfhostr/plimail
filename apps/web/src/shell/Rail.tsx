import { IconCalendar, IconMail, NavItem } from '@plimail/ui';
import { lazy, Suspense, useState } from 'react';
import { useMe } from '../app/api.ts';
import { ProfileMenu } from '../pages/ProfileMenu.tsx';
import { useChatEnabled, useChatUnread, useDecorationsFeature } from '../screens/chat/me.ts';
import { IconChat } from '../screens/chat/navIcon.tsx';
import { tcs as tc } from '../screens/chat/shellStrings.ts';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import { AssistantButton } from './AssistantButton.tsx';
import s from './Rail.module.css';
import { RailTip } from './RailTip.tsx';

const ChatProfileMenu = lazy(() => import('../screens/chat/ChatProfileMenu.tsx'));
// Counts the day of use and tells of a new decoration; a chunk of its own, loaded once the user is known to be in an
// organisation.
const DecorationDirectory = lazy(() => import('../screens/chat/decorations/DecorationDirectory.tsx'));

export type AppId = 'mail' | 'calendar' | 'contacts' | 'chat' | 'settings';

/**
 * The rail at the far left of the window, always there whatever the width of the column beside it: the apps on top
 * (icons, their names in a tooltip), then the bell, the assistant and the profile at the foot. The contacts have no
 * icon: they are in the profile menu.
 */
export function Rail({ app }: { app: AppId }) {
  const me = useMe();
  // Discussions exist only for a user in an organisation (chat.me): anyone else sees nothing new.
  const chatOn = useChatEnabled();
  const unread = useChatUnread();
  const decorationsOn = useDecorationsFeature() !== null;
  const user = me.data?.user;
  // Kept here, above the swaps between the plain menu and the chat's: a click on the profile before the chat's
  // menu has loaded opens the menu that stands in, and the one that follows must come up open too.
  const [menuOpen, setMenuOpen] = useState(false);
  const name = user ? (user.displayName ?? user.username) : '';
  const profile = {
    name,
    label: t.profile,
    className: s.profile,
    avatarClass: s.avatar,
    color: user?.avatarColor,
    userId: user?.id,
    open: menuOpen,
    onOpenChange: setMenuOpen,
  };
  const chatLabel = unread > 0 ? `${tc.app}, ${tc.unreadTotal(unread)}` : tc.app;
  return (
    <nav aria-label={t.apps} className={s.rail} data-rail="">
      <RailTip label={t.mail}>
        <NavItem
          variant="app"
          href="/mail"
          aria-label={t.mail}
          icon={<IconMail />}
          isActive={app === 'mail'}
        />
      </RailTip>
      {chatOn && (
        <span className={s.withBadge}>
          <RailTip label={tc.app}>
            <NavItem
              variant="app"
              href="/chat"
              aria-label={chatLabel}
              icon={<IconChat />}
              isActive={app === 'chat'}
            />
          </RailTip>
          {unread > 0 && (
            <span className={s.badge} aria-hidden="true" data-chat-badge>
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </span>
      )}
      <RailTip label={t.calendar}>
        <NavItem
          variant="app"
          href="/calendar"
          aria-label={t.calendar}
          icon={<IconCalendar />}
          isActive={app === 'calendar'}
        />
      </RailTip>
      <span className={s.spacer} />
      <NotificationBell />
      <RailTip label={t.assistant}>
        <AssistantButton />
      </RailTip>
      <div className={s.who}>
        {/* On the Messagerie only, a user in an organisation sets their chat photo and presence here: the menu with
            them is loaded apart from the shell, the plain menu stands in until it is. No status anywhere else. */}
        {chatOn && app === 'chat' ? (
          <Suspense fallback={<ProfileMenu {...profile} />}>
            <ChatProfileMenu {...profile} />
          </Suspense>
        ) : (
          <ProfileMenu {...profile} />
        )}
      </div>
      {chatOn && decorationsOn && (
        <Suspense fallback={null}>
          <DecorationDirectory />
        </Suspense>
      )}
    </nav>
  );
}
