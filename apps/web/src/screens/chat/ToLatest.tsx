import { cx, IconChevronDown } from '@plimail/ui';
import s from './Chat.module.css';

/** The round arrow above the field that brings the view back to the newest message or post, with how many came meanwhile. */
export function ToLatest(props: { label: string; count: number; onPress: () => void }) {
  return (
    <button
      type="button"
      className={cx(s.toLatest, props.count > 0 && s.toLatestCount)}
      aria-label={props.count > 0 ? `${props.label} (${props.count})` : props.label}
      onClick={props.onPress}
    >
      {props.count > 0 && <span className={s.toLatestN}>{props.count > 99 ? '99+' : props.count}</span>}
      <IconChevronDown size="md" />
    </button>
  );
}
