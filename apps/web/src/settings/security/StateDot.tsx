import { Focusable, Tooltip, TooltipTrigger } from 'react-aria-components';
import s from './Security.module.css';

export type DotTone = 'ok' | 'warn' | 'bad' | 'muted';

/** A state as a coloured dot; the words are its accessible name and the tooltip on hover or keyboard focus. */
export function StateDot({ tone, label }: { tone: DotTone; label: string }) {
  return (
    <TooltipTrigger delay={150} closeDelay={0}>
      <Focusable>
        <span role="img" aria-label={label} tabIndex={0} className={`${s.dot} ${s[tone]}`} />
      </Focusable>
      <Tooltip placement="top" offset={6} className={s.tip}>
        {label}
      </Tooltip>
    </TooltipTrigger>
  );
}
