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

/** The text colour on every avatar colour. */
export const avatarText = '#ffffff';

/** `var(--a3)`: the CSS variable `tokens.css` defines for an index. */
export const avatarVar = (index: number): string => `var(--a${index})`;
