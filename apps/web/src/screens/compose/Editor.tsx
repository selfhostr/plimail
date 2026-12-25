// The message body: Tiptap 3 (MIT), with its formatting bar at the foot of the window (Formatting.tsx). Its output
// is the HTML the send route takes (`bodyIsHtml`). Pasted HTML is
// cleaned first (paste.ts); a pasted picture goes into the text as a `data:` image, which the server turns
// into an inline part of the message.

import { Extension, type Extensions, getText, getTextSerializersFromSchema } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { DOMSerializer } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { EditorContent, type Editor as TiptapEditor, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import { type AttachmentDrag, parseAttachmentDrag } from '../mail/attachments/dragFile.ts';
import s from './Compose.module.css';
import { type ComposeFontValue, composeStyleOf } from './defaults.ts';
import { ParagraphLayout } from './layout.ts';
import type { Written } from './liveDraft.ts';
import { cleanPastedHtml } from './paste.ts';
import { hasInlineImage } from './pasteInline.ts';
import { pictureSource } from './savedDraft.ts';

/**
 * What `getHTML()` and `getText()` of the editor give for its text as it is now, whenever it is asked: the document
 * never changes, and an editor destroyed since has no schema left to read it with. The HTML is written in a document
 * apart: in the page's own, each picture would be loaded again.
 */
export function writtenIn(editor: Pick<TiptapEditor, 'schema' | 'state'>): () => Written {
  const { schema } = editor;
  const { doc } = editor.state;
  const html = () => {
    const apart = document.implementation.createHTMLDocument();
    const box = apart.createElement('div');
    DOMSerializer.fromSchema(schema).serializeFragment(doc.content, { document: apart }, box);
    return box.innerHTML;
  };
  return () => ({
    html: html(),
    text: getText(doc, { blockSeparator: '\n\n', textSerializers: getTextSerializersFromSchema(schema) }),
  });
}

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

/** What a picture is drawn as: from `sourceOf`, its place marked when there is nothing to show. */
function drawPicture(attributes: Record<string, unknown>, sourceOf: (src: string) => string | null) {
  const dom = document.createElement('img');
  const { src, ...rest } = attributes;
  for (const [name, value] of Object.entries(rest))
    if (value !== null && value !== undefined) dom.setAttribute(name, String(value));
  const shown = typeof src === 'string' ? sourceOf(src) : null;
  if (shown === null) dom.dataset.held = '';
  else dom.src = shown;
  return { dom };
}

/**
 * Pictures drawn from `sourceOf`; the message keeps their own address. The rule is given twice. Tiptap takes the views of
 * its extensions away when the window closes and draws the text again without them: each picture was then fetched from
 * its sender at that instant, who saw the reader's address. The view of a ProseMirror plugin stays.
 */
const imageShownFrom = (sourceOf: (src: string) => string | null) =>
  Image.extend({
    addNodeView:
      () =>
      ({ HTMLAttributes }) =>
        drawPicture(HTMLAttributes, sourceOf),
    addProseMirrorPlugins() {
      const { HTMLAttributes } = this.options;
      return [
        ...(this.parent?.() ?? []),
        new Plugin({
          key: new PluginKey('pictureSource'),
          props: {
            nodeViews: { [this.name]: (node) => drawPicture({ ...HTMLAttributes, ...node.attrs }, sourceOf) },
          },
        }),
      ];
    },
  });

/** The editor's schema and keys. `sourceOf`: where a picture is shown from (`pictureSource`). */
export function composeExtensions(
  onSend: () => void,
  sourceOf: (src: string) => string | null = (src) => src,
): Extensions {
  return [
    StarterKit.configure({
      heading: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
    }),
    // Inline, as mail writes it: a block image would split its paragraph and stand on a line of its own.
    imageShownFrom(sourceOf).configure({ inline: true, allowBase64: true }),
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
  /** Where the remote pictures of `html` may be shown from, by their own address. */
  images?: Readonly<Record<string, string>> | undefined;
  /** The writing defaults: the editor shows the text as it will be sent. */
  font?: ComposeFontValue;
  /** The text changed; `read` gives it when it is needed. */
  onChange: (read: () => Written) => void;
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
  const [extensions] = useState(() =>
    composeExtensions(() => latest.current.onSend(), pictureSource(opts.html, opts.images)),
  );
  return useEditor({
    immediatelyRender: true,
    injectCSS: false,
    shouldRerenderOnTransaction: false,
    content: opts.html,
    extensions,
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
    onUpdate: ({ editor }) => latest.current.onChange(writtenIn(editor)),
  });
}

export function EditorBody({ editor }: { editor: TiptapEditor }) {
  return <EditorContent editor={editor} className={s.editor} />;
}
