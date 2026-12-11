// The formatting bar of Écrire, above its foot: one pill as wide as the window, its groups split by thin rules
// (undo and redo; font; size; bold, italic, underline and colour; lists and alignment), then « … » with the rest.
// A group that no longer fits in the window goes into « … » whole rather than being cut: the least used first
// (`overflowOf`). Every button says its name and shortcut on hover and focus, shows when it is on, and the row is
// one tab stop walked with the arrow keys (React Aria's Toolbar). The « Aa » of the foot shows or hides it
// (formatBar.ts); the emoji and the paper clip are in the foot too.
import type { ChainedCommands } from '@tiptap/core';
import { type Editor as TiptapEditor, useEditorState } from '@tiptap/react';
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
  Suspense,
  useLayoutEffect,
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
  MenuSection,
  MenuTrigger,
  Popover,
  Separator,
  SubmenuTrigger,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { EmojiPicker } from '../../emoji/lazy.tsx';
import { isMac } from '../../shortcuts/platform.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { EDITOR_COLORS, FONT_STACKS, TEXT_COLORS } from './defaults.ts';
import { normalizeHref } from './Editor.tsx';
import fm from './Formatting.module.css';
import {
  IconAlignCenter,
  IconAlignJustify,
  IconAlignLeft,
  IconAlignRight,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClearFormat,
  IconEmoji,
  IconIndentLess,
  IconIndentMore,
  IconLink,
  IconList,
  IconMore,
  IconOrderedList,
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
export function Tip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: string;
  children: ReactElement;
}) {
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

type ChoiceOption<K extends string> = {
  id: K;
  label: string;
  shortcut?: string;
  icon?: ReactNode;
  style?: CSSProperties;
};

/** The list of a choice, the current one checked: under its button in the bar, or as a submenu of « … ». */
function ChoiceMenu<K extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: K;
  options: readonly ChoiceOption<K>[];
  onPick: (id: K) => void;
}) {
  return (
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
  );
}

/** A control that opens a list of choices, one of them current (font, size, alignment). */
function Choice<K extends string>({
  wide,
  current,
  children,
  ...menu
}: {
  label: string;
  value: K;
  options: readonly ChoiceOption<K>[];
  onPick: (id: K) => void;
  /** Shows text rather than an icon (the font's name). */
  wide?: boolean;
  /** The text it shows, which its name must hold too (WCAG 2.5.3, Label in Name). */
  current?: string;
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      <Tip label={menu.label}>
        <Button
          className={wide ? `${fm.tool} ${fm.toolWide}` : `${fm.tool} ${fm.toolMenu}`}
          aria-label={named(menu.label, current)}
        >
          {children}
          <IconChevronDown />
        </Button>
      </Tip>
      <Popover placement="top start" offset={6} className={s.popover}>
        <ChoiceMenu {...menu} />
      </Popover>
    </MenuTrigger>
  );
}

/** A choice of the bar folded into « … »: an entry that opens its list beside it. */
function ChoiceSubmenu<K extends string>(props: {
  id: string;
  icon: ReactNode;
  label: string;
  value: K;
  options: readonly ChoiceOption<K>[];
  onPick: (id: K) => void;
}) {
  const { id, icon, ...menu } = props;
  return (
    <SubmenuTrigger>
      <MenuItem id={id} textValue={menu.label} className={`${s.menuItem} ${s.popItem}`}>
        <span className={fm.check} aria-hidden="true" />
        {icon}
        <span className={s.grow}>{menu.label}</span>
        <IconChevronRight />
      </MenuItem>
      <Popover placement="start top" offset={4} className={s.popover}>
        <ChoiceMenu {...menu} />
      </Popover>
    </SubmenuTrigger>
  );
}

// ---- what fits -----------------------------------------------------------------------------------------------

/** The groups of the bar, in its order. */
export const GROUPS = ['history', 'font', 'size', 'marks', 'blocks'] as const;
export type Group = (typeof GROUPS)[number];
/** Which group goes into « … » first when the window is too narrow: bold, italic and underline stay longest. */
const FOLD_ORDER: readonly Group[] = ['blocks', 'size', 'font', 'history', 'marks'];

/**
 * The groups that go into « … » for the bar to fit in `room` pixels, given the width of each: as few as can be,
 * in FOLD_ORDER. A width of 0 (nothing laid out yet) fits anywhere.
 */
export function overflowOf(widths: Readonly<Record<Group, number>>, room: number): Group[] {
  let need = GROUPS.reduce((n, g) => n + widths[g], 0);
  const out: Group[] = [];
  for (const g of FOLD_ORDER) {
    if (need <= room) break;
    out.push(g);
    need -= widths[g];
  }
  return out;
}

/** The bar's groups that no longer fit, weighed again whenever the pill changes width. */
function useOverflow(pill: RefObject<HTMLDivElement | null>, more: RefObject<HTMLButtonElement | null>) {
  const [hidden, setHidden] = useState<readonly Group[]>([]);
  useLayoutEffect(() => {
    const el = pill.current;
    if (!el) return;
    const weigh = () => {
      const widths = Object.fromEntries(
        GROUPS.map((g) => [g, el.querySelector(`[data-group="${g}"]`)?.getBoundingClientRect().width ?? 0]),
      ) as Record<Group, number>;
      const css = getComputedStyle(el);
      const room =
        el.clientWidth -
        (Number.parseFloat(css.paddingLeft) || 0) -
        (Number.parseFloat(css.paddingRight) || 0) -
        (more.current?.offsetWidth ?? 0) -
        // the rule the first group shown drops, and a pixel of rounding per group
        16;
      const next = el.clientWidth === 0 ? [] : overflowOf(widths, room);
      setHidden((prev) => (prev.join() === next.join() ? prev : next));
    };
    weigh();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(weigh);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pill, more]);
  return hidden;
}

/**
 * One group of the bar, after a rule unless it is the first one shown. A group folded into « … » keeps its place
 * and its width, so that it can be weighed, but is not drawn, not read and not reached.
 */
function GroupOf({
  id,
  hidden,
  lead,
  children,
}: {
  id: Group;
  hidden: readonly Group[];
  lead: boolean;
  children: ReactNode;
}) {
  const off = hidden.includes(id);
  return (
    <div
      className={fm.group}
      data-group={id}
      data-folded={off || undefined}
      inert={off}
      aria-hidden={off || undefined}
    >
      {lead ? <Sep /> : null}
      {children}
    </div>
  );
}

export function Toolbar({ editor }: { editor: TiptapEditor }) {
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
  const pill = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const hidden = useOverflow(pill, moreRef);
  const shown = (g: Group) => !hidden.includes(g);
  /** Whether a group shown before `g` puts a rule between them. */
  const lead = (g: Group) => GROUPS.slice(0, GROUPS.indexOf(g)).some(shown);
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

  const fontChoice = {
    label: tf.font,
    value: font ? font.label : 'default',
    options: [
      { id: 'default', label: tf.fontDefault },
      ...FONT_STACKS.map((f) => ({ id: f.label, label: f.label, style: { fontFamily: f.stack } })),
    ],
    onPick: (id: string) => {
      const stack = FONT_STACKS.find((f) => f.label === id)?.stack;
      runFromMenu((c) => (stack ? c.setFontFamily(stack) : c.unsetFontFamily()));
    },
  };
  const sizeChoice = {
    label: tf.size,
    value: size,
    options: TEXT_SIZES.map((x) => ({
      id: x.id,
      label: sizeLabel[x.id],
      style: x.value ? { fontSize: x.value } : undefined,
    })),
    onPick: (id: (typeof TEXT_SIZES)[number]['id']) => {
      const value = TEXT_SIZES.find((x) => x.id === id)?.value;
      runFromMenu((c) => (value ? c.setFontSize(value) : c.unsetFontSize()));
    },
  };
  const alignChoice = {
    label: tf.align,
    value: st.align,
    options: ALIGNS.map((a) => ({
      id: a,
      label: alignLabel[a],
      icon: alignIcon[a],
      shortcut: keys('shift', alignKey[a]),
    })),
    onPick: (a: Align) =>
      runFromMenu((c) => c.updateAttributes('paragraph', { textAlign: a === 'left' ? null : a })),
  };
  const colorChoice = {
    label: t.composer.color,
    value: st.color ?? 'default',
    options: [
      { id: 'default', label: t.composer.colorDefault },
      ...TEXT_COLORS.filter((c) => EDITOR_COLORS.includes(c.value)).map((c) => ({
        id: c.value as string,
        label: c.label,
        icon: <span className={fm.menuSwatch} style={{ background: c.value }} />,
      })),
    ],
    onPick: (id: string) => runFromMenu((c) => (id === 'default' ? c.unsetColor() : c.setColor(id))),
  };

  /** The entries of « … », the folded groups first. */
  const onMore = (key: React.Key) => {
    if (key === 'undo') runFromMenu((c) => c.undo());
    else if (key === 'redo') runFromMenu((c) => c.redo());
    else if (key === 'bold') runFromMenu((c) => c.toggleBold());
    else if (key === 'italic') runFromMenu((c) => c.toggleItalic());
    else if (key === 'underline') runFromMenu((c) => c.toggleUnderline());
    else if (key === 'ordered') runFromMenu((c) => c.toggleOrderedList());
    else if (key === 'bullet') runFromMenu((c) => c.toggleBulletList());
    else if (key === 'indentLess' || key === 'indentMore') {
      indentBy(editor, key === 'indentMore' ? 1 : -1);
      requestAnimationFrame(() => editor.commands.focus());
    } else if (key === 'strike') runFromMenu((c) => c.toggleStrike());
    else if (key === 'quote') runFromMenu((c) => c.toggleBlockquote());
    else if (key === 'link') requestAnimationFrame(() => setLinkOpen(true));
    else if (key === 'clear') runFromMenu(clearFormatting);
  };
  const disabledKeys = [...(st.canUndo ? [] : ['undo']), ...(st.canRedo ? [] : ['redo'])];

  return (
    <AriaToolbar aria-label={t.composer.formatting} className={s.toolbar}>
      <div ref={pill} className={fm.toolPill}>
        <GroupOf id="history" hidden={hidden} lead={false}>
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
        </GroupOf>
        <GroupOf id="font" hidden={hidden} lead={lead('font')}>
          <Choice wide current={font ? font.label : tf.fontDefault} {...fontChoice}>
            <span className={fm.toolText}>{font ? font.label : tf.fontDefault}</span>
          </Choice>
        </GroupOf>
        <GroupOf id="size" hidden={hidden} lead={lead('size')}>
          <Choice {...sizeChoice}>
            <IconTextSize />
          </Choice>
        </GroupOf>
        <GroupOf id="marks" hidden={hidden} lead={lead('marks')}>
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
          <ColorButton editor={editor} color={st.color} />
        </GroupOf>
        <GroupOf id="blocks" hidden={hidden} lead={lead('blocks')}>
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
          <Choice {...alignChoice}>{alignIcon[st.align]}</Choice>
        </GroupOf>
        <span className={fm.spacer} />
        <MenuTrigger>
          <Tip label={tf.more}>
            <Button ref={moreRef} className={fm.tool} aria-label={tf.more}>
              <IconMore />
            </Button>
          </Tip>
          <Popover placement="top end" offset={6} className={s.popover}>
            <Menu aria-label={tf.more} className={s.menu} onAction={onMore} disabledKeys={disabledKeys}>
              {hidden.length > 0 ? (
                <MenuSection aria-label={t.composer.formatting}>
                  {shown('history') ? null : (
                    <>
                      <MoreItem id="undo" label={tf.undo} shortcut={keys('Z')}>
                        <IconUndo />
                      </MoreItem>
                      <MoreItem id="redo" label={tf.redo} shortcut={keys('shift', 'Z')}>
                        <IconRedo />
                      </MoreItem>
                    </>
                  )}
                  {shown('font') ? null : (
                    <ChoiceSubmenu
                      id="font"
                      icon={<span className={fm.menuGlyph}>Aa</span>}
                      {...fontChoice}
                    />
                  )}
                  {shown('size') ? null : <ChoiceSubmenu id="size" icon={<IconTextSize />} {...sizeChoice} />}
                  {shown('marks') ? null : (
                    <>
                      <MoreItem id="bold" label={t.composer.bold} shortcut={keys('B')} on={st.bold}>
                        <span className={fm.menuGlyph}>B</span>
                      </MoreItem>
                      <MoreItem id="italic" label={t.composer.italic} shortcut={keys('I')} on={st.italic}>
                        <span className={`${fm.menuGlyph} ${fm.menuItalic}`}>I</span>
                      </MoreItem>
                      <MoreItem
                        id="underline"
                        label={t.composer.underline}
                        shortcut={keys('U')}
                        on={st.underline}
                      >
                        <IconUnderline />
                      </MoreItem>
                      <ChoiceSubmenu id="color" icon={<IconTextColor />} {...colorChoice} />
                    </>
                  )}
                  {shown('blocks') ? null : (
                    <>
                      <MoreItem
                        id="ordered"
                        label={t.composer.orderedList}
                        shortcut={keys('shift', '7')}
                        on={st.ordered}
                      >
                        <IconOrderedList />
                      </MoreItem>
                      <MoreItem id="bullet" label={tf.bulletList} shortcut={keys('shift', '8')} on={st.list}>
                        <IconList />
                      </MoreItem>
                      <ChoiceSubmenu id="align" icon={alignIcon[st.align]} {...alignChoice} />
                    </>
                  )}
                </MenuSection>
              ) : null}
              <MenuSection className={hidden.length > 0 ? fm.moreRest : undefined} aria-label={tf.more}>
                <MoreItem id="indentLess" label={tf.indentLess} shortcut={keys('[')}>
                  <IconIndentLess />
                </MoreItem>
                <MoreItem id="indentMore" label={tf.indentMore} shortcut={keys(']')}>
                  <IconIndentMore />
                </MoreItem>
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
              </MenuSection>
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

/** The emoji of the foot of Écrire: a picker above it, the emoji put where the caret is. */
export function EmojiButton({ editor, className }: { editor: TiptapEditor; className?: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Tip label={t.composer.emoji}>
        <Button className={className} aria-label={t.composer.emoji}>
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
