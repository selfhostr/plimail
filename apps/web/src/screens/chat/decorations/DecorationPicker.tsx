// The decoration picker, next to the change of photo in the profile menu: the decorations of the server around the
// user's own photo (or their initial), « none », a click chooses and shows at once.
import { ApiError } from '@plimail/client';
import type { ChatMember } from '@plimail/contract';
import { Button, cx } from '@plimail/ui';
import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { avatarStyle } from '../../../avatarStyle.ts';
import { useMembers } from '../api.ts';
import s from '../Chat.module.css';
import { useDecorationsFeature } from '../me.ts';
import { initials } from '../model.ts';
import { nameOf } from '../PeoplePicker.tsx';
import { playOnce } from './animate.ts';
import { useTakenDecorations, useWearDecoration } from './api.ts';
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
  const people = useMembers().data?.members ?? [];
  const member = people.find((m) => m.id === userId);
  const taken = useTakenDecorations();
  const wear = useWearDecoration();
  const [error, setError] = useState<{ takenBy: string | null } | 'failed' | null>(null);
  const photo = member?.photoUrl ?? null;
  const worn = member?.decoration ?? null;
  const ids = [...(feature?.available ?? [])];
  /** Who wears `id` among the people this user knows of, or null (nobody, or somebody they do not know of). */
  const holderOf = (id: (typeof ids)[number]): ChatMember | null =>
    people.find((m) => m.decoration === id && m.id !== userId) ?? null;
  const choose = (id: (typeof ids)[number] | null) => {
    setError(null);
    wear.mutate(id, {
      onError: (err) => {
        const body = err instanceof ApiError && err.code === 'decoration_taken' ? err.body : null;
        const by = (body as { takenBy?: { userId?: string } | null } | null)?.takenBy?.userId;
        setError(body ? { takenBy: by ?? null } : 'failed');
      },
    });
  };
  const justTaken = (() => {
    if (error === null || error === 'failed') return null;
    const who = people.find((m) => m.id === error.takenBy);
    return who ? tdc.justTaken(nameOf(who)) : tdc.justTakenUnknown;
  })();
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
            {ids.map((id) => {
              const holder = holderOf(id);
              const lost = worn !== id && (holder !== null || taken.has(id));
              const label = lost
                ? holder
                  ? tdc.labelWorn(tdc.names[id], nameOf(holder))
                  : tdc.labelTaken(tdc.names[id])
                : tdc.names[id];
              const shown = lost ? holder : member;
              const shownPhoto = shown?.photoUrl ?? null;
              const shownName = shown ? nameOf(shown) : name;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a picture radio, drawn as a card
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={worn === id}
                  aria-disabled={lost || undefined}
                  aria-label={label}
                  className={d.cell}
                  onClick={(e) => {
                    if (lost) return;
                    choose(id);
                    playOnce(e.currentTarget);
                  }}
                >
                  <span className={d.stage} aria-hidden="true" style={holeStyle(id)}>
                    <span className={d.photo}>
                      {lost && !holder ? (
                        <span className={cx(s.avatar, d.unknown)} style={{ width: '100%', height: '100%' }} />
                      ) : shownPhoto ? (
                        <img src={shownPhoto} alt="" className={s.avatarImg} draggable={false} />
                      ) : (
                        <span
                          className={s.avatar}
                          style={{
                            width: '100%',
                            height: '100%',
                            fontSize: '1.1rem',
                            ...avatarStyle(shown?.avatarColor),
                          }}
                        >
                          {initials(shownName)}
                        </span>
                      )}
                    </span>
                    <img
                      src={decorationUrl(id, true, feature?.version ?? '')}
                      alt=""
                      className={d.picture}
                      data-decoration={id}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                    />
                  </span>
                  <span className={d.name} aria-hidden="true">
                    {tdc.names[id]}
                  </span>
                  {lost && (
                    <span className={d.by} aria-hidden="true">
                      {holder ? tdc.takenBy(nameOf(holder)) : tdc.taken}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {error && (
            <p className={s.error} role="alert">
              {error === 'failed' ? tdc.failed : justTaken}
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
