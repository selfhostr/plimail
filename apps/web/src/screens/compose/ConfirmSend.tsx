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

/**
 * `changed`: the answer to a send never came and the message was changed since, so the earlier version may have gone.
 * `again`: the server said the message may have gone and it is unchanged. `scheduled`: the server knows the key under
 * another content, an earlier version is already scheduled. The text stays as it is until the person decides.
 */
export type AskKind = 'changed' | 'again' | 'scheduled' | 'time' | 'unsure';

export function ConfirmChanged(props: {
  kind: AskKind | null;
  schedule: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /** To the scheduled messages, where the earlier version can be changed, moved or deleted. */
  onList: () => void;
}) {
  const { kind, schedule, onCancel, onConfirm, onList } = props;
  const title =
    kind === 'again'
      ? tc.againTitle
      : kind === 'scheduled'
        ? tc.alreadyScheduledTitle
        : kind === 'time'
          ? tc.changedTimeTitle
          : schedule
            ? tc.changedScheduleTitle
            : tc.changedSendTitle;
  const text =
    kind === 'again'
      ? tc.againText
      : kind === 'scheduled'
        ? tc.alreadyScheduledText
        : kind === 'time'
          ? tc.changedTimeText
          : kind === 'unsure'
            ? schedule
              ? tc.unsureScheduleText
              : tc.unsureSendText
            : schedule
              ? tc.changedScheduleText
              : tc.changedSendText;
  return (
    <ModalOverlay
      isOpen={kind !== null}
      onOpenChange={(o) => !o && onCancel()}
      isDismissable
      className={s.overlay}
    >
      <Modal className={s.modal}>
        <Dialog role="alertdialog" className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {title}
          </Heading>
          <p className={s.dialogText}>{text}</p>
          <div className={s.dialogActions}>
            <Button className={s.textBtn} onPress={onCancel} autoFocus>
              {tc.backToMessage}
            </Button>
            {kind === 'scheduled' ? (
              <Button className={s.primaryBtn} onPress={onList}>
                {tc.seeScheduled}
              </Button>
            ) : (
              <Button className={s.primaryBtn} onPress={onConfirm}>
                {kind === 'again' ? tc.sendAgain : schedule ? tc.scheduleAnyway : tc.sendAnyway}
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
