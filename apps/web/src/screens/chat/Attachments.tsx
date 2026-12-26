// What a message carries besides its text: pictures shown in the thread (a click opens one full screen), other
// files as a card with a name, a size and a download, and the GIF links of the text shown animated through the
// server's proxy (the browser never loads the GIF's own host).
import { CHAT_THUMBNAIL_SIZE, type ChatAttachment, type ChatGifLink } from '@plimail/contract';
import { cx, IconButton, IconClose, IconDownload } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { formatSize } from '../compose/draft.ts';
import { AttachmentPreview } from '../mail/AttachmentPreviewLazy.tsx';
import { previewKind } from '../mail/attachmentFiles.ts';
import { hasThumb, useThumb } from '../mail/attachments/thumb.ts';
import s from './Chat.module.css';
import t from './FileTiles.module.css';
import { IconFile } from './icons.tsx';
import { tc } from './strings.ts';
import { Transcript, VoiceNote } from './VoiceNote.tsx';

/** The longest side a picture is shown at in the thread, in CSS pixels; the file itself is untouched. */
const THUMB_MAX = 320;

/** The box a picture takes before it loads: its own proportions within THUMB_MAX, so the thread does not jump. */
export function thumbSize(a: Pick<ChatAttachment, 'width' | 'height'>): { width?: number; height?: number } {
  if (!a.width || !a.height) return {};
  const k = Math.min(1, THUMB_MAX / Math.max(a.width, a.height));
  return { width: Math.round(a.width * k), height: Math.round(a.height * k) };
}

/** A photo large enough to have a smaller picture of its own on the server, made for the thread. */
const THUMBNAIL_FROM = 200 * 1024;

/**
 * What the thread draws: the picture at that size when it is sharp enough for this screen, else the file. The server
 * answers with the file itself when it has no such picture.
 */
export function pictureUrl(a: ChatAttachment, ratio = globalThis.devicePixelRatio ?? 1): string {
  const sharp = THUMB_MAX * ratio <= CHAT_THUMBNAIL_SIZE;
  return a.contentType === 'image/jpeg' && a.size >= THUMBNAIL_FROM && sharp ? `${a.url}/thumbnail` : a.url;
}

/** How long the pointer stays on a picture before the whole file is fetched, for a click that then shows it at once. */
const AHEAD_MS = 150;

function Picture({ attachment: a, onOpen }: { attachment: ChatAttachment; onOpen: () => void }) {
  const [src, setSrc] = useState(() => pictureUrl(a));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const ahead = () => {
    if (src !== a.url) new Image().src = a.url;
  };
  return (
    <button
      type="button"
      className={s.picture}
      aria-label={tc.openImage(a.filename)}
      onClick={onOpen}
      onPointerEnter={() => {
        timer.current = setTimeout(ahead, AHEAD_MS);
      }}
      onPointerLeave={() => clearTimeout(timer.current)}
      onFocus={ahead}
    >
      <img
        src={src}
        alt={a.filename}
        loading="lazy"
        className={s.pictureImage}
        {...thumbSize(a)}
        onError={() => setSrc(a.url)}
      />
    </button>
  );
}

function Lightbox({ attachment, onClose }: { attachment: ChatAttachment; onClose: () => void }) {
  return (
    <ModalOverlay
      className={s.lightbox}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={s.lightboxModal}>
        <Dialog className={s.lightboxDialog} aria-label={attachment.filename}>
          <img src={attachment.url} alt={attachment.filename} className={s.lightboxImage} />
          <div className={s.lightboxBar}>
            <span className={s.lightboxName}>{attachment.filename}</span>
            <a className={s.lightboxLink} href={attachment.url} download={attachment.filename}>
              <IconDownload size="sm" />
              {tc.download(attachment.filename)}
            </a>
            <IconButton icon={<IconClose />} aria-label={tc.closeImage} onPress={onClose} />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The file as the viewer of the mails wants to name it (`part` is the chat file's id). */
const asMailFile = (a: ChatAttachment) => ({
  part: a.id,
  filename: a.filename,
  type: a.contentType,
  size: a.size,
});

/** The authenticated bytes of a chat file: the address of its download. */
async function loadFile(url: string, signal: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(String(res.status));
  return new Uint8Array(await res.arrayBuffer());
}

const sourceOf = (a: ChatAttachment) => ({
  href: a.url,
  load: (signal: AbortSignal) => loadFile(a.url, signal),
});

/**
 * A file with a look at its first page: the tile shows it once the message is near the screen (the place is kept
 * from the start), a click opens the viewer of the mails, « Télécharger » stays. When the page cannot be drawn
 * (a protected or damaged file) the card takes its place.
 */
function FileTile({ attachment, onOpen }: { attachment: ChatAttachment; onOpen: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const { thumb, settled } = useThumb(asMailFile(attachment), ref, true, {
    key: ['chat.attachment.thumb', attachment.id],
    load: (signal) => loadFile(attachment.url, signal),
  });
  if (settled && !thumb) return <FileCard attachment={attachment} onOpen={onOpen} />;
  return (
    <div className={t.tile}>
      <button type="button" className={t.open} aria-haspopup="dialog" onClick={onOpen}>
        <span ref={ref} className={cx(t.page, !thumb && t.idle)} aria-hidden="true">
          {thumb?.kind === 'image' ? (
            <img src={thumb.url} alt="" draggable={false} />
          ) : thumb?.kind === 'text' ? (
            <span className={t.lines}>
              {thumb.lines.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one page, in order, never reordered.
                <span key={i}>{line}</span>
              ))}
            </span>
          ) : (
            <IconFile />
          )}
        </span>
        <span className={t.caption}>
          <span className={t.name}>{attachment.filename}</span>
          <span className={t.size}>{formatSize(attachment.size)}</span>
        </span>
      </button>
      <a
        className={t.get}
        href={attachment.url}
        download={attachment.filename}
        aria-label={tc.download(attachment.filename)}
      >
        <IconDownload size="sm" />
      </a>
    </div>
  );
}

/**
 * A file that is not shown inline: its type, name and size, and the authenticated download. When the viewer can open
 * it, the card opens it (`onOpen`) and « Télécharger » is its own button.
 */
export function FileCard({
  attachment,
  onOpen,
}: {
  attachment: ChatAttachment;
  onOpen?: (() => void) | undefined;
}) {
  if (onOpen)
    return (
      <div className={s.fileCard}>
        <button type="button" className={t.cardOpen} aria-haspopup="dialog" onClick={onOpen}>
          <span className={s.fileIcon}>
            <IconFile />
          </span>
          <span className={s.fileText}>
            <span className={s.fileName}>{attachment.filename}</span>
            <span className={s.fileSize}>{formatSize(attachment.size)}</span>
          </span>
        </button>
        <a
          className={s.fileGet}
          href={attachment.url}
          download={attachment.filename}
          aria-label={tc.download(attachment.filename)}
        >
          <IconDownload size="sm" />
        </a>
      </div>
    );
  return (
    <a
      className={s.fileCard}
      href={attachment.url}
      download={attachment.filename}
      aria-label={tc.download(attachment.filename)}
    >
      <span className={s.fileIcon}>
        <IconFile />
      </span>
      <span className={s.fileText}>
        <span className={s.fileName}>{attachment.filename}</span>
        <span className={s.fileSize}>{formatSize(attachment.size)}</span>
      </span>
      <span className={s.fileGet}>
        <IconDownload size="sm" />
      </span>
    </a>
  );
}

/** A file whose bytes were not in the backup this server was restored from: what is left of it, and why it does not open. */
function MissingFile({ attachment }: { attachment: ChatAttachment }) {
  return (
    <div className={cx(s.fileCard, s.fileGone)}>
      <span className={s.fileIcon}>
        <IconFile />
      </span>
      <span className={s.fileText}>
        <span className={s.fileName}>{attachment.filename}</span>
        <span className={s.fileSize}>{tc.fileMissing}</span>
      </span>
    </div>
  );
}

export function MessageAttachments({
  attachments,
  conversationId,
  author,
}: {
  attachments: readonly ChatAttachment[];
  conversationId: string;
  author: string;
}) {
  const [open, setOpen] = useState<ChatAttachment | null>(null);
  const [viewing, setViewing] = useState<ChatAttachment | null>(null);
  if (attachments.length === 0) return null;
  const pictures = attachments.filter((a) => a.inline && !a.missing);
  const missing = attachments.filter((a) => a.missing);
  const voices = attachments.filter((a) => a.voice && !a.missing);
  const files = attachments.filter((a) => !a.inline && !a.voice && !a.missing);
  return (
    <div className={s.attachments}>
      {pictures.length > 0 && (
        <div className={s.pictures}>
          {pictures.map((a) => (
            <Picture key={a.id} attachment={a} onOpen={() => setOpen(a)} />
          ))}
        </div>
      )}
      {voices.map((a) =>
        a.voice ? (
          <VoiceNote
            key={a.id}
            attachment={a}
            voice={a.voice}
            conversationId={conversationId}
            author={author}
          />
        ) : null,
      )}
      {missing.map((a) => (
        <div key={a.id}>
          <MissingFile attachment={a} />
          {a.voice && (
            <Transcript
              id={`missing-${a.id}`}
              voice={a.voice}
              attachmentId={a.id}
              conversationId={conversationId}
            />
          )}
        </div>
      ))}
      {files.length > 0 && (
        <div className={t.tiles}>
          {files.map((a) =>
            hasThumb(asMailFile(a)) ? (
              <FileTile key={a.id} attachment={a} onOpen={() => setViewing(a)} />
            ) : (
              <FileCard
                key={a.id}
                attachment={a}
                onOpen={previewKind(asMailFile(a)) ? () => setViewing(a) : undefined}
              />
            ),
          )}
        </div>
      )}
      <AttachmentPreview
        messageId={conversationId}
        attachment={viewing ? asMailFile(viewing) : null}
        source={viewing ? sourceOf(viewing) : undefined}
        onClose={() => setViewing(null)}
      />
      {open && <Lightbox attachment={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The GIF links of a text, animated from the server's proxy. */
export function GifLinks({ gifs }: { gifs: readonly ChatGifLink[] }) {
  if (gifs.length === 0) return null;
  return (
    <div className={s.gifs}>
      {gifs.map((g) => (
        <img key={g.url} src={g.src} alt={tc.gifAnimated} loading="lazy" className={s.gifImage} />
      ))}
    </div>
  );
}
