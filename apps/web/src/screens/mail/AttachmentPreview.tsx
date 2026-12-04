// A look at an attachment without downloading it: an image as an image, a PDF in a frame. Everything else
// only downloads (SVG and HTML included: they can carry script). The bytes come from `mail.getAttachment`,
// served with the type the attachment declares and `nosniff`, so a "PDF" is never read as a page.
import { IconButton, IconClose, IconDownload } from '@plimail/ui';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import { type Attachment, attachmentUrl, inlineUrl, previewKind } from './attachmentFiles.ts';
import { fileSize } from './format.ts';
import s from './Preview.module.css';
import { ZoomImage } from './ZoomImage.tsx';

export {
  type Attachment,
  attachmentUrl,
  inlineUrl,
  type PreviewKind,
  previewKind,
} from './attachmentFiles.ts';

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
                  <ZoomImage src={attachmentUrl(messageId, attachment.part)} alt={attachment.filename} />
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
