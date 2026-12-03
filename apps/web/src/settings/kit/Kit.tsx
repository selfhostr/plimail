// The shared pieces of the settings sections. Each section composes these; none draws its own rows,
// buttons, fields, menus or dialogs, so every section reads like Général (docs/design/Reglages.dc.html).
import { Skeleton } from '@plimail/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  Button as AriaButton,
  type ButtonProps as AriaButtonProps,
  Dialog,
  FieldError,
  Heading,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  Text,
  TextArea,
  TextField,
} from 'react-aria-components';
import { useAnnounce } from '../../a11y/announce.ts';
import s from './Kit.module.css';
import { k } from './strings.ts';

export { s as kit };

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

/** The groups of a section, side by side when the width allows (380 px each at least). */
export function Grid({ children }: { children: ReactNode }) {
  return <div className={s.grid}>{children}</div>;
}

/**
 * One group: a small grey heading (`Affichage`, `Lecture`… on Général), an optional action on the same
 * line (a text button), then rows. `wide` spans the whole width of the grid, for long lists.
 */
export function Group({
  title,
  hint,
  action,
  wide = false,
  children,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cx(s.group, wide && s.wide)}>
      <div className={s.groupHead}>
        <h2 id={id} className={s.groupTitle}>
          {title}
        </h2>
        {action}
      </div>
      {hint && <p className={s.groupHint}>{hint}</p>}
      {children}
    </section>
  );
}

/**
 * A row: a label (and a hint under it) on the left, controls on the right. `lead` goes before the label
 * (a colour swatch). `children` are the controls.
 */
export function Row({
  label,
  hint,
  info,
  lead,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  /** Useful information, behind an (i) next to the label instead of a line of small text. */
  info?: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={s.row}>
      <span className={s.lead}>
        {lead}
        <span className={s.lbl}>
          {info ? (
            <span className={s.labelLine}>
              <span>{label}</span>
              <InfoTip>{info}</InfoTip>
            </span>
          ) : (
            <span>{label}</span>
          )}
          {hint && <span className={s.hint}>{hint}</span>}
        </span>
      </span>
      {children !== undefined && <span className={s.trail}>{children}</span>}
    </div>
  );
}

/**
 * An (i) that explains something: shown on hover and on focus, and kept open by a click or Enter until
 * Escape, a second click or a click elsewhere.
 */
export function InfoTip({ children }: { children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hover || pinned;
  useEffect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPinned(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [pinned]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only widens what the button inside does
    <span
      ref={root}
      className={s.info}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setPinned(false);
          setHover(false);
        }
      }}
    >
      <button
        type="button"
        className={s.infoButton}
        aria-label={k.info}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned((p) => !p)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 7.5h.01" />
        </svg>
      </button>
      {open && (
        <span id={id} role="tooltip" className={s.infoBubble}>
          {children}
        </span>
      )}
    </span>
  );
}

/** A list of rows (`<ul>`), each `<li>` holding one `Row`. */
export function List({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className={s.list}>
      {children}
    </ul>
  );
}

export type Tone = 'ok' | 'busy' | 'warn' | 'bad' | 'muted';

/** A state as a dot plus a word (never colour alone). */
/** `live`: the status is the result of an action, read out when it appears or changes. */
export function Status({ tone, children, live }: { tone: Tone; children: ReactNode; live?: boolean }) {
  useAnnounce(live && typeof children === 'string' ? children : null);
  return <span className={cx(s.status, s[tone])}>{children}</span>;
}

export function Swatch({ color }: { color: string }) {
  return <span aria-hidden="true" className={s.swatch} style={{ background: color }} />;
}

/** The text button of Main.dc.html (34 px, outlined). `danger` paints the label red. */
export function TextButton({
  danger = false,
  className,
  ...rest
}: Omit<AriaButtonProps, 'className'> & { danger?: boolean; className?: string; children: ReactNode }) {
  return <AriaButton {...rest} className={cx(s.textBtn, danger && s.danger, className)} />;
}

/** The light button: one per view or dialog, the action that completes it. */
export function PrimaryButton(props: Omit<AriaButtonProps, 'className'> & { children: ReactNode }) {
  return <AriaButton {...props} className={cx(s.textBtn, s.primary)} />;
}

export function IconButton({
  icon,
  ...rest
}: Omit<AriaButtonProps, 'className' | 'children'> & { 'aria-label': string; icon: ReactNode }) {
  return (
    <AriaButton {...rest} className={s.iconBtn}>
      {icon}
    </AriaButton>
  );
}

const IconMore = (
  <svg
    viewBox="0 0 24 24"
    width={18}
    height={18}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </svg>
);

export type MenuAction = {
  id: string;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onAction: () => void;
};

/** The « … » of a row: a menu in the style of the AI menu of Main.dc.html. */
export function RowMenu({ label, actions }: { label: string; actions: readonly MenuAction[] }) {
  return (
    <MenuTrigger>
      <IconButton aria-label={label} icon={IconMore} />
      <Popover placement="bottom end" offset={4}>
        <Menu
          aria-label={label}
          className={s.menu}
          disabledKeys={actions.filter((a) => a.disabled).map((a) => a.id)}
          onAction={(key) => actions.find((a) => a.id === key)?.onAction()}
        >
          {actions.map((a) => (
            <MenuItem
              key={a.id}
              id={a.id}
              textValue={a.label}
              className={cx(s.menuItem, a.danger && s.menuDanger)}
            >
              <Text slot="label">{a.label}</Text>
              {a.hint && (
                <Text slot="description" className={s.menuHint}>
                  {a.hint}
                </Text>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** A labelled text input. `error` shows under it and marks it invalid. */
export function Field({
  label,
  value,
  onChange,
  type = 'text',
  hint,
  error,
  placeholder,
  autoComplete,
  isRequired,
  isDisabled,
  autoFocus,
  inputMode,
  name,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'email' | 'password' | 'url' | 'number' | 'search' | 'tel';
  hint?: string;
  error?: string | null | undefined;
  placeholder?: string;
  autoComplete?: string;
  isRequired?: boolean;
  isDisabled?: boolean;
  autoFocus?: boolean;
  inputMode?: 'numeric' | 'text' | 'email' | 'url';
  name?: string;
}) {
  return (
    <TextField
      className={s.field}
      value={value}
      onChange={onChange}
      type={type}
      isInvalid={!!error}
      isRequired={isRequired}
      isDisabled={isDisabled}
      autoComplete={autoComplete}
      autoFocus={autoFocus}
      inputMode={inputMode}
      name={name}
      validationBehavior="aria"
    >
      <Label className={s.fieldLabel}>{label}</Label>
      <Input className={s.input} placeholder={placeholder} />
      {hint && (
        <Text slot="description" className={s.hint}>
          {hint}
        </Text>
      )}
      <FieldError className={s.fieldError}>{error}</FieldError>
    </TextField>
  );
}

export function AreaField({
  label,
  value,
  onChange,
  hint,
  error,
  rows = 5,
  mono = false,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string | null | undefined;
  rows?: number;
  mono?: boolean;
  placeholder?: string;
}) {
  return (
    <TextField
      className={s.field}
      value={value}
      onChange={onChange}
      isInvalid={!!error}
      validationBehavior="aria"
    >
      <Label className={s.fieldLabel}>{label}</Label>
      <TextArea className={cx(s.textarea, mono && s.mono)} rows={rows} placeholder={placeholder} />
      {hint && (
        <Text slot="description" className={s.hint}>
          {hint}
        </Text>
      )}
      <FieldError className={s.fieldError}>{error}</FieldError>
    </TextField>
  );
}

export function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={s.check}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/**
 * A dialog that holds a form: title, fields, then Annuler and the light action. Enter submits. While
 * `pending`, the action is disabled so a double click does not send twice.
 */
export function FormDialog({
  open,
  title,
  intro,
  submitLabel,
  pending = false,
  canSubmit = true,
  error,
  onSubmit,
  onClose,
  extraAction,
  children,
}: {
  open: boolean;
  title: string;
  intro?: ReactNode;
  submitLabel: string;
  pending?: boolean;
  canSubmit?: boolean;
  error?: string | null | undefined;
  onSubmit: () => void;
  onClose: () => void;
  /** A secondary action on the left of the buttons (Tester la connexion). */
  extraAction?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable={!pending}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <Modal className={cx(s.modal, s.modalWide)}>
        <Dialog className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {title}
          </Heading>
          {intro && <p className={s.dialogText}>{intro}</p>}
          <form
            className={s.form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!pending && canSubmit) onSubmit();
            }}
          >
            {children}
            {error && (
              <p role="alert" className={s.error}>
                {error}
              </p>
            )}
            <div className={s.formActions}>
              {extraAction}
              <span className={s.spacer} />
              <TextButton onPress={onClose} isDisabled={pending}>
                {k.cancel}
              </TextButton>
              <PrimaryButton type="submit" isDisabled={pending || !canSubmit}>
                {pending ? k.pending : submitLabel}
              </PrimaryButton>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * Asked before anything that cannot be undone (delete an account, revoke a session, turn off TOTP).
 * Annuler has the focus, so Enter does not destroy by accident. `children` may hold a password field.
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  pending = false,
  canConfirm = true,
  error,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  pending?: boolean;
  canConfirm?: boolean;
  error?: string | null | undefined;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable={!pending}
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <Modal className={s.modal}>
        <Dialog role="alertdialog" className={s.dialog}>
          <Heading slot="title" className={s.dialogTitle}>
            {title}
          </Heading>
          <p className={s.dialogText}>{body}</p>
          {children}
          {error && (
            <p role="alert" className={s.error}>
              {error}
            </p>
          )}
          <div className={s.formActions}>
            <TextButton onPress={onCancel} isDisabled={pending} autoFocus>
              {k.cancel}
            </TextButton>
            <TextButton danger onPress={onConfirm} isDisabled={pending || !canConfirm}>
              {pending ? k.pending : confirmLabel}
            </TextButton>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** A loading list: two rows of skeleton at the height of a row. */
export function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label={k.loading}>
      <Skeleton height={56} />
      <Skeleton height={56} />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className={s.empty}>{children}</p>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className={s.error}>
      {children}
    </p>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className={s.message}>{children}</p>;
}
