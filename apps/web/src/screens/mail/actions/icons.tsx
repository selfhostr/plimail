// Line icons of the second round of mail actions, drawn as the others (24 grid, 1.6 stroke).
import type { ReactNode } from 'react';

function Svg({ size = 14, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function IconPin({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M9 4h6l-1 6 3 3H7l3-3z" />
      <path d="M12 13v7" />
    </Svg>
  );
}

export function IconMuted({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M6 16V11a6 6 0 0 1 9-5.2M18 11v5l2 2H4l2-2" />
      <path d="M10 21h4" />
      <path d="M3 3l18 18" />
    </Svg>
  );
}

export function IconAttachment({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3L14.5 7" />
    </Svg>
  );
}
