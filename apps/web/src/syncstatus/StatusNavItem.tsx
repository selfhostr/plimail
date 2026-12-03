import { NavItem } from '@plimail/ui';
import { useRouterState } from '@tanstack/react-router';
import { ts } from './strings.ts';

function IconPulse() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 12h4l3-7 4 14 3-7h4" />
    </svg>
  );
}

/** The entry of the status page in the settings column, after the sections. */
export function StatusNavItem() {
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  return (
    <NavItem href="/status" icon={<IconPulse />} isActive={pathname === '/status'}>
      {ts.nav}
    </NavItem>
  );
}
