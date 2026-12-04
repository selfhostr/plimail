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

export function IconReplyAll() {
  return (
    <Svg>
      <path d="M7 17 2 12l5-5" />
      <path d="M12 17 7 12l5-5" />
      <path d="M7 12h8a6 6 0 0 1 6 6v1" />
    </Svg>
  );
}

export function IconForward() {
  return (
    <Svg>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9a5 5 0 0 0-5 5v5" />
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

export function IconMore({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Svg>
  );
}

export function IconContrast() {
  return (
    <Svg>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" />
    </Svg>
  );
}

export function IconReact() {
  return (
    <Svg>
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

/** The line from a thread to each of its messages: down, a rounded corner, then right. No arrowhead. */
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
      <path d="M5 0v12a6 6 0 0 0 6 6h8" />
    </svg>
  );
}

/** A check, for a selected row's square and the selection bar. */
export function IconCheck({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}

/** Move to a folder: a folder with an arrow in. */
export function IconMoveTo() {
  return (
    <Svg>
      <path d="M3 6h6l2 2h10v11H3z" />
      <path d="M9 13.5h7M13 10.5l3 3-3 3" />
    </Svg>
  );
}

/** "Plus tard": a clock, as on the compose screen's button. */
export function IconClock({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </Svg>
  );
}

/** An opened envelope: mark as read. */
export function IconMailOpen() {
  return (
    <Svg>
      <path d="M3 10 12 4l9 6v9H3z" />
      <path d="m3 10 9 6 9-6" />
    </Svg>
  );
}

/** Scheduled sends: the paper plane with a clock. */
export function IconScheduled() {
  return (
    <Svg>
      <path d="M4 12 20 4l-4 9" />
      <path d="M4 12l7 1 1 7" />
      <circle cx="17.5" cy="17.5" r="3.5" />
      <path d="M17.5 16v1.6l1 .8" />
    </Svg>
  );
}

/** "Always for this sender": an at sign. */
export function IconAt({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="3.6" />
      <path d="M15.6 12v1.5a2.5 2.5 0 0 0 5 0V12a8.6 8.6 0 1 0-3.4 6.9" />
    </Svg>
  );
}

/** "Always for this domain": a globe. */
export function IconGlobe({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.4 2.4 3.6 5.4 3.6 9s-1.2 6.6-3.6 9c-2.4-2.4-3.6-5.4-3.6-9S9.6 5.4 12 3Z" />
    </Svg>
  );
}

/** The image of an attachment preview, and "show images". */
export function IconImage({ size = 'md' }: Props) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m4 18 5-5 4 4 3-3 4 4" />
    </Svg>
  );
}
