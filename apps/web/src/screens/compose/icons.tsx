// Icons of docs/design/Ecrire.dc.html that `packages/ui` does not have yet (to be promoted there), in the
// same style: 24 grid, round caps, `currentColor`, decorative. `md` is the mockup's `.ico`, `sm` its `.sico`.
import type { ReactNode } from 'react';

function Svg({ size, children }: { size: 'md' | 'sm' | 'x'; children: ReactNode }) {
  const px = size === 'md' ? 18 : size === 'sm' ? 14 : 12;
  const stroke = size === 'md' ? 1.6 : size === 'sm' ? 1.8 : 2;
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const IconSparkle = () => (
  <Svg size="md">
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
  </Svg>
);

export const IconPaperclip = () => (
  <Svg size="md">
    <path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7" />
  </Svg>
);

export const IconPopOut = () => (
  <Svg size="md">
    <path d="M14 4h6v6M20 4l-8 8M18 14v5H5V6h5" />
  </Svg>
);

export const IconLink = () => (
  <Svg size="sm">
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Svg>
);

export const IconList = () => (
  <Svg size="sm">
    <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
  </Svg>
);

export const IconQuote = () => (
  <Svg size="sm">
    <path d="M5 6v12M10 8h9M10 12h9M10 16h6" />
  </Svg>
);

export const IconClock = () => (
  <Svg size="sm">
    <circle cx="12" cy="12" r="8" />
    <path d="M12 8v4l3 2" />
  </Svg>
);

/** The small cross of a chip (12 px, stroke 2). */
export const IconChipClose = () => (
  <Svg size="x">
    <path d="M7 7l10 10M17 7 7 17" />
  </Svg>
);

export const IconChevronDown = () => (
  <Svg size="sm">
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const IconChevronRight = () => (
  <Svg size="sm">
    <path d="m9 6 6 6-6 6" />
  </Svg>
);

export const IconMinimize = () => (
  <Svg size="sm">
    <path d="M5 19h14" />
  </Svg>
);

export const IconMaximize = () => (
  <Svg size="sm">
    <rect x="5" y="5" width="14" height="14" rx="2" />
  </Svg>
);

export const IconRestore = () => (
  <Svg size="sm">
    <path d="M9 5h8a2 2 0 0 1 2 2v8M5 9h10a0 0 0 0 1 0 0v8a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" />
  </Svg>
);

export const IconChevronUp = () => (
  <Svg size="sm">
    <path d="m6 15 6-6 6 6" />
  </Svg>
);

export const IconUnderline = () => (
  <Svg size="sm">
    <path d="M7 5v6a5 5 0 0 0 10 0V5M5 20h14" />
  </Svg>
);

export const IconOrderedList = () => (
  <Svg size="sm">
    <path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v4M4 13.5c0-1 2.5-1 2.5 0 0 1-2.5 1.5-2.5 2.5h2.5M4 19.5h2l-1 1.2a1 1 0 1 1-1 1" />
  </Svg>
);

export const IconColor = () => (
  <Svg size="sm">
    <path d="m6 17 6-12 6 12M8.5 12h7" />
    <path d="M5 21h14" />
  </Svg>
);

export const IconEmoji = () => (
  <Svg size="sm">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
  </Svg>
);

/** The options of a message (priority, read receipt): a flag on a pole. */
export const IconFlag = () => (
  <Svg size="md">
    <path d="M6 21V4" />
    <path d="M6 5h11l-2 4 2 4H6" />
  </Svg>
);

/** The reply templates: a page with lines. */
export const IconTemplate = () => (
  <Svg size="md">
    <path d="M7 3h7l4 4v14H7z" />
    <path d="M14 3v4h4" />
    <path d="M10 12h5M10 16h5" />
  </Svg>
);
