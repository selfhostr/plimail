import { Button } from '@plimail/ui';
import type { ReactNode } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Dialogs.module.css';

/** A modal of the contacts screen: closes on Escape and on a press outside. */
export function Sheet({
  title,
  onClose,
  wide,
  alert,
  children,
}: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  alert?: boolean;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={`${s.modal} ${wide ? s.wide : ''}`}>
        <Dialog role={alert ? 'alertdialog' : 'dialog'} className={s.dialog}>
          <Heading slot="title" className={s.title}>
            {title}
          </Heading>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function Confirm({
  title,
  body,
  confirm,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirm: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Sheet title={title} onClose={onCancel} alert>
      <p className={s.text}>{body}</p>
      <div className={s.actions}>
        <Button onPress={onCancel} autoFocus>
          {t.contactsPage.form.cancel}
        </Button>
        <Button variant="primary" onPress={onConfirm} isDisabled={busy}>
          {confirm}
        </Button>
      </div>
    </Sheet>
  );
}
