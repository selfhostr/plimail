// The message body: Tiptap 3 (MIT) with its bar at the foot of the window: bold, italic, underline, colour,
// lists, quote, link, emoji, and the button that attaches a file. Its output is the HTML the send route takes (`bodyIsHtml`). Pasted HTML is
// cleaned first (paste.ts); a pasted picture goes into the text as a `data:` image, which the server turns
// into an inline part of the message.
import { Extension } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { EditorContent, type Editor as TiptapEditor, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { type CSSProperties, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogTrigger, Input, Popover } from 'react-aria-components';
import { EmojiPicker } from '../../emoji/lazy.tsx';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { type ComposeFontValue, composeStyleOf, EDITOR_COLORS } from './defaults.ts';
import {
  IconColor,
  IconEmoji,
  IconLink,
  IconList,
  IconOrderedList,
  IconPaperclip,
  IconQuote,
  IconUnderline,
} from './icons.tsx';
import { cleanPastedHtml } from './paste.ts';

/** Colours of the text: the ones a mail reader shows well on a white or a dark page. */
const COLORS = EDITOR_COLORS;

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

export function useComposeEditor(opts: {
  html: string;
  /** The writing defaults: the editor shows the text as it will be sent. */
  font?: ComposeFontValue;
  onChange: (change: EditorChange) => void;
  onSend: () => void;
  /** Pictures pasted into the text. */
  onPasteImages: (files: File[]) => void;
  /** Files dropped on the text: they are attached. */
  onDropFiles: (files: File[]) => void;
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
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
      Image.configure({ allowBase64: true }),
      TextStyle,
      Color,
      // Before HardBreak, which takes Mod-Enter for a line break.
      Extension.create({
        name: 'sendShortcut',
        priority: 1000,
        addKeyboardShortcuts: () => ({
          'Mod-Enter': () => {
            latest.current.onSend();
            return true;
          },
        }),
      }),
    ],
    editorProps: {
      transformPastedHTML: cleanPastedHtml,
      handlePaste: (_view, event) => {
        const images = filesOf(event.clipboardData).filter((f) => f.type.startsWith('image/'));
        if (!images.length) return false;
        latest.current.onPasteImages(images);
        return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        const files = moved ? [] : filesOf(event.dataTransfer);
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

export function Toolbar({ editor, onAttach }: { editor: TiptapEditor; onAttach: () => void }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      link: e.isActive('link'),
      list: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      color: (e.getAttributes('textStyle').color as string | undefined) ?? null,
    }),
  });
  const run = (fn: (chain: ReturnType<TiptapEditor['chain']>) => ReturnType<TiptapEditor['chain']>) =>
    fn(editor.chain().focus()).run();
  return (
    <div role="toolbar" aria-label={t.composer.formatting} className={s.toolbar}>
      <Button
        className={`${s.iconBtn} ${s.toolBtn} ${s.bold}`}
        aria-label={t.composer.bold}
        aria-pressed={active.bold}
        onPress={() => run((c) => c.toggleBold())}
      >
        B
      </Button>
      <Button
        className={`${s.iconBtn} ${s.toolBtn} ${s.italic}`}
        aria-label={t.composer.italic}
        aria-pressed={active.italic}
        onPress={() => run((c) => c.toggleItalic())}
      >
        I
      </Button>
      <Button
        className={`${s.iconBtn} ${s.toolBtn}`}
        aria-label={t.composer.underline}
        aria-pressed={active.underline}
        onPress={() => run((c) => c.toggleUnderline())}
      >
        <IconUnderline />
      </Button>
      <ColorButton editor={editor} color={active.color} />
      <span className={s.toolSep} aria-hidden="true" />
      <Button
        className={`${s.iconBtn} ${s.toolBtn}`}
        aria-label={t.composer.list}
        aria-pressed={active.list}
        onPress={() => run((c) => c.toggleBulletList())}
      >
        <IconList />
      </Button>
      <Button
        className={`${s.iconBtn} ${s.toolBtn}`}
        aria-label={t.composer.orderedList}
        aria-pressed={active.ordered}
        onPress={() => run((c) => c.toggleOrderedList())}
      >
        <IconOrderedList />
      </Button>
      <Button
        className={`${s.iconBtn} ${s.toolBtn}`}
        aria-label={t.composer.quote}
        aria-pressed={active.quote}
        onPress={() => run((c) => c.toggleBlockquote())}
      >
        <IconQuote />
      </Button>
      <span className={s.toolSep} aria-hidden="true" />
      <LinkButton editor={editor} active={active.link} />
      <EmojiButton editor={editor} />
      <Button className={`${s.iconBtn} ${s.toolBtn}`} aria-label={t.composer.attach} onPress={onAttach}>
        <IconPaperclip />
      </Button>
    </div>
  );
}

function ColorButton({ editor, color }: { editor: TiptapEditor; color: string | null }) {
  const [open, setOpen] = useState(false);
  const set = (value: string | null) => {
    const chain = editor.chain().focus();
    if (value) chain.setColor(value).run();
    else chain.unsetColor().run();
    setOpen(false);
  };
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button className={`${s.iconBtn} ${s.toolBtn}`} aria-label={t.composer.color} aria-pressed={!!color}>
        <IconColor />
      </Button>
      <Popover placement="top start" className={s.popover}>
        <Dialog aria-label={t.composer.color} className={s.dialog}>
          <div className={s.swatches}>
            {COLORS.map((c) => (
              <Button
                key={c}
                className={s.swatch}
                aria-label={c}
                data-current={color === c || undefined}
                style={{ background: c }}
                onPress={() => set(c)}
              />
            ))}
          </div>
          <Button className={s.textBtn} onPress={() => set(null)}>
            {t.composer.colorDefault}
          </Button>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function EmojiButton({ editor }: { editor: TiptapEditor }) {
  const [open, setOpen] = useState(false);
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button className={`${s.iconBtn} ${s.toolBtn}`} aria-label={t.composer.emoji}>
        <IconEmoji />
      </Button>
      <Popover placement="top start" className={s.popover}>
        <Dialog aria-label={t.composer.emoji} className={s.emojiDialog}>
          <Suspense fallback={<p className={s.emojiWait}>{t.loading}</p>}>
            <EmojiPicker
              onPick={(emoji) => {
                editor.chain().focus().insertContent(emoji).run();
                setOpen(false);
              }}
            />
          </Suspense>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function LinkButton({ editor, active }: { editor: TiptapEditor; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');
  const apply = () => {
    const url = normalizeHref(href);
    const chain = editor.chain().focus().extendMarkRange('link');
    if (url) chain.setLink({ href: url }).run();
    else chain.unsetLink().run();
    setOpen(false);
  };
  return (
    <DialogTrigger
      isOpen={open}
      onOpenChange={(next) => {
        if (next) setHref((editor.getAttributes('link').href as string | undefined) ?? '');
        setOpen(next);
      }}
    >
      <Button className={`${s.iconBtn} ${s.toolBtn}`} aria-label={t.composer.link} aria-pressed={active}>
        <IconLink />
      </Button>
      <Popover placement="top start" className={s.popover}>
        <Dialog aria-label={t.composer.link} className={s.dialog}>
          <form
            className={s.linkForm}
            onSubmit={(e) => {
              e.preventDefault();
              apply();
            }}
          >
            <Input
              aria-label={t.composer.linkUrl}
              placeholder={t.composer.linkUrl}
              className={s.popInput}
              value={href}
              onChange={(e) => setHref(e.target.value)}
              autoFocus
            />
            <Button type="submit" className={s.textBtn}>
              {href.trim() || !active ? t.composer.linkApply : t.composer.linkRemove}
            </Button>
          </form>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
