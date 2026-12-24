// The decoration drawn around an avatar: a frame about twice the avatar, centred on it, taking no room and catching no
// click. `Decoration` is the image, to put inside an avatar that is `position: relative`; `Frame` wraps an avatar that
// is not (the rail) and draws the decoration of a member (`userId`), with nothing at all around an avatar that has none.
// Only the Messagerie shows them: never a mail, a contact, the settings or another page.
import type { ChatDecorationId } from '@plimail/contract';
import type { CSSProperties, ReactNode } from 'react';
import d from './Decoration.module.css';
import { decorationUrl, useDecorationOf, useDecorationVersion } from './store.ts';

export const decorationRoot = d.root;

/** Below this diameter (px) a frame is a smudge: none is drawn. */
export const FRAME_MIN_SIZE = 24;
/** The 480 px image is drawn at more than this size (px): the small one is 128 px. */
const BIG_FROM = 64;

/**
 * The hole of each ring as a share of the image's width, measured on the real images (the median, over six
 * directions, of the distance from the centre to the first opaque pixel). The default is 0.41.
 */
export const RING_HOLE: Partial<Record<ChatDecorationId, number>> = {
  amethyste: 0.35,
  cuivre: 0.43,
  cyber: 0.34,
  emeraude: 0.43,
  faucheuse: 0.38,
  inferno: 0.38,
  ocean: 0.31,
  phenix: 0.43,
};

export const holeStyle = (id: ChatDecorationId): CSSProperties | undefined => {
  const hole = RING_HOLE[id];
  return hole === undefined ? undefined : ({ '--hole': hole } as CSSProperties);
};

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
      style={holeStyle(id)}
    />
  );
}

/** `size`: the avatar's diameter in px. Under `FRAME_MIN_SIZE` nothing is drawn (the avatar is returned as it is). */
export function Frame({
  userId,
  size,
  photo,
  children,
}: {
  userId?: string | null | undefined;
  size: number;
  /** The share of the avatar's box the photo keeps (default 0.75): the frame takes the empty room around it. */
  photo?: number;
  children: ReactNode;
}) {
  const id = useDecorationOf({ userId });
  if (!id || size < FRAME_MIN_SIZE) return children;
  return (
    <span
      className={d.frame}
      data-decoration-zone=""
      style={photo === undefined ? undefined : ({ '--p': photo } as CSSProperties)}
    >
      {children}
      <Decoration id={id} big={(size * (photo ?? 0.75)) / 0.41 >= BIG_FROM} />
    </span>
  );
}
