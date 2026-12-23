import { EmptyState } from '@plimail/ui';
import { type ComponentType, useState } from 'react';
import { Link } from 'react-aria-components';
import { useMe } from '../app/api.ts';
import { Loading } from '../settings/kit/Kit.tsx';
import s from './Admin.module.css';
import { AuditSection } from './AuditSection.tsx';
import { BackupSection } from './BackupSection.tsx';
import { ChatSection } from './ChatSection.tsx';
import { EmailSection } from './EmailSection.tsx';
import { HealthSection } from './HealthSection.tsx';
import { ServicesSection } from './ServicesSection.tsx';
import { SignupSection } from './SignupSection.tsx';
import type { AdminSectionId } from './sections.ts';
import { ad } from './strings.ts';
import { UsersSection } from './UsersSection.tsx';

const content: Record<AdminSectionId, ComponentType<{ onForbidden: () => void }>> = {
  users: UsersSection,
  signup: SignupSection,
  chat: ChatSection,
  services: ServicesSection,
  email: EmailSection,
  health: HealthSection,
  backup: BackupSection,
  audit: AuditSection,
};

/** « Accès réservé »: a non-admin on a page of the administration, or an admin the server no longer treats as one. */
export function AccessDenied() {
  return (
    <div className={s.denied}>
      <EmptyState
        level={2}
        title={ad.denied.title}
        description={ad.denied.body}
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
  if (!me.data) return <Loading />;
  if (!me.data.user.isAdmin || forbidden) return <AccessDenied />;
  const Content = content[section];
  return (
    <div className={s.page}>
      <Content onForbidden={() => setForbidden(true)} />
    </div>
  );
}
