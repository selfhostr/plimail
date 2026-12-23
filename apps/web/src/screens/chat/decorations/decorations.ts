// The images of the decorations are files of the server, not of the app (their licence does not allow republishing
// them): `/api/chat/decorations/images/<id>.webp` at 480 px and `<id>-small.webp` for the lists, fetched when an image
// is drawn, with a long cache (the version of the files is in the URL, from chat.me).
import type { ChatDecorationId } from '@plimail/contract';

/**
 * The URL of a decoration. The hole for the photo has a radius of 480 / 4.9 pixels, so the image is drawn 2.29 times
 * the size of the photo (`Decoration.module.css`): `big` for a photo past ~60 px, the small file below.
 */
export function decorationUrl(id: ChatDecorationId, big: boolean, version: string): string {
  return `/api/chat/decorations/images/${id}${big ? '' : '-small'}.webp?v=${encodeURIComponent(version)}`;
}
