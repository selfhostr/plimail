import type { ReactNode } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { kit, PrimaryButton } from '../kit/Kit.tsx';

/** A dialog with one button, for something shown once (the recovery codes). Built from the kit's classes. */
export function InfoDialog({
  title,
  intro,
  doneLabel,
  onDone,
  children,
}: {
  title: string;
  intro: string;
  doneLabel: string;
  onDone: () => void;
  children: ReactNode;
}) {
  return (
    <ModalOverlay className={kit.overlay} isOpen isDismissable={false}>
      <Modal className={`${kit.modal} ${kit.modalWide}`}>
        <Dialog className={kit.dialog}>
          <Heading slot="title" className={kit.dialogTitle}>
            {title}
          </Heading>
          <p className={kit.dialogText}>{intro}</p>
          {children}
          <div className={kit.formActions}>
            <span className={kit.spacer} />
            <PrimaryButton onPress={onDone}>{doneLabel}</PrimaryButton>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
