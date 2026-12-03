// The files of a message under its text: the ones being read (with progress and a cancel), the ones
// attached, and the original's files a forward carries. The line under them says how much of the 25 MB
// the message uses, once that nears the limit.
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { type Attachment, extLabel, type ForwardedFile, formatSize } from './draft.ts';
import { TOTAL_MAX_BYTES } from './files.ts';
import { IconChipClose } from './icons.tsx';
import { tc } from './strings.ts';

/** The limit is said under the files once they near it (and always on the drop zone and the paperclip). */
export const LIMIT_SHOWN_FROM = 0.8 * TOTAL_MAX_BYTES;

export type Upload = { id: string; name: string; size: number; progress: number };

export function Attachments(props: {
  files: Attachment[];
  uploads: Upload[];
  forwarded: ForwardedFile[];
  usedBytes: number;
  onRemove: (id: string) => void;
  onCancel: (id: string) => void;
  onRemoveForwarded: (part: string) => void;
}) {
  const { files, uploads, forwarded, usedBytes } = props;
  if (files.length + uploads.length + forwarded.length === 0) return null;
  return (
    <div className={s.attachArea}>
      <ul aria-label={t.composer.attachments} className={s.files}>
        {forwarded.map((f) => {
          const name = f.filename ?? f.part;
          return (
            <li key={`fwd-${f.part}`} className={s.file} title={tc.forwarded}>
              <span aria-hidden="true" className={s.fileExt}>
                {extLabel(name)}
              </span>
              {name}
              {f.size ? <span className={s.fileSize}>{formatSize(f.size)}</span> : null}
              <button
                type="button"
                className={s.fileX}
                aria-label={t.composer.removeAttachment(name)}
                onClick={() => props.onRemoveForwarded(f.part)}
              >
                <IconChipClose />
              </button>
            </li>
          );
        })}
        {files.map((a) => (
          <li key={a.id} className={s.file}>
            <span aria-hidden="true" className={s.fileExt}>
              {extLabel(a.filename)}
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
            <li key={u.id} className={`${s.file} ${s.fileUploading}`}>
              <span aria-hidden="true" className={s.fileExt}>
                {extLabel(u.name)}
              </span>
              {u.name}
              <span className={s.fileSize}>{formatSize(u.size)}</span>
              <span
                role="progressbar"
                aria-label={tc.reading(u.name, pct)}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                className={s.fileProgress}
              >
                <span className={s.fileProgressBar} style={{ inlineSize: `${pct}%` }} />
              </span>
              <button
                type="button"
                className={s.fileX}
                aria-label={tc.cancelUpload(u.name)}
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
