import type { ReactElement } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import s from './Rail.module.css';

/** The name of an icon of the rail, in a small tooltip to its right on hover and on keyboard focus. */
export function RailTip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <TooltipTrigger delay={400} closeDelay={0}>
      {children}
      {/* Inside the rail, which is a landmark (axe `region`) and clips nothing: `main` would cut off what sticks out of it. */}
      <Tooltip
        placement="end"
        offset={10}
        className={s.tip}
        UNSTABLE_portalContainer={document.querySelector<HTMLElement>('[data-rail]') ?? undefined}
      >
        {label}
      </Tooltip>
    </TooltipTrigger>
  );
}
