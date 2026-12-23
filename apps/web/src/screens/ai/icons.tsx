// The icons of the Assistant panel, in the style of `packages/ui`: 24 grid, round caps, `currentColor`, decorative.
import type { ReactNode } from 'react';

type Props = { size?: 'md' | 'sm' };

function Svg({ size = 'md', stroke, children }: Props & { stroke?: number; children: ReactNode }) {
  const px = size === 'md' ? 18 : 14;
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke ?? (size === 'md' ? 1.6 : 1.8)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** A clock with its arrow back: the saved conversations. */
export const IconHistory = () => (
  <Svg>
    <path d="M4.5 9A8 8 0 1 1 4 12" />
    <path d="M4 5v4h4M12 8v4.5l3 1.8" />
  </Svg>
);

/** An arrow pointing up: the send button of a chat field. */
export const IconSend = () => (
  <Svg stroke={2}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Svg>
);

/** A filled square: stops an answer being written. */
export const IconStop = () => (
  <Svg>
    <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconSummary = () => (
  <Svg>
    <path d="M4 6h16M4 11h16M4 16h9" />
  </Svg>
);

export const IconReply = ({ size }: Props) => (
  <Svg size={size}>
    <path d="M9 7 4 12l5 5" />
    <path d="M4 12h10a6 6 0 0 1 6 6v1" />
  </Svg>
);

export const IconChecklist = () => (
  <Svg>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" />
  </Svg>
);

export const IconTranslate = () => (
  <Svg>
    <path d="M4 6h9M8.5 4v2M11 6c-.8 4-3.2 6.5-6.5 8M6.5 9.5c1.2 2.2 3 3.7 5.5 4.5" />
    <path d="m12.5 20 4-9 4 9M14 17h5" />
  </Svg>
);

export const IconCopy = () => (
  <Svg>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
  </Svg>
);

export const IconCheck = () => (
  <Svg>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
