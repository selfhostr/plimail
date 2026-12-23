// The decoration drawn around an avatar: a frame, 2.29 times the avatar, centred on it, taking no room and catching no
// click. `Decoration` is the image, to put inside an avatar that is `position: relative`; `Frame` wraps an avatar that
// is not (the rail, the mail list, the contacts...) and draws the decoration of a member (`userId`) or of the person
// behind a mail address, with nothing at all around an avatar that has none.
import type { ChatDecorationId } from '@plimail/contract';
import type { ReactNode } from 'react';
import d from './Decoration.module.css';
import { decorationUrl, useDecorationOf, useDecorationVersion } from './store.ts';

export const decorationRoot = d.root;

/** Below this diameter (px) a frame is a smudge: none is drawn. */
export const FRAME_MIN_SIZE = 24;
/** From this diameter (px) the 480 px image is used, else the small one. */
const BIG_FROM = 56;

export function Decoration({
  id,
  big,
}: {
  id: ChatDecorationId | null | undefined;
  big?: boolean | undefined;
}) {
  const version = useDecorationVersion();
  if (!id || version === null) return null;
  return (
    <img
      className={d.decoration}
      src={decorationUrl(id, !!big, version)}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      draggable={false}
      data-decoration={id}
    />
  );
}

/** `size`: the avatar's diameter in px. Under `FRAME_MIN_SIZE` nothing is drawn (the avatar is returned as it is). */
export function Frame({
  userId,
  address,
  size,
  children,
}: {
  userId?: string | null | undefined;
  address?: string | null | undefined;
  size: number;
  children: ReactNode;
}) {
  const id = useDecorationOf({ userId, address });
  if (!id || size < FRAME_MIN_SIZE) return children;
  return (
    <span className={d.frame}>
      {children}
      <Decoration id={id} big={size >= BIG_FROM} />
    </span>
  );
}
