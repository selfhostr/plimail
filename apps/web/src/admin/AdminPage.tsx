import { EmptyState } from '@plimail/ui';
import { type ComponentType, lazy, useState } from 'react';
import { Link } from 'react-aria-components';
import { useMe } from '../app/api.ts';
import { useChatMe } from '../screens/chat/me.ts';
import { tb } from '../screens/chat/moreStrings.ts';
import { Loading } from '../settings/kit/Kit.tsx';
import page from '../settings/SettingsPage.module.css';
import s from './Admin.module.css';
import { AiSection } from './AiSection.tsx';
import { AuditSection } from './AuditSection.tsx';
import { BackupSection } from './BackupSection.tsx';
import { ChatSection } from './ChatSection.tsx';
import { EmailSection } from './EmailSection.tsx';
import { HealthSection } from './HealthSection.tsx';
import { SignupSection } from './SignupSection.tsx';
import { mayOpen } from './sections.ts';
import { type AdminSectionId, ad } from './strings.ts';
import { UsersSection } from './UsersSection.tsx';

const content: Record<AdminSectionId, ComponentType<{ onForbidden: () => void }>> = {
  users: UsersSection,
  backup: BackupSection,
  ai: AiSection,
  chat: ChatSection,
  bots: lazy(() => import('../screens/chat/BotAdmin.tsx').then((m) => ({ default: m.BotAdmin }))),
  signup: SignupSection,
  email: EmailSection,
  health: HealthSection,
  audit: AuditSection,
};

/** « Accès réservé »: a non-admin on a page of the administration, or an admin the server no longer treats as one. */
export function AccessDenied({ why = ad.denied.body }: { why?: string }) {
  return (
    <div className={s.denied}>
      <EmptyState
        level={2}
        title={ad.denied.title}
        description={why}
        action={
          <Link href="/settings/general" className={s.deniedLink}>
            {ad.denied.back}
          </Link>
        }
      />
    </div>
  );
}

/**
 * One page of the administration, in the settings window under its own title. The role comes from `auth.me`;
 * the server checks it again on every admin route, and a 403 from any of them (a demoted admin) shows « Accès
 * réservé » instead.
 */
export function AdminPage({ section }: { section: AdminSectionId }) {
  const me = useMe();
  const [forbidden, setForbidden] = useState(false);
  const chat = useChatMe();
  const bots = section === 'bots';
  if (!me.data || (bots && chat.isPending)) return <Loading />;
  if (!mayOpen(section, me.data.user.isAdmin, chat.data?.role) || forbidden)
    return <AccessDenied {...(bots && { why: tb.errors.chat_admin_required })} />;
  const Content = content[section];
  return (
    <>
      <p className={page.partSub}>{ad.hints[section]}</p>
      <Content onForbidden={() => setForbidden(true)} />
    </>
  );
}
