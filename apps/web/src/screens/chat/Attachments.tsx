// What a message carries besides its text: pictures shown in the thread (a click opens one full screen), other
// files as a card with a name, a size and a download, and the GIF links of the text shown animated through the
// server's proxy (the browser never loads the GIF's own host).
import type { ChatAttachment, ChatGifLink } from '@plimail/contract';
import { IconButton, IconClose, IconDownload } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { formatSize } from '../compose/draft.ts';
import s from './Chat.module.css';
import { IconFile } from './icons.tsx';
import { tc } from './strings.ts';
import { VoiceNote } from './VoiceNote.tsx';

/** The longest side a picture is shown at in the thread, in CSS pixels; the file itself is untouched. */
const THUMB_MAX = 320;

/** The box a picture takes before it loads: its own proportions within THUMB_MAX, so the thread does not jump. */
export function thumbSize(a: Pick<ChatAttachment, 'width' | 'height'>): { width?: number; height?: number } {
  if (!a.width || !a.height) return {};
  const k = Math.min(1, THUMB_MAX / Math.max(a.width, a.height));
  return { width: Math.round(a.width * k), height: Math.round(a.height * k) };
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

/** A file that is not shown inline: its type, name and size, and the authenticated download. */
export function FileCard({ attachment }: { attachment: ChatAttachment }) {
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
  if (attachments.length === 0) return null;
  const pictures = attachments.filter((a) => a.inline);
  const voices = attachments.filter((a) => a.voice);
  const files = attachments.filter((a) => !a.inline && !a.voice);
  return (
    <div className={s.attachments}>
      {pictures.length > 0 && (
        <div className={s.pictures}>
          {pictures.map((a) => (
            <button
              key={a.id}
              type="button"
              className={s.picture}
              aria-label={tc.openImage(a.filename)}
              onClick={() => setOpen(a)}
            >
              <img src={a.url} alt={a.filename} loading="lazy" className={s.pictureImage} {...thumbSize(a)} />
            </button>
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
      {files.map((a) => (
        <FileCard key={a.id} attachment={a} />
      ))}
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
