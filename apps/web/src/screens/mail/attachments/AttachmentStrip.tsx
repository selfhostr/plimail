// The files of a mail, as a compact line under its header: on a long mail the tiles at the foot are out of
// sight, and nothing else says a file is there. A pastille opens the same viewer as a tile; the line wraps and,
// past two rows, folds the rest behind « + N autres ».
import type { AttachmentScan } from '@plimail/contract';
import { IconDownload } from '@plimail/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { type Attachment, attachmentUrl, previewKind } from '../attachmentFiles.ts';
import { FileIcon } from '../FileIcon.tsx';
import { fileSize } from '../format.ts';
import { plainName } from '../safety/attachments.ts';
import { scanText } from '../safety/strings.ts';
import type { BlockFile } from './AttachmentBlock.tsx';
import b from './AttachmentStrip.module.css';
import { fillFileDrag } from './dragFile.ts';
import { at } from './strings.ts';

type Props = {
  messageId: string;
  files: (Omit<BlockFile, 'badge'> & { scan?: AttachmentScan })[];
  zipHref: string;
  onPreview: (a: Attachment) => void;
  onRisky: (file: Omit<BlockFile, 'badge'>) => void;
  onRiskyZip: (() => void) | null;
};

export function AttachmentStrip({ messageId, files, zipHref, onPreview, onRisky, onRiskyZip }: Props) {
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  // Which pastilles fall under the second row. They stay in the layout (hidden, so the count holds) and out of
  // the tab order until the line is unfolded.
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul || open) return;
    const measure = () => {
      const items = [...ul.children] as HTMLElement[];
      const limit = ul.getBoundingClientRect().top + ul.clientHeight;
      setClipped(items.filter((li) => li.getBoundingClientRect().bottom > limit + 1).length);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(ul);
    return () => observer.disconnect();
  }, [open]);
  const first = files.length - clipped;
  return (
    <div className={b.strip} data-attachment-strip>
      <div className={b.head}>
        <span>{at.count(files.length)}</span>
        <span aria-hidden="true" className={b.dot}>
          ·
        </span>
        {onRiskyZip ? (
          <button type="button" className={b.all} aria-haspopup="dialog" onClick={onRiskyZip}>
            <IconDownload size="sm" />
            {at.downloadAll}
          </button>
        ) : (
          <a className={b.all} href={zipHref} download>
            <IconDownload size="sm" />
            {at.downloadAll}
          </a>
        )}
        {clipped > 0 || open ? (
          <button type="button" className={b.more} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? at.fewer : at.more(clipped)}
          </button>
        ) : null}
      </div>
      <ul className={b.chips} ref={list} aria-label={at.strip} data-collapsed={open ? undefined : ''}>
        {files.map((f, i) => (
          <li
            key={f.part}
            data-clipped={!open && i >= first ? '' : undefined}
            inert={!open && i >= first}
            // As the tiles: a risky file is not draggable out, that would skip the question before a download.
            draggable={f.risk ? undefined : true}
            onDragStart={(e) => {
              if (f.risk) return;
              fillFileDrag(e.dataTransfer, f, attachmentUrl(messageId, f.part), window.location.origin);
            }}
          >
            <Chip messageId={messageId} file={f} onPreview={onPreview} onRisky={onRisky} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Chip({
  messageId,
  file,
  onPreview,
  onRisky,
}: {
  messageId: string;
  file: Props['files'][number];
  onPreview: Props['onPreview'];
  onRisky: Props['onRisky'];
}) {
  const name = file.risk ? plainName(file.filename) : file.filename;
  const size = file.size > 0 ? fileSize(file.size) : '';
  const scan = file.scan;
  const state = scan ? (
    <>
      <span className={b.state} data-scan={scan.verdict} data-scanned={scan.scanned} aria-hidden="true" />
      <span className="sr-only">{`, ${scanText.verdict[scan.verdict]}`}</span>
    </>
  ) : null;
  const inside = (
    <>
      <FileIcon filename={name} type={file.type} size={18} />
      <span className={b.name}>{name}</span>
      {size ? <span className={b.size}>{size}</span> : null}
      {state}
    </>
  );
  if (file.risk) {
    return (
      <button type="button" className={b.chip} data-attachment-chip={file.part} onClick={() => onRisky(file)}>
        {inside}
      </button>
    );
  }
  if (previewKind(file)) {
    return (
      <button
        type="button"
        className={b.chip}
        aria-haspopup="dialog"
        data-attachment-chip={file.part}
        onClick={() => onPreview(file)}
      >
        {inside}
      </button>
    );
  }
  return (
    <a
      className={b.chip}
      href={attachmentUrl(messageId, file.part)}
      download={file.filename}
      data-attachment-chip={file.part}
    >
      {inside}
    </a>
  );
}
