// The decoration picker, next to the change of photo in the profile menu: the decorations of the server around the
// user's own photo (or their initial), « none », a click chooses and shows at once.
import { Button, cx } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { useMember } from '../api.ts';
import s from '../Chat.module.css';
import { useDecorationsFeature } from '../me.ts';
import { initials } from '../model.ts';
import { useWearDecoration } from './api.ts';
import { holeStyle } from './Decoration.tsx';
import d from './Decorations.module.css';
import { tdc } from './moreStrings.ts';
import { decorationUrl } from './store.ts';

export function DecorationPicker({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string;
  onClose: () => void;
}) {
  const feature = useDecorationsFeature();
  const member = useMember(userId);
  const wear = useWearDecoration();
  const [error, setError] = useState<string | null>(null);
  const photo = member?.photoUrl ?? null;
  const worn = member?.decoration ?? null;
  const ids = [...(feature?.available ?? [])];
  const choose = (id: (typeof ids)[number] | null) => {
    setError(null);
    wear.mutate(id, { onError: () => setError(tdc.failed) });
  };
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <Modal className={cx(s.modal, d.pickerModal)}>
        <Dialog className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {tdc.title}
          </Heading>
          <div className={d.grid} role="radiogroup" aria-label={tdc.title}>
            {ids.map((id) => (
              // biome-ignore lint/a11y/useSemanticElements: a picture radio, drawn as a card
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={worn === id}
                className={d.cell}
                onClick={() => choose(id)}
              >
                <span className={d.stage} aria-hidden="true" style={holeStyle(id)}>
                  <span className={d.photo}>
                    {photo ? (
                      <img src={photo} alt="" className={s.avatarImg} draggable={false} />
                    ) : (
                      <span
                        className={s.avatar}
                        style={{ width: '100%', height: '100%', fontSize: '1.1rem' }}
                      >
                        {initials(name)}
                      </span>
                    )}
                  </span>
                  <img
                    src={decorationUrl(id, true, feature?.version ?? '')}
                    alt=""
                    className={d.picture}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                </span>
                <span className={d.name}>{tdc.names[id]}</span>
              </button>
            ))}
          </div>
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
          <div className={s.actions}>
            <Button className={d.action} isDisabled={worn === null} onPress={() => choose(null)}>
              {tdc.none}
            </Button>
            <Button className={d.action} variant="primary" onPress={onClose}>
              {tdc.close}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
