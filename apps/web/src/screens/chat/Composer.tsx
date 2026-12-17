// The composer at the bottom of a conversation: Enter sends, Shift+Enter goes to a new line, `@` offers the
// members of the conversation and writes `@username`, which the server reads as a mention.
import { CHAT_TEXT_MAX, type ChatAttachment, type ChatMember } from '@plimail/contract';
import { cx, IconClose } from '@plimail/ui';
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
import { formatSize } from '../compose/draft.ts';
import { Avatar } from './Avatar.tsx';
import { UploadFailure, uploadAttachment, useChatFeatures, useDeleteAttachment, useSend } from './api.ts';
import s from './Chat.module.css';
import { GifButton } from './GifPicker.tsx';
import { IconFile, IconPaperclip, IconSend } from './icons.tsx';
import { filesOf, fitsLimit, insertMention, mentionAt } from './model.ts';
import { tc } from './strings.ts';

/** Drafts kept per conversation while the page lives: a switch to another one and back keeps what was typed. */
const drafts = new Map<string, string>();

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
}) {
  const [text, setTextState] = useState(() => drafts.get(props.conversationId) ?? '');
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const features = useChatFeatures();
  const drop = useDeleteAttachment(props.conversationId);
  const send = useSend(props.conversationId);
  const listId = useId();
  const hintId = useId();

  const setText = (value: string) => {
    setTextState(value);
    drafts.set(props.conversationId, value);
    setError(null);
  };

  // The field grows with its text, up to a third of the screen (CSS max-height), then scrolls.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    if (nextCaret.current !== null) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = null;
    }
  });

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
  const canSend = (text.trim() !== '' || ready.length > 0) && !uploading && !send.isPending;

  const submit = () => {
    const value = text.trim();
    if (!canSend) return;
    if (value.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    send.mutate(
      { text: value, attachmentIds: ready.map((a) => a.id) },
      {
        onSuccess: () => {
          setText('');
          setCaret(0);
          setPending([]);
          props.onSent();
        },
        onError: () => setError(tc.sendFailed),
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
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop zone; the paperclip is the keyboard route
    <div
      className={cx(s.composerWrap, dragging && s.dropping)}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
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
              <Avatar name={m.displayName ?? m.username} userId={m.id} plain small />
              <span>{m.displayName ?? m.username}</span>
              <span className={s.pickUser}>@{m.username}</span>
            </div>
          ))}
        </div>
      )}
      <div className={s.composer}>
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
        <div className={s.composerRow}>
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
          {features.gifs && (
            <GifButton
              onPick={(gif) =>
                send.mutate(
                  { text: gif.url },
                  { onSuccess: () => props.onSent(), onError: () => setError(tc.sendFailed) },
                )
              }
            />
          )}
          <textarea
            ref={field}
            className={s.composerField}
            rows={1}
            value={text}
            aria-label={tc.composer(props.name)}
            placeholder={tc.composer(props.name)}
            aria-describedby={hintId}
            aria-autocomplete="list"
            aria-controls={open ? listId : undefined}
            aria-activedescendant={
              open && suggestions[active] ? `${listId}-${suggestions[active].id}` : undefined
            }
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setActive(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <button
            type="button"
            className={s.sendButton}
            aria-label={tc.send}
            disabled={!canSend}
            onClick={submit}
          >
            <IconSend />
          </button>
        </div>
      </div>
      <p id={hintId} className={cx(s.composerHint, error && s.error)} role={error ? 'alert' : undefined}>
        {error ?? tc.composerHint}
      </p>
    </div>
  );
}
