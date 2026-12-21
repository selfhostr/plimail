// The body of a posts channel (specs/api/chat.md#posts-channels): the list of posts by latest activity, one post
// with its replies, and the form of a new post (title and Markdown text, with a preview).
import { CHAT_POST_TITLE_MAX, CHAT_TEXT_MAX, type ChatMember, type ChatMessage } from '@plimail/contract';
import { Button, cx, IconButton } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { AuthorName } from './AuthorCard.tsx';
import { Avatar } from './Avatar.tsx';
import { usePost, usePosts, useSend } from './api.ts';
import s from './Chat.module.css';
import { Composer } from './Composer.tsx';
import { Markdown } from './markdown.tsx';
import { tc } from './strings.ts';

const when = (iso: string) =>
  formatDate(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function PostsPanel(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  selfId: string;
  onDelete: (message: ChatMessage) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  if (open) {
    return (
      <PostView {...props} postId={open} onBack={() => setOpen(null)} />
    );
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
  return <PostList conversationId={props.conversationId} onOpen={setOpen} onNew={() => setComposing(true)} />;
}

function PostList(props: { conversationId: string; onOpen: (id: string) => void; onNew: () => void }) {
  const posts = usePosts(props.conversationId);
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
          {list.map((p) => (
            <li key={p.id}>
              <button type="button" className={s.postRow} onClick={() => props.onOpen(p.id)}>
                <span className={cx(s.postTitle, p.deleted && s.deletedText)}>
                  {p.deleted ? tc.deleted : p.title || p.excerpt || tc.posts.noTitle}
                </span>
                <span className={s.postMeta}>
                  {p.authorName} · {when(p.createdAt)} · {tc.posts.replies(p.replyCount)}
                  {p.replyCount > 0 && ` · ${tc.posts.lastActivity(when(p.lastActivityAt))}`}
                </span>
              </button>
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
          <div className={s.postTabs} role="group" aria-label={tc.posts.body}>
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
            <div className={s.postPreview} aria-label={tc.posts.preview}>
              {text.trim() ? <Markdown text={text} /> : <p className={s.note}>{tc.posts.previewEmpty}</p>}
            </div>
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
  onBack: () => void;
  onDelete: (message: ChatMessage) => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const post = view.data?.post;
  const replies = view.data?.replies ?? [];
  return (
    <div className={s.postsPane}>
      <div className={s.postsBar}>
        <button type="button" className={s.linkButton} onClick={props.onBack}>
          ‹ {tc.posts.back}
        </button>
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
          <article className={s.postFull} aria-label={post.title ?? tc.posts.noTitle}>
            {!post.deletedAt && <h2 className={s.postHeading}>{post.title ?? tc.posts.noTitle}</h2>}
            <PostMessage message={post} selfId={props.selfId} onDelete={props.onDelete} />
          </article>
        )}
        {post && (
          <ol className={s.replyList} aria-label={tc.posts.replies(replies.length)}>
            {replies.map((r) => (
              <li key={r.id} className={s.reply}>
                <PostMessage message={r} selfId={props.selfId} onDelete={props.onDelete} />
              </li>
            ))}
          </ol>
        )}
      </div>
      {post && (
        <Composer
          conversationId={props.conversationId}
          parentId={props.postId}
          name={props.name}
          members={props.members.filter((m) => m.id !== props.selfId)}
          onSent={() => undefined}
        />
      )}
    </div>
  );
}

/** Author, time and Markdown text of a post or a reply; a deleted one says so. */
function PostMessage(props: {
  message: ChatMessage;
  selfId: string;
  onDelete: (message: ChatMessage) => void;
}) {
  const m = props.message;
  const own = !m.webhook && m.authorId === props.selfId && !m.deletedAt;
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
          {own && (
            <span className={s.postTools}>
              <IconButton
                icon={<span aria-hidden="true">×</span>}
                aria-label={tc.delete}
                onPress={() => props.onDelete(m)}
              />
            </span>
          )}
        </div>
        {m.deletedAt ? <p className={s.deletedText}>{tc.deleted}</p> : <Markdown text={m.text} />}
      </div>
    </div>
  );
}
