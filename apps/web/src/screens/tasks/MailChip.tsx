import { Link } from 'react-aria-components';
import { t } from '../../strings.ts';
import { useOriginMail } from '../mail/originMail.ts';
import s from './TasksPage.module.css';

/** The chip that opens the mail a task came from. Its label is the mail's subject once it is known. */
export function MailChip({ messageId, className }: { messageId: string; className?: string }) {
  const mail = useOriginMail(messageId);
  const found = mail.data;
  const label = found?.subject || t.tasksScreen.mailChip;
  const href = found
    ? `/mail/${encodeURIComponent(found.accountId)}/${encodeURIComponent(found.folder)}?m=${encodeURIComponent(found.id)}`
    : `/mail?messageId=${encodeURIComponent(messageId)}`;
  return (
    <Link href={href} className={className ?? s.mailChip} aria-label={t.tasksScreen.openMail(label)}>
      <svg className={s.chipIcon} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </svg>
      {label}
    </Link>
  );
}
