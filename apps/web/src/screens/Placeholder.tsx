import { EmptyState } from '@plimail/ui';
import type { ReactNode } from 'react';
import { t } from '../strings.ts';
import s from './Placeholder.module.css';

/** A screen that later milestones fill in. */
export function Placeholder({ title, icon }: { title: string; icon: ReactNode }) {
  return (
    <div className={s.page}>
      <EmptyState level={1} icon={icon} title={title} description={t.comingSoon} />
    </div>
  );
}
