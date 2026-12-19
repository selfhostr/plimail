// The line icons of the "…" menu of an open message: one per entry, drawn like the rest (18 px, stroke 1.6).
import type { ReactNode } from 'react';

export type MenuIconName =
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'forwardEml'
  | 'read'
  | 'unread'
  | 'snooze'
  | 'move'
  | 'print'
  | 'printThread'
  | 'original'
  | 'unsubscribe'
  | 'pin'
  | 'mute'
  | 'category'
  | 'label'
  | 'rule'
  | 'block'
  | 'junk'
  | 'copyAddress'
  | 'copySubject'
  | 'download'
  | 'source'
  | 'bell'
  | 'vip'
  | 'trash';

const paths: Record<MenuIconName, ReactNode> = {
  label: (
    <>
      <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" />
      <circle cx="7.5" cy="7.5" r="1.2" />
    </>
  ),
  reply: <path d="M10 6 4 12l6 6M4 12h9a7 7 0 0 1 7 7v1" />,
  replyAll: <path d="M8 7 3 12l5 5M13 7l-5 5 5 5M8 12h6a6 6 0 0 1 6 6v1" />,
  forward: <path d="m14 6 6 6-6 6M20 12h-9a7 7 0 0 0-7 7v1" />,
  forwardEml: (
    <>
      <path d="m14 6 6 6-6 6M20 12h-9a7 7 0 0 0-7 7v1" />
      <path d="M4 4.5h5" />
    </>
  ),
  read: <path d="M4 9.5 12 4l8 5.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 9.5l8 5.5 8-5.5" />,
  unread: (
    <>
      <rect x="4" y="6" width="16" height="12" rx="2" />
      <path d="m4.5 7.5 7.5 6 7.5-6" />
    </>
  ),
  snooze: (
    <>
      <circle cx="12" cy="13" r="7" />
      <path d="M12 9.5V13l2.5 1.5M5 4.5 3.5 6M19 4.5 20.5 6" />
    </>
  ),
  move: (
    <path d="M3 7.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-8L10 5.5H4a1 1 0 0 0-1 1zM10 13.5h6m-2.5-2.5 2.5 2.5-2.5 2.5" />
  ),
  print: (
    <>
      <path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2" />
      <rect x="7" y="14" width="10" height="6" rx="1" />
    </>
  ),
  printThread: (
    <>
      <path d="M8 8V4h9v4M8 15H6a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-2" />
      <rect x="8" y="12" width="9" height="8" rx="1" />
      <path d="M10.5 15h4M10.5 17.5h4" />
    </>
  ),
  original: (
    <>
      <path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20z" />
      <path d="M13.5 3.5V8H18M9 13h6M9 16.5h4" />
    </>
  ),
  unsubscribe: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m9 9 6 6m0-6-6 6" />
    </>
  ),
  pin: <path d="M9 4h6l-1 5 3 3v1.5H7V12l3-3zM12 13.5V20" />,
  mute: (
    <>
      <path d="M6 16.5V11a6 6 0 0 1 9.5-4.9M18 11v5.5l1.5 1.5h-15L6 16.5M10 20.5h4M4 4l16 16" />
    </>
  ),
  category: (
    <>
      <path d="M4 12.5V5a1 1 0 0 1 1-1h7.5L20 11.5 12.5 19a1 1 0 0 1-1.4 0L4 12.5z" />
      <path d="M8.5 8.5h.01" />
    </>
  ),
  rule: <path d="M4 6h16M7 12h10M10 18h4" />,
  block: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m6.5 6.5 11 11" />
    </>
  ),
  junk: (
    <>
      <path d="M8.5 3.5h7L20.5 8.5v7L15.5 20.5h-7L3.5 15.5v-7z" />
      <path d="M12 8v5M12 16h.01" />
    </>
  ),
  copyAddress: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8" />
    </>
  ),
  copySubject: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" />
    </>
  ),
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  source: <path d="m9 8-5 4 5 4M15 8l5 4-5 4M13.5 5.5l-3 13" />,
  bell: <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4" />,
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6" />,
  vip: <path d="m12 4 2.4 5 5.4.7-4 3.7 1 5.4-4.8-2.7-4.8 2.7 1-5.4-4-3.7 5.4-.7z" />,
};

export function MenuIcon({ name }: { name: MenuIconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-menu-icon={name}
    >
      {paths[name]}
    </svg>
  );
}
