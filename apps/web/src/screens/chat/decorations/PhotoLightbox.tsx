// A photo opened very large with its decoration: a simple dialog, Escape or a click outside closes it.
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Avatar } from '../Avatar.tsx';
import s from '../Chat.module.css';
import { playOnce } from './animate.ts';
import d from './Decorations.module.css';
import { tdc } from './moreStrings.ts';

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
      <Modal className={d.lightboxModal}>
        <Dialog aria-label={tdc.photoOf(name)} className={d.lightboxDialog}>
          <div ref={playOnce} className={d.lightbox}>
            <Avatar name={name} userId={userId} fill plain bigDecoration />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
