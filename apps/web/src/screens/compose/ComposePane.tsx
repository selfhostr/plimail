// Compose, from apps/web/e2e/mockups/Ecrire.dc.html: the form of one open session of `useCompose().sessions` (store.ts),
// in a floating window (ComposeWindow.tsx) or in a window of its own (ComposePopup.tsx).

import { ApiError, route } from '@plimail/client';
import { IconClose, IconTrash, Skeleton } from '@plimail/ui';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type DragEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { type Identity, identitiesOf, identityOption } from '../../accounts/identities.ts';
import { replyIdentity } from '../../accounts/reply.ts';
import { type Account, api, retryReads, useAccounts } from '../../app/api.ts';
import { bodyFullKey, bodyKey, INLINE_IMAGES } from '../../app/bodyRequest.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { registerUnsaved } from '../../app/unsaved.ts';
import { uuid } from '../../app/uuid.ts';
import { formatDate } from '../../i18n/core.ts';
import { usePgpCompose } from '../../pgp/ComposePgp.tsx';
import { openedDraft, sealedDraftBody, sealedKeepsFiles } from '../../pgp/draft.ts';
import type { Opened } from '../../pgp/mime.ts';
import { SealedDraft } from '../../pgp/SealedDraft.tsx';
import { pgpErrorText } from '../../pgp/send.ts';
import { pgp } from '../../pgp/strings.ts';
import { soundForSent } from '../../sounds/useSound.ts';
import { t } from '../../strings.ts';
import { textToDoc, useComposeAssistant } from '../ai/ComposeAssistant.tsx';
import { attachmentUrl } from '../mail/attachmentFiles.ts';
import {
  ATTACHMENT_DRAG_TYPE,
  type AttachmentDrag,
  fetchFile,
  parseAttachmentDrag,
} from '../mail/attachments/dragFile.ts';
import { remoteImagesMode } from '../mail/queries.ts';
import { Attachments, type Upload } from './Attachments.tsx';
import s from './Compose.module.css';
import { type AskKind, ConfirmChanged, ConfirmSend } from './ConfirmSend.tsx';
import { preSendWarnings, type Warning } from './checks.ts';
import { useChrome } from './chrome.ts';
import { composeFontOf } from './defaults.ts';
import {
  type Attachment,
  addRecipients,
  type ComposeDraft,
  clockLabel,
  type DraftPointer,
  draftKeepsFiles,
  emptyDraft,
  hasContent,
  isBlank,
  type Recipient,
  type SendBody,
  scheduledBody,
  sendBody,
  senderOf,
  undoDelayOf,
} from './draft.ts';
import { EditorBody, useComposeEditor } from './Editor.tsx';
import { EmojiButton, Tip, Toolbar } from './Formatting.tsx';
import {
  base64Of,
  INLINE_MAX_BYTES,
  INLINE_TYPES,
  inlineImageBytes,
  pastedName,
  ReadCancelled,
  readDataUrl,
  roomLeft,
  safeFilename,
  TOTAL_MAX_BYTES,
} from './files.ts';
import { setFormatBar, useFormatBar } from './formatBar.ts';
import { CHECK_SENT, watchHeldSend } from './held.ts';
import {
  IconChevronUp,
  IconMaximize,
  IconMinimize,
  IconPaperclip,
  IconPopOut,
  IconRestore,
} from './icons.tsx';
import { type LiveDraft, liveDraft, type Written } from './liveDraft.ts';
import {
  composeUser,
  dropLocal,
  holdLocal,
  keepLocal,
  markSend,
  parkSend,
  readLocal,
  takeParked,
} from './localDraft.ts';
import { EncryptedMark, OptionsButton } from './Options.tsx';
import { Picker } from './Picker.tsx';
import { cleanPastedHtml } from './paste.ts';
import { resolveInlineImages } from './pasteInline.ts';
import { offerDraft } from './popout.ts';
import { QuoteFold } from './Quote.tsx';
import { type Field, RecipientRow } from './Recipients.tsx';
import { rememberRecipients } from './recents.ts';
import { type Body, type ComposeMode, forwardThreadDraft, replyDraft, type ThreadPart } from './reply.ts';
import { SendButton } from './SendButton.tsx';
import { SignatureBlock } from './Signature.tsx';
import { savedDraftOf } from './savedDraft.ts';
import { pickSender } from './sender.ts';
import {
  contentOf,
  extraOf,
  forget,
  isMaybeSent,
  isSendChanged,
  looseFingerprint,
  recall,
  remember,
  sendFingerprint,
  verdictOf,
} from './sendKey.ts';
import { signatureOf } from './signature.ts';
import { type ComposeSession, useCompose } from './store.ts';
import { tc } from './strings.ts';
import {
  discard,
  forgetUploads,
  type Live,
  pictures,
  saveDraft,
  withFiles,
  withoutUploads,
  withUploadsOf,
} from './uploads.ts';

/** How long typing pauses before the draft is saved. */
export const AUTOSAVE_MS = 2_000;
/** How long after a failed save the next one is tried, typing or not. */
export const SAVE_RETRY_MS = 15_000;
/** Background tries for a draft whose window was closed unsaved (about ten minutes). */
export const CLOSED_RETRIES = 40;
/** How long typing pauses before the copy in this browser is written (localDraft.ts). */
export const LOCAL_MS = 300;
/** How long the check mark of a file just read stays before its icon comes back. */
export const ADDED_MARK_MS = 1_000;

function titleOf(mode: ComposeMode | 'forwardThread', draft: ComposeDraft | undefined): string {
  const reply = draft ? draft.reply : null;
  if (mode === 'reply' || mode === 'replyAll' || reply?.inReplyTo) return t.composer.titleReply;
  if (mode === 'forward' || mode === 'forwardThread' || reply?.quotedBody) return t.composer.titleForward;
  return t.composer.titleNew;
}

function usePreferences() {
  return useQuery({
    queryKey: ['auth.getPreferences'],
    queryFn: ({ signal }) => api.call(route('auth.getPreferences'), {}, { signal }),
    staleTime: 5 * 60_000,
  });
}

/** The original's files a forward carries, as chips: not the inline images of the quote. */
const forwardedFiles = (d: ComposeDraft) => (d.reply?.forwardedAttachments ?? []).filter((f) => !f.contentId);

type Rel = 'hour' | 'tomorrow' | 'monday';

/** A relative choice made again within this of the first one is that same choice. */
const SAME_TIME_MS = 10 * 60 * 1000;

export function ComposePane({ session }: { session: ComposeSession }) {
  return <ComposeLoader key={session.key} session={session} />;
}

/** The files of a saved draft, downloaded so they survive its replacement (savedDraft.ts). */
async function draftFiles(id: string, body: Body | undefined, signal: AbortSignal): Promise<Attachment[]> {
  const parts = (body?.attachments ?? []).filter((a) => a.disposition !== 'inline');
  const out: Attachment[] = [];
  for (const a of parts) {
    const bytes = await api.call(route('mail.getAttachment'), { params: { id, part: a.part } }, { signal });
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: a.type });
    const content = base64Of(await readDataUrl(blob, () => {}, signal));
    out.push({
      id: uuid(),
      filename: safeFilename(a.filename),
      contentType: a.type || 'application/octet-stream',
      size: blob.size,
      content,
    });
  }
  return out;
}

type Started = {
  initial: ComposeDraft;
  notice: string | undefined;
  accounts: readonly Account[];
  /** From this browser's copy, which the server may not have yet. */
  fromLocal?: boolean;
};

function ComposeLoader({ session }: { session: ComposeSession }) {
  const accounts = useAccounts();
  const prefs = usePreferences();
  const queryClient = useQueryClient();
  // Once the form is up it stays up: a query that fails or empties later (a reconnect refetches everything,
  // the original of a reply moved away, the lock screen) must not take what is being written with it.
  const started = useRef<Started | null>(null);
  /** An encrypted draft, once opened with the user's key. */
  const [unsealed, setUnsealed] = useState<Opened | null>(null);
  // A copy kept in this browser wins over what the window was opened with: it is what was being written.
  const user = composeUser(queryClient);
  const local = started.current ? null : user ? readLocal(user, session.localId) : null;
  const id = session.messageId;
  const needsMessage = session.mode !== 'new' && !!id && !session.restore && !local && !started.current;
  const isDraft = session.mode === 'draft';
  const message = useQuery({
    queryKey: ['mail.getMessage', { id }],
    queryFn: ({ signal }) => api.call(route('mail.getMessage'), { params: { id: id ?? '' } }, { signal }),
    enabled: needsMessage,
  });
  const body = useQuery({
    // Only a draft is saved again with this HTML, so only a draft needs the pictures inside it; the others read
    // text and file lists, and share the reading pane's body (app/bodyRequest.ts). `remoteImages`: a blocked
    // picture has no address left in the answer, and the next save would lose it; the editor does not load it.
    queryKey: isDraft ? bodyFullKey(id ?? '') : bodyKey(id ?? ''),
    queryFn: ({ signal }) =>
      api.call(
        route('mail.getBody'),
        { params: { id: id ?? '' }, query: isDraft ? { remoteImages: '1' } : INLINE_IMAGES },
        { signal },
      ),
    enabled: needsMessage,
  });
  // The original as it is quoted, with its inline images: only for a mail that has HTML (a text one is quoted
  // as text) and only once its body has come. Read again from the mail server, so not kept once used.
  const wantsQuote = needsMessage && !isDraft && session.mode !== 'forwardThread' && !!body.data?.html;
  const quote = useQuery({
    queryKey: ['mailSend.getQuote', { id }],
    queryFn: ({ signal }) => api.call(route('mailSend.getQuote'), { params: { id: id ?? '' } }, { signal }),
    enabled: wantsQuote,
    gcTime: 0,
    staleTime: 0,
    retry: retryReads(undefined, 1),
  });
  // A forwarded conversation quotes every mail of it, and attaches their files: each one is read here, under the
  // same keys as the reading pane, so the ones it has already loaded do not load again.
  const threadIds = session.mode === 'forwardThread' && needsMessage ? (session.thread ?? []) : [];
  const threadMessages = useQueries({
    queries: threadIds.map((mid) => ({
      queryKey: ['mail.getMessage', { id: mid }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(route('mail.getMessage'), { params: { id: mid } }, { signal }),
    })),
  });
  const threadBodies = useQueries({
    queries: threadIds.map((mid) => ({
      queryKey: bodyKey(mid),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(route('mail.getBody'), { params: { id: mid }, query: INLINE_IMAGES }, { signal }),
    })),
  });
  const threadFailed = threadMessages.some((q) => q.isError);
  const threadReady = threadMessages.every((q) => q.isSuccess) && threadBodies.every((q) => !q.isPending);
  const files = useQuery({
    queryKey: ['compose.draftFiles', { id }],
    queryFn: ({ signal }) => draftFiles(id ?? '', body.data, signal),
    enabled: isDraft && needsMessage && body.isSuccess && body.data?.pgp !== 'encrypted',
    gcTime: 0,
    staleTime: 0,
    retry: retryReads(undefined, 1),
  });
  const title = isDraft
    ? t.composer.titleNew
    : titleOf(session.mode as ComposeMode | 'forwardThread', session.restore);
  // Several windows of the same kind are several regions: each needs a name of its own (« Nouveau message (2) »).
  const rank = useCompose((st) => {
    const at = st.sessions.findIndex((x) => x.key === session.key);
    return st.sessions.slice(0, Math.max(at, 0)).filter((x) => x.mode === session.mode).length;
  });
  const landmark = rank > 0 ? `${title} (${rank + 1})` : title;

  if (!started.current && local && accounts.data && !prefs.isPending) {
    started.current = {
      initial: local.draft,
      notice: localNotice(local.missingFiles),
      accounts: accounts.data,
      fromLocal: true,
    };
  }
  if (started.current) {
    return (
      <ComposeForm
        sessionKey={session.key}
        localId={session.localId}
        title={title}
        landmark={landmark}
        initial={started.current.initial}
        identities={identitiesOf(accounts.data ?? started.current.accounts)}
        accounts={accounts.data ?? started.current.accounts}
        notice={started.current.notice}
        focusBody={session.mode === 'reply' || session.mode === 'replyAll'}
        undoSeconds={undoDelayOf(prefs.data)}
        replyToId={session.mode !== 'new' && session.mode !== 'draft' ? session.messageId : undefined}
        unsaved={started.current.fromLocal}
      />
    );
  }

  const failed =
    accounts.isError ||
    (needsMessage && message.isError) ||
    threadFailed ||
    // A draft opened without its body or its files would lose them at the next save.
    (isDraft && (body.isError || files.isError));
  if (failed) {
    return (
      <Frame title={title} sessionKey={session.key}>
        <p className={s.loadError} role="alert">
          {accounts.isError
            ? t.accountsError
            : isDraft && files.isError
              ? tc.filesFailed
              : t.composer.loadFailed}
        </p>
      </Frame>
    );
  }
  // The body of a reply is only for the quote: one that does not load is not worth blocking the reply.
  const bodyReady = !needsMessage || !body.isPending;
  const sealed = isDraft && needsMessage && body.data?.pgp === 'encrypted';
  const filesReady = !isDraft || !needsMessage || sealed || files.isSuccess;
  // A quote that does not come is not worth blocking the message either: it is quoted as text, and told.
  const quoteReady = !wantsQuote || !quote.isPending;
  if (
    accounts.isPending ||
    prefs.isPending ||
    (needsMessage && message.isPending) ||
    !bodyReady ||
    !filesReady ||
    !quoteReady ||
    !threadReady
  ) {
    return (
      <Frame title={title} sessionKey={session.key}>
        <div className={s.loading} role="status" aria-label={isDraft ? tc.loadingFiles : t.loading}>
          <Skeleton width={260} />
          <Skeleton width={180} />
          <Skeleton width={320} />
        </div>
      </Frame>
    );
  }

  if (sealed && message.data && !unsealed) {
    return (
      <Frame title={title} sessionKey={session.key}>
        <SealedDraft id={message.data.id} from={message.data.from_email} onOpen={setUnsealed} />
      </Frame>
    );
  }

  const identities = identitiesOf(accounts.data);
  const pref = prefs.data?.defaultSender;
  // A new message leaves from the mailbox it is written in; else from the default sender, else the first account.
  const fallback = pickSender({ identities, box: session.box, pref }) ?? 'account:';
  let initial = session.restore ?? { ...emptyDraft(fallback), ...session.prefill };
  if (needsMessage && message.data) {
    const m = message.data;
    const inAccount = identities.filter((i) => i.accountId === m.account_id);
    if (isDraft) {
      const sender = (m.from_email ?? '').trim().toLowerCase();
      const from =
        inAccount.find((i) => i.email.toLowerCase() === sender)?.value ?? inAccount[0]?.value ?? fallback;
      const always = remoteImagesMode(prefs.data as Record<string, unknown> | undefined) === 'always';
      initial = unsealed
        ? openedDraft(
            m,
            unsealed,
            from,
            identities.map((i) => i.value),
          )
        : savedDraftOf(m, body.data ?? undefined, from, files.data ?? [], always);
    } else {
      const own = new Set(identities.map((i) => i.email.trim().toLowerCase()));
      // The address the mail was sent to wins; a mail in an account that cannot send falls back as a new one does.
      const from =
        pickSender({ identities, reply: replyIdentity(m, accounts.data), box: session.box, pref }) ??
        fallback;
      const parts: ThreadPart[] = threadMessages.flatMap((q, i) =>
        q.data ? [{ message: q.data, body: threadBodies[i]?.data ?? undefined }] : [],
      );
      initial = {
        ...(session.mode === 'forwardThread'
          ? forwardThreadDraft(parts, from)
          : replyDraft(
              session.mode as Exclude<ComposeMode, 'new'>,
              m,
              body.data ?? undefined,
              own,
              from,
              quote.data ?? undefined,
            )),
        // A reply written by the assistant starts with its text.
        ...session.prefill,
      };
    }
  }
  // A draft already carries the font it was opened with; a new message, a reply or a forward takes the defaults.
  initial = { ...initial, font: initial.font ?? composeFontOf(prefs.data) };
  started.current = {
    initial,
    notice: wantsQuote && quote.isError ? tc.quoteFailed : session.notice,
    accounts: accounts.data,
  };
  return (
    <ComposeForm
      sessionKey={session.key}
      localId={session.localId}
      title={title}
      landmark={landmark}
      initial={initial}
      identities={identities}
      accounts={accounts.data}
      notice={started.current.notice}
      focusBody={session.mode === 'reply' || session.mode === 'replyAll'}
      undoSeconds={undoDelayOf(prefs.data)}
      replyToId={needsMessage && !isDraft ? session.messageId : undefined}
      cameBack={!!session.restore}
    />
  );
}

/** What a window brought back from this browser's copy says. */
function localNotice(missingFiles: string[] | undefined): string {
  return missingFiles?.length ? tc.restoredWithoutFiles(missingFiles.join(', ')) : tc.restored;
}

/** The window's own controls, side by side at the right of its title: pop out, fold, enlarge, close. */
function HeaderButtons({
  onPopOut,
  onClose,
  closeLabel = t.composer.close,
}: {
  /** Absent while the form loads, or in the window of its own. */
  onPopOut?: () => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const chrome = useChrome();
  return (
    <div className={s.windowControls}>
      {onPopOut && chrome && !chrome.minimized ? (
        <Button className={s.iconBtn} aria-label={t.composer.popOut} onPress={onPopOut}>
          <IconPopOut />
        </Button>
      ) : null}
      {chrome ? (
        <>
          <Button
            className={s.iconBtn}
            aria-label={chrome.minimized ? t.composer.restore : t.composer.minimize}
            onPress={chrome.toggleMinimized}
          >
            {chrome.minimized ? <IconChevronUp /> : <IconMinimize />}
          </Button>
          {chrome.minimized ? null : (
            <Button
              className={s.iconBtn}
              aria-label={chrome.maximized ? t.composer.unmaximize : t.composer.maximize}
              onPress={chrome.toggleMaximized}
            >
              {chrome.maximized ? <IconRestore /> : <IconMaximize />}
            </Button>
          )}
        </>
      ) : null}
      <Button className={s.iconBtn} aria-label={closeLabel} onPress={onClose}>
        <IconClose />
      </Button>
    </div>
  );
}

/** The pane without a form yet (loading, error). */
function Frame({ title, sessionKey, children }: { title: string; sessionKey: number; children: ReactNode }) {
  const close = useCompose((st) => st.closeCompose);
  const chrome = useChrome();
  return (
    <section aria-label={title} className={s.pane}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dragging and unfolding by pointer; the buttons do both by keyboard. */}
      <header className={s.header} onPointerDown={chrome?.onGripDown} onClick={chrome?.onHeaderClick}>
        <h2 className={s.title}>{title}</h2>
        <HeaderButtons onClose={() => close(sessionKey)} />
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

const deleteCopy = (pointer: DraftPointer) =>
  api.call(route('mailSend.deleteDraft'), {
    params: { uid: String(pointer.uid) },
    query: {
      accountId: pointer.accountId,
      folder: pointer.folder,
      ...(pointer.encrypted ? { encrypted: '1' as const } : {}),
    },
  });

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.code === CHECK_SENT) return t.composer.sendUnknown;
  const why = err instanceof ApiError ? plainMessage(err.message) : null;
  return why ? `${fallback} ${why}` : fallback;
}

export function ComposeForm(props: {
  /** The session of `useCompose` this form writes (store.ts). */
  sessionKey: number;
  /** The name of its copy in this browser (localDraft.ts). */
  localId: string;
  title: string;
  /** The name of its region, told apart from the other windows'. */
  landmark: string;
  initial: ComposeDraft;
  identities: Identity[];
  accounts: readonly Account[];
  notice: string | undefined;
  focusBody: boolean;
  /** How long a send is held for its undo. */
  undoSeconds: number;
  /** The message being answered or forwarded: what "Discuter" reads besides the draft. */
  replyToId?: string | undefined;
  /** What it starts with may not be on the server yet: it is saved as typing would. */
  unsaved?: boolean | undefined;
  /** A message whose send was undone or failed: saved by the next typing, or before the session ends. */
  cameBack?: boolean | undefined;
}) {
  const {
    sessionKey,
    localId,
    title,
    landmark,
    initial,
    identities,
    accounts,
    notice,
    focusBody,
    undoSeconds,
    replyToId,
    unsaved,
    cameBack,
  } = props;
  const closeSession = useCompose((st) => st.closeCompose);
  const navigate = useNavigate();
  const showToast = useCompose((st) => st.showToast);
  const queryClient = useQueryClient();
  const user = composeUser(queryClient);
  const chrome = useChrome();
  // Several windows can be open at once: their fields need ids of their own.
  const uid = useId();

  const [draft, setDraft] = useState(initial);
  const [showCc, setShowCc] = useState(initial.cc.length + initial.bcc.length > 0);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(notice ?? null);
  const [invalid, setInvalid] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  /** Files just read: their check mark shows for a second, then the icon comes back. */
  const [justAdded, setJustAdded] = useState<ReadonlySet<string>>(new Set());
  const [dragging, setDragging] = useState(false);
  /** « Chiffrer avec PGP » of « … »: Envoyer sends the message encrypted. */
  const encrypt = !!draft.encrypt;
  const [confirm, setConfirm] = useState<{
    warnings: Warning[];
    at: Date | null;
    rel?: Rel;
    encrypt: boolean;
  } | null>(null);
  /** The earlier version may have gone (no answer came), and this one is not it: asked before it takes a new key. */
  const [askNew, setAskNew] = useState<{
    at: Date | null;
    rel?: Rel;
    encrypt: boolean;
    kind: AskKind;
  } | null>(null);

  // The latest content, read by saves and sends that start from timers and key handlers.
  const [draftRef] = useState<LiveDraft>(() => liveDraft(initial));
  // A send in doubt that came with this draft (from another window, or parked when it was closed) goes on with it.
  useState(() => {
    if (!user || initial.encrypt || recall(user, localId)) return null;
    const mark = initial.send ?? (initial.pointer ? takeParked(user, initial.pointer) : null);
    if (mark) markSend(user, localId, initial, mark);
    return null;
  });
  /** The pictures of the text that the server already has. */
  const [pics] = useState(pictures);
  const dirty = useRef(!!unsaved);
  /** What the server may lack besides a change: a save on its way, a message that came back, files too large for a draft. */
  const lacking = useRef({ saving: false, cameBack: !!cameBack, files: false });
  const finished = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const localTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  /** A change not yet in the copy here. */
  const pending = useRef(false);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  /** A copy in Drafts whose place the server did not give: nothing here can delete it. */
  const lostCopy = useRef(false);
  /** The copies in the clear were deleted when « Chiffrer » was turned on: said under the text. */
  const [cleared, setCleared] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const readers = useRef(new Map<string, AbortController>());
  const reserved = useRef(0);
  const dragDepth = useRef(0);

  /** Something here would be lost with this browser's copy. */
  const atRisk = () => {
    const d = draftRef.current;
    if (finished.current || (!hasContent(d) && !d.pointer && readers.current.size === 0)) return false;
    const nowhere = !!d.encrypt && !d.pointer;
    return (
      dirty.current || nowhere || readers.current.size > 0 || Object.values(lacking.current).some(Boolean)
    );
  };

  /** Writes the copy in this browser now. */
  const keepNow = () => {
    clearTimeout(localTimer.current);
    pending.current = false;
    if (user && !finished.current) keepLocal(user, localId, draftRef.current, !atRisk());
  };
  /** For the next sign-in of `owner`. Never a message to be encrypted: nothing of it is written in the clear. */
  const keep = (owner: string) => !draftRef.current.encrypt && keepLocal(owner, localId, draftRef.current);
  /** A send still in doubt goes with its draft, which can be opened again from Drafts (not one to be encrypted). */
  const parkDoubt = (pointer: DraftPointer | null) => {
    if (!user || !pointer || draftRef.current.encrypt) return;
    const mark = recall(user, localId);
    if (mark) parkSend(user, pointer, mark);
  };
  /** The message is done with (sent, scheduled, saved and closed, deleted): its copy here goes with it. */
  const closeCompose = () => {
    finished.current = true;
    clearTimeout(localTimer.current);
    if (user) {
      parkDoubt(draftRef.current.pointer);
      dropLocal(user, localId);
    }
    closeSession(sessionKey);
  };

  const signatureHtml = signatureOf(accounts, draft.from);
  const pgpc = usePgpCompose({ draft, accounts, signatureHtml });
  // Read by saves that start from timers.
  const draftKey = useRef(pgpc.draftKey);
  draftKey.current = pgpc.draftKey;
  /** What leaves: no identity signature means none from the server either (turned off for the account). */
  const outgoing = (d: ComposeDraft): ComposeDraft =>
    d.signature === 'auto' && !signatureOf(accounts, d.from) ? { ...d, signature: 'off' } : d;

  /** Files uploaded once are named by id from then on. A save hears here what changed since it began. */
  const live: Live = {
    wants: (id) => {
      const d = draftRef.current;
      return !d.encrypt && (id === undefined || d.attachments.some((a) => a.id === id));
    },
    onUploaded: (d) => {
      draftRef.current = withUploadsOf(draftRef.current, d);
    },
  };
  /** The message is done with: the server keeps no file of it apart. One left behind goes by itself after a day. */
  const dropUploads = () => {
    void Promise.all([forgetUploads(draftRef.current.attachments), pics.forget()]).catch(() => {});
  };

  const usedBytes = (d: ComposeDraft) =>
    d.attachments.reduce((n, a) => n + a.size, 0) +
    (d.reply?.forwardedAttachments ?? []).reduce((n, f) => n + (f.size ?? 0), 0) +
    inlineImageBytes(d.html);

  const saveNow = (): Promise<boolean> => {
    clearTimeout(timer.current);
    chain.current = chain.current.then(async () => {
      // To be encrypted: the copy in Drafts is, to the user's own key. Without one it stays unsaved, and is said to.
      const sealed = !!draftRef.current.encrypt;
      const key = draftKey.current;
      if (finished.current || !dirty.current || (sealed && !key)) return true;
      const d = outgoing(draftRef.current);
      if (!hasContent(d) && !d.pointer) {
        dirty.current = false;
        return true;
      }
      dirty.current = false;
      lacking.current.saving = true;
      setSave({ kind: 'saving' });
      try {
        const res =
          sealed && key
            ? await api.call(route('mailSend.saveDraft'), {
                body: await sealedDraftBody(d, key.armoredPublic),
              })
            : await saveDraft(d, pics, live);
        if (!res) {
          // « Chiffrer » was turned on meanwhile: it is saved again, encrypted.
          dirty.current = true;
          lacking.current.saving = false;
          setSave({ kind: 'idle' });
          return false;
        }
        const withoutFiles = d.attachments.length > 0 && !(sealed ? sealedKeepsFiles(d) : draftKeepsFiles(d));
        lacking.current = { saving: false, cameBack: false, files: withoutFiles };
        const pointer =
          res.uid === null
            ? null
            : {
                uid: res.uid,
                folder: res.folder,
                accountId: senderOf(d.from).accountId,
                ...(sealed ? { encrypted: true } : {}),
              };
        if (!pointer && !sealed) lostCopy.current = true;
        draftRef.current = { ...draftRef.current, pointer };
        setDraft(draftRef.current);
        // The copy here points at the new server copy, so that one restored replaces it. Once the window is
        // gone, only a copy still kept is brought up to date.
        if (mounted.current || (user && readLocal(user, localId))) keepNow();
        setSave({ kind: 'saved', at: new Date(), withoutFiles });
        return true;
      } catch {
        dirty.current = true;
        lacking.current.saving = false;
        setSave({ kind: 'failed' });
        // Tried again without waiting for more typing; the copy in this browser holds it meanwhile.
        if (mounted.current && !finished.current) {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void saveNow(), SAVE_RETRY_MS);
        }
        return false;
      }
    });
    return chain.current;
  };

  const changed = () => {
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
    clearTimeout(localTimer.current);
    pending.current = true;
    localTimer.current = setTimeout(() => {
      keepNow();
      setDraft(draftRef.current);
    }, LOCAL_MS);
  };
  const update = (patch: Partial<ComposeDraft>) => {
    draftRef.current = { ...draftRef.current, ...patch };
    setDraft(draftRef.current);
    changed();
  };
  /** The editor's text: read, and the form drawn again, once typing pauses. */
  const typed = (read: () => Written) => {
    draftRef.typed(read);
    changed();
  };

  /** Turned on, what was saved in the clear goes, and it is said: the copy here with `keepNow`, the one in Drafts. */
  const setEncrypt = (on: boolean) => {
    const hadLocal = !!user && !!readLocal(user, localId);
    update({ encrypt: on });
    setCleared(false);
    if (!on) return;
    setSave({ kind: 'idle' });
    keepNow();
    chain.current = chain.current.then(async () => {
      if (!draftRef.current.encrypt || finished.current) return true;
      // The files uploaded for the saves in the clear go first; those that stay are dropped once it is sent.
      const gone = await Promise.all([forgetUploads(draftRef.current.attachments), pics.forget()]).then(
        () => true,
        () => false,
      );
      if (gone) draftRef.current = withoutUploads(draftRef.current);
      else setError(pgp.compose.copyNotDeleted);
      const { pointer } = draftRef.current;
      if (pointer?.encrypted) return true;
      if (!pointer) {
        // Saved on a server that did not say where: the user is told rather than left to believe it is gone.
        if (lostCopy.current) setError(pgp.compose.copyLeft);
        else if (hadLocal && gone) setCleared(true);
        return true;
      }
      try {
        await deleteCopy(pointer);
        draftRef.current = { ...draftRef.current, pointer: null };
        setDraft(draftRef.current);
        keepNow();
        if (lostCopy.current) setError(pgp.compose.copyLeft);
        else if (gone) setCleared(true);
      } catch {
        // The pointer stays: the server deletes that copy when the message is sent.
        setError(pgp.compose.copyNotDeleted);
      }
      return true;
    });
  };

  // The key came, or encryption was turned on with one: what is not saved yet can be.
  const canKeep = encrypt && pgpc.draftKey !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: saveNow reads refs
  useEffect(() => {
    if (!canKeep || !dirty.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
  }, [canKeep]);

  // A message to be encrypted has no copy in this browser, and one in Drafts only under the user's key: the browser
  // asks before the page goes with what is saved nowhere, whether its tab is closed, reloaded or sent elsewhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: draftRef is one object for the life of the form.
  useEffect(() => {
    if (!encrypt) return;
    const ask = (e: BeforeUnloadEvent) => {
      const d = draftRef.current;
      if (!hasContent(d) || (draftKey.current && !dirty.current && d.pointer)) return;
      e.preventDefault();
      // What Chrome before 119 and Safari read.
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [encrypt]);

  // Leaving without closing (another message opened, another screen): what was written is saved, and
  // files still being read are dropped.
  // The copy here is written on the way out too, and while the window is open no other tab reopens it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, on unmount; saveNow and keepNow read refs.
  useEffect(() => {
    mounted.current = true;
    if (dirty.current) timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
    const release = holdLocal(localId);
    const onHide = () => {
      if (pending.current) keepNow();
    };
    window.addEventListener('pagehide', onHide);
    // A tab in the background runs its timers late: another one that signs out reads the copy here (app/leave.ts).
    document.addEventListener('visibilitychange', onHide);
    const unregister = registerUnsaved({
      atRisk,
      save: () => {
        // A message that came back, or one to be encrypted whose copies in the clear were deleted.
        if (lacking.current.cameBack || !draftRef.current.pointer) dirty.current = true;
        return saveNow();
      },
      keep,
    });
    return () => {
      mounted.current = false;
      unregister();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      if (pending.current) keepNow();
      release();
      clearTimeout(timer.current);
      for (const c of readers.current.values()) c.abort();
      if (!finished.current && dirty.current) void saveNow();
    };
  }, []);

  /** Checks before anything leaves; null when it may go. */
  const blocked = (encrypt: boolean): string | null => {
    const d = draftRef.current;
    const pending = Object.values(invalid).find(Boolean);
    if (pending) return t.composer.badRecipient(pending);
    if (d.to.length === 0) return t.composer.noRecipient;
    if (!senderOf(d.from).accountId) return t.composer.noAccount;
    if (readers.current.size > 0) return tc.waitFiles;
    // The original's files can pass the 25 MB on their own; the server would refuse the message.
    if (usedBytes(d) > TOTAL_MAX_BYTES) return tc.overLimit(usedBytes(d), TOTAL_MAX_BYTES);
    return pgpc.problemFor(encrypt);
  };

  const warningsOf = (d: ComposeDraft) =>
    preSendWarnings({
      subject: d.subject,
      text: d.text,
      attachments: d.attachments.length,
      forwarded: forwardedFiles(d).length,
    });

  const recipientsOf = (d: ComposeDraft) => [...d.to, ...d.cc, ...d.bcc];

  /**
   * The key of this send: the earlier one when the content is the same as then (an answer is in doubt: `reused`), a
   * new one otherwise. `null` when the content changed after an answer in doubt and the person has not been asked.
   */
  const keyFor = (
    fp: string,
    lf: string,
    asked: boolean,
  ): { key: string; reused: boolean; when?: string } | { ask: AskKind } => {
    const owner = user ?? '';
    const prior = recall(owner, localId);
    // A draft the server kept comes back with its HTML cleaned there: it is compared by its words.
    const same = prior ? (prior.loose && prior.lf !== undefined ? prior.lf === lf : prior.fp === fp) : false;
    if (prior && asked) forget(owner, localId);
    else if (prior && same) {
      // The server said it may have gone: the person is told so, and decides at the next « Envoyer ».
      if (prior.maybe) return { ask: 'again' };
      return { key: prior.key, reused: true, ...(prior.when ? { when: prior.when } : {}) };
    } else if (prior) {
      // Only the time of a scheduled send differs: said as that, not as a change of the message.
      const was = prior.loose && prior.lf !== undefined ? prior.lf : prior.fp;
      const now = prior.loose && prior.lf !== undefined ? lf : fp;
      const timed = extraOf(was).includes('@') && extraOf(now).includes('@');
      if (timed && contentOf(was) === contentOf(now)) return { ask: 'time' };
      // Compared by words after a round trip through the server: a difference there is not known to be an edit.
      return { ask: prior.loose && prior.lf !== undefined ? 'unsure' : 'changed' };
    }
    return { key: uuid(), reused: false };
  };

  /**
   * What the end of a send says of its key. It was written down before the request left, so that a page closed
   * meanwhile still knows it. Freed on an answer, and on a refusal when no earlier try is in doubt; when one is
   * (`reused`), only an answer that says nothing went at all (`free`) frees it: a busy server, a rate limit or an
   * expired session may have answered before the server read the key. A doubt stays with the copy of the draft.
   */
  const settleKey = (
    draft: ComposeDraft,
    sent: { key: string; fp: string; lf: string; when?: string },
    reused: boolean,
    err?: unknown,
  ) => {
    const { key, fp, lf, when } = sent;
    const owner = user ?? '';
    if (err === undefined) return forget(owner, localId, draft);
    if (isSendChanged(err))
      return remember(owner, localId, draft, { key, fp: '', ...(when ? { when } : {}) });
    if (isMaybeSent(err))
      return remember(owner, localId, draft, { key, fp, lf, maybe: true, ...(when ? { when } : {}) });
    const verdict = verdictOf(err);
    if (verdict === 'free' || (verdict === 'this' && !reused)) forget(owner, localId, draft);
  };

  const doSend = async (encrypt = false, asked = false) => {
    setError(null);
    setBusy(true);
    clearTimeout(timer.current);
    await chain.current; // a save in flight gives the pointer to the copy the server deletes once sent
    const ready = outgoing(draftRef.current);
    const fp = sendFingerprint(ready, `sign:${pgpc.sign}`);
    const lf = looseFingerprint(ready, `sign:${pgpc.sign}`, signatureHtml ?? '');
    const found = keyFor(fp, lf, asked);
    if ('ask' in found) {
      setBusy(false);
      return setAskNew({ at: null, encrypt, kind: found.ask });
    }
    const { key, reused } = found;
    // Undo off: held for a second all the same, so that the window does not stay open on a mail server that takes
    // minutes to accept the message. A refusal brings the message back, as after an undo delay.
    const undo = Math.max(1, undoSeconds);
    let reached = false;
    try {
      const send = (body: SendBody) => {
        reached = true;
        if (!reused) remember(user ?? '', localId, ready, { key, fp, lf });
        return api.call(route('mailSend.send'), { body }, { headers: { 'X-Idempotency-Key': key } });
      };
      const res =
        pgpc.sign || encrypt
          ? await send(await pgpc.build(ready, undo, encrypt))
          : await withFiles(ready, (d) => send(sendBody(d, undo)));
      settleKey(ready, { key, fp, lf }, reused);
      finished.current = true;
      if (user) rememberRecipients(user, recipientsOf(ready));
      dropUploads();
      closeCompose();
      soundForSent(queryClient);
      if ('pending' in res && res.pending) {
        const until = Date.now() + Math.min(undo * 1000, res.remainingMs);
        const back = withoutUploads(ready);
        showToast({
          text: t.composer.sent,
          ...(undoSeconds > 0 ? { undo: { pendingId: res.pendingId, until, draft: back } } : {}),
        });
        watchHeldSend(res.pendingId, until, back);
      } else {
        showToast({ text: t.composer.sent });
      }
    } catch (err) {
      if (reached) settleKey(ready, { key, fp, lf }, reused, err);
      setBusy(false);
      if (reached && isSendChanged(err)) return setAskNew({ at: null, encrypt, kind: 'changed' });
      // A 409 of an unknown kind (the first try still going, a code of a newer server) is not a failure to retry.
      if (reached && err instanceof ApiError && err.status === 409) return setError(t.composer.sendUnknown);
      setError(pgpErrorText(err) ?? errorText(err, t.composer.sendFailed));
    }
  };

  const doSchedule = async (chosen: Date, asked = false, rel?: Rel) => {
    setError(null);
    setBusy(true);
    clearTimeout(timer.current);
    await chain.current;
    const ready = outgoing(draftRef.current);
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    // « Dans 1 heure » is the same choice at any time: the hour it gives is not part of what was chosen.
    const extra = `${rel ? `in:${rel}` : chosen.toISOString()}@${timeZone}`;
    const fp = sendFingerprint(ready, extra);
    const lf = looseFingerprint(ready, extra, signatureHtml ?? '');
    const found = keyFor(fp, lf, asked);
    if ('ask' in found) {
      setBusy(false);
      return setAskNew({ at: chosen, ...(rel ? { rel } : {}), encrypt: false, kind: found.ask });
    }
    const { key, reused } = found;
    // The same relative choice again keeps the hour of the first try, while that is still about the hour just
    // chosen: two hours later « Dans 1 heure » is another time, and it is asked about as such.
    const first = rel && reused && found.when ? new Date(found.when) : null;
    if (first && Math.abs(first.getTime() - chosen.getTime()) > SAME_TIME_MS && !asked) {
      setBusy(false);
      return setAskNew({ at: chosen, rel, encrypt: false, kind: 'time' });
    }
    const at = first ?? chosen;
    const when = at.toISOString();
    let reached = false;
    try {
      const res = await withFiles(ready, (d) => {
        reached = true;
        if (!reused) remember(user ?? '', localId, ready, { key, fp, lf, when });
        return api.call(route('mailSend.createScheduled'), { body: scheduledBody(d, at, timeZone, key) });
      });
      // The server answers a key it knows with the row of the first try, whatever became of it: a row that was
      // cancelled (deleted meanwhile) or failed is not a message scheduled, and its text is still here.
      if (res.status === 'cancelled' || res.status === 'failed') {
        forget(user ?? '', localId, ready);
        setBusy(false);
        return setError(t.composer.scheduleGone);
      }
      settleKey(ready, { key, fp, lf, when }, reused);
      finished.current = true;
      if (user) rememberRecipients(user, recipientsOf(ready));
      dropUploads();
      closeCompose();
      showToast({
        text:
          res.status === 'sending' || res.status === 'sent' || res.status === 'uncertain'
            ? t.composer.scheduledOnItsWay
            : t.composer.scheduled(
                formatDate(at, {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              ),
      });
    } catch (err) {
      if (reached) settleKey(ready, { key, fp, lf, when }, reused, err);
      setBusy(false);
      if (reached && isSendChanged(err))
        return setAskNew({ at: chosen, ...(rel ? { rel } : {}), encrypt: false, kind: 'scheduled' });
      if (reached && err instanceof ApiError && err.status === 409)
        return setError(t.composer.scheduleUnknown);
      if (err instanceof ApiError && err.code === 'too_soon') return setError(t.composer.scheduleTooSoon);
      setError(errorText(err, t.composer.scheduleFailed));
    }
  };

  /** Send now (`at` null) or later, once the checks pass and the warnings, if any, are confirmed. */
  const request = (at: Date | null, rel?: Rel) => {
    if (busy || confirm || askNew) return;
    const stop = blocked(encrypt);
    if (stop) return setError(stop);
    if (at && (pgpc.sign || encrypt)) return setError(pgp.compose.notScheduled);
    const warnings = warningsOf(draftRef.current);
    if (warnings.length) return setConfirm({ warnings, at, ...(rel ? { rel } : {}), encrypt });
    void (at ? doSchedule(at, false, rel) : doSend(encrypt));
  };

  const confirmed = () => {
    const at = confirm?.at ?? null;
    const rel = confirm?.rel;
    const encrypt = confirm?.encrypt ?? false;
    setConfirm(null);
    void (at ? doSchedule(at, false, rel) : doSend(encrypt));
  };

  /** « Envoyer quand même » to the question about an earlier version that may have gone: this one takes a new key. */
  const changedConfirmed = () => {
    const at = askNew?.at ?? null;
    const rel = askNew?.rel;
    const encrypt = askNew?.encrypt ?? false;
    setAskNew(null);
    void (at ? doSchedule(at, true, rel) : doSend(encrypt, true));
  };

  // The window always goes. A draft the server did not take stays in this browser and is tried again
  // in the background; once saved, its copy here goes too. Still unsaved at the next load, it reopens.
  // One to be encrypted that cannot be kept is lost with it, so it is asked.
  const close = async () => {
    if (draftRef.current.encrypt && hasContent(draftRef.current)) {
      if (!draftRef.current.pointer) dirty.current = true;
      if (!draftKey.current || !(await saveNow())) return setConfirmDelete(true);
      dropUploads();
      return closeCompose();
    }
    for (const c of readers.current.values()) c.abort();
    // A save on its way, files included, may still fail: the message is done with once it has not.
    if (dirty.current ? await saveNow() : await chain.current) {
      dropUploads();
      return closeCompose();
    }
    keepNow();
    finished.current = true;
    closeSession(sessionKey);
    retryClosed();
  };

  const retryClosed = () => {
    const release = holdLocal(localId);
    let tries = 0;
    let done = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      clearTimeout(next);
      chain.current = chain.current.then(async () => {
        if (done) return true;
        try {
          const saved = await saveDraft(outgoing(draftRef.current), pics, live);
          done = true;
          dropUploads();
          // The server took it late: a send still in doubt waits under the address of that copy.
          if (saved && saved.uid !== null) {
            parkDoubt({
              uid: saved.uid,
              folder: saved.folder,
              accountId: senderOf(draftRef.current.from).accountId,
            });
          }
          if (user) dropLocal(user, localId);
        } catch {
          if (++tries < CLOSED_RETRIES) next = setTimeout(attempt, SAVE_RETRY_MS);
        }
        if (done || tries >= CLOSED_RETRIES) {
          release();
          unregister();
        }
        return done;
      });
      return chain.current;
    };
    const unregister = registerUnsaved({
      atRisk: () => !done,
      save: attempt,
      keep,
    });
    next = setTimeout(attempt, SAVE_RETRY_MS);
  };

  const remove = async () => {
    setConfirmDelete(false);
    clearTimeout(timer.current);
    finished.current = true;
    await chain.current;
    const pointer = draftRef.current.pointer;
    try {
      if (pointer) {
        await deleteCopy(pointer);
      }
      for (const c of readers.current.values()) c.abort();
      dropUploads();
      closeCompose();
    } catch (err) {
      finished.current = false;
      setError(errorText(err, t.composer.deleteFailed));
    }
  };

  /** The draft goes on in a window of its own: saved first, then given to that window, which asks for it once loaded. */
  const popOut = () => {
    if (readers.current.size > 0) return setError(tc.waitFiles);
    const url = offerDraft(async () => {
      if (!(await saveNow())) return null;
      finished.current = true;
      dropUploads();
      const mark = user && !draftRef.current.encrypt ? recall(user, localId) : null;
      closeCompose();
      return { ...withoutUploads(draftRef.current), ...(mark ? { send: mark } : {}) };
    });
    const win = window.open(url, '_blank', 'popup=yes,width=820,height=860');
    if (!win) setError(t.composer.popOutBlocked);
  };

  const askDelete = () => {
    if (isBlank(draftRef.current) && !draftRef.current.pointer && readers.current.size === 0) {
      finished.current = true;
      closeCompose();
    } else setConfirmDelete(true);
  };

  /**
   * Reads files into attachments, each with its progress and a cancel, within the 25 MB of the message. A file
   * that cannot be read stays in the list, failed, with « Réessayer »; one read shows a check for a second.
   */
  const readFile = (f: File, id: string) => {
    const room = roomLeft(usedBytes(draftRef.current) + reserved.current);
    if (f.size > room) {
      setError(tc.tooLarge(f.name, room));
      setUploads((u) => u.filter((x) => x.id !== id));
      return;
    }
    const controller = new AbortController();
    readers.current.set(id, controller);
    reserved.current += f.size;
    const entry: Upload = { id, name: f.name, size: f.size, progress: 0, file: f };
    setUploads((u) => (u.some((x) => x.id === id) ? u.map((x) => (x.id === id ? entry : x)) : [...u, entry]));
    const settle = () => {
      readers.current.delete(id);
      reserved.current -= f.size;
    };
    readDataUrl(
      f,
      (progress) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x))),
      controller.signal,
    ).then(
      (url) => {
        settle();
        setUploads((u) => u.filter((x) => x.id !== id));
        if (finished.current) return;
        update({
          attachments: [
            ...draftRef.current.attachments,
            {
              id,
              filename: safeFilename(f.name),
              contentType: f.type || 'application/octet-stream',
              size: f.size,
              content: base64Of(url),
            },
          ],
        });
        setJustAdded((s) => new Set(s).add(id));
        setTimeout(
          () =>
            setJustAdded((s) => {
              const next = new Set(s);
              next.delete(id);
              return next;
            }),
          ADDED_MARK_MS,
        );
      },
      (err) => {
        settle();
        if (err instanceof ReadCancelled) {
          setUploads((u) => u.filter((x) => x.id !== id));
          return;
        }
        setUploads((u) => u.map((x) => (x.id === id ? { ...x, failed: true } : x)));
        setError(t.composer.readFailed(f.name));
      },
    );
  };
  const addFiles = (list: File[]) => {
    for (const f of list) readFile(f, uuid());
  };
  /** A tile dragged from a mail: its bytes come through the same door as a file dropped from the desktop. */
  const addAttachmentOf = (a: AttachmentDrag) => {
    fetchFile(attachmentUrl(a.messageId, a.attachmentId), a.name, a.type).then(
      (file) => addFiles([file]),
      () => setError(t.composer.readFailed(a.name)),
    );
  };
  const retryUpload = (id: string) => {
    const u = uploads.find((x) => x.id === id);
    if (u?.failed) readFile(u.file, id);
  };
  const cancelUpload = (id: string) => {
    const reader = readers.current.get(id);
    if (reader) reader.abort();
    else setUploads((u) => u.filter((x) => x.id !== id));
  };

  const editorRef = useRef<ReturnType<typeof useComposeEditor> | null>(null);

  /** A pasted picture goes into the text; one too large for it is attached instead. */
  const pasteImages = (images: File[]) => {
    const now = new Date();
    for (const img of images) {
      const named = img.name && img.name !== 'image.png' ? img.name : pastedName(img.type, now);
      const file = new File([img], named, { type: img.type });
      const room = roomLeft(usedBytes(draftRef.current) + reserved.current);
      if (!INLINE_TYPES.includes(img.type) || img.size > INLINE_MAX_BYTES || img.size > room) {
        if (img.size <= room) setError(tc.pastedAttached(named));
        addFiles([file]);
        continue;
      }
      reserved.current += img.size;
      readDataUrl(img, () => {}).then(
        (src) => {
          reserved.current -= img.size;
          editorRef.current?.chain().focus().setImage({ src, alt: named }).run();
        },
        () => {
          reserved.current -= img.size;
          setError(t.composer.readFailed(named));
        },
      );
    }
  };

  /**
   * HTML pasted or dropped from the reading frame, its pictures fetched and written in as `data:` images. Held in
   * `readers` meanwhile, so the message cannot be sent, scheduled or saved away while a picture is still missing.
   */
  const pasteInline = (html: string): boolean => {
    const id = `paste-${uuid()}`;
    const controller = new AbortController();
    readers.current.set(id, controller);
    // The room a picture takes is held from the moment it is read, as for a pasted file.
    const held: number[] = [];
    void resolveInlineImages(html, {
      origin: window.location.origin,
      signal: controller.signal,
      fetchImage: (src, signal) => fetch(src, { credentials: 'same-origin', signal }),
      room: () => roomLeft(usedBytes(draftRef.current) + reserved.current),
      readDataUrl: async (blob) => {
        reserved.current += blob.size;
        held.push(blob.size);
        return readDataUrl(blob, () => {}, controller.signal);
      },
    })
      .then(({ html: resolved, attach, failed }) => {
        for (const n of held.splice(0)) reserved.current -= n;
        readers.current.delete(id);
        if (finished.current) return;
        const now = new Date();
        const files = attach.map((b) => new File([b], pastedName(b.type, now), { type: b.type }));
        if (files.length) {
          setError(tc.pastedAttached(files[0]?.name ?? ''));
          addFiles(files);
        }
        if (failed) setError(t.composer.readFailed(pastedName('image/png', now)));
        editorRef.current?.chain().focus().insertContent(cleanPastedHtml(resolved)).run();
      })
      .catch(() => {
        for (const n of held.splice(0)) reserved.current -= n;
        readers.current.delete(id);
      });
    return true;
  };

  const editor = useComposeEditor({
    html: initial.html,
    images: initial.images,
    font: initial.font,
    onChange: typed,
    onSend: () => request(null),
    onPasteImages: pasteImages,
    onPasteInline: pasteInline,
    onDropFiles: addFiles,
    onDropAttachment: addAttachmentOf,
  });
  editorRef.current = editor;

  // The editor can come a render late (Tiptap creates it in an effect when it cannot right away).
  useEffect(() => {
    if (focusBody && editor && !editor.isDestroyed) editor.commands.focus('start');
  }, [editor, focusBody]);

  const moveChip = (to: Field) => (r: Recipient, from: Field) => {
    const d = draftRef.current;
    const key = r.email.toLowerCase();
    update({
      [from]: d[from].filter((x) => x.email.toLowerCase() !== key),
      [to]: addRecipients(d[to], [r]),
    });
  };

  // The assistant works on the editor's text; until the editor exists, on the draft's.
  const assistant = useComposeAssistant(
    {
      getText: () => editor?.getText({ blockSeparator: '\n' }) ?? draftRef.current.text,
      replace: (text) => {
        editor?.commands.setContent(textToDoc(text), { emitUpdate: true });
      },
      insert: (text) => {
        editor?.chain().focus().insertContent(textToDoc(text).content).run();
      },
      attach: addFiles,
      chatContext: () => ({
        draft: {
          subject: draftRef.current.subject,
          text: editor?.getText({ blockSeparator: '\n' }) ?? draftRef.current.text,
          to: draftRef.current.to.map((r) => r.email),
        },
        replyTo: replyToId ? { messageId: replyToId } : null,
      }),
    },
    { triggerClassName: s.iconBtn, subject: () => draftRef.current.subject },
  );

  const unkept = encrypt && (!pgpc.draftKey || save.kind === 'failed');
  const status = unkept
    ? ''
    : save.kind === 'saving'
      ? t.composer.saving
      : save.kind === 'failed'
        ? tc.saveFailedKept
        : save.kind === 'saved'
          ? (save.withoutFiles ? t.composer.savedWithoutFiles : t.composer.savedAt)(clockLabel(save.at))
          : '';

  const hasFiles = (e: DragEvent) =>
    e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(ATTACHMENT_DRAG_TYPE);
  const formatBar = useFormatBar();

  return (
    <section
      aria-label={landmark}
      className={s.pane}
      data-compose-pane=""
      data-assistant-for={assistant.key}
      onKeyDown={(e) => {
        // Échap closes the window (the draft is kept), unless it was closing a menu or the suggestions.
        if (e.key !== 'Escape' || e.defaultPrevented || !chrome) return;
        if ((e.target as Element).closest('[aria-expanded="true"]')) return;
        e.preventDefault();
        void close();
      }}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        dragDepth.current = 0;
        setDragging(false);
        if (!hasFiles(e)) return;
        // The editor takes what lands on the text, and says so by cancelling; it is not attached twice.
        if (e.defaultPrevented) return;
        e.preventDefault();
        const tile = parseAttachmentDrag(e.dataTransfer);
        if (tile) addAttachmentOf(tile);
        else addFiles([...e.dataTransfer.files]);
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dragging and unfolding by pointer; the buttons do both by keyboard. */}
      <header className={s.header} onPointerDown={chrome?.onGripDown} onClick={chrome?.onHeaderClick}>
        {/* Folded among others, a window is told apart by its subject. */}
        <h2 className={s.title}>{chrome?.minimized && draft.subject.trim() ? draft.subject : title}</h2>
        <HeaderButtons
          onPopOut={popOut}
          onClose={() => void close()}
          {...(unkept ? { closeLabel: pgp.compose.close } : {})}
        />
      </header>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-label={t.composer.attach}
        onChange={(e) => {
          addFiles([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = '';
        }}
      />
      <div className={s.split}>
        <form
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            request(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.defaultPrevented) {
              e.preventDefault();
              request(null);
            }
          }}
        >
          <div className={s.fields}>
            <div className={s.row}>
              <span aria-hidden="true" className={s.label}>
                {t.composer.from}
              </span>
              <Picker
                id={`${uid}-from`}
                label={t.composer.from}
                value={draft.from}
                options={identities.map((i) => ({ value: i.value, label: identityOption(i) }))}
                onChange={(from) => update({ from })}
              />
            </div>
            <RecipientRow
              field="to"
              label={t.composer.to}
              value={draft.to}
              onChange={(to) => update({ to })}
              onInvalid={(text) => setInvalid((v) => ({ ...v, to: text }))}
              onDropChip={moveChip('to')}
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
                  field="cc"
                  label={t.composer.cc}
                  value={draft.cc}
                  onChange={(cc) => update({ cc })}
                  onInvalid={(text) => setInvalid((v) => ({ ...v, cc: text }))}
                  onDropChip={moveChip('cc')}
                />
                <RecipientRow
                  field="bcc"
                  label={t.composer.bcc}
                  value={draft.bcc}
                  onChange={(bcc) => update({ bcc })}
                  onInvalid={(text) => setInvalid((v) => ({ ...v, bcc: text }))}
                  onDropChip={moveChip('bcc')}
                />
              </>
            )}
            <div className={s.row}>
              <label htmlFor={`${uid}-subject`} className={s.label}>
                {t.composer.subject}
              </label>
              <input
                id={`${uid}-subject`}
                className={s.subject}
                value={draft.subject}
                onChange={(e) => update({ subject: e.target.value })}
              />
            </div>
          </div>

          {assistant.panel}
          {/* A click below the text puts the caret at its end, as in a page. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the editor inside is the keyboard target. */}
          <div
            className={s.body}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                e.preventDefault();
                editor?.commands.focus('end');
              }
            }}
          >
            {editor ? <EditorBody editor={editor} /> : null}
            {draft.signature !== 'inText' ? (
              <SignatureBlock
                html={signatureHtml}
                off={draft.signature === 'off'}
                onToggle={(off) => update({ signature: off ? 'off' : 'auto' })}
              />
            ) : null}
            <QuoteFold
              html={draft.reply?.quotedBodyHtml}
              images={draft.reply?.quoteImages}
              kind={draft.reply?.handled?.kind === 'forward' ? 'forward' : 'reply'}
              onChange={(quote) => {
                const reply = draftRef.current.reply;
                if (reply) update({ reply: { ...reply, ...quote } });
              }}
            />
            <Attachments
              files={draft.attachments}
              uploads={uploads}
              forwarded={forwardedFiles(draft)}
              usedBytes={usedBytes(draft)}
              onRemove={(id) => {
                const { attachments } = draftRef.current;
                discard(attachments.flatMap((x) => (x.id === id && x.uploadId ? [x.uploadId] : [])));
                update({ attachments: attachments.filter((x) => x.id !== id) });
              }}
              onCancel={cancelUpload}
              onRetry={retryUpload}
              justAdded={justAdded}
              onRemoveForwarded={(file) => {
                const reply = draftRef.current.reply;
                if (!reply) return;
                update({
                  reply: {
                    ...reply,
                    forwardedAttachments: (reply.forwardedAttachments ?? []).filter(
                      // Parts are numbered per mail: a forwarded conversation has a part "2" in several of them.
                      (f) => !(f.part === file.part && f.messageId === file.messageId),
                    ),
                  },
                });
              }}
            />
          </div>

          {/* An error is read whole, above the foot; the quiet state (saved, saving) fits in the foot. */}
          {error ? (
            <p className={s.statusError} role="alert">
              {error}
            </p>
          ) : null}
          {unkept || (encrypt && cleared) ? (
            <p className={s.unkept} role="status">
              {[unkept && pgp.compose.notKept, cleared && pgp.compose.copiesDeleted]
                .filter(Boolean)
                .join(' ')}
            </p>
          ) : null}
          {formatBar ? editor ? <Toolbar editor={editor} /> : <div className={s.toolbar} /> : null}

          <footer className={s.footer}>
            <Tip label={t.composer.deleteDraft}>
              <Button className={s.iconBtn} aria-label={t.composer.deleteDraft} onPress={askDelete}>
                <IconTrash />
              </Button>
            </Tip>
            <Tip label={tc.formatBar}>
              <Button
                className={`${s.iconBtn} ${s.aaBtn}`}
                aria-label={tc.formatBar}
                aria-pressed={formatBar}
                onPress={() => setFormatBar(!formatBar)}
              >
                Aa
              </Button>
            </Tip>
            <Tip label={t.composer.attach}>
              <Button
                className={s.iconBtn}
                aria-label={t.composer.attach}
                onPress={() => fileInput.current?.click()}
              >
                <IconPaperclip />
              </Button>
            </Tip>
            {editor ? <EmojiButton editor={editor} className={s.iconBtn} /> : null}
            {/* The AI menu, its name written, where people look for it: the Assistant column first, then the rewrites. */}
            {assistant.menu}
            <span
              className={save.kind === 'failed' ? `${s.status} ${s.statusFailed}` : s.status}
              role="status"
            >
              {status}
            </span>
            {encrypt ? <EncryptedMark id={`${uid}-encrypted`} /> : null}
            <OptionsButton
              priority={draft.priority}
              readReceipt={draft.readReceipt}
              sign={pgpc.sign}
              encrypt={encrypt}
              cannotEncrypt={pgpc.cannotEncrypt}
              onChange={update}
              onSign={(sign) => update({ sign })}
              onEncrypt={setEncrypt}
              onTemplate={(html) => editor?.chain().focus().insertContent(html).run()}
            />
            <SendButton
              busy={busy}
              describedBy={encrypt ? `${uid}-encrypted` : undefined}
              onSchedule={(at, rel) => request(at, rel)}
            />
          </footer>
        </form>
      </div>

      {dragging ? (
        <div className={s.dropZone} aria-hidden="true">
          <IconPaperclip />
          <span>{tc.dropFiles}</span>
          <span className={s.dropHint}>{tc.limitHint(TOTAL_MAX_BYTES)}</span>
        </div>
      ) : null}

      {pgpc.dialog}
      <ConfirmSend
        warnings={confirm?.warnings ?? null}
        schedule={!!confirm?.at}
        onCancel={() => setConfirm(null)}
        onConfirm={confirmed}
      />
      <ConfirmChanged
        kind={askNew?.kind ?? null}
        schedule={!!askNew?.at}
        onList={() => {
          setAskNew(null);
          void navigate({ to: '/mail/scheduled' });
        }}
        onCancel={() => setAskNew(null)}
        onConfirm={changedConfirmed}
      />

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
            <p className={s.dialogText}>{unkept ? pgp.compose.closeLoses : t.composer.deleteHint}</p>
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
