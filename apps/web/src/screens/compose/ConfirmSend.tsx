// "Envoyer quand même ?": asked before a message without subject, or one whose text mentions a file that
// is not attached, leaves (checks.ts).
import { Button, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import s from './Compose.module.css';
import type { Warning } from './checks.ts';
import { tc } from './strings.ts';

export function ConfirmSend(props: {
  warnings: Warning[] | null;
  schedule: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { warnings, schedule, onCancel, onConfirm } = props;
  return (
    <ModalOverlay
      isOpen={warnings !== null}
      onOpenChange={(open) => !open && onCancel()}
      isDismissable
      className={s.overlay}
    >
      <Modal className={s.modal}>
        <Dialog role="alertdialog" className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {tc.confirmTitle}
          </Heading>
          {(warnings ?? []).map((w) => (
            <p key={w} className={s.dialogText}>
              {w === 'noSubject' ? tc.confirmNoSubject : tc.confirmMissingAttachment}
            </p>
          ))}
          <div className={s.dialogActions}>
            <Button className={s.textBtn} onPress={onCancel} autoFocus>
              {tc.backToMessage}
            </Button>
            <Button className={s.primaryBtn} onPress={onConfirm}>
              {schedule ? tc.scheduleAnyway : tc.sendAnyway}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
