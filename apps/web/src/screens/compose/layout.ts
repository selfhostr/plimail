// What the formatting bar (Formatting.tsx) does to a paragraph beyond Tiptap's own marks and nodes: alignment and
// indent, written as the inline styles every mail client reads (`text-align`, `margin-left`); and the sizes of « TT ».
import { type ChainedCommands, Extension } from '@tiptap/core';
import type { Editor as TiptapEditor } from '@tiptap/react';

export const ALIGNS = ['left', 'center', 'right', 'justify'] as const;
export type Align = (typeof ALIGNS)[number];

/** How far one step of indent moves a paragraph, as mail clients write it; and how many steps at most. */
const INDENT_PX = 40;
const MAX_INDENT = 8;

/** The sizes of « TT », as Gmail offers them; Normal is no size at all (the writing default). */
export const TEXT_SIZES = [
  { id: 'small', value: '12px' },
  { id: 'normal', value: null },
  { id: 'large', value: '18px' },
  { id: 'huge', value: '24px' },
] as const;

/** Indents the paragraphs of the selection by one step (`dir` 1) or back (-1); in a list, the item moves a level. */
export function indentBy(editor: TiptapEditor, dir: 1 | -1): boolean {
  if (editor.isActive('listItem')) {
    return dir > 0 ? editor.commands.sinkListItem('listItem') : editor.commands.liftListItem('listItem');
  }
  const current = Number(editor.getAttributes('paragraph').indent ?? 0);
  const next = Math.min(MAX_INDENT, Math.max(0, current + dir));
  return next !== current && editor.commands.updateAttributes('paragraph', { indent: next });
}

/** Back to plain text: no mark (bold, colour, font, link...), no alignment, no indent. Lists and quotes stay. */
export function clearFormatting(chain: ChainedCommands): ChainedCommands {
  return chain.unsetAllMarks().updateAttributes('paragraph', { textAlign: null, indent: 0 });
}

/**
 * Alignment and indent of a paragraph, written as the inline styles every mail client reads (`text-align`,
 * `margin-left`), with the usual shortcuts.
 */
export const ParagraphLayout = Extension.create({
  name: 'paragraphLayout',
  addGlobalAttributes: () => [
    {
      types: ['paragraph'],
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (el: HTMLElement) =>
            (ALIGNS as readonly string[]).includes(el.style.textAlign) && el.style.textAlign !== 'left'
              ? el.style.textAlign
              : null,
          renderHTML: (a: Record<string, unknown>) =>
            a.textAlign ? { style: `text-align: ${String(a.textAlign)}` } : {},
        },
        indent: {
          default: 0,
          parseHTML: (el: HTMLElement) =>
            Math.min(
              MAX_INDENT,
              Math.max(0, Math.round((Number.parseFloat(el.style.marginLeft) || 0) / INDENT_PX)),
            ),
          renderHTML: (a: Record<string, unknown>) =>
            Number(a.indent) > 0 ? { style: `margin-left: ${Number(a.indent) * INDENT_PX}px` } : {},
        },
      },
    },
  ],
  addKeyboardShortcuts() {
    const align = (value: Align) => () =>
      this.editor.commands.updateAttributes('paragraph', { textAlign: value === 'left' ? null : value });
    return {
      'Mod-Shift-l': align('left'),
      'Mod-Shift-e': align('center'),
      'Mod-Shift-r': align('right'),
      'Mod-Shift-j': align('justify'),
      'Mod-]': () => indentBy(this.editor, 1),
      'Mod-[': () => indentBy(this.editor, -1),
      'Mod-\\': () => clearFormatting(this.editor.chain()).run(),
    };
  },
});
