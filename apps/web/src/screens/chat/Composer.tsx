// The composer at the bottom of a conversation: Enter sends, Shift+Enter goes to a new line, `@` offers the
// members of the conversation and writes `@username`, which the server reads as a mention.
import { ApiError } from '@plimail/client';
import {
  CHAT_POST_TITLE_MAX,
  CHAT_TEXT_MAX,
  type ChatAttachment,
  type ChatBot,
  type ChatMember,
} from '@plimail/contract';
import { Button, cx, IconClose } from '@plimail/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Me } from '../../app/api.ts';
import { chatDraftsKey } from '../../app/storedKeys.ts';
import { registerUnsaved } from '../../app/unsaved.ts';
import { errorMessage, isAvailable, isConfigured, useAiRun, useAiSettings } from '../ai/queries.ts';
import { ta } from '../ai/strings.ts';
import { formatSize } from '../compose/draft.ts';
import { Avatar } from './Avatar.tsx';
import { UploadFailure, uploadAttachment, useChatFeatures, useDeleteAttachment, useSend } from './api.ts';
import b from './Bots.module.css';
import { applyCompletion, type CommandChoice, completions, isForBot, knownCommand } from './botCommands.ts';
import s from './Chat.module.css';
import { EmojiButton } from './EmojiPicker.tsx';
import { failureText } from './failure.ts';
import { GifButton } from './GifPicker.tsx';
import { IconFile, IconMic, IconPaperclip, IconSend, IconSparkle } from './icons.tsx';
import { filesOf, fitsLimit, insertAt, insertMention, mentionAt, type ShownReply } from './model.ts';
import { tb } from './moreStrings.ts';
import { tr } from './reply/moreStrings.ts';
import { ReplyBar } from './reply/Reply.tsx';
import { tc } from './strings.ts';
import { TypingLine } from './Typing.tsx';
import { sayTyping } from './typists.ts';
import { useAutoGrow } from './useAutoGrow.ts';
import { VoiceRecorder } from './VoiceRecorder.tsx';
import { canRecord } from './voice.ts';

/** Drafts kept per conversation while the page lives: a switch to another one and back keeps what was typed. */
const drafts = new Map<string, string>();
/** Drafts put there by another conversation (a command carried to the bot channel): focused when it opens. */
const carried = new Set<string>();
/** The title of a post being written, kept the same way. */
const titleDrafts = new Map<string, string>();

type KeptDrafts = { texts?: [string, string][]; titles?: [string, string][] };

const written = (m: Map<string, string>) => [...m].filter(([, text]) => text.trim() !== '');

// The server never has these. A sign-out asks before they are lost; a session that died keeps them for the next
// sign-in of the same user (app/leave.ts).
registerUnsaved({
  atRisk: () => written(drafts).length + written(titleDrafts).length > 0,
  keep: (user) => {
    try {
      // Another tab may have kept its own.
      const before = JSON.parse(localStorage.getItem(chatDraftsKey(user)) ?? '{}') as KeptDrafts;
      const kept = {
        at: Date.now(),
        texts: [...(before.texts ?? []), ...written(drafts)],
        titles: [...(before.titles ?? []), ...written(titleDrafts)],
      };
      localStorage.setItem(chatDraftsKey(user), JSON.stringify(kept));
      return true;
    } catch {
      // Storage full or blocked.
      return false;
    }
  },
});

/** Takes back what a dead session kept, once: from then on this page holds it. */
function takeKept(user: string | undefined) {
  if (!user) return;
  try {
    const raw = localStorage.getItem(chatDraftsKey(user));
    if (!raw) return;
    localStorage.removeItem(chatDraftsKey(user));
    const kept = JSON.parse(raw) as KeptDrafts;
    for (const [key, text] of kept.texts ?? []) if (!drafts.get(key)) drafts.set(key, text);
    for (const [key, title] of kept.titles ?? []) if (!titleDrafts.get(key)) titleDrafts.set(key, title);
  } catch {
    // Not readable: there is nothing to take back.
  }
}

/** Writes a draft into a conversation that is not open: its composer shows it, focused, when it opens. */
export function carryDraft(conversationId: string, text: string) {
  drafts.set(conversationId, text);
  carried.add(conversationId);
}

/** The bots, for the composer: the commands to complete in the bot channel, the notice anywhere else. */
export type ComposerBots = {
  list: readonly ChatBot[];
  /** This conversation is the bot channel. */
  here: boolean;
  /** The bot channel the user belongs to; null: none. */
  channel: { id: string; name: string } | null;
  goToChannel: (id: string) => void;
};

/** A file on its way: uploading, ready to join the message, or failed (the row says why). */
type Pending = {
  key: number;
  name: string;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  attachment?: ChatAttachment;
  error?: string;
  abort: AbortController;
};

let nextKey = 1;

export function Composer(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  onSent: () => void;
  /** The message being answered (never in a posts channel), said above the field. The field takes the focus when `key` changes. */
  reply?: { key: number; id: string; to: ShownReply; onCancel: () => void } | undefined;
  /** An answer to this post (a posts channel): the message is sent as its reply, in Markdown. */
  parentId?: string;
  /** The writing of a new post (a posts channel): a title above the text, « Publier » instead of the send button. */
  post?: { onPublished: (postId: string) => void };
  bots?: ComposerBots | undefined;
}) {
  const draftKey = props.parentId ? `${props.conversationId}:${props.parentId}` : props.conversationId;
  const queryClient = useQueryClient();
  const [text, setTextState] = useState(() => {
    takeKept(queryClient.getQueryData<{ user: Me }>(['auth.me'])?.user.id);
    return drafts.get(draftKey) ?? '';
  });
  const [title, setTitleState] = useState(() => titleDrafts.get(draftKey) ?? '');
  const [inside, setInside] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A known command typed outside the bot channel waits for the user's choice: the text it was.
  const [redirect, setRedirect] = useState<string | null>(null);
  const [cmdDismissed, setCmdDismissed] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const [recording, setRecording] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const features = useChatFeatures();
  const drop = useDeleteAttachment(props.conversationId);
  const send = useSend(props.conversationId);
  const ai = useAiSettings().data;
  const correct = useAiRun();
  // Like the mail composer, the correction is offered only where the assistant is set up.
  const aiOn = !!ai && isAvailable(ai) && isConfigured(ai);
  const listId = useId();
  const cmdListId = useId();

  const setTitle = (value: string) => {
    setTitleState(value);
    titleDrafts.set(draftKey, value);
    setError(null);
  };

  const setText = (value: string) => {
    setTextState(value);
    drafts.set(draftKey, value);
    setError(null);
    setRedirect(null);
  };

  // A command carried here from another conversation: the caret goes to its end, ready for the arguments.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the composer opens
  useEffect(() => {
    if (!carried.delete(draftKey)) return;
    const end = (drafts.get(draftKey) ?? '').length;
    setCaret(end);
    nextCaret.current = end;
    field.current?.focus();
  }, []);

  // The field grows with its text, up to 40 % of the window (CSS max-height), then scrolls.
  useAutoGrow(field, text);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || nextCaret.current === null) return;
    el.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  // A message to answer was picked: the field is ready for the answer.
  const replyKey = props.reply?.key;
  const lastReply = useRef(replyKey);
  useEffect(() => {
    if (replyKey === undefined || replyKey === lastReply.current) return;
    lastReply.current = replyKey;
    field.current?.focus();
  }, [replyKey]);
  /** The answer went, or cannot: the text of an answer to a message that is gone is kept. */
  const replySent = () => props.reply?.onCancel();
  const failed = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'chat_reply_to_invalid') {
      props.reply?.onCancel();
      setError(tr.gone);
    } else setError(failureText(err, props.post ? tc.posts.failed : tc.sendFailed));
  };

  const putEmoji = (emoji: string) => {
    const next = insertAt(text, caret, emoji);
    setText(next.text);
    setCaret(next.caret);
    nextCaret.current = next.caret;
    field.current?.focus();
  };

  const at = mentionAt(text, caret);
  const q = at?.query.toLowerCase() ?? '';
  const suggestions =
    at && dismissed !== at.start
      ? props.members
          .filter(
            (m) =>
              m.username.toLowerCase().startsWith(q) || (m.displayName ?? '').toLowerCase().startsWith(q),
          )
          .slice(0, 6)
      : [];
  const open = suggestions.length > 0;

  // The commands of the bots, typed in the bot channel: the first word is completed from their list.
  const choices: CommandChoice[] =
    !open && props.bots?.here && cmdDismissed !== text ? completions(text, caret, props.bots.list) : [];
  const cmdOpen = choices.length > 0;
  const typedWord = text.slice(0, caret).toLowerCase();
  const exactCommand = choices.some((c) => c.text === typedWord);
  const pickCommand = (choice: CommandChoice) => {
    const next = applyCompletion(text, choice);
    setText(next.text);
    setCaret(next.caret);
    nextCaret.current = next.caret;
    setActive(0);
    field.current?.focus();
  };

  const pick = (m: ChatMember) => {
    if (!at) return;
    const next = insertMention(text, at, m.username);
    setText(next.text);
    setCaret(next.caret);
    nextCaret.current = next.caret;
    setActive(0);
    field.current?.focus();
  };

  // Files still uploading hold the message back: sending now would leave them out.
  const ready = pending.flatMap((p) => (p.status === 'done' && p.attachment ? [p.attachment] : []));
  const uploading = pending.some((p) => p.status === 'uploading');
  // A post says what is missing when « Publier » is pressed, so the button stays available.
  const canSend = props.post
    ? !uploading && !send.isPending
    : (text.trim() !== '' || ready.length > 0) && !uploading && !send.isPending;

  const submit = (force = false) => {
    const value = text.trim();
    if (!canSend) return;
    if (props.post) {
      if (!title.trim()) return setError(tc.posts.titleRequired);
      if (!value && ready.length === 0) return setError(tc.posts.bodyRequired);
    }
    if (value.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    // A known command, anywhere but in the bot channel, is not sent before the user chose.
    if (!force && props.bots && !props.bots.here && props.bots.channel && ready.length === 0) {
      if (knownCommand(value, props.bots.list)) return setRedirect(value);
    }
    setRedirect(null);
    send.mutate(
      {
        text: value,
        attachmentIds: ready.map((a) => a.id),
        parentId: props.parentId,
        replyTo: props.reply?.id,
        ...(props.post ? { title: title.trim() } : {}),
      },
      {
        onSuccess: ({ message }) => {
          setText('');
          setTitle('');
          setCaret(0);
          setPending([]);
          replySent();
          props.onSent();
          props.post?.onPublished(message.id);
        },
        onError: failed,
      },
    );
  };

  const update = (key: number, patch: Partial<Pending>) =>
    setPending((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const upload = (file: File) => {
    const abort = new AbortController();
    const key = nextKey++;
    setPending((list) => [...list, { key, name: file.name, progress: 0, status: 'uploading', abort }]);
    uploadAttachment(props.conversationId, file, (progress) => update(key, { progress }), abort.signal).then(
      (attachment) => update(key, { status: 'done', progress: 1, attachment }),
      (err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const kind = err instanceof UploadFailure ? err.kind : 'other';
        const e = tc.uploadErrors;
        const message =
          kind === 'too_large'
            ? e.too_large(file.name, formatSize(features.maxAttachmentBytes))
            : e[kind](file.name);
        update(key, { status: 'error', error: message });
      },
    );
  };

  const addFiles = (list: File[]) => {
    if (list.length === 0) return;
    let room = features.maxAttachments - pending.length;
    const refused: string[] = [];
    for (const file of list) {
      if (room <= 0) {
        refused.push(tc.tooMany(features.maxAttachments));
        break;
      }
      if (!fitsLimit(file.size, features.maxAttachmentBytes)) {
        refused.push(tc.uploadErrors.too_large(file.name, formatSize(features.maxAttachmentBytes)));
        continue;
      }
      room -= 1;
      upload(file);
    }
    setError(refused[0] ?? null);
  };

  const removePending = (p: Pending) => {
    p.abort.abort();
    if (p.attachment) drop.mutate(p.attachment.id);
    setPending((list) => list.filter((x) => x.key !== p.key));
  };

  // A conversation left with files still uploading: they stop (the server drops what was never sent).
  const live = useRef(pending);
  live.current = pending;
  useEffect(
    () => () => {
      for (const p of live.current) if (p.status === 'uploading') p.abort.abort();
    },
    [],
  );

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    addFiles(filesOf(e.dataTransfer.files));
  };
  const onPaste = (e: ClipboardEvent) => {
    const files = filesOf(e.clipboardData.files);
    if (files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (cmdOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = choices.length;
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      // Enter on a command that is already complete sends it; Tab always completes.
      if (
        (e.key === 'Enter' && !e.shiftKey && !exactCommand && !e.nativeEvent.isComposing) ||
        e.key === 'Tab'
      ) {
        e.preventDefault();
        const c = choices[Math.min(active, choices.length - 1)];
        if (c) pickCommand(c);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCmdDismissed(text);
        return;
      }
    }
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = suggestions.length;
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        const m = suggestions[Math.min(active, suggestions.length - 1)];
        if (m) pick(m);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(at?.start ?? null);
        return;
      }
    }
    if (e.key === 'Escape' && props.reply && !e.nativeEvent.isComposing) {
      e.preventDefault();
      props.reply.onCancel();
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      // A post is a longer text: Enter goes to a new line there, Ctrl or Cmd with Enter publishes.
      if (props.post ? e.ctrlKey || e.metaKey : !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    }
  };

  const onTitleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) submit();
    else field.current?.focus();
  };

  // The title line shows once the user is in the field (or has already written something).
  const withTitle = !!props.post && (inside || title !== '' || text !== '' || pending.length > 0);
  const composerLabel = props.post
    ? tc.posts.composer(props.name)
    : props.parentId
      ? tc.replyTo
      : tc.composer(props.name);

  const replyBar = props.reply && (
    <ReplyBar
      to={props.reply.to}
      onCancel={() => {
        props.reply?.onCancel();
        field.current?.focus();
      }}
    />
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop zone; the paperclip is the keyboard route
    <div
      className={cx(s.composerWrap, !props.post && s.typingRoom, dragging && s.dropping)}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {!props.post && <TypingLine conversationId={props.conversationId} parentId={props.parentId} />}
      {dragging && <div className={s.dropHint}>{tc.dropHere}</div>}
      {open && (
        <div id={listId} role="listbox" aria-label={tc.mentionList} className={s.mentions}>
          {suggestions.map((m, i) => (
            <div
              key={m.id}
              tabIndex={-1}
              id={`${listId}-${m.id}`}
              role="option"
              aria-selected={i === active}
              className={cx(s.mentionOption, i === active && s.mentionActive)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
            >
              <Avatar name={m.displayName ?? m.username} userId={m.id} plain small noDecoration />
              <span>{m.displayName ?? m.username}</span>
              <span className={s.pickUser}>@{m.username}</span>
            </div>
          ))}
        </div>
      )}
      {cmdOpen && (
        <div id={cmdListId} role="listbox" aria-label={tb.commandList} className={b.commands}>
          {choices.map((c, i) => (
            <div
              key={c.text}
              tabIndex={-1}
              id={`${cmdListId}-${i}`}
              role="option"
              aria-selected={i === active}
              aria-label={tb.commandOption(c.text, c.command.usage ?? '', c.command.description)}
              className={cx(b.command, i === active && b.commandActive)}
              onMouseDown={(e) => {
                e.preventDefault();
                pickCommand(c);
              }}
            >
              <span className={b.commandName}>{c.text}</span>
              <span className={b.commandUsage}>{c.command.usage}</span>
              <span className={b.commandText}>{c.command.description}</span>
              <span className={b.commandBot}>{c.bot.name}</span>
            </div>
          ))}
        </div>
      )}
      {correct.state.status !== 'idle' && (
        <section
          className={s.correction}
          aria-label={tc.correctionTitle}
          aria-busy={correct.state.status === 'running'}
        >
          <h3 className={s.correctionTitle}>
            <IconSparkle />
            {tc.correctionTitle}
          </h3>
          {correct.state.status === 'error' ? (
            <p className={s.error} role="alert">
              {errorMessage(correct.state.error)}
            </p>
          ) : correct.state.text ? (
            <p className={s.correctionText}>{correct.state.text}</p>
          ) : (
            <p className={s.correctionText} role="status">
              {ta.panel.writing}
            </p>
          )}
          <div className={s.actions}>
            {correct.state.status === 'done' && correct.state.text && (
              <Button
                variant="primary"
                onPress={() => {
                  const fixed = correct.state.status === 'done' ? correct.state.text : '';
                  setText(fixed);
                  setCaret(fixed.length);
                  nextCaret.current = fixed.length;
                  correct.reset();
                  field.current?.focus();
                }}
              >
                {tc.replace}
              </Button>
            )}
            <Button onPress={correct.reset}>{tc.cancel}</Button>
          </div>
        </section>
      )}
      {recording ? (
        <div className={s.composer}>
          {replyBar}
          <VoiceRecorder
            conversationId={props.conversationId}
            replyTo={props.reply?.id}
            onSent={() => {
              replySent();
              props.onSent();
            }}
            onClose={() => setRecording(false)}
          />
        </div>
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: only knows whether the focus is inside
        <div
          className={s.composer}
          onFocus={() => setInside(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false);
          }}
        >
          {replyBar}
          {withTitle && (
            <input
              className={s.composerTitle}
              value={title}
              maxLength={CHAT_POST_TITLE_MAX}
              aria-label={tc.posts.title}
              placeholder={tc.posts.title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={onTitleKeyDown}
            />
          )}
          {pending.length > 0 && (
            <ul className={s.pendingList}>
              {pending.map((p) => (
                <li key={p.key} className={cx(s.pendingItem, p.status === 'error' && s.pendingError)}>
                  <span className={s.pendingThumb}>
                    {p.attachment?.inline ? (
                      <img src={p.attachment.url} alt="" className={s.pendingImage} />
                    ) : (
                      <IconFile />
                    )}
                  </span>
                  <span className={s.pendingText}>
                    <span className={s.pendingName}>{p.name}</span>
                    {p.status === 'uploading' && (
                      <progress
                        className={s.progress}
                        max={100}
                        value={Math.round(p.progress * 100)}
                        aria-label={tc.uploadProgress(p.name, Math.round(p.progress * 100))}
                      />
                    )}
                    {p.status === 'done' && p.attachment && (
                      <span className={s.pendingMeta}>{formatSize(p.attachment.size)}</span>
                    )}
                    {p.status === 'error' && (
                      <span className={s.pendingMeta} role="alert">
                        {p.error}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    className={s.pendingRemove}
                    aria-label={tc.removeFile(p.name)}
                    onClick={() => removePending(p)}
                  >
                    <IconClose size="sm" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={field}
            className={s.composerField}
            rows={1}
            value={text}
            aria-label={composerLabel}
            placeholder={composerLabel}
            aria-autocomplete="list"
            aria-controls={open ? listId : cmdOpen ? cmdListId : undefined}
            aria-activedescendant={
              open && suggestions[active]
                ? `${listId}-${suggestions[active].id}`
                : cmdOpen
                  ? `${cmdListId}-${Math.min(active, choices.length - 1)}`
                  : undefined
            }
            onChange={(e) => {
              const value = e.target.value;
              setText(value);
              setCaret(e.target.selectionStart);
              setActive(0);
              if (!props.post && value.trim() !== '' && !isForBot(value, props.bots?.list ?? []))
                sayTyping(props.conversationId, props.parentId);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <div className={s.toolbar}>
            <button
              type="button"
              className={s.toolButton}
              aria-label={tc.attach}
              onClick={() => picker.current?.click()}
            >
              <IconPaperclip />
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label={tc.attachInput}
              onChange={(e) => {
                addFiles(filesOf(e.target.files));
                e.target.value = '';
              }}
            />
            <EmojiButton onPick={putEmoji} />
            {canRecord() && !props.parentId && !props.post && (
              <button
                type="button"
                className={s.toolButton}
                aria-label={tc.voice.record}
                onClick={() => setRecording(true)}
              >
                <IconMic />
              </button>
            )}
            {features.gifs && !props.parentId && !props.post && (
              <GifButton
                onPick={(gif) =>
                  send.mutate(
                    { text: gif.url, replyTo: props.reply?.id },
                    {
                      onSuccess: () => {
                        replySent();
                        props.onSent();
                      },
                      onError: failed,
                    },
                  )
                }
              />
            )}
            {aiOn && (
              <>
                <span className={s.toolSeparator} aria-hidden="true" />
                <button
                  type="button"
                  className={s.correctButton}
                  disabled={text.trim() === '' || correct.state.status === 'running'}
                  onClick={() => void correct.run({ action: 'fix', text })}
                >
                  <IconSparkle />
                  {tc.correct}
                </button>
              </>
            )}
            {/* One button for a post: the send icon until the user is in the field, then « Publier ». */}
            <button
              type="button"
              className={props.post && withTitle ? s.publishButton : s.sendButton}
              aria-label={props.post && withTitle ? undefined : props.post ? tc.posts.publish : tc.send}
              disabled={!canSend}
              onClick={() => submit()}
            >
              {props.post && withTitle ? tc.posts.publish : <IconSend />}
            </button>
          </div>
        </div>
      )}
      {redirect !== null && props.bots?.channel && (
        <CommandNotice
          channel={props.bots.channel.name}
          onGo={() => {
            const target = props.bots?.channel;
            if (!target) return;
            carryDraft(target.id, redirect);
            setText('');
            setCaret(0);
            props.bots?.goToChannel(target.id);
          }}
          onHere={() => submit(true)}
          onCancel={() => {
            setRedirect(null);
            field.current?.focus();
          }}
        />
      )}
      {error && (
        <p className={cx(s.composerHint, s.error)} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Under the composer: a command was typed outside the bot channel. Two ways out, the first one focused. */
function CommandNotice(props: {
  channel: string;
  onGo: () => void;
  onHere: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLFieldSetElement>(null);
  useEffect(() => box.current?.querySelector('button')?.focus(), []);
  return (
    <fieldset
      ref={box}
      className={b.notice}
      aria-label={tb.notice(props.channel)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          props.onCancel();
        }
      }}
    >
      <p className={b.noticeText} role="status">
        {tb.notice(props.channel)}
      </p>
      <span className={b.noticeActions}>
        <Button variant="primary" onPress={props.onGo}>
          {tb.goThere(props.channel)}
        </Button>
        <Button onPress={props.onHere}>{tb.sendHere}</Button>
      </span>
    </fieldset>
  );
}
