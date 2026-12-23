import type { CSSProperties } from 'react';

/**
 * The ground of the round avatar of a user of the server: the colour the server gave them (`avatarColor`, an
 * index into the palette of `@plimail/tokens`, defined as `--a<index>` in tokens.css), white initials on
 * it. No index (an old server, a former member): no style, the neutral ground of the stylesheet.
 */
export const avatarStyle = (index: number | undefined): CSSProperties | undefined =>
  index === undefined
    ? undefined
    : { background: `var(--a${index})`, color: '#fff' };
