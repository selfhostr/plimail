// The files of a mail, at its foot: a title line (how many, the analysis, « Tout télécharger ») over tiles with
// a look at the first page. A click on a tile previews the file; on hover or focus, « Télécharger » and, for a
// PDF or a picture, « Ouvrir à part ». A file the analysis or its name marks risky asks before it downloads.
import { buildPath, route } from '@plimail/client';
import { IconDownload } from '@plimail/ui';
import { type ReactNode, Suspense, useRef, useState } from 'react';
import { IcsAttachmentButton } from '../../../app/lazy.ts';
import { InfoTip } from '../../../settings/kit/InfoTip.tsx';
import { t } from '../../../strings.ts';
import { isIcsAttachment } from '../../calendar/isIcs.ts';
import { type Attachment, attachmentUrl, inlineUrl, previewKind } from '../attachmentFiles.ts';
import { fileKind } from '../attachmentKind.ts';
import { FileIcon } from '../FileIcon.tsx';
import { fileSize } from '../format.ts';
import { plainName, type Risk } from '../safety/attachments.ts';
import { IconAlert, IconExternal } from '../safety/icons.tsx';
import b from './AttachmentBlock.module.css';
import { blockId } from './AttachmentJump.tsx';
import { fillFileDrag, peekFile, prefetchFile } from './dragFile.ts';
import { at } from './strings.ts';
import { useDocThumb } from './thumb.ts';

export { AttachmentJump, blockId } from './AttachmentJump.tsx';

/** `badge`: the scan's seal of the file, given the class that places it on the tile. */
export type BlockFile = Attachment & { risk: Risk | null; badge?: (className: string) => ReactNode };

/** The words of a sentence before and after the file's name, in whatever order the language puts them. */
function around(sentence: (name: string) => string): [string, string] {
  const [before = '', after = ''] = sentence('\u0000').split('\u0000');
  return [before, after];
}

/** Words only a screen reader says. Their spaces stay outside the hidden span, where the name keeps them. */
function Unseen({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <>
      {text.startsWith(' ') ? ' ' : null}
      <span className="sr-only">{text.trim()}</span>
      {text.endsWith(' ') ? ' ' : null}
    </>
  );
}

/** A picture of an image: the server's small JPEG for the types it draws, else the image itself. */
function imageThumb(messageId: string, a: Attachment): string | null {
  if (previewKind(a) !== 'image') return null;
  const type = a.type.split(';')[0]?.trim().toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/png') {
    return `${buildPath(route('mail.getAttachmentThumbnail').path, { id: messageId, part: a.part })}?size=256`;
  }
  return inlineUrl(messageId, a.part);
}

function Tile({
  messageId,
  file,
  onPreview,
  onRisky,
}: {
  messageId: string;
  file: BlockFile;
  onPreview: (a: Attachment) => void;
  onRisky: (file: BlockFile) => void;
}) {
  const name = file.risk ? plainName(file.filename) : file.filename;
  const kind = previewKind(file);
  const href = attachmentUrl(messageId, file.part);
  const image = imageThumb(messageId, file);
  const [broken, setBroken] = useState(false);
  const lookRef = useRef<HTMLSpanElement>(null);
  const doc = useDocThumb(messageId, file, lookRef, !image && !file.risk);
  const size = file.size > 0 ? fileSize(file.size) : '';
  // The tile is named by its own text, with the words around it for a screen reader only: a label of its
  // own would leave out the extension drawn on the icon and the first lines of the page, which are text too.
  const [before, after] = around(kind && !file.risk ? at.preview : at.downloadName);
  const tail = file.risk ? `${after}, ${t.safety.risky}` : after;

  const look = (
    <span ref={lookRef} className={b.look} data-file-kind={fileKind(name, file.type)} aria-hidden="true">
      {image && !broken ? (
        <img
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
        />
      ) : doc?.kind === 'image' ? (
        <img src={doc.url} alt="" draggable={false} />
      ) : doc?.kind === 'text' ? (
        <span className={b.page}>
          {doc.lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one page, in order, never reordered.
            <span key={i}>{line}</span>
          ))}
        </span>
      ) : (
        <FileIcon filename={name} type={file.type} size={40} />
      )}
    </span>
  );
  const meta = (
    <span className={b.meta}>
      <FileIcon filename={name} type={file.type} size={22} />
      <span className={b.metaText}>
        <Unseen text={before} />
        <span className={b.name}>{name}</span>
        {size ? (
          <>
            <Unseen text=", " />
            <span className={b.size}>{size}</span>
          </>
        ) : null}
        <Unseen text={tail} />
      </span>
      {file.risk ? (
        <span className={b.alert} data-level={file.risk.level}>
          <IconAlert />
        </span>
      ) : null}
    </span>
  );

  // The tile itself: a preview when the file has one, else the download (asked first when it is risky).
  const main =
    kind && !file.risk ? (
      <button type="button" className={b.main} aria-haspopup="dialog" onClick={() => onPreview(file)}>
        {look}
        {meta}
      </button>
    ) : file.risk ? (
      <button
        type="button"
        className={b.main}
        aria-haspopup="dialog"
        data-risk={file.risk.level}
        onClick={() => onRisky(file)}
      >
        {look}
        {meta}
      </button>
    ) : (
      <a className={b.main} href={href} download={file.filename}>
        {look}
        {meta}
      </a>
    );

  return (
    // A risky file is not draggable out: that would skip the question the Download button asks first.
    <li
      className={b.tile}
      data-attachment={file.part}
      data-risk={file.risk?.level}
      draggable={file.risk ? undefined : true}
      onPointerEnter={() => {
        if (!file.risk) prefetchFile(href, file);
      }}
      onPointerDown={() => {
        if (!file.risk) prefetchFile(href, file);
      }}
      onFocus={() => {
        if (!file.risk) prefetchFile(href, file);
      }}
      onDragStart={(e) => {
        if (file.risk) return;
        fillFileDrag(e.dataTransfer, file, href, window.location.origin, {
          internal: {
            messageId,
            attachmentId: file.part,
            name: file.filename,
            size: file.size,
            type: file.type,
          },
          file: peekFile(href),
        });
      }}
    >
      {main}
      {file.badge ? <Suspense fallback={null}>{file.badge(b.seal ?? '')}</Suspense> : null}
      <span className={b.actions}>
        {kind && !file.risk ? (
          // Only beside a preview: a tile that downloads, or asks first, has no second way to the same file.
          <a
            className={b.action}
            href={href}
            download={file.filename}
            aria-label={at.downloadName(name)}
            title={at.download}
          >
            <IconDownload size="sm" />
          </a>
        ) : null}
        {(kind === 'pdf' || kind === 'image') && !file.risk ? (
          <a
            className={b.action}
            href={inlineUrl(messageId, file.part)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={at.openApartName(name)}
            title={at.openApart}
          >
            <IconExternal />
          </a>
        ) : null}
      </span>
      {isIcsAttachment(file) ? (
        <Suspense fallback={null}>
          <IcsAttachmentButton messageId={messageId} filename={file.filename} href={href} />
        </Suspense>
      ) : null}
    </li>
  );
}

export function AttachmentBlock({
  messageId,
  files,
  zipHref,
  analysis,
  onPreview,
  onRisky,
  onRiskyZip,
  owner,
}: {
  messageId: string;
  files: BlockFile[];
  zipHref: string;
  /** « Analysé par Plimail » and what the ⓘ says; absent while the analysis is not there. */
  analysis: { label: string; info: string; infoLabel: string } | null;
  onPreview: (a: Attachment) => void;
  onRisky: (file: BlockFile) => void;
  /** Set when some file is risky: « Tout télécharger » asks first. */
  onRiskyZip: (() => void) | null;
  /**
   * Whose mail it is ("Claire Dubois, 26 nov., 09:12"), when a conversation shows several opened mails: added to the
   * region's name, so that two blocks of one file each are told apart.
   */
  owner?: string;
}) {
  if (files.length === 0) return null;
  const titleId = `${blockId(messageId)}-title`;
  return (
    <section
      id={blockId(messageId)}
      className={b.block}
      aria-labelledby={owner ? undefined : titleId}
      aria-label={owner ? `${at.count(files.length)}, ${owner}` : undefined}
      tabIndex={-1}
    >
      <div className={b.head}>
        <h3 id={titleId} className={b.title}>
          {at.count(files.length)}
        </h3>
        {analysis ? (
          <span className={b.analysis} data-analysis>
            <span aria-hidden="true" className={b.dot}>
              ·
            </span>
            {analysis.label}
            {/* Opens on hover and keyboard focus, and a click or a tap pins it: a tooltip alone shows nothing to a tap. */}
            <InfoTip label={analysis.infoLabel}>{analysis.info}</InfoTip>
          </span>
        ) : null}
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
      </div>
      <ul className={b.tiles} aria-label={t.messages.attachments}>
        {files.map((f) => (
          <Tile key={f.part} messageId={messageId} file={f} onPreview={onPreview} onRisky={onRisky} />
        ))}
      </ul>
    </section>
  );
}
