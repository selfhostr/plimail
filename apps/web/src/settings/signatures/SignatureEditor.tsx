// The signature editor: the one of the Écrire screen (screens/compose/Editor.tsx, Tiptap 3 with
// StarterKit) without headings, code and rule, and without the send shortcut. Its output is the HTML the
// library takes as is; the server sanitizes it.
import { type Editor, EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogTrigger, Input, Popover } from 'react-aria-components';
import { IconButton, kit } from '../kit/Kit.tsx';
import s from './SignatureEditor.module.css';
import { sg } from './strings.ts';

/** Only web and mail links; a bare host gets `https://`. Null when it is not a link to keep. */
export function normalizeHref(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^(https?:|mailto:)/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`;
  return `https://${v}`;
}

function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const IconLink = (
  <Svg>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Svg>
);
const IconList = (
  <Svg>
    <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
  </Svg>
);

export function SignatureEditor({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  const latest = useRef(onChange);
  useLayoutEffect(() => {
    latest.current = onChange;
  });
  const editor = useEditor({
    immediatelyRender: true,
    injectCSS: false,
    shouldRerenderOnTransaction: false,
    content: html,
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        blockquote: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
    ],
    editorProps: {
      attributes: {
        'aria-label': sg.contentLabel,
        'aria-multiline': 'true',
        role: 'textbox',
        class: s.prose ?? '',
      },
    },
    onUpdate: ({ editor: e }) => latest.current(e.isEmpty ? '' : e.getHTML()),
  });
  if (!editor) return null;
  return (
    <div className={s.box}>
      <Toolbar editor={editor} />
      <EditorContent editor={editor} className={s.editor} />
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      link: e.isActive('link'),
      list: e.isActive('bulletList'),
    }),
  });
  return (
    <div role="toolbar" aria-label={sg.formatting} className={s.toolbar}>
      <IconButton
        aria-label={sg.bold}
        aria-pressed={active.bold}
        onPress={() => editor.chain().focus().toggleBold().run()}
        icon={<span className={s.bold}>B</span>}
      />
      <IconButton
        aria-label={sg.italic}
        aria-pressed={active.italic}
        onPress={() => editor.chain().focus().toggleItalic().run()}
        icon={<span className={s.italic}>I</span>}
      />
      <LinkButton editor={editor} active={active.link} />
      <IconButton
        aria-label={sg.list}
        aria-pressed={active.list}
        onPress={() => editor.chain().focus().toggleBulletList().run()}
        icon={IconList}
      />
    </div>
  );
}

function LinkButton({ editor, active }: { editor: Editor; active: boolean }) {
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
      <Button className={kit.iconBtn} aria-label={sg.link} aria-pressed={active}>
        {IconLink}
      </Button>
      <Popover placement="bottom start" className={s.popover}>
        <Dialog aria-label={sg.link} className={s.dialog}>
          <form
            className={s.linkForm}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              // The popover is portaled, but React still bubbles its events to the dialog's own form.
              e.stopPropagation();
              apply();
            }}
          >
            <Input
              aria-label={sg.linkUrl}
              placeholder={sg.linkUrl}
              className={s.linkInput}
              value={href}
              onChange={(e) => setHref(e.target.value)}
              autoFocus
            />
            <Button type="submit" className={kit.textBtn}>
              {href.trim() || !active ? sg.linkApply : sg.linkRemove}
            </Button>
          </form>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
