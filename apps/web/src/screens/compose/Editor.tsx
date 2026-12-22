// The message body: Tiptap 3 (MIT), with its formatting bar at the foot of the window (Formatting.tsx). Its output
// is the HTML the send route takes (`bodyIsHtml`). Pasted HTML is
// cleaned first (paste.ts); a pasted picture goes into the text as a `data:` image, which the server turns
// into an inline part of the message.

import { Extension, type Extensions } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { EditorContent, type Editor as TiptapEditor, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { type CSSProperties, useLayoutEffect, useRef } from 'react';
import { t } from '../../strings.ts';
import { type AttachmentDrag, parseAttachmentDrag } from '../mail/attachments/dragFile.ts';
import s from './Compose.module.css';
import { type ComposeFontValue, composeStyleOf } from './defaults.ts';
import { ParagraphLayout } from './layout.ts';
import { cleanPastedHtml } from './paste.ts';
import { hasInlineImage } from './pasteInline.ts';

export type EditorChange = { html: string; text: string };

/** Only web and mail links; a bare host gets `https://`. Null when it is not a link to keep. */
export function normalizeHref(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^(https?:|mailto:)/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`;
  return `https://${v}`;
}

function cssText(style: CSSProperties): string {
  return Object.entries(style as Record<string, string | number>)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`)
    .join(';');
}

function filesOf(data: DataTransfer | null): File[] {
  return data ? [...data.files] : [];
}

/** The editor's schema and keys. */
export function composeExtensions(onSend: () => void): Extensions {
  return [
    StarterKit.configure({
      heading: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
    }),
    // Inline, as mail writes it: a block image would split its paragraph and stand on a line of its own.
    Image.configure({ inline: true, allowBase64: true }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    ParagraphLayout,
    // Before HardBreak, which takes Mod-Enter for a line break.
    Extension.create({
      name: 'sendShortcut',
      priority: 1000,
      addKeyboardShortcuts: () => ({
        'Mod-Enter': () => {
          onSend();
          return true;
        },
      }),
    }),
  ];
}

export function useComposeEditor(opts: {
  html: string;
  /** The writing defaults: the editor shows the text as it will be sent. */
  font?: ComposeFontValue;
  onChange: (change: EditorChange) => void;
  onSend: () => void;
  /** Pictures pasted into the text. */
  onPasteImages: (files: File[]) => void;
  /**
   * HTML pasted or dropped that names pictures of the reading side: the composer fetches them and inserts the
   * result itself. True once it has taken it over.
   */
  onPasteInline: (html: string) => boolean;
  /** Files dropped on the text: they are attached. */
  onDropFiles: (files: File[]) => void;
  /** A tile of a mail dragged from the reading pane. */
  onDropAttachment: (a: AttachmentDrag) => void;
}) {
  const latest = useRef(opts);
  useLayoutEffect(() => {
    latest.current = opts;
  });
  return useEditor({
    immediatelyRender: true,
    injectCSS: false,
    shouldRerenderOnTransaction: false,
    content: opts.html,
    extensions: composeExtensions(() => latest.current.onSend()),
    editorProps: {
      transformPastedHTML: cleanPastedHtml,
      handlePaste: (_view, event) => {
        const html = event.clipboardData?.getData('text/html') ?? '';
        if (hasInlineImage(html) && latest.current.onPasteInline(html)) return true;
        const images = filesOf(event.clipboardData).filter((f) => f.type.startsWith('image/'));
        if (!images.length) return false;
        latest.current.onPasteImages(images);
        return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        const tile = moved ? null : parseAttachmentDrag(event.dataTransfer);
        if (tile) {
          event.preventDefault();
          latest.current.onDropAttachment(tile);
          return true;
        }
        const files = moved ? [] : filesOf(event.dataTransfer);
        const html = moved ? '' : (event.dataTransfer?.getData('text/html') ?? '');
        if (!files.length && hasInlineImage(html) && latest.current.onPasteInline(html)) {
          event.preventDefault();
          return true;
        }
        if (!files.length) return false;
        event.preventDefault();
        latest.current.onDropFiles(files);
        return true;
      },
      attributes: {
        'aria-label': t.composer.body,
        'aria-multiline': 'true',
        role: 'textbox',
        class: s.prose ?? '',
        style: cssText(composeStyleOf(opts.font)),
      },
    },
    onUpdate: ({ editor }) => latest.current.onChange({ html: editor.getHTML(), text: editor.getText() }),
  });
}

export function EditorBody({ editor }: { editor: TiptapEditor }) {
  return <EditorContent editor={editor} className={s.editor} />;
}
