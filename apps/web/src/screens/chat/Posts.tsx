// The body of a posts channel (specs/api/chat.md#posts-channels): the list of posts by latest activity, one post
// with its replies. A new post is written in the composer at the foot of the list (Composer's `post`).
import type { ChatMember, ChatMessage, ChatPostSummary } from '@plimail/contract';
import { cx, IconButton, IconTrash } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { formatDate } from '../../i18n/core.ts';
import pop from '../mail/Popover.module.css';
import { AuthorName } from './AuthorCard.tsx';
import { Avatar } from './Avatar.tsx';
import { useDeleteMessage, usePost, usePosts } from './api.ts';
import s from './Chat.module.css';
import { Composer } from './Composer.tsx';
import { ConfirmDialog } from './Dialogs.tsx';
import { dayLabel } from './dayLabel.ts';
import { IconBot, IconMore, IconReplies } from './icons.tsx';
import menus from './Menus.module.css';
import { Markdown } from './markdown.tsx';
import { dayOf } from './model.ts';
import { tb } from './moreStrings.ts';
import { type PostMark, postMark } from './postMark.ts';
import { MessageMenu } from './Reactions.tsx';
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

/** May the caller delete this message of a post? The author theirs, a webhook's creator its, a manager any. */
const mayDeleteMessage = (
  m: ChatMessage,
  who: { manager: boolean; selfId: string; mineHooks: ReadonlySet<string> },
) =>
  !m.deletedAt &&
  (who.manager ||
    (!m.webhook && m.authorId === who.selfId) ||
    (m.webhook && m.webhookId != null && who.mineHooks.has(m.webhookId)));

/** The « ⋯ » of the room's header while a post is open: Supprimer, for who may. Nothing when they may not. */
export function PostMenu(props: {
  conversationId: string;
  postId: string;
  selfId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onDeleted: () => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const [asking, setAsking] = useState(false);
  const post = view.data?.post;
  if (!post || !mayDeleteMessage(post, props)) return null;
  const live = (view.data?.replies ?? []).filter((r) => !r.deletedAt).length;
  return (
    <>
      <MenuTrigger>
        <IconButton icon={<IconMore />} aria-label={tc.more} />
        <Popover placement="bottom end" offset={6} className={menus.popover} aria-label={tc.more}>
          <Menu aria-label={tc.more} className={pop.menu} onAction={() => setAsking(true)}>
            <MenuItem id="delete" className={cx(pop.item, pop.itemDanger)}>
              <IconTrash size="md" />
              {tb.postDelete.deletePost}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      {asking && (
        <DeleteDialog
          conversationId={props.conversationId}
          target={{ id: props.postId, post: true, replies: live }}
          manager={props.manager}
          onDone={props.onDeleted}
          onClose={() => setAsking(false)}
        />
      )}
    </>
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
  /** The open post (the header of the room carries its back arrow and its menu); null: the list. */
  open: string | null;
  onOpen: (postId: string | null) => void;
}) {
  // The post that was open last: the list puts the focus back on its row.
  const last = useRef<string | null>(null);
  if (props.open) {
    last.current = props.open;
    return <PostView {...props} postId={props.open} />;
  }
  return <PostList {...props} restore={last.current} />;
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

/** The mark before a post's name: a coloured dot or an emoji. A dot from the webhook's state says it in words. */
function Mark(props: { mark: PostMark }) {
  const m = props.mark;
  if (m.kind === 'emoji') {
    return (
      <span className={s.postMark} aria-hidden="true">
        {m.emoji}
      </span>
    );
  }
  return m.fromEmoji ? (
    <span className={cx(s.dot, statusClass[m.status])} aria-hidden="true" />
  ) : (
    <span className={cx(s.dot, statusClass[m.status])} role="img" aria-label={tc.status[m.status]} />
  );
}

/** The round photo of an author, 40 px: a person's, or the robot of a webhook. */
function Photo(props: { name: string; userId: string | null | undefined; webhook: boolean }) {
  return (
    <span className={s.postPhoto}>
      {props.webhook ? (
        <span className={s.postBot}>
          <IconBot size={20} />
        </span>
      ) : (
        <Avatar name={props.name} userId={props.userId ?? undefined} plain fill />
      )}
    </span>
  );
}

/** One row: the photo, the heading with its status dot, « Auteur : texte » in grey, the replies and the hour. */
function PostRow(props: { post: ChatPostSummary; onOpen: () => void }) {
  const p = props.post;
  const status = p.status ?? null;
  const { mark, title } = postMark(nameOf(p), status);
  // The preview line says who wrote it; a deleted post has none.
  const preview = p.deleted ? '' : p.preview ? `${p.authorName} : ${p.preview}` : p.authorName;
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
    <button type="button" className={s.postRow} aria-label={label} data-post={p.id} onClick={props.onOpen}>
      <Photo name={p.authorName} userId={p.authorId} webhook={p.webhookId != null} />
      <span className={s.postText}>
        <span className={s.postTitleLine}>
          {!p.deleted && mark && <Mark mark={mark} />}
          <span className={cx(s.postTitle, p.deleted && s.deletedText)}>
            {p.deleted ? tc.deleted : title}
          </span>
        </span>
        {preview && <span className={s.postPreview1}>{preview}</span>}
      </span>
      <span className={s.postSide}>
        {p.replyCount > 0 ? (
          <span className={s.postReplies}>
            <IconReplies />
            <span aria-hidden="true">{p.replyCount}</span>
          </span>
        ) : (
          <span />
        )}
        <time dateTime={p.lastActivityAt}>{hour(p.lastActivityAt)}</time>
      </span>
    </button>
  );
}

function PostList(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  selfId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  /** The row that was open before: it gets the focus back. */
  restore: string | null;
  onOpen: (id: string | null) => void;
}) {
  const posts = usePosts(props.conversationId);
  const [deleting, setDeleting] = useState<{ id: string; post: boolean; replies: number } | null>(null);
  const list = posts.data?.pages.flatMap((p) => p.posts) ?? [];
  const pane = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the rows are there
  useEffect(() => {
    if (restored.current || !props.restore || list.length === 0) return;
    restored.current = true;
    pane.current?.querySelector<HTMLElement>(`[data-post="${props.restore}"]`)?.focus();
  }, [list.length]);
  return (
    <div className={s.postsPane} ref={pane}>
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
                          <MenuTrigger>
                            <IconButton icon={<IconMore />} aria-label={`${tc.more} : ${nameOf(p)}`} />
                            <Popover placement="bottom end" offset={6} className={menus.popover}>
                              <Menu
                                aria-label={tc.more}
                                className={pop.menu}
                                onAction={() => setDeleting({ id: p.id, post: true, replies: p.replyCount })}
                              >
                                <MenuItem id="delete" className={cx(pop.item, pop.itemDanger)}>
                                  <IconTrash size="md" />
                                  {tb.postDelete.deletePost}
                                </MenuItem>
                              </Menu>
                            </Popover>
                          </MenuTrigger>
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
      {/* Writing a post: the field of a message; the title line and « Publier » show once the user is in it. */}
      <Composer
        conversationId={props.conversationId}
        name={props.name}
        members={props.members.filter((x) => x.id !== props.selfId)}
        post={{ onPublished: props.onOpen }}
        onSent={() => undefined}
      />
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

function PostView(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  selfId: string;
  postId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onOpen: (id: string | null) => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const post = view.data?.post;
  const title = view.data?.heading ?? post?.title ?? tc.posts.noTitle;
  const replies = view.data?.replies ?? [];
  const status = post?.card?.status ?? null;
  const named = postMark(title, status);
  const liveReplies = replies.filter((r) => !r.deletedAt).length;
  // The focus goes to the heading once the post is there, so a screen reader starts reading at it.
  const loaded = !!post && !post.deletedAt;
  useEffect(() => {
    if (loaded) heading.current?.focus();
  }, [loaded]);
  return (
    <div className={s.postsPane}>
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
          <article className={s.postFull} aria-label={title}>
            {!post.deletedAt && (
              <div className={s.postHeadingRow}>
                {named.mark && <Mark mark={named.mark} />}
                <h2 className={s.postHeading} ref={heading} tabIndex={-1}>
                  {named.title}
                </h2>
                {status && <span className={s.postStatus}>{tc.status[status]}</span>}
              </div>
            )}
            <PostMessage message={post} first bodyStart={view.data?.bodyStart ?? 0} />
          </article>
        )}
        {post && replies.length > 0 && (
          <h3 className={s.replyCount} id="post-replies">
            {tc.posts.replies(replies.length)}
          </h3>
        )}
        {post && (
          <ol className={s.replyList} aria-labelledby={replies.length > 0 ? 'post-replies' : undefined}>
            {replies.map((r) => (
              <li key={r.id} className={s.reply}>
                <PostMessage
                  message={r}
                  onDelete={mayDeleteMessage(r, props) ? () => setDeleting(r) : undefined}
                />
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
          members={props.members.filter((x) => x.id !== props.selfId)}
          onSent={() => undefined}
        />
      )}
      {deleting && (
        <DeleteDialog
          conversationId={props.conversationId}
          target={{ id: deleting.id, post: false, replies: liveReplies }}
          manager={props.manager}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/**
 * The post itself (`first`: the photo, the author and the date under it, then the text) or a reply (the photo,
 * author and hour on a line, the text under it, a menu on hover to delete it).
 */
function PostMessage(props: {
  message: ChatMessage;
  first?: boolean;
  /** Where the text starts when its first line is already the post's heading. */
  bodyStart?: number;
  onDelete?: (() => void) | undefined;
}) {
  const m = props.message;
  const text = props.bodyStart ? m.text.slice(props.bodyStart).replace(/^\s*\n/, '') : m.text;
  const body = m.deletedAt ? (
    <p className={s.deletedText}>{tc.deleted}</p>
  ) : m.card ? (
    <WebhookCard card={m.card} hideHead>
      {text && <Markdown text={text} />}
    </WebhookCard>
  ) : (
    <Markdown text={text} />
  );
  const edited = m.editedAt && !m.deletedAt && <span className={s.edited}>{tc.edited}</span>;
  if (props.first) {
    return (
      <div className={s.postMain}>
        <div className={s.postMessage}>
          <Photo name={m.authorName} userId={m.authorId} webhook={m.webhook} />
          <div className={s.postMessageBody}>
            <AuthorName name={m.authorName} userId={m.authorId ?? undefined} />
            <time className={s.postDate} dateTime={m.createdAt}>
              {when(m.createdAt)}
              {edited}
            </time>
          </div>
        </div>
        <div className={s.postText1}>{body}</div>
      </div>
    );
  }
  return (
    <div className={cx(s.postMessage, s.postReply)}>
      <Photo name={m.authorName} userId={m.authorId} webhook={m.webhook} />
      <div className={s.postMessageBody}>
        <div className={s.groupHead}>
          <AuthorName name={m.authorName} userId={m.authorId ?? undefined} />
          <time className={s.time} dateTime={m.createdAt}>
            {when(m.createdAt)}
          </time>
          {edited}
        </div>
        <div className={s.replyText}>{body}</div>
      </div>
      {props.onDelete && (
        <span className={s.messageTools} role="toolbar" aria-label={tc.messageActions}>
          <MessageMenu text={m.text} onDelete={props.onDelete} deleteLabel={tb.postDelete.deleteReply} />
        </span>
      )}
    </div>
  );
}
