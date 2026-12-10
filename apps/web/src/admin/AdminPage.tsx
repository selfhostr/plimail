import { EmptyState } from '@plimail/ui';
import { type ComponentType, useState } from 'react';
import { Link } from 'react-aria-components';
import { useMe } from '../app/api.ts';
import fields from '../settings/Fields.module.css';
import { Loading } from '../settings/kit/Kit.tsx';
import page from '../settings/SettingsPage.module.css';
import s from './Admin.module.css';
import { AiSection } from './AiSection.tsx';
import { AuditSection } from './AuditSection.tsx';
import { BackupSection } from './BackupSection.tsx';
import { EmailSection } from './EmailSection.tsx';
import { HealthSection } from './HealthSection.tsx';
import { SignupSection } from './SignupSection.tsx';
import { type AdminSectionId, ad } from './strings.ts';
import { UsersSection } from './UsersSection.tsx';

const content: Record<AdminSectionId, ComponentType<{ onForbidden: () => void }>> = {
  users: UsersSection,
  backup: BackupSection,
  ai: AiSection,
  signup: SignupSection,
  email: EmailSection,
  health: HealthSection,
  audit: AuditSection,
};

/** « Accès réservé »: a non-admin who opens `/admin`, or an admin the server no longer treats as one. */
export function AccessDenied() {
  return (
    <div className={s.denied}>
      <EmptyState
        level={1}
        title={ad.denied.title}
        description={ad.denied.body}
        action={
          <Link href="/mail" className={s.deniedLink}>
            {ad.denied.back}
          </Link>
        }
      />
    </div>
  );
}

/**
 * One section of the administration as a full page, like Réglages. The role comes from `auth.me`; the server
 * checks it again on every admin route, and a 403 from any of them (a demoted admin) shows the same page.
 */
export function AdminPage({ section }: { section: AdminSectionId }) {
  const me = useMe();
  const [forbidden, setForbidden] = useState(false);
  if (!me.data) return <Loading />;
  if (!me.data.user.isAdmin || forbidden) return <AccessDenied />;
  const Content = content[section];
  return (
    <div className={page.scroll}>
      <div className={page.column}>
        <h1 className={page.title}>{ad.sections[section]}</h1>
        <p className={page.sub}>{ad.hints[section]}</p>
        <div className={fields.page}>
          <Content onForbidden={() => setForbidden(true)} />
        </div>
      </div>
    </div>
  );
}
