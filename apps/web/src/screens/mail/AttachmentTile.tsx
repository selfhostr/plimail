// The square in front of an attachment: a small picture of an image, else an icon for its kind of file.
// A picture that does not load (a 404, a type the browser cannot draw) falls back on the icon: never the
// browser's broken-image square.
import { useState } from 'react';
import { type FileKind, fileKind } from './attachmentKind.ts';
import s from './ReadingPane.module.css';

const glyph: Record<FileKind, string> = {
  pdf: 'M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4M9 14.5h6M9 17.5h4',
  image:
    'M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM3.5 16l5-5 4 4 2.5-2.5 5.5 5M15.5 9.5h.01',
  sheet:
    'M4.5 4.5h15a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM3.5 10h17M3.5 15h17M9.5 4.5v15',
  doc: 'M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4M9 12h6M9 15h6M9 18h3',
  slides: 'M4 5h16v11H4zM12 16v3.5M8.5 19.5h7M8.5 9.5h7M8.5 12.5h4',
  archive:
    'M5 4.5h14a1 1 0 0 1 1 1V19a.5.5 0 0 1-.5.5h-15A.5.5 0 0 1 4 19V5.5a1 1 0 0 1 1-1zM12 4.5v7M10.5 7h3M10.5 9.5h3M10 13.5h4a0 0 0 0 1 0 0v2a2 2 0 0 1-4 0z',
  audio:
    'M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  video: 'M4 6.5h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM16 10.5l5-3v9l-5-3',
  code: 'm9 8-5 4 5 4M15 8l5 4-5 4M13.5 5.5l-3 13',
  calendar:
    'M5 5.5h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1zM4 10h16M8.5 3.5v4M15.5 3.5v4',
  text: 'M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4M9 12.5h6M9 15.5h6',
  other: 'M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4',
};

/** `thumb`: the address of a small picture of the file, when it is an image the browser can draw. */
export function AttachmentTile({
  filename,
  type,
  thumb,
}: {
  filename: string;
  type: string;
  thumb?: string | null;
}) {
  const kind = fileKind(filename, type);
  const [broken, setBroken] = useState<string | null>(null);
  const showThumb = !!thumb && kind === 'image' && broken !== thumb;
  return (
    <span aria-hidden="true" className={s.tile} data-kind={kind} data-ext>
      {showThumb ? (
        <img
          className={s.thumb}
          src={thumb}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(thumb)}
        />
      ) : (
        <svg
          viewBox="0 0 24 24"
          width={22}
          height={22}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d={glyph[kind]} />
        </svg>
      )}
    </span>
  );
}
