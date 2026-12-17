// The files of a message under its text: the ones being read (with progress and a cancel), the ones
// attached, and the original's files a forward carries. The line under them says how much of the 25 MB
// the message uses, once that nears the limit.
import { t } from '../../strings.ts';
import { FileIcon } from '../mail/FileIcon.tsx';
import s from './Compose.module.css';
import { type Attachment, type ForwardedFile, formatSize } from './draft.ts';
import { TOTAL_MAX_BYTES } from './files.ts';
import { IconChipClose } from './icons.tsx';
import { tc } from './strings.ts';

/** The limit is said under the files once they near it (and always on the drop zone and the paperclip). */
export const LIMIT_SHOWN_FROM = 0.8 * TOTAL_MAX_BYTES;

/** A file being read, or one that could not be read (`failed`), kept to try again. */
export type Upload = {
  id: string;
  name: string;
  size: number;
  progress: number;
  file: File;
  failed?: boolean;
};

const RING = 2 * Math.PI * 8;

/** The ring that fills as the file is read. */
function ProgressRing({ fraction }: { fraction: number }) {
  const done = Math.min(1, Math.max(0, fraction));
  return (
    <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden="true" focusable="false">
      <circle className={s.ringTrack} cx="10" cy="10" r="8" />
      <circle
        className={s.ringFill}
        cx="10"
        cy="10"
        r="8"
        strokeDasharray={`${(done * RING).toFixed(2)} ${RING.toFixed(2)}`}
        transform="rotate(-90 10 10)"
      />
    </svg>
  );
}

function AddedMark() {
  return (
    <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden="true" focusable="false">
      <circle className={s.markAdded} cx="10" cy="10" r="9" />
      <path className={s.markInk} d="m6 10.2 2.6 2.6L14 7.4" />
    </svg>
  );
}

function FailedMark() {
  return (
    <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden="true" focusable="false">
      <circle className={s.markFailed} cx="10" cy="10" r="9" />
      <path className={s.markInk} d="M10 5.5v5.5M10 14h.01" />
    </svg>
  );
}

export function Attachments(props: {
  files: Attachment[];
  uploads: Upload[];
  forwarded: ForwardedFile[];
  usedBytes: number;
  onRemove: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  /** Files just read, whose check mark still shows. */
  justAdded: ReadonlySet<string>;
  onRemoveForwarded: (file: ForwardedFile) => void;
}) {
  const { files, uploads, forwarded, usedBytes } = props;
  if (files.length + uploads.length + forwarded.length === 0) return null;
  return (
    <div className={s.attachArea}>
      <ul aria-label={t.composer.attachments} className={s.files}>
        {forwarded.map((f) => {
          const name = f.filename ?? f.part;
          return (
            <li key={`fwd-${f.messageId}-${f.part}`} className={s.file} title={tc.forwarded}>
              <FileIcon filename={name} type="" size={20} />
              {name}
              {f.size ? <span className={s.fileSize}>{formatSize(f.size)}</span> : null}
              <button
                type="button"
                className={s.fileX}
                aria-label={t.composer.removeAttachment(name)}
                onClick={() => props.onRemoveForwarded(f)}
              >
                <IconChipClose />
              </button>
            </li>
          );
        })}
        {files.map((a) => (
          <li key={a.id} className={s.file}>
            <span className={s.fileGlyph}>
              <FileIcon filename={a.filename} type={a.contentType} size={20} />
              {props.justAdded.has(a.id) ? (
                <span role="img" aria-label={tc.added(a.filename)} className={s.fileState} data-added>
                  <AddedMark />
                </span>
              ) : null}
            </span>
            {a.filename}
            <span className={s.fileSize}>{formatSize(a.size)}</span>
            <button
              type="button"
              className={s.fileX}
              aria-label={t.composer.removeAttachment(a.filename)}
              onClick={() => props.onRemove(a.id)}
            >
              <IconChipClose />
            </button>
          </li>
        ))}
        {uploads.map((u) => {
          const pct = Math.round(u.progress * 100);
          return (
            <li
              key={u.id}
              className={`${s.file} ${u.failed ? s.fileFailed : s.fileUploading}`}
              data-upload={u.failed ? 'failed' : 'reading'}
            >
              <span className={s.fileGlyph}>
                <FileIcon filename={u.name} type="" size={20} />
                {u.failed ? (
                  <span role="img" aria-label={tc.readFailed(u.name)} className={s.fileState}>
                    <FailedMark />
                  </span>
                ) : (
                  <span
                    role="progressbar"
                    aria-label={tc.reading(u.name, pct)}
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className={s.fileState}
                  >
                    <ProgressRing fraction={u.progress} />
                  </span>
                )}
              </span>
              {u.name}
              {u.failed ? (
                <button
                  type="button"
                  className={s.fileRetry}
                  aria-label={tc.retryUpload(u.name)}
                  onClick={() => props.onRetry(u.id)}
                >
                  {tc.retry}
                </button>
              ) : (
                <span className={s.fileSize} aria-hidden="true">
                  {pct} %
                </span>
              )}
              <button
                type="button"
                className={s.fileX}
                aria-label={u.failed ? t.composer.removeAttachment(u.name) : tc.cancelUpload(u.name)}
                onClick={() => props.onCancel(u.id)}
              >
                <IconChipClose />
              </button>
            </li>
          );
        })}
      </ul>
      {usedBytes >= LIMIT_SHOWN_FROM ? (
        <p className={s.attachLimit}>{tc.limit(usedBytes, TOTAL_MAX_BYTES)}</p>
      ) : null}
    </div>
  );
}
