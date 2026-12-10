// « Étiquettes » in the left column: one row per label, which lists that label's mail in every folder of
// every account. Messages dragged from the list onto a row get the label.
import { cx, NavItem } from '@plimail/ui';
import { useRouterState } from '@tanstack/react-router';
import type { CSSProperties } from 'react';
import sm from '../../../search/Smart.module.css';
import { useLabelDrop } from '../dnd.ts';
import f from '../FolderNav.module.css';
import c from './LabelChips.module.css';
import { type MailLabel, useLabels } from './labels.ts';
import { lb } from './strings.ts';

export const labelPath = (id: string) => `/mail/label/${encodeURIComponent(id)}`;

export function LabelsNav() {
  const labels = useLabels();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  if (!labels.data || labels.data.length === 0) return null;
  return (
    <section aria-label={lb.menu} className={sm.group}>
      <h2 className={sm.title}>{lb.menu}</h2>
      {labels.data.map((l) => (
        <LabelRow key={l.id} label={l} active={pathname === labelPath(l.id)} />
      ))}
    </section>
  );
}

function LabelRow({ label, active }: { label: MailLabel; active: boolean }) {
  const { isOver, dropProps } = useLabelDrop(label.id);
  return (
    <div className={cx(isOver && f.dropping)} data-label-nav={label.id}>
      <div className={f.drop} {...dropProps}>
        <NavItem
          href={labelPath(label.id)}
          isActive={active}
          icon={
            <span
              className={c.navDot}
              style={{ '--label': label.color } as CSSProperties}
              aria-hidden="true"
            />
          }
        >
          {label.name}
        </NavItem>
      </div>
    </div>
  );
}
