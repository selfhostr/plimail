import type { ReactNode } from 'react';

// Drawn in apps/web/e2e/mockups/Agenda.dc.html; the ui package's chevrons are the Main mockup's.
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

export function Pin({ size = 12 }: { size?: 12 | 16 }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 12 ? 2 : 1.8}
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0 }}
    >
      <path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z" />
      <circle cx="12" cy="10" r="2.2" />
    </svg>
  );
}

export function More({ size = 14 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <circle cx="6" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="18" cy="12" r="1" />
    </Svg>
  );
}

export function Plus({ size = 14 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function List({ size = 18 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
    </Svg>
  );
}

export function Printer({ size = 18 }: { size?: 14 | 18 }) {
  return (
    <Svg size={size}>
      <path d="M7 9V4h10v5M7 17H5v-6h14v6h-2M7 14h10v6H7z" />
    </Svg>
  );
}

export function Clock() {
  return (
    <Svg size={16}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </Svg>
  );
}

export function People() {
  return (
    <Svg size={16}>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3 19.5c.8-3.5 3-5.2 6-5.2s5.2 1.7 6 5.2M15.5 5.5a3.2 3.2 0 0 1 0 6M17.5 14.8c1.9.7 3 2.3 3.5 4.7" />
    </Svg>
  );
}

export function Video() {
  return (
    <Svg size={18}>
      <rect x="3" y="6" width="12" height="12" rx="2" />
      <path d="m15 10 6-3v10l-6-3" />
    </Svg>
  );
}

export function Notes() {
  return (
    <Svg size={18}>
      <path d="M4 7h16M4 12h16M4 17h10" />
    </Svg>
  );
}
