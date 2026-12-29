// The dialogs of the chat: a team (name and members, picked from the organisation), a new direct message (a
// member of the organisation), and the confirmation that precedes a deletion or a revocation.
import { ApiError } from '@plimail/client';
import { Button } from '@plimail/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { type ChatMember, useDeleteTeam, useSaveTeam } from './api.ts';
import { ChannelIcon } from './ChannelIcon.tsx';
import s from './Chat.module.css';
import { useAddable } from './ExternalTag.tsx';
import { failureText } from './failure.ts';
import { PeoplePicker, withAdmins } from './PeoplePicker.tsx';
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
  /** The text for a failed confirmation; the generic one by default. */
  failure?: (err: unknown) => string;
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
            } catch (err) {
              setError(props.failure?.(err) ?? failureText(err, tc.saveFailed));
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

/** A new team, or (`team`) one to rename, to change the members of, or to delete. */
export function TeamDialog(props: {
  members: readonly ChatMember[];
  team?: { id: string; name: string; memberIds: readonly string[]; posts?: boolean };
  selfId: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const [name, setName] = useState(props.team?.name ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(props.team?.memberIds ?? [props.selfId]),
  );
  const [posts, setPosts] = useState(props.team?.posts ?? false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const people = useAddable(props.members, props.team?.memberIds ?? []);
  const { admins, value } = withAdmins(props.members, picked);
  const save = useSaveTeam();
  const remove = useDeleteTeam();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim().replace(/^#+/, '').trim()) return setError(tc.teamNameRequired);
    try {
      const { team } = await save.mutateAsync({ id: props.team?.id, name, memberIds: value, posts });
      props.onSaved?.(team.id);
      props.onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(
        code === 'chat_team_exists'
          ? tc.teamExists
          : code === 'chat_team_manager_required'
            ? tc.teamManagerRequired
            : failureText(err, tc.saveFailed),
      );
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
        failure={(err) =>
          err instanceof ApiError && err.code === 'chat_team_manager_required'
            ? tc.teamManagerRequired
            : tc.saveFailed
        }
      />
    );
  }

  return (
    <ChatModal onClose={props.onClose} wide>
      <form onSubmit={submit} className={s.form}>
        <Heading slot="title" className={s.dialogTitle}>
          <ChannelIcon id={props.team?.id} posts={posts} /> {props.team ? tc.editTeam : tc.newTeam}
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
        <label className={s.checkRow}>
          <input type="checkbox" checked={posts} onChange={(e) => setPosts(e.target.checked)} />
          {tc.teamPosts}
        </label>
        <div className={s.field}>
          <span>{tc.teamMembers}</span>
          <PeoplePicker
            mode="multi"
            members={people}
            selfId={props.selfId}
            label={tc.teamMembers}
            value={value}
            locked={admins}
            onChange={(ids) => setPicked(new Set(ids))}
          />
        </div>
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
  selfId: string;
  onPick: (userId: string) => void;
  onClose: () => void;
}) {
  return (
    <ChatModal onClose={props.onClose}>
      <Heading slot="title" className={s.dialogTitle}>
        {tc.newDirect}
      </Heading>
      <PeoplePicker
        mode="single"
        members={props.members}
        selfId={props.selfId}
        label={tc.search}
        autoFocus
        onPick={props.onPick}
      />
      <div className={s.actions}>
        <Button onPress={props.onClose}>{tc.close}</Button>
      </div>
    </ChatModal>
  );
}
