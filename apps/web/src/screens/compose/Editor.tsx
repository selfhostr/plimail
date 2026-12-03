// The message body: Tiptap 3 (MIT core and StarterKit only) with the minimal bar of the mockup: bold,
// italic, link, list, quote. Its output is the HTML the send route takes (`bodyIsHtml`). Pasted HTML is
// cleaned first (paste.ts); a pasted picture goes into the text as a `data:` image, which the server turns
// into an inline part of the message.
import { Extension } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { EditorContent, type Editor as TiptapEditor, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogTrigger, Input, Popover } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { IconLink, IconList, IconPaperclip, IconQuote } from './icons.tsx';
import { cleanPastedHtml } from './paste.ts';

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

function filesOf(data: DataTransfer | null): File[] {
  return data ? [...data.files] : [];
}

export function useComposeEditor(opts: {
  html: string;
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
      link: e.isActive('link'),
      list: e.isActive('bulletList'),
      quote: e.isActive('blockquote'),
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
      <LinkButton editor={editor} active={active.link} />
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
        aria-label={t.composer.quote}
        aria-pressed={active.quote}
        onPress={() => run((c) => c.toggleBlockquote())}
      >
        <IconQuote />
      </Button>
      <Button className={`${s.iconBtn} ${s.toolBtn}`} aria-label={t.composer.attach} onPress={onAttach}>
        <IconPaperclip />
      </Button>
    </div>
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
      <Popover placement="bottom start" className={s.popover}>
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
