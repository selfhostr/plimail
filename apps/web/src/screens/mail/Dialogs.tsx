// The mail screen's dialogs: a confirmation before anything that cannot be taken back, and a folder name.
import { Button } from '@plimail/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Dialog, Heading, Input, Label, Modal, ModalOverlay, TextField } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './MailScreen.module.css';

export function Frame({
  open,
  onCancel,
  role,
  children,
}: {
  open: boolean;
  onCancel: () => void;
  role: 'dialog' | 'alertdialog';
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <Modal className={s.modal}>
        <Dialog role={role} className={s.dialog}>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Asked before a permanent delete, a folder delete or emptying a folder. Cancel has the focus. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirm,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Frame open={open} onCancel={onCancel} role="alertdialog">
      <Heading slot="title" className={s.dialogTitle}>
        {title}
      </Heading>
      <p className={s.dialogText}>{body}</p>
      <div className={s.dialogActions}>
        <Button onPress={onCancel} autoFocus>
          {t.messages.cancel}
        </Button>
        <Button variant="primary" onPress={onConfirm}>
          {confirm}
        </Button>
      </div>
    </Frame>
  );
}

/** A folder name: 1 to 255 characters, no control character, as the server takes it. */
export function folderNameError(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return t.folderActions.nameRequired;
  if (trimmed.length > 255) return t.folderActions.nameTooLong;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return t.folderActions.nameInvalid;
  return null;
}

/** Asks for a folder name (new folder, rename). Keyed by its caller so that each opening starts afresh. */
export function NameDialog({
  open,
  title,
  hint,
  initial,
  submit,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  title: string;
  hint?: string;
  initial: string;
  submit: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [touched, setTouched] = useState(false);
  const error = touched ? folderNameError(name) : null;
  const send = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (folderNameError(name)) return;
    onSubmit(name.trim());
  };
  return (
    <Frame open={open} onCancel={onCancel} role="dialog">
      <form className={s.dialog} style={{ padding: 0 }} onSubmit={send}>
        <Heading slot="title" className={s.dialogTitle}>
          {title}
        </Heading>
        <TextField
          className={s.field}
          value={name}
          onChange={setName}
          isInvalid={!!error}
          autoFocus
          aria-describedby={hint ? 'folder-name-hint' : undefined}
        >
          <Label className={s.fieldLabel}>{t.folderActions.name}</Label>
          <Input className={s.input} />
        </TextField>
        {hint ? (
          <p id="folder-name-hint" className={s.dialogText}>
            {hint}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={s.fieldError}>
            {error}
          </p>
        ) : null}
        <div className={s.dialogActions}>
          <Button onPress={onCancel}>{t.messages.cancel}</Button>
          <Button variant="primary" type="submit">
            {submit}
          </Button>
        </div>
      </form>
    </Frame>
  );
}
