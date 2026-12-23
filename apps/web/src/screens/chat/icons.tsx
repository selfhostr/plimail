// Icons of the team chat that `packages/ui` does not have; same grid and stroke as its icons.
import { IconChat, Svg } from './navIcon.tsx';

export { IconChat };

/** A team: `#`. */
export const IconHash = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16" />
  </Svg>
);

/** A posts channel: a bubble with lines of text, as a forum. */
export const IconPosts = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M5 4h14a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7l-4.5 3.5V17H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
    <path d="M8 8.5h8M8 12.5h5" />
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
export const IconEdit = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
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

/** A voice room: a speaker with waves. */
export const IconRoom = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M4 10v4h3.5l4.5 3.5v-11L7.5 10z" />
    <path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10" />
  </Svg>
);

/** A padlock: a room for its members. */
export const IconLock = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);

/** A microphone crossed out. */
export const IconMicOff = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M9 9v2a3 3 0 0 0 5 2.2M15 10.5V6a3 3 0 0 0-5.7-1.3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 10.3 5.3M18.5 11.5a6.4 6.4 0 0 1-.6 2.7M12 18v3M4 4l16 16" />
  </Svg>
);

/** Headphones, and headphones crossed out. */
export const IconHeadphones = ({ off = false, size }: { off?: boolean; size?: number }) => (
  <Svg size={size}>
    <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
    <rect x="3.5" y="14" width="4" height="6" rx="1.5" />
    <rect x="16.5" y="14" width="4" height="6" rx="1.5" />
    {off && <path d="M4 4l16 16" />}
  </Svg>
);

/** A screen. */
export const IconScreen = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </Svg>
);

/** A camera; crossed out when it is off. */
export const IconCamera = ({ off = false, size = 18 }: { off?: boolean; size?: number }) => (
  <Svg size={size}>
    <rect x="3" y="6" width="12" height="12" rx="2" />
    <path d="M15 11l6-3.5v9L15 13" />
    {off && <path d="M4 3l16 18" />}
  </Svg>
);

/** Hang up: a handset turned down. */
export const IconHangup = () => (
  <Svg>
    <path d="M3 14c2-3.5 16-3.5 18 0l-1.5 2.2-3.5-1v-2.2c-2-.7-6-.7-8 0v2.2l-3.5 1z" />
  </Svg>
);

/** Full screen. */
export const IconFullscreen = ({ exit = false }: { exit?: boolean }) => (
  <Svg>
    {exit ? (
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    ) : (
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    )}
  </Svg>
);

/** A bot: a head with an antenna and two eyes. */
export const IconBot = ({ size }: { size?: number } = {}) => (
  <Svg {...(size ? { size } : {})}>
    <rect x="5" y="8" width="14" height="11" rx="3" />
    <path d="M12 8V5M10 4h4" />
    <path d="M9.5 13v1M14.5 13v1" />
  </Svg>
);

/** One speech bubble: write to someone. */
export const IconMessage = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
  </Svg>
);

/** Two sliders: the microphone and the speakers of a call. */
export const IconSliders = () => (
  <Svg>
    <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
    <circle cx="16" cy="7" r="2.5" />
    <circle cx="8" cy="17" r="2.5" />
  </Svg>
);

/** A bell: the notifications. */
export const IconBell = () => (
  <Svg>
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" />
  </Svg>
);

/** A bell struck through: muted. */
export const IconBellOff = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M8.2 4.9A6 6 0 0 1 18 8c0 3 .5 5 1.2 6.2M6.2 7.2 6 8c0 7-3 8-3 8h13M10 20a2 2 0 0 0 4 0M4 3l16 17" />
  </Svg>
);

/** An eye struck through: off the list. */
export const IconHide = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M9.9 5.2A9 9 0 0 1 12 5c6 0 9 7 9 7a15 15 0 0 1-2.4 3.4M6.3 6.7A15 15 0 0 0 3 12s3 7 9 7a8.5 8.5 0 0 0 4.5-1.3M10 10a2.9 2.9 0 0 0 4 4M4 3l16 17" />
  </Svg>
);

/** A door and an arrow out of it: take someone out of a room. */
export const IconOut = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M10 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M14 8l4 4-4 4M18 12H9" />
  </Svg>
);

/** Read: a check. */
export const IconCheck = ({ size = 18 }: { size?: number }) => (
  <Svg size={size}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);

/** A question mark in a circle: the help. */
export const IconHelp = () => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01" />
  </Svg>
);

/** Replies to a post: a small bubble. */
export const IconReplies = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M5 4h14a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7l-4.5 3.5V17H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
  </Svg>
);
