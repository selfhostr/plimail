// A photo opened very large: a simple dialog, Escape or a click outside closes it.
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import s from './Chat.module.css';
import { tc } from './strings.ts';

export function PhotoLightbox({
  name,
  userId,
  onClose,
}: {
  name: string;
  userId: string;
  onClose: () => void;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <Modal className={s.photoLargeModal}>
        <Dialog aria-label={tc.profile.photoOf(name)} className={s.photoLargeDialog}>
          <div className={s.photoLarge}>
            <Avatar name={name} userId={userId} fill plain />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
