import { EmptyState } from '@plimail/ui';
import { type ComponentType, useState } from 'react';
import { Link } from 'react-aria-components';
import { useMe } from '../app/api.ts';
import { lazy } from '../app/lazyFile.tsx';
import { useChatMe } from '../screens/chat/me.ts';
import { tb } from '../screens/chat/moreStrings.ts';
import { Loading } from '../settings/kit/Kit.tsx';
import s from './Admin.module.css';
import { AuditSection } from './AuditSection.tsx';
import { BackupSection } from './BackupSection.tsx';
import { ChatSection } from './ChatSection.tsx';
import { EmailSection } from './EmailSection.tsx';
import { HealthSection } from './HealthSection.tsx';
import { UsersPage } from './person/UsersPage.tsx';
import { ServicesSection } from './ServicesSection.tsx';
import { SignupSection } from './SignupSection.tsx';
import { type AdminSectionId, mayOpen } from './sections.ts';
import { ad } from './strings.ts';

const content: Record<AdminSectionId, ComponentType<{ onForbidden: () => void }>> = {
  users: UsersPage,
  signup: SignupSection,
  chat: ChatSection,
  services: ServicesSection,
  email: EmailSection,
  bots: lazy(() => import('../screens/chat/BotAdmin.tsx').then((m) => ({ default: m.BotAdmin }))),
  health: HealthSection,
  backup: BackupSection,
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
 * One page of the administration, in the settings under its own title. The role comes from `auth.me`;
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
    <div className={s.page}>
      <Content onForbidden={() => setForbidden(true)} />
    </div>
  );
}
