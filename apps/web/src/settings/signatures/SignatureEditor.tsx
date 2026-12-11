// The signature editor: the one of the Écrire screen (screens/compose/Editor.tsx, Tiptap 3 with
// StarterKit) without headings, code and rule, and without the send shortcut. Its output is the HTML the
// library takes as is; the server sanitizes it. Images (button, paste, drop) are uploaded at once and
// named by their server path (./images.ts); a data: image already in the signature is shown and kept.
import Image from '@tiptap/extension-image';
import { type Editor, EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogTrigger, Input, Popover } from 'react-aria-components';
import { ErrorText, IconButton, kit } from '../kit/Kit.tsx';
import {
  imageFiles,
  insertWidth,
  isRasterDataUrl,
  SIGNATURE_IMAGE_TYPES,
  uploadSignatureImage,
} from './images.ts';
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
const IconImage = (
  <Svg>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="m20.5 16-5-5-8.5 8.5" />
  </Svg>
);
const IconList = (
  <Svg>
    <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
  </Svg>
);

/** The image node, but a data: source is read only when it is a raster picture. */
const RasterImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: (el) => {
          const src = (el as HTMLElement).getAttribute('src') ?? '';
          return /^data:/i.test(src) && !isRasterDataUrl(src) ? false : null;
        },
      },
    ];
  },
});

export function SignatureEditor({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  const latest = useRef(onChange);
  useLayoutEffect(() => {
    latest.current = onChange;
  });
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<Editor | null>(null);

  /** Uploads each image in turn and inserts it where the caret is (or at `pos`, a drop). */
  const insertImages = async (files: File[], pos?: number) => {
    const ed = editorRef.current;
    if (!ed || !files.length) return;
    setError(null);
    let at = pos;
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const img = await uploadSignatureImage(file);
        const width = insertWidth(img.width);
        const node = { type: 'image', attrs: { src: img.src, alt: '', ...(width ? { width } : {}) } };
        if (at === undefined) ed.chain().focus().insertContent(node).run();
        else {
          ed.chain().focus().insertContentAt(at, node).run();
          at = ed.state.selection.to;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const insertRef = useRef(insertImages);
  useLayoutEffect(() => {
    insertRef.current = insertImages;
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
      // Inline, so a logo can sit next to a name. A signature kept from elsewhere (an import, a paste) carries
      // its logo as a data: image, which the server keeps and sends: the editor has to show it, or it looks
      // lost and the next save drops it. Only raster kinds (never SVG); a pasted or dropped file still goes
      // through the upload.
      RasterImage.configure({ inline: true, allowBase64: true }),
    ],
    editorProps: {
      attributes: {
        'aria-label': sg.contentLabel,
        'aria-multiline': 'true',
        role: 'textbox',
        class: s.prose ?? '',
      },
      handlePaste: (_view, event) => {
        const files = imageFiles(event.clipboardData);
        if (!files.length) return false;
        void insertRef.current(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = moved ? [] : imageFiles(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertRef.current(files, pos);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => latest.current(e.isEmpty ? '' : e.getHTML()),
  });
  editorRef.current = editor;
  if (!editor) return null;
  return (
    <div className={s.wrap}>
      <div className={s.box}>
        <Toolbar editor={editor} onImages={(files) => void insertImages(files)} uploading={uploading > 0} />
        <EditorContent editor={editor} className={s.editor} />
      </div>
      {uploading > 0 ? (
        <p className={s.status} role="status">
          {sg.imageUploading}
        </p>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </div>
  );
}

function Toolbar({
  editor,
  onImages,
  uploading,
}: {
  editor: Editor;
  onImages: (files: File[]) => void;
  uploading: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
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
      <IconButton
        aria-label={sg.image}
        isDisabled={uploading}
        onPress={() => fileInput.current?.click()}
        icon={IconImage}
      />
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        accept={SIGNATURE_IMAGE_TYPES.join(',')}
        aria-label={sg.image}
        title={sg.imageHint}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          onImages(files);
        }}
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
