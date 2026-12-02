// Compose, from docs/design/Ecrire.dc.html: it takes the place of the reading pane, right of the list.
// Shown while `useCompose().session` is set (see store.ts).
import { ApiError, route } from '@plimail/client';
import { IconClose, IconTrash, Skeleton } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { type Account, api, useAccounts } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import {
  type Attachment,
  type ComposeDraft,
  clockLabel,
  draftBody,
  draftKeepsFiles,
  emptyDraft,
  extLabel,
  formatSize,
  isBlank,
  SEND_MAX_BYTES,
  scheduledBody,
  sendBody,
  senderOf,
  undoDelaySeconds,
} from './draft.ts';
import { EditorBody, Toolbar, useComposeEditor } from './Editor.tsx';
import { watchHeldSend } from './held.ts';
import { IconChipClose, IconPaperclip, IconPopOut, IconSparkle } from './icons.tsx';
import { RecipientRow } from './Recipients.tsx';
import { type ComposeMode, replyDraft } from './reply.ts';
import { ScheduleButton } from './Schedule.tsx';
import { type ComposeSession, useCompose } from './store.ts';

/** How long typing pauses before the draft is saved. */
export const AUTOSAVE_MS = 2_000;

type Identity = { value: string; label: string; accountId: string; email: string };

export function identitiesOf(accounts: Account[]): Identity[] {
  return accounts
    .filter((a) => a.enabled)
    .flatMap((a) => [
      {
        value: `account:${a.id}`,
        label: `${a.name} · ${a.email_address}`,
        accountId: a.id,
        email: a.email_address,
      },
      ...a.aliases.map((al) => ({
        value: `alias:${al.id}:${a.id}`,
        label: `${al.name || a.name} · ${al.email}`,
        accountId: a.id,
        email: al.email,
      })),
    ]);
}

function titleOf(mode: ComposeMode, draft: ComposeDraft | undefined): string {
  const reply = draft ? draft.reply : null;
  if (mode === 'reply' || mode === 'replyAll' || reply?.inReplyTo) return t.composer.titleReply;
  if (mode === 'forward' || reply?.quotedBody) return t.composer.titleForward;
  return t.composer.titleNew;
}

function usePreferences() {
  return useQuery({
    queryKey: ['auth.getPreferences'],
    queryFn: ({ signal }) => api.call(route('auth.getPreferences'), {}, { signal }),
  });
}

export function ComposePane() {
  const session = useCompose((st) => st.session);
  if (!session) return null;
  return <ComposeLoader key={session.key} session={session} />;
}

function ComposeLoader({ session }: { session: ComposeSession }) {
  const accounts = useAccounts();
  const prefs = usePreferences();
  const id = session.messageId;
  const needsMessage = session.mode !== 'new' && !!id && !session.restore;
  const message = useQuery({
    queryKey: ['mail.getMessage', { id }],
    queryFn: ({ signal }) => api.call(route('mail.getMessage'), { params: { id: id ?? '' } }, { signal }),
    enabled: needsMessage,
  });
  const body = useQuery({
    queryKey: ['mail.getBody', { id }],
    queryFn: ({ signal }) => api.call(route('mail.getBody'), { params: { id: id ?? '' } }, { signal }),
    enabled: needsMessage,
  });
  const title = titleOf(session.mode, session.restore);

  if (accounts.isError || (needsMessage && message.isError)) {
    return (
      <Frame title={title}>
        <p className={s.loadError} role="alert">
          {accounts.isError ? t.accountsError : t.composer.loadFailed}
        </p>
      </Frame>
    );
  }
  // The body is only for the quote: one that does not load is not worth blocking the reply.
  const bodyReady = !needsMessage || !body.isPending;
  if (accounts.isPending || prefs.isPending || (needsMessage && message.isPending) || !bodyReady) {
    return (
      <Frame title={title}>
        <div className={s.loading} role="status" aria-label={t.loading}>
          <Skeleton width={260} />
          <Skeleton width={180} />
          <Skeleton width={320} />
        </div>
      </Frame>
    );
  }

  const identities = identitiesOf(accounts.data);
  const preferred = prefs.data?.defaultSender;
  const fallback = identities.find((i) => i.value === preferred)?.value ?? identities[0]?.value ?? 'account:';
  let initial = session.restore ?? emptyDraft(fallback);
  if (needsMessage && message.data) {
    const m = message.data;
    const own = new Set(identities.map((i) => i.email.trim().toLowerCase()));
    const addressed = [...(m.to_addresses ?? []), ...(m.cc_addresses ?? [])].map((a) =>
      a.email.trim().toLowerCase(),
    );
    const inAccount = identities.filter((i) => i.accountId === m.account_id);
    const from =
      inAccount.find((i) => i.value.startsWith('alias:') && addressed.includes(i.email.toLowerCase()))
        ?.value ??
      inAccount[0]?.value ??
      fallback;
    initial = replyDraft(session.mode as Exclude<ComposeMode, 'new'>, m, body.data ?? undefined, own, from);
  }
  return (
    <ComposeForm
      title={title}
      initial={initial}
      identities={identities}
      notice={session.notice}
      focusBody={session.mode === 'reply' || session.mode === 'replyAll'}
    />
  );
}

function HeaderButtons({ onAttach, onClose }: { onAttach?: () => void; onClose: () => void }) {
  return (
    <>
      {/* Inert for now: AI assist is not part of V1 (docs/FRONTEND-PLAN.md §1). */}
      <button type="button" className={s.iconBtn} aria-label={t.composer.ai} aria-disabled="true">
        <IconSparkle />
      </button>
      <Button className={s.iconBtn} aria-label={t.composer.attach} onPress={onAttach}>
        <IconPaperclip />
      </Button>
      {/* Inert for now: compose in its own window comes with the desktop PWA. */}
      <button type="button" className={s.iconBtn} aria-label={t.composer.popOut} aria-disabled="true">
        <IconPopOut />
      </button>
      <Button className={s.iconBtn} aria-label={t.composer.close} onPress={onClose}>
        <IconClose />
      </Button>
    </>
  );
}

/** The pane without a form yet (loading, error). */
function Frame({ title, children }: { title: string; children: ReactNode }) {
  const close = useCompose((st) => st.closeCompose);
  return (
    <section aria-label={title} className={s.pane}>
      <header className={s.header}>
        <h2 className={s.title}>{title}</h2>
        <HeaderButtons onClose={close} />
      </header>
      {children}
    </section>
  );
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date; withoutFiles: boolean }
  | { kind: 'failed' };

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.message && !err.message.startsWith('HTTP ')
    ? `${fallback} ${err.message}`
    : fallback;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

export function ComposeForm(props: {
  title: string;
  initial: ComposeDraft;
  identities: Identity[];
  notice: string | undefined;
  focusBody: boolean;
}) {
  const { title, initial, identities, notice, focusBody } = props;
  const closeCompose = useCompose((st) => st.closeCompose);
  const showToast = useCompose((st) => st.showToast);

  const [draft, setDraft] = useState(initial);
  const [showCc, setShowCc] = useState(initial.cc.length + initial.bcc.length > 0);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(notice ?? null);
  const [invalid, setInvalid] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // The latest content, read by saves and sends that start from timers and key handlers.
  const draftRef = useRef(initial);
  const dirty = useRef(false);
  const finished = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const fileInput = useRef<HTMLInputElement>(null);

  const saveNow = (): Promise<boolean> => {
    clearTimeout(timer.current);
    chain.current = chain.current.then(async () => {
      if (finished.current || !dirty.current) return true;
      const d = draftRef.current;
      if (isBlank(d) && !d.pointer) {
        dirty.current = false;
        return true;
      }
      dirty.current = false;
      setSave({ kind: 'saving' });
      try {
        const res = await api.call(route('mailSend.saveDraft'), { body: draftBody(d) });
        const pointer =
          res.uid === null
            ? null
            : { uid: res.uid, folder: res.folder, accountId: senderOf(d.from).accountId };
        draftRef.current = { ...draftRef.current, pointer };
        setDraft(draftRef.current);
        setSave({
          kind: 'saved',
          at: new Date(),
          withoutFiles: d.attachments.length > 0 && !draftKeepsFiles(d),
        });
        return true;
      } catch {
        dirty.current = true;
        setSave({ kind: 'failed' });
        return false;
      }
    });
    return chain.current;
  };

  const update = (patch: Partial<ComposeDraft>) => {
    draftRef.current = { ...draftRef.current, ...patch };
    setDraft(draftRef.current);
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
  };

  // Leaving without closing (another message opened, another screen): what was written is saved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, on unmount; saveNow reads refs.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (!finished.current && dirty.current) void saveNow();
    },
    [],
  );

  const send = async () => {
    if (busy) return;
    const d = draftRef.current;
    const pending = Object.values(invalid).find(Boolean);
    if (pending) return setError(t.composer.badRecipient(pending));
    if (d.to.length === 0) return setError(t.composer.noRecipient);
    if (!senderOf(d.from).accountId) return setError(t.composer.noAccount);
    setError(null);
    setBusy(true);
    clearTimeout(timer.current);
    await chain.current; // a save in flight gives the pointer to the copy the server deletes once sent
    const ready = draftRef.current;
    const undo = undoDelaySeconds(globalThis.localStorage);
    try {
      const res = await api.call(route('mailSend.send'), { body: sendBody(ready, undo) });
      finished.current = true;
      closeCompose();
      if ('pending' in res && res.pending) {
        const until = Date.now() + Math.min(undo * 1000, res.remainingMs);
        showToast({ text: t.composer.sent, undo: { pendingId: res.pendingId, until, draft: ready } });
        watchHeldSend(res.pendingId, until, ready);
      } else {
        showToast({ text: t.composer.sent });
      }
    } catch (err) {
      setBusy(false);
      setError(errorText(err, t.composer.sendFailed));
    }
  };

  const schedule = async (at: Date) => {
    const d = draftRef.current;
    if (d.to.length === 0) return setError(t.composer.noRecipient);
    setError(null);
    setBusy(true);
    clearTimeout(timer.current);
    await chain.current;
    try {
      await api.call(route('mailSend.createScheduled'), {
        body: scheduledBody(
          draftRef.current,
          at,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
          crypto.randomUUID(),
        ),
      });
      finished.current = true;
      closeCompose();
      showToast({
        text: t.composer.scheduled(
          at.toLocaleString('fr-CH', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            hour: '2-digit',
            minute: '2-digit',
          }),
        ),
      });
    } catch (err) {
      setBusy(false);
      setError(errorText(err, t.composer.scheduleFailed));
    }
  };

  const close = async () => {
    if (dirty.current && !(await saveNow())) return;
    finished.current = true;
    closeCompose();
  };

  const remove = async () => {
    setConfirmDelete(false);
    clearTimeout(timer.current);
    finished.current = true;
    await chain.current;
    const pointer = draftRef.current.pointer;
    try {
      if (pointer) {
        await api.call(route('mailSend.deleteDraft'), {
          params: { uid: String(pointer.uid) },
          query: { accountId: pointer.accountId, folder: pointer.folder },
        });
      }
      closeCompose();
    } catch (err) {
      finished.current = false;
      setError(errorText(err, t.composer.deleteFailed));
    }
  };

  const askDelete = () => {
    if (isBlank(draftRef.current) && !draftRef.current.pointer) {
      finished.current = true;
      closeCompose();
    } else setConfirmDelete(true);
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files];
    const total =
      draftRef.current.attachments.reduce((n, a) => n + a.size, 0) + list.reduce((n, f) => n + f.size, 0);
    if (total > SEND_MAX_BYTES) return setError(t.composer.tooLarge);
    const added: Attachment[] = [];
    for (const f of list) {
      try {
        added.push({
          id: crypto.randomUUID(),
          filename: f.name,
          contentType: f.type || 'application/octet-stream',
          size: f.size,
          content: await readBase64(f),
        });
      } catch {
        setError(t.composer.readFailed(f.name));
      }
    }
    if (added.length) update({ attachments: [...draftRef.current.attachments, ...added] });
  };

  const editor = useComposeEditor({
    html: initial.html,
    onChange: ({ html, text }) => update({ html, text }),
    onSend: () => void send(),
  });

  useEffect(() => {
    if (focusBody) editor.commands.focus('start');
  }, [editor, focusBody]);

  const status =
    error ??
    (save.kind === 'saving'
      ? t.composer.saving
      : save.kind === 'failed'
        ? t.composer.saveFailed
        : save.kind === 'saved'
          ? (save.withoutFiles ? t.composer.savedWithoutFiles : t.composer.savedAt)(clockLabel(save.at))
          : '');

  return (
    <section aria-label={title} className={s.pane}>
      <header className={s.header}>
        <h2 className={s.title}>{title}</h2>
        <HeaderButtons onAttach={() => fileInput.current?.click()} onClose={() => void close()} />
      </header>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-label={t.composer.attach}
        onChange={(e) => {
          void addFiles(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />
      <form
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.defaultPrevented) {
            e.preventDefault();
            void send();
          }
        }}
      >
        <div className={s.row}>
          <label htmlFor="compose-from" className={s.label}>
            {t.composer.from}
          </label>
          <select
            id="compose-from"
            className={s.select}
            value={draft.from}
            onChange={(e) => update({ from: e.target.value })}
          >
            {identities.map((i) => (
              <option key={i.value} value={i.value}>
                {i.label}
              </option>
            ))}
          </select>
        </div>
        <RecipientRow
          label={t.composer.to}
          value={draft.to}
          onChange={(to) => update({ to })}
          onInvalid={(text) => setInvalid((v) => ({ ...v, to: text }))}
          autoFocus={!focusBody && draft.to.length === 0}
          trailing={
            showCc ? null : (
              // A plain button: a React Aria one inside the combobox would become its trigger.
              <button type="button" className={s.ccToggle} onClick={() => setShowCc(true)}>
                {t.composer.ccBcc}
              </button>
            )
          }
        />
        {showCc && (
          <>
            <RecipientRow
              label={t.composer.cc}
              value={draft.cc}
              onChange={(cc) => update({ cc })}
              onInvalid={(text) => setInvalid((v) => ({ ...v, cc: text }))}
            />
            <RecipientRow
              label={t.composer.bcc}
              value={draft.bcc}
              onChange={(bcc) => update({ bcc })}
              onInvalid={(text) => setInvalid((v) => ({ ...v, bcc: text }))}
            />
          </>
        )}
        <div className={s.row}>
          <label htmlFor="compose-subject" className={s.label}>
            {t.composer.subject}
          </label>
          <input
            id="compose-subject"
            className={s.subject}
            value={draft.subject}
            onChange={(e) => update({ subject: e.target.value })}
          />
        </div>

        <Toolbar editor={editor} />

        {/* A click below the text puts the caret at its end, as in a page. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the editor inside is the keyboard target. */}
        <div
          className={s.body}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              e.preventDefault();
              editor.commands.focus('end');
            }
          }}
        >
          <EditorBody editor={editor} />
          {draft.reply?.quotedBody ? <p className={s.quoted}>{t.composer.quotedNote}</p> : null}
          {draft.attachments.length > 0 && (
            <ul aria-label={t.composer.attachments} className={s.files}>
              {draft.attachments.map((a) => (
                <li key={a.id} className={s.file}>
                  <span aria-hidden="true" className={s.fileExt}>
                    {extLabel(a.filename)}
                  </span>
                  {a.filename}
                  <span className={s.fileSize}>{formatSize(a.size)}</span>
                  <button
                    type="button"
                    className={s.fileX}
                    aria-label={t.composer.removeAttachment(a.filename)}
                    onClick={() =>
                      update({ attachments: draftRef.current.attachments.filter((x) => x.id !== a.id) })
                    }
                  >
                    <IconChipClose />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className={s.footer}>
          <span className={error ? s.statusError : s.status} role={error ? 'alert' : 'status'}>
            {status}
          </span>
          <Button className={s.iconBtn} aria-label={t.composer.deleteDraft} onPress={askDelete}>
            <IconTrash />
          </Button>
          <ScheduleButton onSchedule={(at) => void schedule(at)} isDisabled={busy} />
          <button type="submit" className={s.send} disabled={busy}>
            {t.composer.send}
            <span className={s.sendKey}>{isMac() ? t.composer.sendKeyMac : t.composer.sendKeyOther}</span>
          </button>
        </footer>
      </form>

      <ModalOverlay
        isOpen={confirmDelete}
        onOpenChange={setConfirmDelete}
        isDismissable
        className={s.overlay}
      >
        <Modal className={s.modal}>
          <Dialog role="alertdialog" className={s.dialog}>
            <Heading slot="title" className={s.dialogTitle}>
              {t.composer.deleteTitle}
            </Heading>
            <p className={s.dialogText}>{t.composer.deleteHint}</p>
            <div className={s.dialogActions}>
              <Button className={s.textBtn} onPress={() => setConfirmDelete(false)} autoFocus>
                {t.composer.cancel}
              </Button>
              <Button className={s.danger} onPress={() => void remove()}>
                {t.composer.deleteConfirm}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </section>
  );
}
