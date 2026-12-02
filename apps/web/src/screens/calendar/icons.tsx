import type { ReactNode } from 'react';

// Drawn in docs/design/Agenda.dc.html; the ui package's chevrons are the Main mockup's.
function Svg({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 14 ? 1.8 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function Prev({ size = 18 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <path d="m14 7-5 5 5 5" />
    </Svg>
  );
}

export function Next({ size = 18 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <path d="m10 7 5 5-5 5" />
    </Svg>
  );
}

export function Search() {
  return (
    <Svg size={18}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </Svg>
  );
}

export function Pin() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0 }}
    >
      <path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z" />
      <circle cx="12" cy="10" r="2.2" />
    </svg>
  );
}
