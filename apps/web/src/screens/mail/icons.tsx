// Icons of the mail screen that `packages/ui` does not have yet, drawn as in docs/design/Main.dc.html.
// To be promoted to `packages/ui` with the next primitives PR.
import type { ReactNode } from 'react';

type Props = { size?: 'md' | 'sm' };

function Svg({ size = 'md', children }: Props & { children: ReactNode }) {
  const px = size === 'md' ? 18 : 14;
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 'md' ? 1.6 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function IconReply() {
  return (
    <Svg>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h11a5 5 0 0 1 5 5v5" />
    </Svg>
  );
}

export function IconSparkle() {
  return (
    <Svg>
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </Svg>
  );
}

export function IconMore() {
  return (
    <Svg>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Svg>
  );
}

export function IconContrast() {
  return (
    <Svg size="sm">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" />
    </Svg>
  );
}

export function IconReact() {
  return (
    <Svg size="sm">
      <circle cx="11" cy="12" r="8" />
      <path d="M8 14c.8 1.2 1.8 1.8 3 1.8s2.2-.6 3-1.8M8.5 9.5h.01M13.5 9.5h.01M19 3v4M17 5h4" />
    </Svg>
  );
}

/** The sender square when there is no favicon: 18 px, stroke 1.8, round caps only. */
export function IconPerson() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="9" r="3.6" />
      <path d="M5 20c1.3-3.6 3.9-5.4 7-5.4s5.7 1.8 7 5.4" />
    </svg>
  );
}

/** The thread toggle: a bare chevron, 12 px, stroke 2.2. */
export function IconThreadChevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={open ? 'm7 10 5 5 5-5' : 'm10 7 5 5-5 5'} />
    </svg>
  );
}

/** The arrow from a thread to each of its messages: down, then right. */
export function ThreadConnector({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 32"
      width={20}
      height={32}
      fill="none"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M4 0v18h14" />
      <path d="m14 14 4 4-4 4" />
    </svg>
  );
}
