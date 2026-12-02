import { EmptyState } from '@plimail/ui';
import { Link } from 'react-aria-components';
import { IconHelp } from './icons.tsx';
import s from './Pages.module.css';
import { p } from './strings.ts';

export function NotFound() {
  return (
    <div className={s.fail}>
      <EmptyState
        level={1}
        icon={<IconHelp />}
        title={p.notFound.title}
        description={p.notFound.description}
      />
      <Link href="/mail" className={`${s.linkButton} ${s.primary}`}>
        {p.backToMail}
      </Link>
    </div>
  );
}
