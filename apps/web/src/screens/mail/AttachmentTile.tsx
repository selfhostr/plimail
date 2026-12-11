// The square in front of an attachment: a small picture of an image, else the icon of its kind of file.
// A picture that does not load (a 404, a type the browser cannot draw) falls back on the icon: never the
// browser's broken-image square.
import { useState } from 'react';
import { fileKind } from './attachmentKind.ts';
import { FileIcon } from './FileIcon.tsx';
import s from './ReadingPane.module.css';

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
    <span aria-hidden="true" className={s.tile} data-kind={kind}>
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
        <FileIcon filename={filename} type={type} size={30} />
      )}
    </span>
  );
}
