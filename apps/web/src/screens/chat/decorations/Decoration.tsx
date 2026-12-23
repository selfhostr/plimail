// The decoration drawn around a chat photo: a frame, 2.29 times the photo, centred on it.
import type { ChatDecorationId } from '@plimail/contract';
import { useDecorationsFeature } from '../me.ts';
import d from './Decoration.module.css';
import { decorationUrl } from './decorations.ts';

export const decorationRoot = d.root;

/** Fills the avatar it is put in (the avatar is `position: relative`). Nothing for no decoration. */
export function Decoration({
  id,
  big,
}: {
  id: ChatDecorationId | null | undefined;
  big?: boolean | undefined;
}) {
  const feature = useDecorationsFeature();
  if (!id || !feature?.available.has(id)) return null;
  return (
    <img
      className={d.decoration}
      src={decorationUrl(id, !!big, feature.version)}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      draggable={false}
      data-decoration={id}
    />
  );
}
