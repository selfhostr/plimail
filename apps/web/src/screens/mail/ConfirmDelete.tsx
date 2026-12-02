import { Button } from '@plimail/ui';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './MailScreen.module.css';

/** Asked before a delete that the server makes permanent (Trash, Drafts). */
export function ConfirmDelete({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <Modal className={s.modal}>
        <Dialog role="alertdialog" className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {t.messages.confirmDeleteTitle}
          </Heading>
          <p className={s.dialogText}>{t.messages.confirmDeleteBody}</p>
          <div className={s.dialogActions}>
            <Button onPress={onCancel} autoFocus>
              {t.messages.cancel}
            </Button>
            <Button variant="primary" onPress={onConfirm}>
              {t.messages.confirmDelete}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
