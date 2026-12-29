// « Mon profil »: the chat photo (change with its crop, remove), with the result beside it. It is seen in the
// Messagerie only.
import { Button } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import { useDeletePhoto, useMember } from './api.ts';
import s from './Chat.module.css';
import { PhotoDialog } from './PhotoDialog.tsx';
import p from './ProfileDialog.module.css';
import { tc } from './strings.ts';

export function ProfileDialog({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string;
  onClose: () => void;
}) {
  const self = useMember(userId);
  const removePhoto = useDeletePhoto();
  const [photoOpen, setPhotoOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photo = self?.photoUrl || null;

  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={p.modal}>
        <Dialog className={p.dialog}>
          <Heading slot="title" className={p.title}>
            {tc.profile.mine}
          </Heading>
          <div className={p.head}>
            <span className={p.photo} role="img" aria-label={tc.profile.preview}>
              <Avatar name={name} userId={userId} fill plain />
            </span>
            <div className={p.who}>
              <span className={p.name}>{name}</span>
              <div className={p.actions}>
                <Button
                  onPress={() => {
                    setError(null);
                    setPhotoOpen(true);
                  }}
                >
                  {photo ? tc.profile.change : tc.profile.add}
                </Button>
                {photo && (
                  <Button
                    onPress={() => {
                      setError(null);
                      removePhoto.mutate(undefined, { onError: () => setError(tc.profile.errors.other) });
                    }}
                  >
                    {tc.profile.photoRemove}
                  </Button>
                )}
              </div>
            </div>
          </div>
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
          <div className={s.actions}>
            <Button variant="primary" onPress={onClose}>
              {tc.profile.done}
            </Button>
          </div>
          {photoOpen && <PhotoDialog name={name} current={photo} onClose={() => setPhotoOpen(false)} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
