// A look at an attachment without downloading it: an image as an image, a PDF in a frame. Everything else
// only downloads (SVG and HTML included: they can carry script). The bytes come from `mail.getAttachment`,
// served with the type the attachment declares and `nosniff`, so a "PDF" is never read as a page.
import { buildPath, route } from '@plimail/client';
import { IconButton, IconClose, IconDownload } from '@plimail/ui';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import { fileSize } from './format.ts';
import s from './Preview.module.css';

export type Attachment = { part: string; filename: string; type: string; size: number };

const IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const PDF = /^application\/pdf$/i;

export type PreviewKind = 'image' | 'pdf' | null;

export function previewKind(a: Pick<Attachment, 'type' | 'filename'>): PreviewKind {
  const type = a.type.split(';')[0]?.trim() ?? '';
  if (IMAGE.test(type)) return 'image';
  if (PDF.test(type) || (/octet-stream/i.test(type) && /\.pdf$/i.test(a.filename))) return 'pdf';
  return null;
}

export function attachmentUrl(id: string, part: string): string {
  return buildPath(route('mail.getAttachment').path, { id, part });
}

/**
 * The PDF frame shows the file inline: `inline=1` asks the server for `Content-Disposition: inline`
 * (asked on #49; a download disposition would make the frame download it instead), with the same sandbox
 * CSP, and only for PDFs and images.
 */
export function inlineUrl(id: string, part: string): string {
  return `${attachmentUrl(id, part)}?inline=1`;
}

export function AttachmentPreview({
  messageId,
  attachment,
  onClose,
}: {
  messageId: string;
  attachment: Attachment | null;
  onClose: () => void;
}) {
  const kind = attachment ? previewKind(attachment) : null;
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={!!attachment}
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={s.modal}>
        <Dialog className={s.dialog}>
          {attachment ? (
            <>
              <header className={s.head}>
                <Heading slot="title" className={s.title}>
                  {attachment.filename}
                </Heading>
                {attachment.size > 0 ? <span className={s.size}>{fileSize(attachment.size)}</span> : null}
                <a
                  className={s.download}
                  href={attachmentUrl(messageId, attachment.part)}
                  download={attachment.filename}
                >
                  <IconDownload size="sm" />
                  {t.preview.download}
                </a>
                <IconButton aria-label={t.messages.dismiss} icon={<IconClose />} onPress={onClose} />
              </header>
              <div className={s.stage}>
                {kind === 'image' ? (
                  <img
                    className={s.image}
                    src={attachmentUrl(messageId, attachment.part)}
                    alt={attachment.filename}
                  />
                ) : kind === 'pdf' ? (
                  // No `sandbox` attribute: Chromium shows an error instead of a PDF in a frame that has
                  // one, whatever its value. The PDF is drawn by the browser's own viewer, which keeps the
                  // file's scripts away from this page, as when the file is opened in a tab.
                  <iframe
                    className={s.pdf}
                    title={attachment.filename}
                    src={inlineUrl(messageId, attachment.part)}
                    referrerPolicy="no-referrer"
                  />
                ) : null}
              </div>
            </>
          ) : null}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
