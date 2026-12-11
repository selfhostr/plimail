// The formatting bar at the foot of Écrire, after Gmail's: one row in a pill, its groups split by thin rules
// (undo and redo; font; size; bold, italic, underline; colour; alignment; lists; indent; a menu with the rest),
// then the emoji and the paper clip. Every button says its name and shortcut on hover and focus, shows when it is
// on, and the row is one tab stop walked with the arrow keys (React Aria's Toolbar).
import type { ChainedCommands } from '@tiptap/core';
import { type Editor as TiptapEditor, useEditorState } from '@tiptap/react';
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
  Suspense,
  useRef,
  useState,
} from 'react';
import {
  Toolbar as AriaToolbar,
  Button,
  Dialog,
  DialogTrigger,
  Input,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { EmojiPicker } from '../../emoji/lazy.tsx';
import { isMac } from '../../shortcuts/platform.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { EDITOR_COLORS, FONT_STACKS } from './defaults.ts';
import { normalizeHref } from './Editor.tsx';
import fm from './Formatting.module.css';
import {
  IconAlignCenter,
  IconAlignJustify,
  IconAlignLeft,
  IconAlignRight,
  IconCheck,
  IconChevronDown,
  IconClearFormat,
  IconEmoji,
  IconIndentLess,
  IconIndentMore,
  IconLink,
  IconList,
  IconOrderedList,
  IconPaperclip,
  IconQuote,
  IconRedo,
  IconStrike,
  IconTextColor,
  IconTextSize,
  IconUnderline,
  IconUndo,
} from './icons.tsx';
import { ALIGNS, type Align, clearFormatting, indentBy, TEXT_SIZES } from './layout.ts';
import { tf } from './moreStrings.ts';

// ---- shortcuts as the user reads them ----------------------------------------------------------------------

/** `keys('shift', '7')` is « ⌘⇧7 » on a Mac and « Ctrl+Maj+7 » elsewhere: the key that goes with Ctrl or ⌘. */
export function keys(...parts: string[]): string {
  const shift = parts.includes('shift');
  const key = parts.filter((p) => p !== 'shift').join('');
  if (isMac()) return `⌘${shift ? '⇧' : ''}${key}`;
  return ['Ctrl', ...(shift ? [tf.shift] : []), key].join('+');
}

/** Font stacks compared without their quotes and spaces (the browser rewrites them). */
const fontKey = (stack: string) => stack.replace(/["'\s]/g, '').toLowerCase();

// ---- the bar ------------------------------------------------------------------------------------------------

type Run = (fn: (chain: ChainedCommands) => ChainedCommands) => void;

/** A hint over a control: its name, and its shortcut when it has one. */
function Tip({ label, shortcut, children }: { label: string; shortcut?: string; children: ReactElement }) {
  return (
    <TooltipTrigger delay={500} closeDelay={0}>
      {children}
      <Tooltip placement="top" offset={8} className={fm.tip}>
        {label}
        {shortcut ? <span className={fm.tipKeys}>{shortcut}</span> : null}
      </Tooltip>
    </TooltipTrigger>
  );
}

function Tool({
  label,
  shortcut,
  pressed,
  disabled,
  onPress,
  children,
}: {
  label: string;
  shortcut?: string;
  /** On or off; absent for an action (undo, indent). */
  pressed?: boolean;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <Button
        className={fm.tool}
        aria-label={label}
        aria-pressed={pressed}
        isDisabled={disabled}
        // The text keeps its selection: a press on the bar must not take the focus out of it.
        onPress={onPress}
      >
        {children}
      </Button>
    </Tip>
  );
}

/** The name of a control that shows text: that text, after what the control is unless the text says it already. */
function named(label: string, current: string | undefined): string {
  if (!current) return label;
  return current.toLowerCase().includes(label.toLowerCase()) ? current : `${label}, ${current}`;
}

const Sep = () => <Separator orientation="vertical" className={fm.toolSep} />;

/** A control that opens a list of choices, one of them current (font, size, alignment). */
function Choice<K extends string>({
  label,
  value,
  options,
  onPick,
  wide,
  current,
  children,
}: {
  label: string;
  value: K;
  options: readonly { id: K; label: string; shortcut?: string; icon?: ReactNode; style?: CSSProperties }[];
  onPick: (id: K) => void;
  /** Shows text rather than an icon (the font's name). */
  wide?: boolean;
  /** The text it shows, which its name must hold too (WCAG 2.5.3, Label in Name). */
  current?: string;
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      <Tip label={label}>
        <Button
          className={wide ? `${fm.tool} ${fm.toolWide}` : `${fm.tool} ${fm.toolMenu}`}
          aria-label={named(label, current)}
        >
          {children}
          <IconChevronDown />
        </Button>
      </Tip>
      <Popover placement="top start" offset={6} className={s.popover}>
        <Menu
          aria-label={label}
          className={s.menu}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[value]}
          onSelectionChange={(sel) => {
            const id = sel === 'all' ? undefined : ([...sel][0] as K | undefined);
            if (id !== undefined) onPick(id);
          }}
        >
          {options.map((o) => (
            <MenuItem key={o.id} id={o.id} textValue={o.label} className={`${s.menuItem} ${s.popItem}`}>
              {({ isSelected }) => (
                <>
                  <span className={fm.check} aria-hidden="true">
                    {isSelected ? <IconCheck /> : null}
                  </span>
                  {o.icon}
                  <span className={s.grow} style={o.style}>
                    {o.label}
                  </span>
                  {o.shortcut ? <span className={fm.menuKeys}>{o.shortcut}</span> : null}
                </>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

export function Toolbar({ editor, onAttach }: { editor: TiptapEditor; onAttach: () => void }) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const style = e.getAttributes('textStyle');
      const paragraph = e.getAttributes('paragraph');
      return {
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        link: e.isActive('link'),
        list: e.isActive('bulletList'),
        ordered: e.isActive('orderedList'),
        quote: e.isActive('blockquote'),
        color: (style.color as string | undefined) ?? null,
        font: (style.fontFamily as string | undefined) ?? null,
        size: (style.fontSize as string | undefined) ?? null,
        align: ((paragraph.textAlign as Align | null | undefined) ?? 'left') as Align,
      };
    },
  });
  const run: Run = (fn) => {
    fn(editor.chain().focus()).run();
  };
  /** From a menu: the menu hands the focus back to its button as it closes, so the text takes it after that. */
  const runFromMenu: Run = (fn) => {
    fn(editor.chain()).run();
    requestAnimationFrame(() => editor.commands.focus());
  };
  const moreRef = useRef<HTMLButtonElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);

  const font = st.font ? FONT_STACKS.find((f) => fontKey(f.stack) === fontKey(st.font ?? '')) : undefined;
  const size = TEXT_SIZES.find((x) => x.value === st.size)?.id ?? 'normal';
  const sizeLabel = { small: tf.sizeSmall, normal: tf.sizeNormal, large: tf.sizeLarge, huge: tf.sizeHuge };
  const alignIcon = {
    left: <IconAlignLeft />,
    center: <IconAlignCenter />,
    right: <IconAlignRight />,
    justify: <IconAlignJustify />,
  };
  const alignLabel = {
    left: tf.alignLeft,
    center: tf.alignCenter,
    right: tf.alignRight,
    justify: tf.alignJustify,
  };
  const alignKey = { left: 'L', center: 'E', right: 'R', justify: 'J' };

  return (
    <AriaToolbar aria-label={t.composer.formatting} className={s.toolbar}>
      <div className={fm.toolPill}>
        <Tool
          label={tf.undo}
          shortcut={keys('Z')}
          disabled={!st.canUndo}
          onPress={() => run((c) => c.undo())}
        >
          <IconUndo />
        </Tool>
        <Tool
          label={tf.redo}
          shortcut={keys('shift', 'Z')}
          disabled={!st.canRedo}
          onPress={() => run((c) => c.redo())}
        >
          <IconRedo />
        </Tool>
        <Sep />
        <Choice
          label={tf.font}
          wide
          current={font ? font.label : tf.fontDefault}
          value={font ? font.label : 'default'}
          options={[
            { id: 'default', label: tf.fontDefault },
            ...FONT_STACKS.map((f) => ({ id: f.label, label: f.label, style: { fontFamily: f.stack } })),
          ]}
          onPick={(id) => {
            const stack = FONT_STACKS.find((f) => f.label === id)?.stack;
            runFromMenu((c) => (stack ? c.setFontFamily(stack) : c.unsetFontFamily()));
          }}
        >
          <span className={fm.toolText}>{font ? font.label : tf.fontDefault}</span>
        </Choice>
        <Sep />
        <Choice
          label={tf.size}
          value={size}
          options={TEXT_SIZES.map((x) => ({
            id: x.id,
            label: sizeLabel[x.id],
            style: x.value ? { fontSize: x.value } : undefined,
          }))}
          onPick={(id) => {
            const value = TEXT_SIZES.find((x) => x.id === id)?.value;
            runFromMenu((c) => (value ? c.setFontSize(value) : c.unsetFontSize()));
          }}
        >
          <IconTextSize />
        </Choice>
        <Sep />
        <Tool
          label={t.composer.bold}
          shortcut={keys('B')}
          pressed={st.bold}
          onPress={() => run((c) => c.toggleBold())}
        >
          <span className={fm.bold}>B</span>
        </Tool>
        <Tool
          label={t.composer.italic}
          shortcut={keys('I')}
          pressed={st.italic}
          onPress={() => run((c) => c.toggleItalic())}
        >
          <span className={fm.italic}>I</span>
        </Tool>
        <Tool
          label={t.composer.underline}
          shortcut={keys('U')}
          pressed={st.underline}
          onPress={() => run((c) => c.toggleUnderline())}
        >
          <IconUnderline />
        </Tool>
        <Sep />
        <ColorButton editor={editor} color={st.color} />
        <Sep />
        <Choice
          label={tf.align}
          value={st.align}
          options={ALIGNS.map((a) => ({
            id: a,
            label: alignLabel[a],
            icon: alignIcon[a],
            shortcut: keys('shift', alignKey[a]),
          }))}
          onPick={(a) =>
            runFromMenu((c) => c.updateAttributes('paragraph', { textAlign: a === 'left' ? null : a }))
          }
        >
          {alignIcon[st.align]}
        </Choice>
        <Sep />
        <Tool
          label={t.composer.orderedList}
          shortcut={keys('shift', '7')}
          pressed={st.ordered}
          onPress={() => run((c) => c.toggleOrderedList())}
        >
          <IconOrderedList />
        </Tool>
        <Tool
          label={tf.bulletList}
          shortcut={keys('shift', '8')}
          pressed={st.list}
          onPress={() => run((c) => c.toggleBulletList())}
        >
          <IconList />
        </Tool>
        <Sep />
        <Tool
          label={tf.indentLess}
          shortcut={keys('[')}
          onPress={() => {
            indentBy(editor, -1);
            editor.commands.focus();
          }}
        >
          <IconIndentLess />
        </Tool>
        <Tool
          label={tf.indentMore}
          shortcut={keys(']')}
          onPress={() => {
            indentBy(editor, 1);
            editor.commands.focus();
          }}
        >
          <IconIndentMore />
        </Tool>
        <Sep />
        <MenuTrigger>
          <Tip label={tf.more}>
            <Button ref={moreRef} className={`${fm.tool} ${fm.toolMenu}`} aria-label={tf.more}>
              <IconChevronDown />
            </Button>
          </Tip>
          <Popover placement="top end" offset={6} className={s.popover}>
            <Menu
              aria-label={tf.more}
              className={s.menu}
              onAction={(key) => {
                if (key === 'strike') runFromMenu((c) => c.toggleStrike());
                else if (key === 'quote') runFromMenu((c) => c.toggleBlockquote());
                else if (key === 'link') requestAnimationFrame(() => setLinkOpen(true));
                else if (key === 'clear') runFromMenu(clearFormatting);
              }}
            >
              <MoreItem id="strike" label={tf.strike} shortcut={keys('shift', 'S')} on={st.strike}>
                <IconStrike />
              </MoreItem>
              <MoreItem id="quote" label={t.composer.quote} shortcut={keys('shift', 'B')} on={st.quote}>
                <IconQuote />
              </MoreItem>
              <MoreItem id="link" label={t.composer.link} on={st.link}>
                <IconLink />
              </MoreItem>
              <MoreItem id="clear" label={tf.clearFormat} shortcut={keys('\\')}>
                <IconClearFormat />
              </MoreItem>
            </Menu>
          </Popover>
        </MenuTrigger>
      </div>
      <LinkPopover
        editor={editor}
        active={st.link}
        isOpen={linkOpen}
        onOpenChange={setLinkOpen}
        triggerRef={moreRef}
      />
      <EmojiButton editor={editor} />
      <Tip label={t.composer.attach}>
        <Button className={fm.tool} aria-label={t.composer.attach} onPress={onAttach}>
          <IconPaperclip />
        </Button>
      </Tip>
    </AriaToolbar>
  );
}

/** An entry of the « plus » menu: what it does, its shortcut, and a mark when it is on where the caret is. */
function MoreItem({
  id,
  label,
  shortcut,
  on,
  children,
}: {
  id: string;
  label: string;
  shortcut?: string;
  on?: boolean;
  children: ReactNode;
}) {
  return (
    <MenuItem id={id} textValue={label} className={`${s.menuItem} ${s.popItem}`}>
      <span className={fm.check} aria-hidden="true">
        {on ? <IconCheck /> : null}
      </span>
      {children}
      <span className={s.grow}>{label}</span>
      {shortcut ? <span className={fm.menuKeys}>{shortcut}</span> : null}
    </MenuItem>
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
      <Tip label={t.composer.color}>
        <Button className={`${fm.tool} ${fm.toolMenu}`} aria-label={t.composer.color} aria-pressed={!!color}>
          <span className={fm.colorGlyph} style={{ ['--text-color' as string]: color ?? 'currentColor' }}>
            <IconTextColor />
          </span>
          <IconChevronDown />
        </Button>
      </Tip>
      <Popover placement="top start" className={s.popover}>
        <Dialog aria-label={t.composer.color} className={s.dialog}>
          <div className={fm.swatches}>
            {EDITOR_COLORS.map((c) => (
              <Button
                key={c}
                className={fm.swatch}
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
      <Tip label={t.composer.emoji}>
        <Button className={fm.tool} aria-label={t.composer.emoji}>
          <IconEmoji />
        </Button>
      </Tip>
      <Popover placement="top start" className={s.popover}>
        <Dialog aria-label={t.composer.emoji} className={fm.emojiDialog}>
          <Suspense fallback={<p className={fm.emojiWait}>{t.loading}</p>}>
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

/** The link of the selection, opened from the « plus » menu and placed over it. */
function LinkPopover({
  editor,
  active,
  isOpen,
  onOpenChange,
  triggerRef,
}: {
  editor: TiptapEditor;
  active: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [href, setHref] = useState('');
  const [seen, setSeen] = useState(false);
  // The address of the link under the caret, read each time the popover opens.
  if (isOpen !== seen) {
    setSeen(isOpen);
    if (isOpen) setHref((editor.getAttributes('link').href as string | undefined) ?? '');
  }
  const apply = () => {
    const url = normalizeHref(href);
    const chain = editor.chain().focus().extendMarkRange('link');
    if (url) chain.setLink({ href: url }).run();
    else chain.unsetLink().run();
    onOpenChange(false);
  };
  return (
    <Popover
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      triggerRef={triggerRef}
      placement="top end"
      className={s.popover}
    >
      <Dialog aria-label={t.composer.link} className={s.dialog}>
        <form
          className={fm.linkForm}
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
  );
}
