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
      strokeWidth={size < 16 ? 1.8 : 1.5}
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
  <Svg>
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

/** The emoji button: a smiling face. */
export const IconSmile = () => (
  <Svg>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
  </Svg>
);

/** Correct with the assistant: a sparkle (the one of the mail composer). */
export const IconSparkle = () => (
  <Svg>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
  </Svg>
);

/** Reply: an arrow turning back. */
export const IconReply = () => (
  <Svg>
    <path d="M9 7 4 12l5 5" />
    <path d="M4 12h10a6 6 0 0 1 6 6v1" />
  </Svg>
);

/** More: three dots. */
export const IconMore = () => (
  <Svg>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </Svg>
);

/** Edit: a pencil. */
export const IconEdit = () => (
  <Svg>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
    <path d="m13.5 6.5 4 4" />
  </Svg>
);

/** A microphone: record a voice note. */
export const IconMic = () => (
  <Svg>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </Svg>
);

/** Play: a filled triangle, like the stop and pause marks below. */
export const IconPlay = () => (
  <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
  </svg>
);

export const IconPause = () => (
  <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" aria-hidden="true" focusable="false">
    <rect x="6.5" y="5" width="4" height="14" rx="1" />
    <rect x="13.5" y="5" width="4" height="14" rx="1" />
  </svg>
);

export const IconStop = () => (
  <svg viewBox="0 0 24 24" width={16} height={16} fill="currentColor" aria-hidden="true" focusable="false">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);
