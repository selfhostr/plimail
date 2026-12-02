import type { ReactNode } from 'react';
import { Link, type LinkProps } from 'react-aria-components';
import { Badge } from './Badge.tsx';
import { cx } from './Button.tsx';
import styles from './NavItem.module.css';

type Common = Omit<LinkProps, 'className' | 'children' | 'href'> & {
  href: string;
  icon?: ReactNode;
  /** The current page: highlighted and announced with `aria-current="page"`. */
  isActive?: boolean;
  className?: string;
};

export type NavItemProps =
  | (Common & {
      variant?: 'item';
      children: ReactNode;
      count?: number | null;
      /** Spoken instead of the bare count, e.g. "3 non lus". */
      countLabel?: (count: number) => string;
    })
  | (Common & { variant: 'app'; 'aria-label': string; children?: never; count?: never; countLabel?: never });

/** A link in a navigation list: a folder, a view, or (variant `app`) one of the app switcher icons. */
export function NavItem(props: NavItemProps) {
  const { icon, isActive, className, variant = 'item', count, countLabel, children, ...rest } = props;
  return (
    <Link
      {...rest}
      aria-current={isActive ? 'page' : undefined}
      className={cx(styles.item, variant === 'app' && styles.app, isActive && styles.active, className)}
    >
      {icon}
      {variant === 'item' && (
        <>
          <span className={styles.label}>{children}</span>
          {count ? <Badge label={countLabel ? countLabel(count) : String(count)}>{count}</Badge> : null}
        </>
      )}
    </Link>
  );
}
