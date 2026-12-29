// The body of a posts channel (specs/api/chat.md#posts-channels): the list of posts by latest activity, one post
// with its replies. A new post is written in the composer at the foot of the list (Composer's `post`).
import { ApiError } from '@plimail/client';
import {
  CHAT_POST_TITLE_MAX,
  CHAT_TEXT_MAX,
  type ChatMember,
  type ChatMessage,
  type ChatPostSummary,
  type EditViewer,
  mayEditChatMessage,
  writtenBeforePosts,
} from '@plimail/contract';
import { Button, cx, IconButton, IconTrash } from '@plimail/ui';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { BigEmoji, isFresh } from '../../emoji/BigEmoji.tsx';
import { emojiOnly } from '../../emoji/emojiOnly.ts';
import { formatDate } from '../../i18n/core.ts';
import pop from '../mail/Popover.module.css';
import { MessageAttachments } from './Attachments.tsx';
import { AuthorName } from './AuthorCard.tsx';
import { useDeleteMessage, useEditMessage, usePost, usePosts } from './api.ts';
import s from './Chat.module.css';
import { Composer } from './Composer.tsx';
import { ConfirmDialog } from './Dialogs.tsx';
import { dayLabel } from './dayLabel.ts';
import { failureText } from './failure.ts';
import { IconEdit, IconMore, IconPaperclip, IconReplies } from './icons.tsx';
import { LinkPreviews, soleLink } from './LinkPreviews.tsx';
import menus from './Menus.module.css';
import { Markdown } from './markdown.tsx';
import { dayOf } from './model.ts';
import { tb } from './moreStrings.ts';
import { type PostMark, postMark } from './postMark.ts';
import { MessageMenu } from './Reactions.tsx';
import { useScrollView } from './scrollView.ts';
import { tc } from './strings.ts';
import { ToLatest } from './ToLatest.tsx';
import { useAutoGrow } from './useAutoGrow.ts';
import { knownStatus, statusClass, WebhookCard } from './WebhookCard.tsx';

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

type Deleter = { manager: boolean; viewer: EditViewer; mineHooks: ReadonlySet<string> };

/**
 * May the caller delete this? The author theirs, a webhook's creator its, a manager any; what a person wrote before
 * the channel had posts is no post, and of the managers only the organisation admins delete it.
 */
const mayDelete = (
  m: { authorId: string | null; webhookId?: string | null | undefined; webhook: boolean; createdAt: string },
  who: Deleter,
) =>
  (who.manager && (m.webhook || who.viewer.orgAdmin || !writtenBeforePosts(m, who.viewer.postsSince))) ||
  (m.webhook ? m.webhookId != null && who.mineHooks.has(m.webhookId) : m.authorId === who.viewer.userId);

const mayDeleteMessage = (m: ChatMessage, who: Deleter) => !m.deletedAt && mayDelete(m, who);

const mayDeletePost = (p: ChatPostSummary, who: Deleter) =>
  !p.deleted && mayDelete({ ...p, webhook: p.webhookId != null }, who);

/** The same rule for a row of the list (a post, never a reply). */
const mayEditPost = (p: ChatPostSummary, viewer: EditViewer) =>
  !p.deleted && mayEditChatMessage({ ...p, webhook: p.webhookId != null }, viewer, true);

/** May the caller edit this message of a posts channel? The contract's rule, the one the server applies. */
const mayEditMessage = (m: ChatMessage, viewer: EditViewer) =>
  !m.deletedAt && mayEditChatMessage(m, viewer, true);

/**
 * The header of the room while a post is open: a pencil to edit it (its author), and the « ⋯ » with Supprimer
 * (who may delete). Nothing for who may do neither.
 */
export function PostMenu(props: {
  conversationId: string;
  postId: string;
  viewer: EditViewer;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onDeleted: () => void;
  onEdit: () => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const [asking, setAsking] = useState(false);
  const post = view.data?.post;
  if (!post) return null;
  const mayEdit = mayEditMessage(post, props.viewer);
  const deletable = mayDeleteMessage(post, props);
  if (!mayEdit && !deletable) return null;
  const live = (view.data?.replies ?? []).filter((r) => !r.deletedAt).length;
  return (
    <>
      {mayEdit && <IconButton icon={<IconEdit />} aria-label={tc.posts.editPost} onPress={props.onEdit} />}
      {deletable && (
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
      )}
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
  viewer: EditViewer;
  /** The team's creator or an organisation admin: may delete any post or reply of the channel. */
  manager: boolean;
  /** The webhooks the caller made: their posts are the caller's to delete. */
  mineHooks: ReadonlySet<string>;
  /** The open post (the header of the room carries its back arrow and its menu); null: the list. */
  open: string | null;
  onOpen: (postId: string | null) => void;
  /** Changes each time the channel is entered, also from itself (its row in the column, a notification). */
  visit: number;
  /** The message (the open post, or one of its replies) being edited where it stands; null: none. */
  editing: string | null;
  onEditing: (messageId: string | null) => void;
  /** « Modifier » on a row of the list: opens the post with its editor. */
  onEditPost: (postId: string) => void;
}) {
  // The post that was open last: the list comes back where it was, with the focus on that row. Entering the channel
  // any other way, or coming back from a post just published here, shows the newest post.
  const last = useRef<{ id: string; visit: number; published: boolean } | null>(null);
  const shown = useRef<string | null>(null);
  const published = useRef<string | null>(null);
  const opened = shown.current !== props.open;
  shown.current = props.open;
  if (props.open) {
    if (opened) {
      last.current = {
        id: props.open,
        visit: props.visit,
        published: published.current === props.open,
      };
      published.current = null;
    }
    return <PostView {...props} postId={props.open} />;
  }
  const from = last.current;
  const back = from !== null && from.visit === props.visit;
  return (
    <PostList
      {...props}
      restore={back ? from.id : null}
      fresh={!back || from.published}
      onPublished={(id) => {
        published.current = id;
        props.onOpen(id);
      }}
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

/** One row: the heading with its status dot, « Auteur : texte » in grey, the replies and the hour. */
function PostRow(props: { post: ChatPostSummary; onOpen: () => void }) {
  const p = props.post;
  const status = knownStatus(p.status);
  const { mark, title } = postMark(nameOf(p), status);
  // The preview line says who wrote it; a deleted post has none.
  const preview = p.deleted ? '' : p.preview ? `${p.authorName} : ${p.preview}` : p.authorName;
  // The name a screen reader hears: the heading, who, how it stands, the replies and the hour (never the colour alone).
  const label = [
    p.deleted ? tc.deleted : nameOf(p),
    p.authorName,
    status ? tc.status[status] : null,
    p.replyCount > 0 ? tc.posts.replies(p.replyCount) : null,
    p.fileCount ? tc.posts.files(p.fileCount) : null,
    hour(p.lastActivityAt),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <button type="button" className={s.postRow} aria-label={label} data-post={p.id} onClick={props.onOpen}>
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
        {p.replyCount > 0 || p.fileCount ? (
          <span className={s.postCounts}>
            {p.fileCount ? (
              <span className={s.postReplies}>
                <IconPaperclip />
                <span aria-hidden="true">{p.fileCount}</span>
              </span>
            ) : null}
            {p.replyCount > 0 ? (
              <span className={s.postReplies}>
                <IconReplies />
                <span aria-hidden="true">{p.replyCount}</span>
              </span>
            ) : null}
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
  viewer: EditViewer;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  /** The row that was open before: it gets the focus back. */
  restore: string | null;
  /** The list opens on its newest post, not where it was left. */
  fresh: boolean;
  visit: number;
  onOpen: (id: string | null) => void;
  onPublished: (id: string) => void;
  onEditPost: (postId: string) => void;
}) {
  const posts = usePosts(props.conversationId);
  const [deleting, setDeleting] = useState<{ id: string; post: boolean; replies: number } | null>(null);
  // The server gives the latest activity first; the list reads like the messages: the newest at the bottom.
  const list = useMemo(() => (posts.data?.pages.flatMap((p) => p.posts) ?? []).reverse(), [posts.data]);
  const pane = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => list.map((p) => p.id), [list]);
  const view = useScrollView({
    key: `posts:${props.conversationId}`,
    scroller,
    attr: 'data-post',
    ids,
    fresh: props.fresh,
  });
  // Entered again while it is on screen: the newest post.
  const visited = useRef(props.visit);
  const { toEnd } = view;
  useEffect(() => {
    if (visited.current === props.visit) return;
    visited.current = props.visit;
    toEnd();
  }, [props.visit, toEnd]);
  const older = () => {
    if (!posts.hasNextPage || posts.isFetchingNextPage) return;
    view.beforeOlder();
    void posts.fetchNextPage();
  };
  const restored = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the rows are there
  useEffect(() => {
    if (restored.current || !props.restore || list.length === 0) return;
    restored.current = true;
    pane.current
      ?.querySelector<HTMLElement>(`[data-post="${props.restore}"]`)
      ?.focus({ preventScroll: true });
  }, [list.length]);
  return (
    <div className={s.postsPane} ref={pane}>
      <div className={s.scrollFrame}>
        <div
          className={s.postsScroll}
          ref={scroller}
          onScroll={(e) => {
            view.onScroll();
            if (e.currentTarget.scrollTop < 120) older();
          }}
        >
          {posts.hasNextPage && (
            <button type="button" className={s.older} disabled={posts.isFetchingNextPage} onClick={older}>
              {posts.isFetchingNextPage ? tc.loading : tc.posts.more}
            </button>
          )}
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
          <ul ref={view.watch} className={s.postList} aria-label={tc.posts.list}>
            {byDay(list).map(([day, rows]) => (
              <li key={day} className={s.postDay}>
                <h3 className={s.postDayLabel}>{dayLabel(day)}</h3>
                <ul className={s.postDayRows}>
                  {rows.map((p) => (
                    <li key={p.id} className={s.postItem}>
                      <PostRow post={p} onOpen={() => props.onOpen(p.id)} />
                      {/* A webhook's post has no author id: a manager or the webhook's creator may delete it. */}
                      {(mayDeletePost(p, props) || mayEditPost(p, props.viewer)) && (
                        <span className={s.postRowTool}>
                          <MenuTrigger>
                            <IconButton icon={<IconMore />} aria-label={`${tc.more} : ${nameOf(p)}`} />
                            <Popover placement="bottom end" offset={6} className={menus.popover}>
                              <Menu
                                aria-label={tc.more}
                                className={pop.menu}
                                onAction={(key) =>
                                  key === 'edit'
                                    ? props.onEditPost(p.id)
                                    : setDeleting({ id: p.id, post: true, replies: p.replyCount })
                                }
                              >
                                {mayEditPost(p, props.viewer) && (
                                  <MenuItem id="edit" textValue={tc.edit} className={pop.item}>
                                    <IconEdit size={16} />
                                    {tc.edit}
                                  </MenuItem>
                                )}
                                {mayDeletePost(p, props) && (
                                  <MenuItem id="delete" className={cx(pop.item, pop.itemDanger)}>
                                    <IconTrash size="md" />
                                    {tb.postDelete.deletePost}
                                  </MenuItem>
                                )}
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
        </div>
        {view.far && <ToLatest label={tc.toLastPost} count={view.newer} onPress={() => view.toEnd(true)} />}
      </div>
      {/* Writing a post: the field of a message; the title line and « Publier » show once the user is in it. */}
      <Composer
        conversationId={props.conversationId}
        name={props.name}
        members={props.members.filter((x) => x.id !== props.selfId)}
        post={{ onPublished: props.onPublished }}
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
  viewer: EditViewer;
  postId: string;
  manager: boolean;
  mineHooks: ReadonlySet<string>;
  onOpen: (id: string | null) => void;
  editing: string | null;
  onEditing: (messageId: string | null) => void;
}) {
  const view = usePost(props.conversationId, props.postId);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const post = view.data?.post;
  const title = view.data?.heading ?? post?.title ?? tc.posts.noTitle;
  const replies = view.data?.replies ?? [];
  const status = knownStatus(post?.card?.status);
  const named = postMark(title, status);
  const liveReplies = replies.filter((r) => !r.deletedAt).length;
  // The focus goes to the heading once the post is there, so a screen reader starts reading at it.
  const loaded = !!post && !post.deletedAt;
  const editingPost = !!post && props.editing === post.id && mayEditMessage(post, props.viewer);
  useEffect(() => {
    if (loaded && !editingPost) heading.current?.focus({ preventScroll: true });
  }, [loaded, editingPost]);
  const scroller = useRef<HTMLDivElement>(null);
  const items = useMemo(() => (post ? [post.id, ...replies.map((r) => r.id)] : []), [post, replies]);
  // A post opens at its top the first time, and where it was left when it comes back.
  const scroll = useScrollView({
    key: `post:${props.postId}`,
    scroller,
    attr: 'data-item',
    ids: items,
    startAtTop: true,
  });
  return (
    <div className={s.postsPane}>
      <div className={s.scrollFrame}>
        <div className={s.postsScroll} ref={scroller} onScroll={scroll.onScroll}>
          <div ref={scroll.watch}>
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
              <article className={s.postFull} aria-label={title} data-item={post.id}>
                {editingPost ? (
                  <PostEditor
                    conversationId={props.conversationId}
                    message={post}
                    heading={view.data?.heading ?? post.title ?? ''}
                    bodyStart={view.data?.bodyStart ?? 0}
                    onDone={() => props.onEditing(null)}
                  />
                ) : (
                  <>
                    {!post.deletedAt && (
                      <div className={s.postHeadingRow}>
                        {named.mark && <Mark mark={named.mark} />}
                        <h2 className={s.postHeading} ref={heading} tabIndex={-1}>
                          {named.title}
                        </h2>
                        {status && <span className={s.postStatus}>{tc.status[status]}</span>}
                      </div>
                    )}
                    <PostMessage
                      message={post}
                      viewer={props.viewer}
                      first
                      bodyStart={view.data?.bodyStart ?? 0}
                    />
                  </>
                )}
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
                  <li key={r.id} className={s.reply} data-item={r.id}>
                    {props.editing === r.id && mayEditMessage(r, props.viewer) ? (
                      <PostEditor
                        conversationId={props.conversationId}
                        message={r}
                        onDone={() => props.onEditing(null)}
                      />
                    ) : (
                      <PostMessage
                        message={r}
                        viewer={props.viewer}
                        onEdit={mayEditMessage(r, props.viewer) ? () => props.onEditing(r.id) : undefined}
                        onDelete={mayDeleteMessage(r, props) ? () => setDeleting(r) : undefined}
                      />
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
        {scroll.far && (
          <ToLatest label={tc.toLastMessage} count={scroll.newer} onPress={() => scroll.toEnd(true)} />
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
  viewer: EditViewer;
  first?: boolean;
  /** Where the text starts when its first line is already the post's heading. */
  bodyStart?: number;
  onEdit?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}) {
  const m = props.message;
  const text = props.bodyStart ? m.text.slice(props.bodyStart).replace(/^\s*\n/, '') : m.text;
  // A post or a reply made only of files has no text to draw: the files are all there is.
  const filesOnly = !m.deletedAt && !m.card && text.trim() === '' && m.attachments.length > 0;
  // A reply of emoji alone is drawn large, as in a conversation.
  const big =
    !props.first && !m.deletedAt && !m.card && !m.webhook && m.attachments.length === 0
      ? emojiOnly(m.text)
      : null;
  const link = m.deletedAt || m.card ? null : soleLink(text, m.previews);
  const body = link ? null : big ? (
    <BigEmoji emoji={big} fresh={isFresh(m.createdAt)} />
  ) : filesOnly ? null : m.deletedAt ? (
    <p className={s.deletedText}>{tc.deleted}</p>
  ) : m.card ? (
    <WebhookCard card={m.card} hideHead>
      {text && <Markdown text={text} />}
    </WebhookCard>
  ) : (
    <Markdown text={text} />
  );
  const previews = !m.deletedAt && (
    <LinkPreviews
      previews={m.previews}
      conversationId={m.conversationId}
      messageId={m.id}
      own={!m.webhook && !m.botId && m.authorId === props.viewer.userId}
      link={link}
    />
  );
  const files = !m.deletedAt && (
    <MessageAttachments attachments={m.attachments} conversationId={m.conversationId} author={m.authorName} />
  );
  const edited = m.editedAt && !m.deletedAt && (
    <span className={s.edited}>{m.editedBy ? tc.editedBy(m.editedBy.name) : tc.edited}</span>
  );
  if (props.first) {
    return (
      <div className={s.postMain}>
        <div className={s.postMessage}>
          <div className={cx(s.postMessageBody, s.postByline)}>
            <AuthorName name={m.authorName} userId={m.authorId ?? undefined} />
            <time className={s.postDate} dateTime={m.createdAt}>
              {when(m.createdAt)}
              {edited}
            </time>
          </div>
        </div>
        <div className={s.postText1}>
          {body}
          {previews}
          {files}
        </div>
      </div>
    );
  }
  return (
    <div className={cx(s.postMessage, s.postReply)}>
      <div className={s.postMessageBody}>
        <div className={s.groupHead}>
          <AuthorName name={m.authorName} userId={m.authorId ?? undefined} />
          <time className={s.time} dateTime={m.createdAt}>
            {when(m.createdAt)}
          </time>
          {edited}
        </div>
        <div className={s.replyText}>
          {body}
          {previews}
          {files}
        </div>
      </div>
      {(props.onDelete || props.onEdit) && (
        <span className={s.messageTools} role="toolbar" aria-label={tc.messageActions}>
          <MessageMenu
            text={m.text}
            onEdit={props.onEdit}
            onDelete={props.onDelete}
            deleteLabel={tb.postDelete.deleteReply}
          />
        </span>
      )}
    </div>
  );
}

/**
 * A post, or a reply of one, edited where it stands. A post has a title line and its text under it, both full
 * width; they go back into the message when saved: a title written by the author stays the title (sent only when
 * it changed), and one that is the first line of the text (`bodyStart`) is kept as that line while it is
 * unchanged, or becomes the real title when it was edited, the text then being what is under it. The emoji that
 * opens a title is part of the title, so it is never lost. Files are not touched. Enter in the title and
 * Ctrl or Cmd with Enter save, Escape leaves it as it was; in a reply, Enter saves and Shift+Enter is a new line.
 */
function PostEditor(props: {
  conversationId: string;
  message: ChatMessage;
  /** What names the post (a post only; a reply has no title line). */
  heading?: string;
  bodyStart?: number;
  onDone: () => void;
}) {
  const m = props.message;
  const isPost = props.heading !== undefined;
  const edit = useEditMessage(props.conversationId);
  // The version the editor opened: a save made on an older one is refused by the server (409), the typed text stays.
  const opened = useRef(m.editedAt ?? null);
  const [conflict, setConflict] = useState(false);
  // The text split in two: what stays before the content (a heading line taken from the text), and the content.
  const lead =
    !m.title && props.bodyStart
      ? m.text.slice(0, props.bodyStart) + (m.text.slice(props.bodyStart).match(/^\s*\n/)?.[0] ?? '')
      : '';
  const [title, setTitle] = useState(props.heading ?? '');
  const [text, setText] = useState(m.text.slice(lead.length));
  const [error, setError] = useState<string | null>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(field, text);
  useEffect(() => {
    const el = isPost ? titleField.current : field.current;
    el?.focus();
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(el.value.length, el.value.length);
  }, [isPost]);

  const save = () => {
    if (edit.isPending) return;
    const content = text.replace(/^\s*\n/, '').trimEnd();
    const name = title.trim();
    if (isPost && !name) return setError(tc.posts.titleRequired);
    const renamed = isPost && name !== (props.heading ?? '').trim();
    // The first line taken as the title stays in the text while the title is the same; renamed, it goes.
    const next = lead && !renamed ? `${lead}${content}`.trimEnd() : content;
    if (next === '' && m.attachments.length === 0 && !m.card) return setError(tc.posts.bodyRequired);
    if (next.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    if (next === m.text && !renamed) return props.onDone();
    setError(null);
    edit.mutate(
      {
        messageId: m.id,
        text: next,
        ...(renamed ? { title: name } : {}),
        // After a refusal the user has seen the notice: a second save replaces what was written meanwhile (no check).
        ...(conflict ? {} : { expectedEditedAt: opened.current }),
      },
      {
        onSuccess: props.onDone,
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'chat_edit_conflict') {
            setConflict(true);
            return setError(tc.posts.conflict);
          }
          setError(
            err instanceof ApiError && err.code === 'chat_message_deleted'
              ? tc.editGone
              : failureText(err, tc.editFailed),
          );
        },
      },
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      props.onDone();
      return;
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    const inTitle = e.target === titleField.current;
    if (inTitle || e.ctrlKey || e.metaKey || (!isPost && !e.shiftKey)) {
      e.preventDefault();
      save();
    }
  };

  return (
    <div className={s.postEdit}>
      {isPost && (
        <input
          ref={titleField}
          className={s.postEditTitle}
          value={title}
          maxLength={CHAT_POST_TITLE_MAX}
          aria-label={tc.posts.title}
          aria-invalid={error && !title.trim() ? true : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            setError(null);
          }}
          onKeyDown={onKeyDown}
        />
      )}
      <textarea
        ref={field}
        className={s.postEditField}
        rows={1}
        value={text}
        aria-label={isPost ? tc.posts.content : tc.posts.editReply}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
      />
      {/* Editing the text leaves the files where they are: they stay under the field. */}
      <MessageAttachments
        attachments={m.attachments}
        conversationId={m.conversationId}
        author={m.authorName}
      />
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <div className={s.postEditBar}>
        <Button onPress={props.onDone}>{tc.cancel}</Button>
        <Button variant="primary" isDisabled={edit.isPending} onPress={save}>
          {tc.save}
        </Button>
      </div>
    </div>
  );
}
