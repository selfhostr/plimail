// « Mon profil »: the chat photo (change with its crop, remove) and the decoration in one window, with the result
// on top. Both are seen in the Messagerie only; without decorations on this server the window has the photo alone.
import { Button } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import { useDeletePhoto, useMember } from './api.ts';
import s from './Chat.module.css';
import { Frame } from './decorations/Decoration.tsx';
import { DecorationGrid } from './decorations/DecorationPicker.tsx';
import { tdc } from './decorations/moreStrings.ts';
import { useDecorationsFeature } from './me.ts';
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
  const decorationsOn = useDecorationsFeature() !== null;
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
            <span className={p.preview} role="img" aria-label={tc.profile.preview}>
              <Frame userId={userId} size={96}>
                <span className={p.photo}>
                  <Avatar name={name} userId={userId} fill plain noDecoration />
                </span>
              </Frame>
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
          {decorationsOn && (
            <section className={p.decorations}>
              <h3 className={p.subtitle}>{tdc.title}</h3>
              <DecorationGrid userId={userId} name={name} />
            </section>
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
