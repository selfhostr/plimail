// Text size and density (Réglages > Général), kept as the old preferences `fontSize` and `layout`: the old app
// wrote `compact` and `comfortable` for its list, and a size name for the text. The density now spaces the whole
// app (global.css), not only the mail list.
import { useEffect } from 'react';

export type TextSize = 'small' | 'normal' | 'large';
export type Density = 'compact' | 'normal' | 'airy';

export const textSizeOf = (v: unknown): TextSize => (v === 'small' || v === 'large' ? v : 'normal');
export const densityOf = (v: unknown): Density =>
  v === 'compact' ? 'compact' : v === 'comfortable' ? 'airy' : 'normal';
/** What `layout` holds for each density. */
export const layoutValue: Record<Density, string> = {
  compact: 'compact',
  normal: 'default',
  airy: 'comfortable',
};

/** Puts the choices on <html>, where global.css reads them. */
export function applyAppearance(root: HTMLElement, p: { fontSize?: unknown; layout?: unknown } | undefined) {
  root.dataset.textSize = textSizeOf(p?.fontSize);
  root.dataset.density = densityOf(p?.layout);
}

export function useAppearance(p: { fontSize?: unknown; layout?: unknown } | undefined) {
  const size = p?.fontSize;
  const layout = p?.layout;
  useEffect(() => applyAppearance(document.documentElement, { fontSize: size, layout }), [size, layout]);
}
