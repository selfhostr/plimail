import type { ReactNode } from 'react';
import styles from './Badge.module.css';
import { cx } from './Button.tsx';

export type BadgeProps =
  /**
   * A count beside a label (unread mail): small text in the colour of its row. `label` is what assistive
   * tech reads instead of the bare number ("3 non lus"). Browsers separate it from the row's text with a
   * space because it is positioned; jsdom, which lays nothing out, does not.
   */
  | { kind?: 'count'; children: ReactNode; label?: string; className?: string }
  /** A status chip: always an icon plus a word, never colour alone. */
  | {
      kind: 'plate';
      tone: 'neutral' | 'signal' | 'advisory' | 'warning';
      icon: ReactNode;
      children: ReactNode;
      className?: string;
    };

export function Badge(props: BadgeProps) {
  if (props.kind === 'plate') {
    return (
      <span className={cx(styles.plate, styles[props.tone], props.className)}>
        {props.icon}
        {props.children}
      </span>
    );
  }
  return (
    <>
      <span aria-hidden={props.label ? true : undefined} className={cx(styles.count, props.className)}>
        {props.children}
      </span>
      {props.label ? <span className={styles.srOnly}>{props.label}</span> : null}
    </>
  );
}
