// The writing defaults of Réglages › Courrier › Rédaction (`composeFontFamily`, `composeFontSize`,
// `composeFontColor` of the preferences) and how they reach a message: as `composeFont` of the send routes, which
// the server writes as an inline style on the container of the body, and as the style of the editor.
import type { CSSProperties } from 'react';
import type { Prefs } from '../../settings/prefs.ts';

/** What `composeFont` of `mailSend.send` and `mailSend.saveDraft` takes. */
export type ComposeFontValue = { family?: string; size?: string; color?: string };

/**
 * The fonts a recipient has almost everywhere. Each stack is made of names, commas and quotes only, which is what the
 * server accepts in a style attribute. The empty stack is the client's own font.
 */
export const FONT_STACKS = [
  { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  { label: 'Helvetica', stack: 'Helvetica, Arial, sans-serif' },
  { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  { label: 'Georgia', stack: 'Georgia, serif' },
  { label: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  { label: 'Courier New', stack: "'Courier New', Courier, monospace" },
  { label: 'Tahoma', stack: 'Tahoma, Geneva, sans-serif' },
  { label: 'Trebuchet MS', stack: "'Trebuchet MS', Helvetica, sans-serif" },
] as const;

export const FONT_SIZES = ['10px', '11px', '12px', '13px', '14px', '16px', '18px', '20px'] as const;

/** Text colours: a black, a dark grey, and the palette of the editor's colour button. */
export const TEXT_COLORS = [
  { value: '#000000', label: 'Noir' },
  { value: '#434343', label: 'Gris foncé' },
  { value: '#d93025', label: 'Rouge' },
  { value: '#e8710a', label: 'Orange' },
  { value: '#b08800', label: 'Ocre' },
  { value: '#188038', label: 'Vert' },
  { value: '#1a73e8', label: 'Bleu' },
  { value: '#9334e6', label: 'Violet' },
  { value: '#c2185b', label: 'Rose' },
  { value: '#5f6368', label: 'Gris' },
] as const;

/** The colours of the editor's colour button: the palette without the two darkest. */
export const EDITOR_COLORS = TEXT_COLORS.slice(2).map((c) => c.value);

/** The defaults of the preferences, or undefined when none is set (the message then carries no style). */
export function composeFontOf(p: Prefs | undefined): ComposeFontValue | undefined {
  const family = p?.composeFontFamily?.trim();
  const size = p?.composeFontSize?.trim();
  const color = p?.composeFontColor?.trim();
  if (!family && !size && !color) return undefined;
  return { ...(family ? { family } : {}), ...(size ? { size } : {}), ...(color ? { color } : {}) };
}

/** The same defaults as the style the editor shows. */
export function composeStyleOf(font: ComposeFontValue | undefined): CSSProperties {
  return {
    ...(font?.family ? { fontFamily: font.family } : {}),
    ...(font?.size ? { fontSize: font.size } : {}),
    ...(font?.color ? { color: font.color } : {}),
  };
}
