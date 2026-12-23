// The decoration drawn around an avatar: a frame, 2.29 times the avatar, centred on it, taking no room and catching no
// click. `Decoration` is the image, to put inside an avatar that is `position: relative`; `Frame` wraps an avatar that
// is not (the rail, the mail list, the contacts...) and draws the decoration of a member (`userId`) or of the person
// behind a mail address, with nothing at all around an avatar that has none.
import type { ChatDecorationId } from '@plimail/contract';
import type { CSSProperties, ReactNode } from 'react';
import d from './Decoration.module.css';
import { decorationUrl, useDecorationOf, useDecorationVersion } from './store.ts';

export const decorationRoot = d.root;

/** Below this diameter (px) a frame is a smudge: none is drawn. */
export const FRAME_MIN_SIZE = 24;
/** The 480 px image is drawn at more than this size (px): the small one is 128 px. */
const BIG_FROM = 64;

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
  bleed,
  children,
}: {
  userId?: string | null | undefined;
  address?: string | null | undefined;
  size: number;
  /** How far the frame may go beyond the avatar's box, as a share of it (default 0.12): where the room around is empty. */
  bleed?: number;
  children: ReactNode;
}) {
  const id = useDecorationOf({ userId, address });
  if (!id || size < FRAME_MIN_SIZE) return children;
  return (
    <span className={d.frame} style={bleed === undefined ? undefined : ({ '--r': bleed } as CSSProperties)}>
      {children}
      <Decoration id={id} big={size * (1 + 2 * (bleed ?? 0.12)) >= BIG_FROM} />
    </span>
  );
}
