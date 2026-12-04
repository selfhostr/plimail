// The dot beside each account in the left column: green, orange or red, with the same state in words as a
// tooltip (on hover and on keyboard focus) and as the description of the account's button.
import { cx } from '@plimail/ui';
import type { ReactElement } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import type { AccountHealth, Level } from './health.ts';
import s from './SyncStatus.module.css';

const dotClass: Record<Level, string | undefined> = {
  ok: s.ok,
  warn: s.warn,
  error: s.error,
  off: s.off,
};

export function SyncDot({ level, className, title }: { level: Level; className?: string; title?: string }) {
  return (
    <span
      aria-hidden="true"
      title={title}
      data-level={level}
      className={cx(s.dot, dotClass[level], className)}
    />
  );
}

/** Wraps the account's button: the tooltip says what its dot means. */
export function HealthTooltip({ health, children }: { health: AccountHealth; children: ReactElement }) {
  return (
    <TooltipTrigger delay={400} closeDelay={0}>
      {children}
      {/* Inside the page's `main` landmark, as everything on the page must be (axe `region`). */}
      <Tooltip
        placement="end"
        offset={8}
        className={s.tooltip}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <SyncDot level={health.level} />
        {health.label}
      </Tooltip>
    </TooltipTrigger>
  );
}
