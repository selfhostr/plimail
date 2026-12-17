// Icons of the team chat that `packages/ui` does not have; same grid and stroke as its icons.
import type { ReactNode } from 'react';

function Svg({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={size < 16 ? 1.8 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Two speech bubbles: the Discussions app. */
export const IconChat = () => (
  <Svg>
    <path d="M4 5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
    <path d="M19 9h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1v3l-4-3h-4" />
  </Svg>
);

/** A team: `#`. */
export const IconHash = () => (
  <Svg>
    <path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16" />
  </Svg>
);

/** Send. */
export const IconSend = () => (
  <Svg>
    <path d="M4 12 20 4l-6 16-3-7z" />
    <path d="m11 13 9-9" />
  </Svg>
);

/** Copy. */
export const IconCopy = () => (
  <Svg size={14}>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
  </Svg>
);

/** Settings of the open conversation (the right column). */
export const IconPeople = () => (
  <Svg>
    <circle cx="9" cy="8" r="3" />
    <path d="M3 19c0-3 3-5 6-5s6 2 6 5" />
    <path d="M16 5a3 3 0 0 1 0 6M18 14c2 .6 3 2.4 3 5" />
  </Svg>
);

/** Attach a file. */
export const IconPaperclip = () => (
  <Svg>
    <path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L14.5 7" />
  </Svg>
);

/** A GIF: the three letters in a rounded frame. */
export const IconGif = () => (
  <Svg>
    <rect x="3" y="6" width="18" height="12" rx="2.5" />
    <path d="M10 10.5H8.8a1.3 1.3 0 0 0-1.3 1.3v.4a1.3 1.3 0 0 0 1.3 1.3H10v-1M12.5 10v4M15 14v-4h2" />
  </Svg>
);

/** Add a reaction: a smiling face with a plus. */
export const IconReact = () => (
  <Svg size={16}>
    <path d="M20 12a8 8 0 1 1-4.5-7.2" />
    <path d="M8.5 14a4 4 0 0 0 6.5 0M9 9.5h.01M14 9.5h.01M19 3v5M16.5 5.5h5" />
  </Svg>
);

/** A file that is not an image. */
export const IconFile = () => (
  <Svg>
    <path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
    <path d="M14 3v5h5" />
  </Svg>
);
