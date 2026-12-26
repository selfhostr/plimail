import type { ReactElement } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import s from './Rail.module.css';

/** The name of an icon of the rail, in a small tooltip to its right on hover and on keyboard focus. */
export function RailTip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <TooltipTrigger delay={400} closeDelay={0}>
      {children}
      {/* On the page itself, over everything: `main` would cut off what sticks out of it, and the rail is under the
          column that opens over a narrow window. */}
      <Tooltip placement="end" offset={10} className={s.tip}>
        {label}
      </Tooltip>
    </TooltipTrigger>
  );
}
