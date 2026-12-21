// The line icons of a folder's menu, one per entry, drawn like the message menu's (18 px, stroke 1.6).
import type { ReactNode } from 'react';

export type FolderIconName =
  | 'favorite'
  | 'unfavorite'
  | 'newFolder'
  | 'rename'
  | 'move'
  | 'up'
  | 'down'
  | 'read'
  | 'empty'
  | 'delete'
  | 'hide'
  | 'show'
  | 'notifyOff'
  | 'notifyOn';

const FOLDER = 'M3 7.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-8L10 5.5H4a1 1 0 0 0-1 1z';
const STAR = 'm12 4 2.4 5 5.4.7-4 3.7 1 5.4-4.8-2.7-4.8 2.7 1-5.4-4-3.7 5.4-.7z';

const paths: Record<FolderIconName, ReactNode> = {
  favorite: <path d={STAR} />,
  unfavorite: (
    <>
      <path d={STAR} />
      <path d="M4 4l16 16" />
    </>
  ),
  newFolder: <path d={`${FOLDER}M12 10.5v6M9 13.5h6`} />,
  rename: <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17zM14 8l3 3" />,
  move: <path d={`${FOLDER}M10 13.5h6m-2.5-2.5 2.5 2.5-2.5 2.5`} />,
  up: <path d="M12 19V5m-6 6 6-6 6 6" />,
  down: <path d="M12 5v14m-6-6 6 6 6-6" />,
  read: <path d="M4 9.5 12 4l8 5.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 9.5l8 5.5 8-5.5" />,
  empty: <path d="M5 7h14M10 4h4M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12M10 11l4 4m0-4-4 4" />,
  delete: <path d="M5 7h14M10 4h4M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12M10.5 11v5M13.5 11v5" />,
  hide: (
    <path d="M3 12s3.5-6 9-6c1.6 0 3 .5 4.2 1.2M21 12s-3.5 6-9 6c-1.6 0-3-.5-4.2-1.2M10 10a3 3 0 0 0 4 4M4 4l16 16" />
  ),
  notifyOn: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />,
  notifyOff: (
    <>
      <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />
      <path d="M4 4l16 16" />
    </>
  ),
  show: (
    <>
      <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
};

export function FolderIcon({ name }: { name: FolderIconName }) {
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
