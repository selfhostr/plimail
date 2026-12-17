// The dialogs of the chat: a team (name and members, picked from the organisation), a new direct message (a
// member of the organisation), and the confirmation that precedes a deletion or a revocation.
import { ApiError } from '@plimail/client';
import { Button } from '@plimail/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { type ChatMember, useDeleteTeam, useSaveTeam } from './api.ts';
import s from './Chat.module.css';
import { Avatar } from './ChatNav.tsx';
import { tc } from './strings.ts';

export function ChatModal(props: {
  onClose: () => void;
  children: ReactNode;
  alert?: boolean;
  wide?: boolean;
}) {
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) props.onClose();
      }}
    >
      <Modal className={props.wide ? `${s.modal} ${s.modalWide}` : s.modal}>
        <Dialog role={props.alert ? 'alertdialog' : 'dialog'} className={s.dialog}>
          {props.children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function ConfirmDialog(props: {
  title: string;
  text: string;
  action: string;
  onConfirm: () => Promise<unknown> | undefined;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ChatModal onClose={props.onClose} alert>
      <Heading slot="title" className={s.dialogTitle}>
        {props.title}
      </Heading>
      <p className={s.dialogText}>{props.text}</p>
      {error && <p className={s.error}>{error}</p>}
      <div className={s.actions}>
        <Button onPress={props.onClose}>{tc.cancel}</Button>
        <Button
          variant="primary"
          isDisabled={busy}
          onPress={async () => {
            setBusy(true);
            try {
              await props.onConfirm();
              props.onClose();
            } catch {
              setError(tc.saveFailed);
              setBusy(false);
            }
          }}
        >
          {props.action}
        </Button>
      </div>
    </ChatModal>
  );
}

const nameOf = (m: ChatMember) => m.displayName ?? m.username;

/** A new team, or (`team`) one to rename, to change the members of, or to delete. */
export function TeamDialog(props: {
  members: readonly ChatMember[];
  team?: { id: string; name: string; memberIds: readonly string[] };
  selfId: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const [name, setName] = useState(props.team?.name ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(props.team?.memberIds ?? [props.selfId]),
  );
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useSaveTeam();
  const remove = useDeleteTeam();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim().replace(/^#+/, '').trim()) return setError(tc.teamNameRequired);
    try {
      const { team } = await save.mutateAsync({ id: props.team?.id, name, memberIds: [...picked] });
      props.onSaved?.(team.id);
      props.onClose();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'chat_team_exists' ? tc.teamExists : tc.saveFailed);
    }
  }

  if (confirmDelete && props.team) {
    const team = props.team;
    return (
      <ConfirmDialog
        title={tc.deleteTeam}
        text={tc.deleteTeamConfirm(team.name)}
        action={tc.delete}
        onClose={props.onClose}
        onConfirm={() => remove.mutateAsync(team.id).then(() => props.onDeleted?.())}
      />
    );
  }

  return (
    <ChatModal onClose={props.onClose} wide>
      <form onSubmit={submit} className={s.form}>
        <Heading slot="title" className={s.dialogTitle}>
          {props.team ? tc.editTeam : tc.newTeam}
        </Heading>
        <label className={s.field}>
          {tc.teamName}
          <input
            className={s.input}
            value={name}
            // biome-ignore lint/a11y/noAutofocus: the first field of the dialog
            autoFocus
            maxLength={81}
            placeholder="support"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </label>
        <fieldset className={s.pick}>
          <legend className={s.fieldLegend}>{tc.teamMembers}</legend>
          <div className={s.pickList}>
            {props.members.map((m) => (
              <label key={m.id} className={s.pickRow}>
                <input
                  type="checkbox"
                  checked={picked.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    setPicked(next);
                  }}
                />
                <Avatar name={nameOf(m)} small />
                <span className={s.pickName}>
                  {nameOf(m)}
                  {m.id === props.selfId ? ` (${tc.you})` : ''}
                </span>
                <span className={s.pickUser}>@{m.username}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {error && <p className={s.error}>{error}</p>}
        <div className={s.actions}>
          {props.team && (
            <Button className={s.dangerLeft} onPress={() => setConfirmDelete(true)}>
              {tc.deleteTeam}
            </Button>
          )}
          <Button onPress={props.onClose}>{tc.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={save.isPending}>
            {props.team ? tc.save : tc.create}
          </Button>
        </div>
      </form>
    </ChatModal>
  );
}

/** Someone of the organisation to write to. */
export function DirectDialog(props: {
  members: readonly ChatMember[];
  onPick: (userId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = props.members.filter(
    (m) => !q || nameOf(m).toLowerCase().includes(q) || m.username.toLowerCase().includes(q),
  );
  return (
    <ChatModal onClose={props.onClose}>
      <Heading slot="title" className={s.dialogTitle}>
        {tc.newDirect}
      </Heading>
      <input
        type="search"
        className={s.input}
        aria-label={tc.search}
        placeholder={tc.searchPlaceholder}
        value={query}
        // biome-ignore lint/a11y/noAutofocus: the dialog's one field
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className={s.pickList}>
        {shown.map((m) => (
          <button key={m.id} type="button" className={s.personButton} onClick={() => props.onPick(m.id)}>
            <Avatar name={nameOf(m)} online={m.online} small />
            <span className={s.personName}>{nameOf(m)}</span>
            <span className={s.pickUser}>@{m.username}</span>
          </button>
        ))}
        {shown.length === 0 && <p className={s.navEmpty}>{tc.noMatch}</p>}
      </div>
      <div className={s.actions}>
        <Button onPress={props.onClose}>{tc.close}</Button>
      </div>
    </ChatModal>
  );
}
