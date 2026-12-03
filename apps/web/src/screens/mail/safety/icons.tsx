// Line icons of the safety signs, drawn like those of `../icons.tsx` (24 grid, round caps, 1.8 at 14 px).
import type { ReactNode } from 'react';

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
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

export function IconShieldCheck() {
  return (
    <Svg>
      <path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z" />
      <path d="m9 12 2 2 4-4" />
    </Svg>
  );
}

export function IconShieldAlert() {
  return (
    <Svg>
      <path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z" />
      <path d="M12 8v4" />
      <path d="M12 15.5h.01" />
    </Svg>
  );
}

export function IconRelay() {
  return (
    <Svg>
      <path d="M4 12h12" />
      <path d="m12 8 4 4-4 4" />
      <path d="M20 5v14" />
    </Svg>
  );
}

export function IconNewSender() {
  return (
    <Svg>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M4 20a6 6 0 0 1 12 0" />
      <path d="M19 8v6" />
      <path d="M16 11h6" />
    </Svg>
  );
}

export function IconExternal() {
  return (
    <Svg>
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </Svg>
  );
}

export function IconLock() {
  return (
    <Svg>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Svg>
  );
}

export function IconSignature() {
  return (
    <Svg>
      <path d="M4 19c2-3 3.5-9 6-9 2 0-1 7 1.5 7 1.4 0 2.2-2.2 3.5-2.2 1.2 0 1 2.2 2.6 2.2H20" />
    </Svg>
  );
}

export function IconAlert() {
  return (
    <Svg>
      <path d="M12 4 2.8 19.5a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5z" />
      <path d="M12 10v4" />
      <path d="M12 17.5h.01" />
    </Svg>
  );
}
