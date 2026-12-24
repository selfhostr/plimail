// Who may edit a chat message: one rule, used by the server to decide and by the web app to show the pencil.
// - The author edits their own message (never a webhook's has an author).
// - In a posts channel every member of the organisation who is in the channel edits any post, a webhook's or a bot's
//   included. An external person does not: theirs only.
// - What was written before the channel became a posts channel is an ordinary message, not a post: its author only.
// - A reply of a post is somebody's word: its author and the administrators of the organisation (in the channel).
// - An ordinary channel or a direct message: the author only.

export type EditableMessage = {
  authorId: string | null;
  webhook: boolean;
  parentId?: string | null | undefined;
  createdAt?: string | undefined;
};
export type EditViewer = {
  userId: string;
  orgAdmin: boolean;
  external: boolean;
  /** Since when the channel they look at is a posts channel (`ChatConversation.postsSince`). */
  postsSince?: string | null | undefined;
};

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

/** An ordinary message of a channel that became a posts channel later: no post, so nobody else's to change. */
export function writtenBeforePosts(
  message: { createdAt?: string | undefined },
  postsSince: string | null | undefined,
): boolean {
  return !!message.createdAt && !!postsSince && Date.parse(message.createdAt) < Date.parse(postsSince);
}

export function mayEditChatMessage(
  message: EditableMessage,
  viewer: EditViewer,
  inPostsChannel: boolean,
): boolean {
  if (!message.webhook && same(message.authorId, viewer.userId)) return true;
  if (!inPostsChannel || viewer.external || writtenBeforePosts(message, viewer.postsSince)) return false;
  return message.parentId ? viewer.orgAdmin : true;
}

/** Whether the editor is somebody else than the author, so that the edit says who made it. */
export function editedByOther(message: EditableMessage, viewerId: string): boolean {
  return message.webhook || !same(message.authorId, viewerId);
}
