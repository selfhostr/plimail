// The body of a posts channel (specs/api/chat.md#posts-channels): the list of posts by latest activity, one post
// with its replies, and the form of a new post (title and Markdown text, with a preview).
import {
  CHAT_POST_TITLE_MAX,
  CHAT_TEXT_MAX,
  type ChatMember,
  type ChatMessage,
  type ChatPostSummary,
} from '@plimail/contract';
import { Button, cx, IconButton, IconChevronLeft, IconTrash } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { AuthorName } from './AuthorCard.tsx';
import { Avatar } from './Avatar.tsx';
import { useDeleteMessage, usePost, usePosts, useSend } from './api.ts';
import s from './Chat.module.css';
import { Composer } from './Composer.tsx';
import { ConfirmDialog } from './Dialogs.tsx';
import { dayLabel } from './dayLabel.ts';
import { Markdown } from './markdown.tsx';
import { dayOf } from './model.ts';
import { tb } from './moreStrings.ts';
import { tc } from './strings.ts';
import { statusClass, WebhookCard } from './WebhookCard.tsx';

const when = (iso: string) =>
  formatDate(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The confirmation of a delete in a posts channel: says what goes (a post, with its replies for a manager). */
function DeleteDialog(props: {
  conversationId: string;
  /** A post (with the number of live replies) or a single reply. */
  target: { id: string; post: boolean; replies: number };
  manager: boolean;
  onDone?: () => void;
  onClose: () => void;
}) {
  const remove = useDeleteMessage(props.conversationId);
  const { post, replies } = props.target;
  return (
    <ConfirmDialog
      title={post ? tb.postDelete.deletePostTitle : tb.postDelete.deleteReplyTitle}
      text={
        !post
          ? tb.postDelete.deleteReplyText
          : props.manager
            ? tb.postDelete.deletePostManagerText(replies)
            : tb.postDelete.deletePostText
      }
      action={tc.delete}
      onConfirm={() => remove.mutateAsync(props.target.id).then(() => props.onDone?.())}
      onClose={props.onClose}
    />
  );
}

export function PostsPanel(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  selfId: string;
  /** The team's creator or an organisation admin: may delete any post or reply of the channel. */
  manager: boolean;
  /** The webhooks the caller made: their posts are the caller's to delete. */
  mineHooks: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  if (open) {
    return <PostView {...props} postId={open} onBack={() => setOpen(null)} />;
  }
  if (composing) {
    return (
      <NewPost
        conversationId={props.conversationId}
        onCancel={() => setComposing(false)}
        onPublished={(id) => {
          setComposing(false);
          setOpen(id);
        }}
      />
    );
  }
  return (
    <PostList
      conversationId={props.conversationId}
      selfId={props.selfId}
      manager={props.manager}
      mineHooks={props.mineHooks}
      onOpen={setOpen}
      onNew={() => setComposing(true)}
    />
  );
}

/** What names a post: the server's heading, else (an older server) the title, the start of the text, the author. */
const nameOf = (p: ChatPostSummary) => p.heading || p.title || p.excerpt || tc.posts.noTitle;

/** The posts of a page grouped by the day of their last activity, in the order they come. */
function byDay(list: readonly ChatPostSummary[]): [string, ChatPostSummary[]][] {
  const days = new Map<string, ChatPostSummary[]>();
  for (const p of list) {
    const day = dayOf(p.lastActivityAt);
    days.set(day, [...(days.get(day) ?? []), p]);
  }
  return [...days];
}

const hour = (iso: string) => formatDate(iso, { hour: '2-digit', minute: '2-digit' });

/** One row: status dot, the heading on one line, a grey preview on one line, replies (when any) and the hour. */
function PostRow(props: { post: ChatPostSummary; onOpen: () => void }) {
  const p = props.post;
  // The author only stands in the preview line when there is nothing else to say.
  const preview = p.deleted ? '' : p.preview || p.authorName;
  const status = p.status ?? null;
  // The name a screen reader hears: the heading, who, how it stands, the replies and the hour (never the colour alone).
  const label = [
    p.deleted ? tc.deleted : nameOf(p),
    p.authorName,
    status ? tc.status[status] : null,
    p.replyCount > 0 ? tc.posts.replies(p.replyCount) : null,
    hour(p.lastActivityAt),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <button type="button" className={s.postRow} aria-label={label} onClick={props.onOpen}>
      <span className={cx(s.dot, s.postDot, status ? statusClass[status] : s.dotNone)} aria-hidden="true" />
      <span className={s.postText}>
        <span className={cx(s.postTitle, p.deleted && s.deletedText)}>
          {p.deleted ? tc.deleted : nameOf(p)}
        </span>
        {preview && <span className={s.postPreview1}>{preview}</span>}
      </span>
      <span className={s.postSide}>
        {p.replyCount > 0 && <span>{tc.posts.replies(p.replyCount)}</span>}
        <time dateTime={p.lastActivityAt}>{hour(p.lastActivityAt)}</time>
      </span>
    </button>
  );
}

function PostList(props: {
  conversationId: string;
  selfId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const posts = usePosts(props.conversationId);
  const [deleting, setDeleting] = useState<{ id: string; post: boolean; replies: number } | null>(null);
  const list = posts.data?.pages.flatMap((p) => p.posts) ?? [];
  return (
    <div className={s.postsPane}>
      <div className={s.postsBar}>
        <span className={s.postsBarTitle}>{tc.posts.list}</span>
        <Button variant="primary" onPress={props.onNew}>
          {tc.posts.newPost}
        </Button>
      </div>
      <div className={s.postsScroll}>
        {posts.isPending && <p className={s.note}>{tc.loading}</p>}
        {posts.isError && (
          <p className={s.note}>
            {tc.loadError}{' '}
            <button type="button" className={s.linkButton} onClick={() => void posts.refetch()}>
              {tc.retry}
            </button>
          </p>
        )}
        {posts.isSuccess && list.length === 0 && <p className={s.note}>{tc.posts.none}</p>}
        <ul className={s.postList} aria-label={tc.posts.list}>
          {byDay(list).map(([day, rows]) => (
            <li key={day} className={s.postDay}>
              <h3 className={s.postDayLabel}>{dayLabel(day)}</h3>
              <ul className={s.postDayRows}>
                {rows.map((p) => (
                  <li key={p.id} className={s.postItem}>
                    <PostRow post={p} onOpen={() => props.onOpen(p.id)} />
                    {/* A webhook's post has no author id: a manager or the webhook's creator may delete it. */}
                    {!p.deleted &&
                      (props.manager ||
                        p.authorId === props.selfId ||
                        (p.webhookId != null && props.mineHooks.has(p.webhookId))) && (
                        <span className={s.postRowTool}>
                          <IconButton
                            icon={<span aria-hidden="true">×</span>}
                            aria-label={`${tb.postDelete.deletePost} : ${nameOf(p)}`}
                            onPress={() => setDeleting({ id: p.id, post: true, replies: p.replyCount })}
                          />
                        </span>
                      )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {posts.hasNextPage && (
          <button
            type="button"
            className={s.older}
            disabled={posts.isFetchingNextPage}
            onClick={() => void posts.fetchNextPage()}
          >
            {posts.isFetchingNextPage ? tc.loading : tc.posts.more}
          </button>
        )}
      </div>
      {deleting && (
        <DeleteDialog
          conversationId={props.conversationId}
          target={deleting}
          manager={props.manager}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/** Title and Markdown text of a new post; « Aperçu » shows the text as it will read. */
function NewPost(props: {
  conversationId: string;
  onCancel: () => void;
  onPublished: (postId: string) => void;
}) {
  const send = useSend(props.conversationId);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    const body = text.trim();
    if (!t) return setError(tc.posts.titleRequired);
    if (!body) return setError(tc.posts.bodyRequired);
    if (body.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    send.mutate(
      { title: t, text: body },
      { onSuccess: ({ message }) => props.onPublished(message.id), onError: () => setError(tc.posts.failed) },
    );
  };

  return (
    <form className={s.postsPane} onSubmit={submit}>
      <div className={s.postsBar}>
        <span className={s.postsBarTitle}>{tc.posts.newPost}</span>
      </div>
      <div className={s.postsScroll}>
        <div className={s.postForm}>
          <input
            className={s.input}
            value={title}
            maxLength={CHAT_POST_TITLE_MAX}
            aria-label={tc.posts.title}
            placeholder={tc.posts.title}
            // biome-ignore lint/a11y/noAutofocus: the first field of the form
            autoFocus
            onChange={(e) => {
              setTitle(e.target.value);
              setError(null);
            }}
          />
          <div className={s.postTabs}>
            <button
              type="button"
              className={s.postTab}
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              {tc.posts.write}
            </button>
            <button
              type="button"
              className={s.postTab}
              aria-pressed={preview}
              onClick={() => setPreview(true)}
            >
              {tc.posts.preview}
            </button>
          </div>
          {preview ? (
            <section className={s.postPreview} aria-label={tc.posts.preview}>
              {text.trim() ? <Markdown text={text} /> : <p className={s.note}>{tc.posts.previewEmpty}</p>}
            </section>
          ) : (
            <textarea
              className={s.postBody}
              value={text}
              aria-label={tc.posts.body}
              placeholder={tc.posts.markdownHint}
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
              }}
            />
          )}
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
          <div className={s.actions}>
            <Button onPress={props.onCancel}>{tc.cancel}</Button>
            <Button variant="primary" type="submit" isDisabled={send.isPending}>
              {tc.posts.publish}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function PostView(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  selfId: string;
  postId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onBack: () => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const post = view.data?.post;
  const heading = view.data?.heading ?? post?.title ?? tc.posts.noTitle;
  const replies = view.data?.replies ?? [];
  // The author may delete theirs, the creator of a webhook its messages; a manager any of the channel.
  const mayDelete = (m: ChatMessage) =>
    !m.deletedAt &&
    (props.manager ||
      (!m.webhook && m.authorId === props.selfId) ||
      (m.webhook && m.webhookId != null && props.mineHooks.has(m.webhookId)));
  const liveReplies = replies.filter((r) => !r.deletedAt).length;
  return (
    <div className={s.postsPane}>
      <div className={s.postsBar}>
        <IconButton
          icon={<IconChevronLeft size="md" />}
          aria-label={tc.posts.back}
          onPress={props.onBack}
        />
        {post && mayDelete(post) && (
          <IconButton
            icon={<IconTrash size="md" />}
            aria-label={tb.postDelete.deletePost}
            onPress={() => setDeleting(post)}
          />
        )}
      </div>
      <div className={s.postsScroll}>
        {view.isPending && <p className={s.note}>{tc.loading}</p>}
        {view.isError && (
          <p className={s.note}>
            {tc.loadError}{' '}
            <button type="button" className={s.linkButton} onClick={() => void view.refetch()}>
              {tc.retry}
            </button>
          </p>
        )}
        {post && (
          <article className={s.postFull} aria-label={heading}>
            {!post.deletedAt && <h2 className={s.postHeading}>{heading}</h2>}
            <PostMessage
              message={post}
              tools={false}
              onDelete={setDeleting}
              bodyStart={view.data?.bodyStart ?? 0}
            />
          </article>
        )}
        {post && (
          <ol className={s.replyList} aria-label={tc.posts.replies(replies.length)}>
            {replies.map((r) => (
              <li key={r.id} className={s.reply}>
                <PostMessage message={r} tools={mayDelete(r)} onDelete={setDeleting} />
              </li>
            ))}
          </ol>
        )}
      </div>
      {post && !post.deletedAt && (
        <Composer
          conversationId={props.conversationId}
          parentId={props.postId}
          name={props.name}
          members={props.members.filter((m) => m.id !== props.selfId)}
          onSent={() => undefined}
        />
      )}
      {deleting && (
        <DeleteDialog
          conversationId={props.conversationId}
          target={{ id: deleting.id, post: deleting.id === props.postId, replies: liveReplies }}
          manager={props.manager}
          onDone={deleting.id === props.postId ? props.onBack : undefined}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/** Author, time and Markdown text of a post or a reply; a deleted one says so. */
function PostMessage(props: {
  message: ChatMessage;
  /** Show the small delete tool (replies; the post has its own button). */
  tools: boolean;
  /** Where the text starts when its first line is already the post's heading. */
  bodyStart?: number;
  onDelete: (message: ChatMessage) => void;
}) {
  const m = props.message;
  const text = props.bodyStart ? m.text.slice(props.bodyStart).replace(/^\s*\n/, '') : m.text;
  const hidden = m.card?.title != null && m.card.title === m.title;
  return (
    <div className={s.postMessage}>
      <Avatar name={m.authorName} userId={m.authorId ?? undefined} small />
      <div className={s.postMessageBody}>
        <div className={s.groupHead}>
          <AuthorName name={m.authorName} userId={m.authorId ?? undefined} />
          <time className={s.time} dateTime={m.createdAt}>
            {when(m.createdAt)}
          </time>
          {m.editedAt && !m.deletedAt && <span className={s.edited}>{tc.edited}</span>}
          {props.tools && (
            <span className={s.postTools}>
              <IconButton
                icon={<span aria-hidden="true">×</span>}
                aria-label={tb.postDelete.deleteReply}
                onPress={() => props.onDelete(m)}
              />
            </span>
          )}
        </div>
        {m.deletedAt ? (
          <p className={s.deletedText}>{tc.deleted}</p>
        ) : m.card ? (
          <WebhookCard card={m.card} hideTitle={hidden}>
            {text && <Markdown text={text} />}
          </WebhookCard>
        ) : (
          <Markdown text={text} />
        )}
      </div>
    </div>
  );
}
