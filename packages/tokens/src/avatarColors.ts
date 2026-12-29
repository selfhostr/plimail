// The colours of the round avatars of the users of a server. The server gives each user an index into this list
// (`users.avatar_color`, never changed by anyone), so the same person has the same colour on every screen and
// every device. iOS and Android copy the list; the order is part of the contract (an index names a colour), so a
// colour is never moved, only added at the end (and AVATAR_COLOR_COUNT in apps/api/src/migrations.ts with it).
// Initials are white on each: 4.5:1 at least, muted enough for the dark interface and right on the light one.
// Neighbours in the list are far apart in hue, so users made one after the other do not look alike.

export const avatarColors = [
  '#7a3f2c', // rust
  '#2c5f52', // green
  '#8d3f8d', // magenta
  '#576d31', // moss
  '#2b4a7f', // blue
  '#8a5a1f', // amber
  '#366d78', // teal
  '#8d3f5c', // rose
  '#34743f', // forest
  '#5b3b7a', // violet
  '#6b6a28', // olive
  '#55606f', // slate
] as const;

/**
 * The colour of a channel of the Messagerie, from its id: every client computes the same one, so the rule is fixed.
 * FNV-1a 32-bit (offset 0x811c9dc5, prime 0x01000193, wrapping) over the UTF-8 bytes of the id in lowercase, then
 * modulo CHANNEL_COLOR_COUNT. The count stays 12 when the list above grows at its end: no channel changes colour.
 * The mark is a small square of that colour with a white sign on it; a muted channel shows the square at 45 %.
 */
export const CHANNEL_COLOR_COUNT = 12;

export function channelColorIndex(id: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(id.toLowerCase()))
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash % CHANNEL_COLOR_COUNT;
}

/** The text colour on every avatar colour. */
export const avatarText = '#ffffff';

/** `var(--a3)`: the CSS variable `tokens.css` defines for an index. */
export const avatarVar = (index: number): string => `var(--a${index})`;
