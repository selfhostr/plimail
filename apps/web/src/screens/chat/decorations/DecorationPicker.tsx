// The decoration picker (profile menu of the Messagerie): the fifteen around the user's own photo, « none », and
// the lock line of those still to come. A click wears one at once; what is locked cannot be pressed.
import { CHAT_DECORATIONS, type ChatDecorationItem } from '@plimail/contract';
import { Button, cx } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { useMember } from '../api.ts';
import s from '../Chat.module.css';
import { useDecorationsFeature } from '../me.ts';
import { initials } from '../model.ts';
import { useDecorations, useWearDecoration } from './api.ts';
import d from './Decorations.module.css';
import { decorationUrl } from './decorations.ts';
import { tdc } from './moreStrings.ts';

/** Why a decoration cannot be worn yet. */
export function lockLine(item: ChatDecorationItem): string | null {
  if (item.state === 'reserved') return tdc.reserved;
  if (item.state === 'locked') return item.inDays === 1 ? tdc.tomorrow : tdc.inDays(item.inDays ?? 0);
  return null;
}

/** The user's own photo (or initials) in the middle of a picture. */
function Photo({ name, url }: { name: string; url: string | null }) {
  return (
    <span className={d.photo}>
      {url ? (
        <img src={url} alt="" className={s.avatarImg} draggable={false} />
      ) : (
        <span className={s.avatar} style={{ width: '100%', height: '100%', fontSize: '1.1rem' }}>
          {initials(name)}
        </span>
      )}
    </span>
  );
}

export function DecorationPicker({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string;
  onClose: () => void;
}) {
  const state = useDecorations();
  const feature = useDecorationsFeature();
  const wear = useWearDecoration();
  const photo = useMember(userId)?.photoUrl ?? null;
  const [error, setError] = useState<string | null>(null);
  const items =
    state.data?.items ??
    CHAT_DECORATIONS.filter((id) => feature?.available.has(id)).map((id) => ({
      id,
      state: 'locked' as const,
      inDays: 1,
    }));
  const worn = state.data?.worn ?? null;
  const choose = (id: ChatDecorationItem['id'] | null) => {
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
            {items.map((item) => {
              const line = lockLine(item);
              const on = worn === item.id;
              const locked = item.state !== 'unlocked';
              return (
                // biome-ignore lint/a11y/useSemanticElements: a picture radio, drawn as a card
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-disabled={locked}
                  className={d.cell}
                  onClick={() => {
                    if (!locked) choose(item.id);
                  }}
                >
                  <span className={d.stage}>
                    <Photo name={name} url={photo} />
                    <img
                      src={decorationUrl(item.id, true, feature?.version ?? '')}
                      alt=""
                      className={d.picture}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                    />
                  </span>
                  <span className={d.name}>{tdc.names[item.id]}</span>
                  <span className={d.sub} data-state={on ? 'worn' : undefined}>
                    {on ? tdc.worn : line}
                  </span>
                </button>
              );
            })}
          </div>
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
          <div className={s.actions}>
            <Button isDisabled={worn === null} onPress={() => choose(null)}>
              {tdc.none}
            </Button>
            <Button variant="primary" onPress={onClose}>
              {tdc.close}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
