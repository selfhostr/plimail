// The dialogs of the task lists: new, rename, and the confirmation that precedes deleting one. A list lives
// on the user's CalDAV server, so deleting it cannot be taken back: it asks first.
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import type { TaskList } from './contract.ts';
import s from './Lists.module.css';

function Shell(props: { open: boolean; onClose: () => void; children: React.ReactNode; alert?: boolean }) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={props.open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) props.onClose();
      }}
    >
      <Modal className={s.modal}>
        <Dialog role={props.alert ? 'alertdialog' : 'dialog'} className={s.dialog}>
          {props.children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** A name and, when the user has several CalDAV accounts, which one holds the new list. */
export function NameDialog(props: {
  open: boolean;
  title: string;
  submitLabel: string;
  initial?: string;
  accounts?: { id: string; name: string }[];
  /** Resolves with an error message, or `null` once it worked. */
  onSubmit: (name: string, accountId: string | undefined) => Promise<string | null>;
  onClose: () => void;
}) {
  const [name, setName] = useState(props.initial ?? '');
  const [account, setAccount] = useState(props.accounts?.[0]?.id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError(t.tasksScreen.listNameRequired);
    if (trimmed.length > 100) return setError(t.tasksScreen.listNameTooLong);
    setBusy(true);
    const failure = await props.onSubmit(trimmed, account);
    setBusy(false);
    if (failure) setError(failure);
    else props.onClose();
  }

  return (
    <Shell open={props.open} onClose={props.onClose}>
      <form onSubmit={submit} className={s.dialog} style={{ padding: 0 }}>
        <Heading slot="title" className={s.dialogTitle}>
          {props.title}
        </Heading>
        <label className={s.field}>
          {t.tasksScreen.listName}
          <input
            className={s.input}
            value={name}
            // biome-ignore lint/a11y/noAutofocus: the dialog has this one field
            autoFocus
            maxLength={100}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </label>
        {props.accounts && props.accounts.length > 1 && (
          <label className={s.field}>
            {t.tasksScreen.listAccount}
            <select className={s.input} value={account} onChange={(e) => setAccount(e.target.value)}>
              {props.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
        <div className={s.actions}>
          <Button onPress={props.onClose}>{t.tasksScreen.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={busy}>
            {props.submitLabel}
          </Button>
        </div>
      </form>
    </Shell>
  );
}

export function ConfirmDeleteList(props: {
  list: TaskList | null;
  taskCount: number;
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Shell open={props.list !== null} onClose={props.onClose} alert>
      <Heading slot="title" className={s.dialogTitle}>
        {t.tasksScreen.deleteListTitle(props.list?.name ?? '')}
      </Heading>
      <p className={s.dialogText}>{t.tasksScreen.deleteListBody(props.taskCount)}</p>
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      <div className={s.actions}>
        <Button onPress={props.onClose} autoFocus>
          {t.tasksScreen.cancel}
        </Button>
        <Button
          variant="primary"
          isDisabled={busy}
          onPress={async () => {
            setBusy(true);
            const failure = await props.onConfirm();
            setBusy(false);
            if (failure) setError(failure);
            else props.onClose();
          }}
        >
          {t.tasksScreen.deleteListConfirm}
        </Button>
      </div>
    </Shell>
  );
}
