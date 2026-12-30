# Team chat API

A simple team chat for the people of one organisation (v1 and v2, server and web; the mobile apps come later).
New in the rewrite, no old route. Contract: `packages/contract/src/api/chat.ts`. Server:
`apps/api/src/routes/chat.ts`, `apps/api/src/routes/chatAdmin.ts` and `apps/api/src/chat/`. Storage:
migrations `0074_chat` and `0077_chat_v2` (new tables only).

## Model

- **Organisation.** Created by hand by an instance admin ([chatAdmin.createOrg](#chatadmincreateorg)), who adds
  existing Plimail users to it, each as `admin`, `member` or `external`. A user belongs to one organisation at most
  (v1). All members of an organisation see each other. There are no invitations and no links between
  organisations; someone from outside is an [external person](#external-people).
- **Team.** A named group (`support`, `général`, ...) of members of the organisation. Any member may create
  one and pick its members; the organisation admins, and its creator while they are in it, may rename it, change its
  members or delete it. A creator who was taken out manages it again once someone puts them back. One group conversation per team; a team is that conversation.
- **Direct message.** A one-to-one conversation between two members of the same organisation, opened by either
  of them ([chat.openDirect](#chatopendirect)). Opening it again returns the same conversation.
- **Message.** Plain text (up to 4000 characters once trimmed of surrounding blank lines; at least one
  character unless files are attached), the author's name, for a webhook message a card (title, status,
  key/value rows), up to 10 files ([Files](#files)), the members' emoji reactions ([Reactions](#reactions)) and
  the GIF links of its text ([GIFs](#gifs)). No editing and no deletion. `seq` (a decimal string) orders the messages of the instance; the history is read by pages
  before a `seq`.
- **Unread.** Each member of a conversation keeps the last `seq` they read. `unread` counts the messages after
  it that someone else wrote (a webhook counts as someone else); `mentioned` is true when one of them mentions
  the member.
- **Mentions.** `@username` (case-insensitive, the whole username: the character before the `@` and the one after
  the name are not letters, digits, `_`, `@`, `.`, `+` or `-`, except a `.` followed by a space or the end of the
  text) names a member of the conversation; the server stores the ids it found in `mentions`. A name that is not
  a member of the conversation stays plain text.
- **Webhook.** An incoming URL of a team ([Incoming webhooks](#incoming-webhooks)).

## Organisation admins

An admin of the organisation (`role: admin`) is in every team, posts and bot channels included, and in every voice room whose
`access` is `members` or `hidden`, whoever made it: a channel always has someone who can manage it. An instance admin
who is not of the organisation is not concerned, and a direct message stays between its two people.

- A new team or room has them, and its creator, whatever `memberIds` says. So has a room open to the organisation when it closes.
- Whoever becomes an admin is put in all of them, with everything read: no unread message, event of a message or push.
- They cannot leave nor be taken out: chat.updateTeam and [chat.updateRoom](chat-rooms.md) with `memberIds` that leave out an admin who is in it answer `409 {
  "error": "Organisation admins stay in every channel", "code": "chat_admin_stays" }` and change nothing.
- An admin made a member again stays where they are, and can then be taken out. One made external leaves everything
  ([below](#external-people)).
- Migration `0097_chat_admins_everywhere` puts the admins in what was made before, at every start.

## External people

Someone the members may write to who is not of the organisation (`external`, v2.6). Where another section says « a
member of the organisation », it is not them, except as said here.

- **Storage.** `chat_org_people` (migration `0092_chat_externals`) holds everyone of an organisation;
  `chat_org_members` its members only. An external person has no row in `chat_org_members`: a query or a route that
  only knows the members treats them as someone in no organisation. A route is opened to them on purpose
  (`placeOf` instead of `orgOf`, `apps/api/src/chat/people.ts`).
- **What they are in.** Nothing by default: no team, voice room or bot channel takes them in by itself. An organisation
  admin puts them in a team, or in a voice room whose `access` is `members` or `hidden`; there they are like any
  other member of it, its history included, but for its webhooks: they neither see, make nor revoke any (`404
  chat_not_found`, as for an unknown team). Anyone else who manages the team or the room may leave them
  in or take them out, and gets `403 chat_admin_required` for putting one in. They are never in a room of
  `access: org`.
- **Whom they know.** Themselves and every member of the organisation, admins included: they see their name, photo, profile and
  presence, are told when those change, and may write to each of them. Another external person only while they share a conversation or a
  voice room: two customers do not find out about each other. Such a person, and
  every team, room, bot, message or file that is not theirs, answers what an unknown id answers. This holds for
  `chat.members`, `chat.profiles`, `chat.photo`, `chat.presence`, `chat.openDirect` and the events. `createdBy` of a
  team or a room and the names of a reaction are left out when they are of someone who is not in it with
  them (a reaction's `count` stays). A message keeps its author's name, also of someone who left the team.
- **What they do not do.** They create no team, room or bot (`404 chat_not_found`; `chat.me` says `features.createChannels:
  false`) and manage none (`403`, as an ordinary member of it).
- **They are not told.** Their own `role` is `member`, in `chat.me` as in the lists, `features.rooms` is false while
  they are in no room, and no answer or event sent to an external person says that someone is external.
- **The calendar.** Sharing one ([calendar.md#sharing](calendar.md#sharing)) with the address of someone they
  share no conversation or voice room with, a member too, answers, and lists, as an address nobody here has. A direct
  message counts once the member opened it or wrote in it, not when the external person alone did.
- **The members are.** They see them in `chat.members` and may write to them; `ChatMember.external` is then `true`.
- **Becoming external** ([chatAdmin.setMember](#chatadminsetmember)) takes a member out of every team and voice room,
  ends their call, deletes the webhooks they made and disables the bots they made (their connections are cut; an admin
  may enable one again); their direct messages stay. Their open tabs empty what they keep of the chat (`reset` of the
  `conversations` event). Becoming a member again is
  joining: the bot channel, the rooms open to the organisation, and what an admin had put them in.
- **Leaving.** Someone removed from the organisation ([chatAdmin.removeMember](#chatadminremovemember)) or made external
  is no longer the creator of what they made (`createdBy` is null; the organisation admins manage it). Added again,
  they manage none of it and are put back in none of it.

## Visibility and security

- Chat exists only for users in an organisation. [chat.me](#chatme) says `org: null` to the others; the web
  then shows nothing of the chat. Every other `chat.*` route answers them
  `404 { "error": "Not found", "code": "chat_not_found" }`.
- Every chat table carries `org_id`, and composite foreign keys keep a conversation member, a message and a
  webhook in the organisation of their conversation, and a conversation member a member of that organisation.
- Every route reads the caller's organisation from `chat_org_people` and `chat_org_members` on each request (never from the session),
  and every query is bounded by it. A conversation the caller is not a member of answers the same `404
  chat_not_found` as one that does not exist, whatever its organisation. A user id of another organisation
  (team members, direct message) is `404 chat_not_found` too.
- Creating a team is open to every member. Renaming a team, changing its members or deleting it needs to be its
  creator, and in it (out of it, they cannot put themselves back), or to have the `admin` role in the organisation: `403 { "error": "Team creator or organisation admin
  required", "code": "chat_team_manager_required" }` otherwise. Listing every team ([chat.teams](#chatteams))
  needs the `admin` role: `403 { "error": "Organisation admin required", "code": "chat_admin_required" }`. The instance admin routes (`/api/admin/chat/*`) need `is_admin`.
- Personal API tokens reach no chat route (none is in the allowlist, specs/api/api-tokens.md), except
  [chat.webhookIngress](#chatwebhookingress), which a token does not authenticate: its URL does.
- Files, reactions, search and the GIF proxy follow the same rules: every query is bounded by the caller's
  organisation and membership, read on each request; what is not theirs is `404 chat_not_found`.
- Chat is a module of its own (`apps/api/src/chat/`): it never calls the mail engine, and the engine never calls
  it. A chat error answers the chat request and goes no further.
- Removing a user from an organisation removes them from its conversations (their messages stay, with their
  name). Deleting the user keeps their messages with `authorId: null`. Deleting an organisation deletes
  everything of it.

## Shapes

- `ChatOrg`: `{ id, name }`.
- `ChatMember`: `{ id, username, displayName: string | null, role: "admin" | "member", online: boolean, customStatus:
  ChatCustomStatus | null, jobTitle: string | null }` (status and title: [chat-profile.md](chat-profile.md#shapes)).
  `online`: the user holds an open `/ws` socket on this process and does not appear offline
  ([chat-presence.md](chat-presence.md)). Since v2.1 also `photoUrl: string | null` (the member's chat photo,
  as [chat.profiles](chat-profile.md#chatprofiles) gives it) and `status: "online" | "away" | "dnd" | "offline"`
  (what they show, as [chat.presence](chat-presence.md#chatpresence) gives it; `online` is `status !==
  "offline"`): the lists and the direct message's `peer` need no other call. Both are optional in the contract
  for older servers; this server always sets them. Since v2.6 `external: true` for an [external
person](#external-people), whose `role` is `member`; left out otherwise, and always for a caller who is external.
- `ChatConversation`: `{ id, kind: "team" | "direct", name, peer: ChatMember | null, unread, mentioned,
  lastMessageAt: ISO | null, lastReadSeq, lastMessage: ChatLastMessage | null, createdBy: uuid | null,
  notifications: "all" | "computer" | "phone" | "none", hidden: boolean, hasNew: boolean, isNew: boolean }`; the last four are the
  caller's own ([Mute and hide](#mute-and-hide), since v2.6; [New channels](#new-channels), optional in the contract for older
  servers). `name` is the team's name, or
  for a direct message the other member's display name (else username); `peer` is that member (null for a team).
  `lastMessage` is null while the conversation has no message. `createdBy` is a team's creator (null for a direct
  message, or once that user is deleted): with `chat.me`'s `role`, it tells a client whether the caller may manage
  the team.
- `ChatLastMessage`: `{ seq, authorId: uuid | null, authorName, excerpt, createdAt }`. `authorName` is the
  author's name as stored on the message (a webhook's name for a webhook). `excerpt`: the text on one line
  (white space runs become one space), cut to 140 characters on a grapheme boundary with `…`; a message with no
  text says its first file, `📎 <filename>` (an image GIF file or a message that is only a GIF link: `GIF`), with
  ` (+N)` when more files follow. In a [posts channel](#posts-channels) the text is said without its Markdown marks. Read in the same query as the list (no query per conversation).
- `ChatMessage`: `{ id, seq, conversationId, authorId: uuid | null, authorName, webhookId: uuid | null,
  webhook: boolean, text, card: ChatCard | null, mentions: uuid[], createdAt, attachments: ChatAttachment[],
  reactions: ChatReaction[], gifs: ChatGifLink[], editedAt: ISO | null, deletedAt: ISO | null }`. `editedAt`: when
  the author last changed the text ([chat.editMessage](#chateditmessage)); `deletedAt`: when the author deleted it
  ([chat.deleteMessage](#chatdeletemessage)). A deleted message keeps its place (`id`, `seq`, `conversationId`,
  author, `createdAt`, `editedAt`) with an empty `text` and no `attachments`, `reactions`, `mentions`, `gifs` or
  `card`: the apps show it as « Message supprimé ». Both fields are v2.1 (optional in the contract for older
  servers; always set here).
- `ChatMessage.previews: ChatLinkPreview[]` (v2.6, optional in the contract for older servers; always set here): the
  previews of its links ([Link previews](#link-previews)), up to 3, in the order of the links; empty on a deleted
  message.
- `ChatMessage.replyTo: ChatReplyTo | null` (v2.7, optional in the contract for older servers; always set here): the
  message it answers ([Replies](#replies)); null for a message that answers none and for a deleted one.
- `ChatReplyTo`: `{ id, seq, authorId: uuid | null, authorName, botId: uuid | null, excerpt, attachment: "file" |
  "voice" | null, deleted: boolean }`.
- `ChatLinkPreview`: `{ id, url, siteName, title, description: string | null, video: boolean, image: { src, width,
  height, large } | null }`. Every text is plain text written by a stranger: show it as text, never as HTML or
  Markdown. `url` is what the card opens. `image.src` is [chat.previewImage](#chatpreviewimage)'s path, `width` and
  `height` its size in pixels (so its place is known before it loads), `large` whether it is shown across the card
  (a video, or at least 500 pixels wide and 1.3 times wider than high) or as a small thumbnail. A video's picture is
  meant to be cropped to 16:9.
- `ChatAttachment`: `{ id, filename, contentType, size, width: number | null, height: number | null, inline:
  boolean, url }`. `url` is [chat.getAttachment](#chatgetattachment)'s path. `inline` is true for a PNG, JPEG,
  GIF or WebP recognized by its first bytes (then `contentType` is that type, and `width`/`height` its size in
  pixels when readable): the web shows it, a GIF animated. Any other file is a download (`inline: false`,
  `width`/`height` null). Since v2.2 also `voice: ChatVoice | null`, set for a voice note
  ([chat-voice.md](chat-voice.md)), null for every other file.
- `ChatReaction`: `{ emoji, count, me, users: { userId, name }[] }`: how many members put this emoji on the
  message, whether the caller is one of them, and the first 10 of them in the order they put it (`name`: their
  display name now, else username), for the tooltip « Claire, Julien et 3 autres » (`count - users.length`
  more). In the order the emoji was first put on the message. `users` is v2.1 (optional in the contract for
  older servers; always set here). A member who left the organisation is still named (their account's name).
- `ChatGifLink`: `{ url, src }`: a GIF link of a known host in the text (`url` as written) and the path that
  shows it through the server ([chat.gifMedia](#chatgifmedia)).
- `ChatGif`: `{ id, title, url, src, previewSrc, width, height }`: a result of [chat.gifSearch](#chatgifsearch).
- `ChatCard`: `{ title: string | null, status: "ok" | "warn" | "bad" | null, fields: { label, value }[] }`.
- `ChatTeam`: `{ id, name, memberIds: uuid[], createdBy: uuid | null }`.
- `ChatWebhook`: `{ id, name, createdAt, lastUsedAt: ISO | null, createdBy: string | null, mine: boolean }` (the creator's
  display name or username).

Every route below needs a session (`401` otherwise) unless it says `auth: none`, and the writes need
`X-Requested-With` like every write.

## chat.me

`GET /api/chat/me`. 200 `{ "org": ChatOrg | null, "role": "admin" | "member" | null, "userId", "unreadTotal": number, "calendarDnd": boolean, "features": {
"gifs": boolean, "maxAttachmentBytes": number } }`. Never a 404: this is how the web decides whether to show the
chat. `features.gifs` is true when GIF search is set up on the server (a Giphy key saved by an admin, else `GIPHY_API_KEY`), and follows a change without a restart;
`maxAttachmentBytes` is the largest file ([Files](#files)); `voiceTranscription` (v2.2) is true when voice notes
get a transcription ([chat-voice.md](chat-voice.md#the-transcription-service)); `createChannels` (v2.6) is true when the
caller may create teams and voice rooms (absent from an older server: they may). `unreadTotal`: the sum of `unread` over the
conversations [chat.conversations](#chatconversations) lists (0 for a muted or hidden one; a direct message whose other member left the
organisation is not counted, as it is not listed), read in one query; 0 outside an organisation. It is not in any WebSocket event:
on a `chat` event `message`, `read` or `delete`, the apps read `chat.me` again (or add up the conversations they
hold). `calendarDnd` (v2.1): the caller's [presence setting](chat-presence.md#chatpresencesettings) of the same
name (true when never set), for the menu without a chat.presenceSettings call.

## chat.members

`GET /api/chat/members`. 200 `{ "members": ChatMember[] }`: every member of the caller's organisation, the
caller included, sorted by display name then username. Each `ChatMember` carries `avatarColor` (the user's palette
index, [auth.md#avatar-colour](auth.md#avatar-colour)); `ChatConversation.peer` and `chatAdmin.listMembers` do too.
The external people are in it for a member; an external caller gets the people they [know](#external-people).

## chat.conversations

`GET /api/chat/conversations`. 200 `{ "conversations": ChatConversation[] }`: the conversations the caller is a
member of. Teams first, by name; then direct messages, the most recent first.

## chat.teams

`GET /api/chat/teams`. Organisation admin. 200 `{ "teams": ChatTeam[] }`: every team of the organisation with
its members, by name, whether the admin is in it or not. No message is ever read here.

## chat.createTeam

`POST /api/chat/teams`. Any member of the organisation. Body `{ "name": string (1 to 80 characters, trimmed, a leading `#`
dropped), "memberIds": uuid[] (0 to 500), "posts"?: boolean }`. `posts: true` makes the team a [posts channel](#posts-channels). Every id must be a member of the organisation (`404
chat_not_found` otherwise). A team with the same name (case-insensitive) answers `409 { "error": "A team with
this name already exists", "code": "chat_team_exists" }`. The caller and the
[organisation admins](#organisation-admins) are always members of the new team (added when left out). The caller is the team's creator (`createdBy`). An [external person](#external-people) among `memberIds` needs an organisation admin
(`403 chat_admin_required`), here and in chat.updateTeam unless they are already in the team.

201 `{ "team": ChatTeam }`. Each member is sent a `chat` event `conversations`.

## chat.updateTeam

`PATCH /api/chat/teams/:id`. The team's creator, while in it, or an organisation admin. Body `{ "name"?: string, "memberIds"?: uuid[], "posts"?: boolean }`, same rules (`posts` switches the channel; its messages stay).
`memberIds` replaces the member list: who leaves keeps nothing of the conversation (no history, no unread); who joins sees the
history, already read, and a [new channel](#new-channels). A list that takes an [organisation admin](#organisation-admins) out is `409 chat_admin_stays`.

200 `{ "team": ChatTeam }`. Members before and after get a `conversations` event.

## chat.deleteTeam

`DELETE /api/chat/teams/:id`. The team's creator, while in it, or an organisation admin. Deletes the team, its messages and webhooks. 200
`{ "ok": true }`; its members get a `conversations` event.

## chat.leaveTeam

`POST /api/chat/teams/:id/leave`. The caller leaves a team they are in, its creator too (the organisation admins then manage
it). As when someone takes them out: nothing of the conversation is left to them, their webhooks in it stop posting, and
only someone in the team can put them back. An [organisation admin](#organisation-admins) stays in every team: `409 chat_admin_stays`. Nobody
leaves the bot channel: `409 chat_bot_channel_stays` (it can be muted). A team the caller is not in, or a direct message, is
`404 chat_not_found`.

200 `{ "ok": true }`. The members before get a `conversations` event, the caller too.

## chat.deleteDirect

`DELETE /api/chat/directs/:id`. The caller deletes a direct message **for themselves**: the other person keeps theirs, whole,
and is not told. What was in it is no longer in [chat.messages](#chatmessages), [chat.search](#chatsearch), the counts nor
the last message, for the caller, on every device, and does not come back. The conversation leaves
[chat.conversations](#chatconversations), the hidden ones too, until the next message in it or until the caller opens it
again ([chat.openDirect](#chatopendirect)): it then holds only what came after. A team is `404 chat_not_found`.

200 `{ "ok": true }`. The caller's own sockets get a `conversations` event, and the notifications of the conversation leave
their phones.

Storage: `chat_conversation_members.cleared_seq` (migration `0114_chat_cleared`), the last message the member no longer sees,
0 by default. It is in the [backups](admin.md#backup-team-chat).

## chat.openDirect

`POST /api/chat/directs`. Body `{ "userId": uuid }`, a member of the organisation other than the caller (the
caller's own id is `400 { "error": "Cannot open a conversation with yourself" }`). Returns the direct message of
the pair, creating it the first time (both become members; both get a `conversations` event). While it has no
message, only the person who opened it last has it in [chat.conversations](#chatconversations): the other finds it with
the first message, never empty.

200 `{ "conversation": ChatConversation }`.

## chat.conversationMembers

`GET /api/chat/conversations/:id/members`. 200 `{ "members": ChatMember[] }`.

## chat.messages

`GET /api/chat/conversations/:id/messages?before=<seq>&limit=50`. `before`: digits (default: from the newest);
`limit`: 1 to 100, default 50. 200 `{ "messages": ChatMessage[], "hasMore": boolean, "hasBefore": boolean,
"hasAfter": boolean }`, oldest first, the `limit` messages just before `before`. `hasMore` (v2) and `hasBefore`
say whether older ones exist, `hasAfter` whether newer ones do.

v2.1, to open a search result in its place: `?around=<seq>` gives the page centred on `seq` (the message at
`seq` when it is of this conversation, `ceil(limit / 2)` messages up to it and `floor(limit / 2)` after it, fewer
on a side that has fewer), and `?after=<seq>` the `limit` messages just after `seq` (scrolling down from there).
At most one of `before`, `after` and `around`, else `400`. Members only, like every route of a conversation (`404
chat_not_found` otherwise); a `seq` of another conversation only positions the page. Deleted messages are in
the pages, as deleted.

## chat.send

`POST /api/chat/conversations/:id/messages`. Body `{ "text"?: string, "attachmentIds"?: uuid[], "replyTo"?: uuid }`. `text`: up to
4000 characters once trimmed, may be empty or left out when `attachmentIds` names a file; `400 { "error":
"Invalid body: text: ..." }` otherwise. `attachmentIds` (0 to 10): files the caller uploaded to this
conversation ([chat.uploadAttachment](#chatuploadattachment)) and has not sent yet; any other id (another
conversation, another uploader, already sent, unknown) is `400 { "error": "Unknown attachment", "code":
"chat_attachment_invalid" }` and nothing is stored. 201 `{ "message": ChatMessage }`, its files in the order
given. The sender's read
mark moves to it. Each member gets a `chat` event `message`.
In a direct message whose other member left the organisation, `409 { "error": "The other person is no longer in
this conversation", "code": "chat_direct_closed" }` and nothing is stored.
`replyTo` (v2.7): the id of the message it answers ([Replies](#replies)).

## Replies

In an ordinary conversation (a team, a direct message, the bot channel) a message may answer another one: `replyTo` of
[chat.send](#chatsend) is its id. It must be a message of the same conversation, else `400 chat_reply_to_invalid`
(another conversation and an unknown id answer the same); in a [posts channel](#posts-channels) it is `400
chat_reply_in_posts`: there `parentId` says which post is answered. Nothing is stored in both cases. Who may send may
answer, an [external person](#external-people) included. An answer to a deleted message is accepted: it was deleted
while the answer was written.

What is answered comes back in `ChatMessage.replyTo`, in every list and event, read from the original each time and
never copied: `excerpt` is the start of its text on one line (140 characters, as `ChatLastMessage.excerpt`; `GIF` for a
GIF link; the title of a card without text). It is empty when the original has no text, and `attachment` then says what
to name: a voice note or a file. A deleted original is `deleted: true` with nothing of its content, whatever remained in
its row. `seq` opens it in its place (`chat.messages?around=<seq>`). When the original is edited or deleted, the `edit`
or `delete` event of the original has a `quote: ChatReplyTo`: put it as the `replyTo` of every message at hand whose
`replyTo.id` is `quote.id`. The replies themselves get no event.

The author of the original is told as if the reply named them: they are in its `mentions` (the push says `mention`, goes
through the quiet hours and the quiet bot channel, and the conversation is `mentioned`), not when they answer
themselves, left the conversation, muted it, or deleted the original. An edit of the reply keeps them.

Older apps wrote the quote in the text, `> Name: first line`, a blank line, then the answer. Such a text is kept as it
is; outside posts channels the clients show it like a reply (`splitLegacyChatQuote` of the contract), with a way to the
original when they find it among the messages they have, and the excerpts leave the quote out. An app that knows nothing
of `replyTo` shows a reply as an ordinary message.

Storage: `chat_message_replies` (0099: `message_id` primary key, `reply_to`, both to `chat_messages` ON DELETE CASCADE,
the org and conversation like every chat table), one row per reply; the row goes when the reply is deleted.

## Posts channels

A team with `posts: true` (`ChatConversation.posts`, `ChatTeam.posts`, migration 0084) is a posts channel, like a forum
channel: its main view is a list of posts. A post is a message with an optional `title` (1 to 200 characters) and no
`parentId`; its `text` is Markdown. A reply is a message whose `parentId` is a post of the same channel; replies are
Markdown too. Both travel in the ordinary `chat` events and in [chat.messages](#chatmessages), so a client that knows
nothing of posts shows them as plain messages (the title is not in `text`; the last-message excerpt of the conversation
uses the title). A post sent without a title (an old client, a webhook) is listed by the start of its text. A deleted
post (chat.deleteMessage) loses its title; it stays in the list as deleted only while it has a reply that is not
deleted, else it leaves the list (it can still be opened by its id, shown as deleted).

`ChatConversation.postsSince` is when the team became a posts channel (`chat_posts_channels.created_at`). A message
written before that is listed as a post but stays an ordinary message for the rights: its author only edits it, and of
the managers only the organisation admins delete it. Switching a channel to posts gives nobody a right on what others
had already written there.

### Where the list opens

The clients turn the server's order: the newest post is at the bottom, next to the field, like messages. Entering a posts
channel (from the list, another conversation, a notification, its own row while it is open, a reload) shows its newest
post, whole. The place the reader had in the list is found again only when a post opened from it closes; not when that
post has just been published there, which is then the newest. On the web an ordinary conversation comes back
where it was left, as before. A new post is followed when the reader is at the end of the list; higher up nothing moves
and an arrow leads to it.

### The title of a post

One rule for the list and the open post, computed on the server so that every client shows the same. A post is
named by, in this order: its title; the title a webhook gave (its card's: in a posts channel the ingress stores it
as the post's title too, a post made earlier is read from its card); the first non-empty line of its text without
Markdown (heading, list, quote and rule signs, emphasis and code marks, link targets and tags go; fenced code is
skipped), cut on a word at about 80 characters with `…`; the name of its first file when it is only files. Never
« Sans titre » while there is text. A deleted post has no name. The preview is one plain line of what follows the
name (the rest of a cut line, then the following lines, about 140 characters), never repeating the name.

### chat.send in a posts channel

`title` starts a post, `parentId` answers one (the post must be a post of this channel: `400 chat_post_invalid`; a
reply has no title: `400 chat_reply_title`; replies to replies are not posts: `400 chat_post_invalid`). In a channel
that is not a posts channel both are `400 { "code": "chat_not_posts" }` and nothing is stored.

## chat.posts

`GET /api/chat/conversations/:id/posts?before=<ISO date>&limit=<1..50, default 30>`. The posts of a posts channel
(`400 chat_not_posts` otherwise), the newest activity first (the newest reply, else the post). `before` is the
`lastActivityAt` of the last post of the previous page. 200 `{ "posts": ChatPostSummary[], "hasMore": boolean }`,
a summary being `{ id, title | null, authorId, authorName, createdAt, lastActivityAt, replyCount (replies not
deleted), fileCount (the files of the post and of its replies, together), excerpt, deleted, webhookId }`. A deleted post with no live reply is not listed (and does not count for `before` and
`hasMore`); one with live replies is, with `deleted: true`. A client offers the delete tool on a row to the post's
author (`authorId` is the caller), to a manager (the team's `createdBy` or an organisation admin, as for
[chat.deleteTeam](#chatdeleteteam); the web reads `chat.me` `role` and the conversation's `createdBy`) and, for a
post made by a webhook (`webhookId`), to the person who made it (`mine` in [chat.webhooks](#chatwebhooks)). The
summary also carries `webhookId` (null when a person wrote the post) and, optional in the contract for older
servers, three fields for the list: `heading` ([the title of a post](#the-title-of-a-post), null when deleted),
`preview` (one plain line, `""` when nothing follows) and `status` (the card's `ok`, `warn` or `bad`, else null).
`title` (null when there is none) and `excerpt` stay as they were: `excerpt` is the start of the text without its
Markdown marks (a link is its words), on one line; `title` is as written, and the web shows it without marks too.

## chat.post

`GET /api/chat/conversations/:id/posts/:postId`. 200 `{ "post": ChatMessage, "replies": ChatMessage[], "heading": string | null, "bodyStart": number }`, the replies
oldest first (up to 500). `heading` is the post's name ([the title of a post](#the-title-of-a-post)); `bodyStart`
is where `post.text` goes on when the heading is its first line (the client leaves the line out), 0 otherwise. A message that is not a post of a conversation of the caller is `404 chat_not_found`.

## chat.editMessage

`PATCH /api/chat/conversations/:id/messages/:messageId`. Body `{ "text": string, "title"?: string,
"expectedEditedAt"?: string | null }`. The text is up to 4000 characters once trimmed, surrounding blank lines go.
`title`, 1 to 200 characters, renames a post of a posts channel and is `400 { "code": "chat_not_posts" }` on any other
message, a reply included; left out, the title stays, and changing only the title sets `editedAt` too.

Who may (one rule, `mayEditChatMessage` of the contract, which the web app also uses to show its pencil):

- the author of a message, anywhere (an external person included);
- in a posts channel, every member of the organisation who is in the channel, for any post, a webhook's or a bot's
  included; an external person only for their own, and everybody only for their own among the messages older than
  `postsSince` ([Posts channels](#posts-channels));
- the replies of a post: their author, and the administrators of the organisation who are in the channel;
- an ordinary channel or a direct message: the author only, an administrator too.
  Anyone else: `403 { "code": "chat_not_author" }` (`chat_message_webhook` for a webhook's message). A webhook's card is
  never changed: its title (a real title overrides the card's in the list) and its text are. A webhook's message with
  a card may have an empty text. A deleted message is `409 { "code": "chat_message_deleted" }`. An empty text is allowed
  only when the message carries files or a card, else `400 { "code": "chat_message_empty" }`.

`expectedEditedAt` is the `editedAt` the editor opened (`null`: never edited). When the message was changed since, the
answer is `409 { "code": "chat_edit_conflict" }` and nothing is written; left out (older apps) there is no check.

Files, reactions, `seq`, `createdAt` and the author do not change. When the editor is the author the mentions are
found again in the new text (a new mention marks the conversation `mentioned` for that member while unread; no push is
sent for an edit); when somebody else edits, the mentions stay as they were and nobody is told again. The message then
has `editedBy: { id, name }` (the last editor, when not the author; `null` once the author edits again). The same
text and title change nothing (no `editedAt`, no event). 200 `{ "message": ChatMessage }` with `editedAt` set; every
member gets a `chat` event `edit`. The previous text is not kept. A message of another conversation, or a
conversation the caller is not a member of, is `404 chat_not_found`. Allowed in a direct message whose other member
left. Storage: `chat_message_edits.edited_by` (0098, optional).

## chat.deleteMessage

`DELETE /api/chat/conversations/:id/messages/:messageId`. Who may, decided in the transaction from the message's row
(the caller must be a member of the conversation, else `404`):

- A person's message: its author. In a posts channel (never the bot channel) also a manager, the team's creator or an
  organisation admin (as for [chat.deleteTeam](#chatdeleteteam)), who may delete any post or reply, and who deletes a
  post's replies with it in the same transaction, with one `delete` event per message really deleted; the creator
  who is no organisation admin not for what is older than `postsSince`. An author who
  is not a manager deletes their own post or reply only: the replies of others stay. In an ordinary channel or a
  direct message a manager has no such right.
- A webhook's message, in any team conversation (a posts channel or an ordinary one): a manager of the team, or the
  person who made that webhook (`chat_messages.webhook_id` to `chat_webhooks.created_by`), as long as the webhook
  exists (revoked, the link is gone and only a manager may). In a posts channel a manager takes the replies of a
  post with it; the creator, if no manager, takes that one message only. Everyone else: `403
  chat_message_webhook`. A webhook's message is still never editable.
- Anyone else: `403 chat_not_author`.
  The bot channel and direct messages keep the author-only rule. Soft delete: the message keeps its place and becomes a deleted message
  ([Shapes](#shapes)): its text and mentions are emptied, its files are removed from storage (their URLs answer
  404), its reactions are dropped. Deleting a deleted message changes nothing. 200 `{ "message": ChatMessage }`
  (the deleted message); every member gets a `chat` event `delete` (none when it was already deleted).

What stays coherent: a deleted message is not counted in `unread` nor `unreadTotal`, never makes a conversation
`mentioned`, is never found by [chat.search](#chatsearch) (its text is gone), and `lastMessage` of a conversation is
its newest message that is not deleted (null when all are). An edited message is searched and excerpted by its
new text. `lastMessageAt` does not move.

Storage: `chat_messages` (0074) gets no column. Its `body` and `mentions` are updated in place, and when the
message was edited or deleted is kept in a new table, `chat_message_edits` (0078_chat_v21: `message_id` primary
key and foreign key to `chat_messages` ON DELETE CASCADE, the org and conversation like every chat table,
`edited_at` and `deleted_at`), one row per message ever edited or deleted. Reading a page joins it by
`message_id` (one query per page); counting unread messages excludes the rows with `deleted_at`.

## chat.markRead

`POST /api/chat/conversations/:id/read`. Body `{ "seq": string (digits) }`. Moves the caller's read mark
forward to `seq` (never back, never past the last message). 200 `{ "ok": true }`; the caller's other tabs get a
`chat` event `read`. It opens the conversation ([New channels](#new-channels)), also one without a message: `seq` is then
`"0"`.

## chat.markUnread

`POST /api/chat/conversations/:id/unread`. Puts the caller's read mark back just before the last message that counts as unread
for them (someone else's, not deleted; in the bot channel, one that mentions them): the conversation has something unread
again, as in a mail list. Nothing changes when there is no such message, or when it is unread already. 200 `{ "ok": true
}`; the caller's own sockets get a `conversations` event, and nobody else is told. The mark goes forward again with
chat.markRead: a client closes the conversation before it asks, or it would be read at once.

## New channels

Whoever is put in a team by someone else finds everything read, so nothing in the counts says that the team is there.
`ChatConversation.isNew` does, until they open it: the apps show a dot, never a number. It is in no `unread`, no
`unreadTotal`, no badge of an app icon, and sends no push.

- **Who.** Whoever chat.createTeam or chat.updateTeam puts in, an [external person](#external-people) too, but for the
  one who makes the change. So also an [organisation admin](#organisation-admins) who is in a new team made by someone else,
  named in `memberIds` or not. Taken out and put back, it is new again.
- **Who not.** Nobody put them there, the server did: someone who becomes an organisation admin (none of the teams they
  enter is new), someone who joins the organisation or is in it when its bot channel is made. A direct message is never new
  (it is listed to the other person with its first message, which is unread), and a voice room has no such mark.
- **Muted or hidden** ([Mute and hide](#mute-and-hide)), by the member's default too: `isNew` is false. The mark is kept,
  and is there again if they turn it back on without having opened it.
- **Opening it** is reading it or writing in it: chat.markRead, chat.messages, chat.posts, chat.post or chat.send. An app
  that knows nothing of the mark clears it too: it reads the messages when it shows the channel, and says chat.markRead only
  when one is unread. An app that knows it calls chat.markRead when it opens a channel with `isNew`, as it may show
  messages it kept without reading them again.
- **Events.** Who is put in gets `conversations`, like every member. Once opened, the member's own sockets get
  `conversations`, once: read the list again.

Storage: `chat_conversation_members.unopened` (migration `0112_chat_unopened`), false by default. False is what the members
of before have, and those an older server adds while it still runs beside this one: they get no mark. Opened through
such a server, a channel stays new until it is opened again through this one. The mark is in the
[backups](admin.md#backup-team-chat); an older backup, without it, brings back nothing as new. It goes with the membership.

A client marks read only what someone can have seen: not in a hidden browser tab or a window without the focus, not with
the app in the background, on another of its tabs or under its lock screen, and, while a post is open, not the other posts
of its channel (they are read when the list is back). The marks follow as soon as the conversation is looked at again.

Nor does it mark a conversation whose last message it has not loaded: it reads the newest messages first. The iPhone app
does so on each return to the front, since the events of its absence are not replayed, and leaves the notifications of the
conversation alone until then. A mark that failed is tried again: the web app does it when the page is looked at again, when
`/ws` is back, and on a timer that starts at 5 s and doubles up to 1 min (not after a final answer such as `404`).

## Mute and hide

Since v2.6, migration `0095_chat_mute` (new tables only). What a member chose for one conversation: theirs alone, on every
device, told to nobody else. No choice means `"hidden": false` and their default for the whole chat, the preference
`chatNotifications` ([auth.md](auth.md#authpatchpreferences)), `all` until they change it (migration
`0101_notification_places`).

- **The default.** `notifications` is always what applies: the choice, else the default. Choosing what the default is
  makes no choice: the conversation follows the default from then on. Any other value is an exception that a change of
  the default leaves alone, `all` included. A conversation muted by the default is muted like any other.
- `notifications`: where a new message notifies them. `all`; `computer`: the browsers only (their Web Push, the
  notification and the sound the page makes of it); `phone`: the native apps only; `none`: nowhere, the conversation is
  muted. A browser counts as a computer wherever it runs, the web app installed on a phone included: a subscription does
  not say what it is on.
- `hidden`: it is off the member's list. They stay a member, can read it and write in it, and nobody is told. It
  notifies nowhere, whatever `notifications` says. A hidden **direct message** is shown again (`hidden: false`, to
  both) by the next message in it, which notifies as usual, and to whoever opens it with [chat.openDirect](#chatopendirect).
  A hidden **team** stays hidden until the member shows it.
- **Muted means muted.** A mention does not get through `none` nor `hidden`, nor reaches the kind of device left out
  (unlike [quiet hours](#push-notifications), which let a mention through).
- **Badges.** While a conversation is muted or hidden its `unread` is 0 and `mentioned` false in
  [chat.conversations](#chatconversations), and [chat.me](#chatme)'s `unreadTotal` leaves it out, so that every badge is
  right in an app that knows nothing of these choices. `hasNew: true` then says that something is unread in it
  (`false` otherwise, and always for a conversation that is neither). `lastReadSeq` moves as usual. With `computer` or
  `phone` the counts stay.
- The choice hangs on the membership: leaving the conversation, being taken out of it or leaving the organisation
  clears it.
- The bot channel is a team like another: `none` silences the mentions too. The web offers to mute it, not to hide it.
- An [external person](#external-people) has the same choices for the conversations they are in, and only those.
- **Voice rooms** notify nobody: they are only hidden ([chat.setRoomSettings](chat-rooms.md#chatsetroomsettings)).

On the web: the menu of a row (a right click, the menu key, Shift+F10, or its « … »). A muted conversation is grey,
with a bell struck through and a dot when `hasNew`. What is hidden is under « Salons masqués (n) » at the foot of the
list, each with « Afficher ».

## chat.setConversationSettings

`PATCH /api/chat/conversations/:id/settings`. Body `{ "notifications"?: "all" | "computer" | "phone" | "none",
"hidden"?: boolean }`; what is left out stays as it is. 200 `{ "settings": { "notifications", "hidden" } }`, the choices
as now stored. A conversation the caller is not in is `404 chat_not_found`, and nothing is stored. Sends the `chat`
event `conversations` to the caller's own sockets.

## Files

A file is uploaded first ([chat.uploadAttachment](#chatuploadattachment)), then sent with a message
([chat.send](#chatsend), `attachmentIds`). Until it is sent only its uploader sees it, and may delete it
([chat.deleteAttachment](#chatdeleteattachment)); a file never sent is deleted 24 hours after its upload. A sent
file stays with its message (deleting the team deletes it; its uploader leaving or being deleted does not).

- Largest file: `CHAT_ATTACHMENT_MAX_BYTES` bytes (default 26214400, 25 MB; at most 104857600).
- Unsent files of one user: at most 4 times that in all, else `413` with `code: "chat_attachment_storage_full"`.
- 60 uploads per user per minute, else `429 { "error": "Too many uploads. Try again in a minute.", "code":
  "rate_limited" }` with `Retry-After`.
- The type is read from the first bytes, never trusted from the client: a PNG, JPEG, GIF or WebP is stored as
  that type with its size in pixels (`inline: true`). Anything else keeps the declared type (`application/
  octet-stream` when it is not a plain `type/subtype`) and is served as a download only; a type a browser would
  run or apply (HTML, XML, SVG, JavaScript, CSS, ...) is served as `application/octet-stream`.
- Files are stored in Postgres (`chat_attachments`), like the compose uploads (`mail_attachment_uploads`).
- After a restore from a [backup](admin.md#backup-team-chat) made without the files, a file is `missing: true` in
  `ChatAttachment` (absent otherwise): its name, type and size are known, its bytes are not here. It is never `inline`,
  its download answers `404 { "error", "code": "chat_file_missing" }`, and it does not count in what the organisation keeps.

- An organisation keeps at most a number of gigabytes of files, sent and unsent ones together: 20, or what the
  instance admin sets with [chatAdmin.setFiles](#chatadminsetfiles). Past it a new file is refused; the ones already
  there stay, whatever the new number.
- Uploads are held in memory until stored, so the bytes on their way are bounded by the memory of the server (its
  container's limit when there is one): an eighth of it, from 128 to 512 MiB; one person has a third of that, at least
  what 5 files of 25 MiB take, and 10 files at once. The next ones wait, their body unread; after 8 s the answer is `503
  chat_upload_busy` with `Retry-After: 0`: the client sends the file again, and that try waits in turn. An upload that
  sends nothing for 45 s is `408 chat_upload_stalled`.
- 8 downloads at once per person, 64 in all. The next ones wait; after 10 s one more is served all the same while fewer
  than 32 are on their way in all. Past 500 waiting ones of a person the answer is 429. A download is read from the
  database in slices of 1 MiB, each once the one before has left; a client that takes nothing for 180 s is cut off.

## Limits

Per person, on all their devices together; past one of them `429 { "error": "Too many requests", "code":
"rate_limited" }` with `Retry-After`. An external person has the second number.

| What                                                                                  | Limit                               |
| ------------------------------------------------------------------------------------- | ----------------------------------- |
| [chat.send](#chatsend)                                                                | 120 (60) a minute                   |
| edits, deletions and removed previews of messages, [chat.updateTeam](#chatupdateteam) | 120 (60) a minute                   |
| reactions put or taken off                                                            | 240 (120) a minute                  |
| [chat.openDirect](#chatopendirect); of which direct messages that did not exist       | 120 (60) a minute; 100 (30) an hour |
| [chat.createTeam](#chatcreateteam)                                                    | 60 an hour                          |
| [chat.createWebhook](#chatcreatewebhook), deleted ones included                       | 60 an hour                          |
| [chat.getAttachment](#chatgetattachment)                                              | 1200 (600) a minute                 |

The bots ([chat-bots.md](chat-bots.md)) and the incoming webhooks ([below](#chatwebhookingress)) have their own.

## chat.uploadAttachment

`POST /api/chat/conversations/:id/attachments`. The raw file is the body, its type in `Content-Type`, its name in
`X-Filename` (`encodeURIComponent`, at most 200 characters decoded, no `/`, `\` or control character: `400 {
"error": "Invalid attachment filename" }`). An empty body is `415 { "error": "The file is empty" }`; a larger
one than the limit `413 { "error": "File too large", "code": "chat_attachment_too_large", "maxBytes" }` (the body
is not read past the limit). An organisation without room left is `413 { "error", "code": "chat_files_full",
"maxBytes" }`. In a direct message whose other member left, `409 chat_direct_closed`.

201 `{ "attachment": ChatAttachment }`.

## chat.deleteAttachment

`DELETE /api/chat/conversations/:id/attachments/:attachmentId`. Deletes a file the caller uploaded and has not
sent. 200 `{ "ok": true }`; a sent file, someone else's or an unknown one is `404 chat_not_found`.

## chat.getAttachment

`GET /api/chat/conversations/:id/attachments/:attachmentId`. The file's bytes, for a member of the conversation
(and, while unsent, for its uploader only); anyone else gets `404 chat_not_found`, as for an unknown id.

- An `inline` image is served under its sniffed type with `Content-Disposition: inline; filename=...`.
- Any other file: `Content-Disposition: attachment; filename=...` and the type above, never shown in the page.
- Always `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`,
  `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, max-age=86400`.

## chat.getAttachmentThumbnail

`GET /api/chat/conversations/:id/attachments/:attachmentId/thumbnail`. A photo at the size the thread shows it, for
whoever may read the file; anyone else gets the same `404 chat_not_found`.

- 200: a JPEG whose longest side is 640 pixels, turned as its EXIF orientation says, with the colour profile of the
  original. Kept by the server and, for a day, by the browser. Same headers as `chat.getAttachment`.
- 302 to `chat.getAttachment` when the file itself does as well or there is no thumbnail of it: not a JPEG (a PNG may be
  transparent, a GIF moves), under 200 KB, no larger than 640 pixels, over 20 MB or 24 megapixels, unreadable, or not
  made within a quarter of a second (it is then ready for the next reader), and for a photo in grey or in four colours. `Cache-Control: no-store`.
- 429 `rate_limited`: a thumbnail served or made counts as a file read (`downloads`, as for `chat.getAttachment`).

## Reactions

A member of the conversation puts an emoji on a message, or takes theirs off. One emoji is one grapheme of
emoji characters (modifiers, joiners, keycaps and flags included, at most 32 UTF-16 units; anything else is
`400`). A user may put up to 20 different emoji on one message, and a message carries up to 50 different emoji:
past that `409 { "error": "Too many reactions", "code": "chat_reaction_limit" }`. Reactions go with their user
(deleted user); a member who leaves the conversation keeps theirs on the messages. Every member of the
conversation gets a `chat` event `reaction` with the message's reactions as they see them.

## chat.addReaction

`PUT /api/chat/conversations/:id/messages/:messageId/reactions/:emoji` (`emoji` URL-encoded). Idempotent: putting
an emoji already there changes nothing (and sends no event). 200 `{ "reactions": ChatReaction[] }`. A message
not of this conversation is `404 chat_not_found`.

## chat.removeReaction

`DELETE /api/chat/conversations/:id/messages/:messageId/reactions/:emoji`. Takes the caller's emoji off; none
there is fine. 200 `{ "reactions": ChatReaction[] }`.

## chat.search

`GET /api/chat/search?q=<text>&conversationId=<uuid>&before=<seq>&limit=20`. Finds the messages whose text holds
`q` (2 to 200 characters once trimmed, case-insensitive substring; `%`, `_` and `\` are plain characters) in the
conversations the caller is a member of now, or in one of them (`conversationId`: one they are not a member of
is `404 chat_not_found`). Newest first; `before` pages to older ones, `limit` 1 to 50 (default 20). 200 `{
"messages": ChatMessage[], "hasMore": boolean }`. 30 searches per user per minute, else `429 rate_limited`.
Since v2.2 a voice note's transcription counts as text of its message ([chat-voice.md](chat-voice.md#search)).
Postgres full-text search is not used (the mail search does not use it either): an `ILIKE` bounded by the
caller's conversations.

## Link previews

A web address in a message gets a card with what its page says about itself: site name, title, short description,
picture. Server: `apps/api/src/chat/linkPreviews.ts` (queue, cache), `linkPages.ts` (reading a page), `linkRules.ts`
(which addresses). Storage: `chat_link_previews` (migration 0090, a new table), one row per link of a message.

**When.** After a message is answered (a person's, a bot's, a webhook's) or its text edited, the server reads its links
in the background. If a page gives a card, every member gets the ordinary `chat` event `edit` with the whole message:
`editedAt` does not change, no push is sent, `unread` and `lastMessage` do not move. A page that fails, is slow, has
no title or only says its site's name gives nothing: no event, no error, only no card. An edit drops at once the previews of the links that are gone.
A message edited or deleted while its page was read gets nothing of the old text.

**Which links.** At most 3 per message, the first that may be read, each once. Not one in code (between backticks), not
a GIF already shown ([GIFs](#gifs)). An address is read only when all of this holds, checked before the first request
and again before every redirect:

- http or https, port 80 or 443, a host name with a dot (never an IP address), no user or password in it;
- not this instance (`APP_URL`, `FRONTEND_URL`);
- **it does not look like a link that acts when it is opened or that carries a secret.** Reading a page is a GET, and a
  GET can use up a sign-in link, a password reset or an invitation. Skipped: a path segment of at most 4 words with one
  that starts like token, password, reset, verify, invite, unsubscribe, login, sign-in, sign-up, magic-link, confirm,
  activate, oauth, credential, secret, recover (and the French, German and Italian words for these), or is auth, sso,
  saml, otp, jwt, join, accept, approve or callback; the same words, or key, code, sig, signature, hash, session, sid,
  ticket, pwd, pass, nonce, access, email or mail, as a query parameter's name; a host starting with `login.`,
  `auth.`, `sso.`, `signin.` or `accounts.`; anywhere in the path or in a query value, a UUID, 32 hexadecimal digits or
  a run of 16 letters and digits mixed (a revision after `/commit/`, `/blob/`, `/tree/` and the like is fine, and so are
  `open.spotify.com`'s public ids). The
  title of an article (more than 4 words) is not concerned. The rule is a guess by the look of the address: it misses a
  secret that is a short or ordinary word, and refuses some harmless pages (a shared document's address, for one), which
  then have no card.

The fragment and the parameters that only follow the reader (`utm_*`, `fbclid`, `gclid`, `si`, `igsh`, ...) are not sent.

**How.** Through the outbound guard of the mail's images (`apps/api/src/mail/outbound.ts`): the server resolves the name
itself, every address must be public (private, loopback, link-local, shared `100.64.0.0/10`, multicast, unique-local and
reserved ranges are refused, and any IPv4-mapped address), the socket goes to the address that was checked, each redirect
starts over, at most 3. The certificate is verified. No cookie, no credential, no referrer, a generic `User-Agent`
(`Mozilla/5.0 (compatible; LinkPreview/1.0)`). 5 s for the answer to start, 8 s in all. Only `text/html` (or
`application/xhtml+xml`), at most 512 KB once decompressed: the rest of a longer page is not read. Only the page's
`<title>` and `<meta>` (Open Graph, Twitter, description) are used, as plain text without control or
direction characters: title 200 characters, description 400, site name 60.

X (`x.com`, `twitter.com`), YouTube and Reddit tell an unknown client nothing: their public oEmbed address is asked
instead, about the post or video alone (`application/json`, same guard, no key). Of its `html` only the text of a post's
first paragraph is kept. A post on X gives its author and text, not its pictures.

**Limits.** 20 links read per minute and author (a member, a webhook, a bot), 4 pages at once for the instance, 100
waiting; past these a link gets no card. What a page said is kept in memory for a day (10 minutes when it gave nothing),
for the whole instance.

**The picture** never loads from the site in a reader's browser, which would tell the site who reads and when:
[chat.previewImage](#chatpreviewimage). A PNG, JPEG, GIF or WebP by its first bytes (never SVG), at least 48 and at most
4096 pixels a side, at most 5 MB, over https; else the card goes without a picture.

An admin turns previews off for the instance with [chatAdmin.setLinkPreviews](#chatadminsetlinkpreviews): nothing is
read any more and the existing cards are no longer sent (they come back when it is turned on again).

## chat.removePreview

`DELETE /api/chat/conversations/:id/messages/:messageId/previews/:previewId`. The author of a message takes a card off it,
for everyone and for good (an edit that keeps the link does not bring it back). 200 `{ "message": ChatMessage }`; every
member gets a `chat` event `edit` (`editedAt` unchanged). A preview that is not there (any more) changes nothing: 200,
no event. Someone else's or a bot's message is `403 chat_not_author`, a webhook's `403 chat_message_webhook`, a message
of another conversation `404 chat_not_found`.

## chat.previewImage

`GET /api/chat/conversations/:id/messages/:messageId/previews/:previewId/image`. The picture of a preview, for a member of
the conversation (`404 chat_not_found` otherwise, and once the preview is removed or previews are off). The server
fetches it when asked, with every check above again, and keeps recent ones in memory. The address of the picture is not
a parameter: this is no open proxy. Failing is `502 { "code": "chat_preview_unavailable" }`, not tried again for 10
minutes. 240 per user per minute (`429 rate_limited`), 6 at once. Same headers as [chat.gifMedia](#chatgifmedia).

## GIFs

- A GIF stored as a file ([Files](#files)) is an `inline` attachment of type `image/gif`: the web shows it
  animated.
- A link in the text to a GIF or WebP of a known host (`https://media.giphy.com`, `media0` to `media4.giphy.com`,
  `i.giphy.com`, `media.tenor.com`, `c.tenor.com`; path ending `.gif` or `.webp`; at most 4 per message) is
  listed in the message's `gifs` with a `src` on the server's proxy. The web shows `src`, never the link itself,
  so the host never sees the reader.
- GIF search uses Giphy through the server ([chat.gifSearch](#chatgifsearch)), only when a Giphy key is set
  (`features.gifs`; the key saved in the administration comes before `GIPHY_API_KEY`, which is the fallback). A picked GIF is sent as a message whose text is its `url`.
- The server calls Giphy and the GIF hosts itself, through the outbound guard (https only, public addresses
  only): no cookie, no referrer, no client address (`X-Forwarded-For`, `Forwarded`, `X-Real-IP` are never sent),
  no user id; Giphy's `random_id` is not used. The key never reaches the browser or a log.

## chat.gifSearch

`GET /api/chat/gifs?q=<text>&offset=0&limit=24`. `q` up to 100 characters (empty or missing: Giphy's trending
GIFs), `offset` 0 to 4999, `limit` 1 to 50 (default 24). Needs an organisation (`404 chat_not_found`
otherwise). Without a key, `404 { "error": "GIF search is not set up", "code": "chat_gifs_disabled"
}`. 30 searches per user per minute, else `429 rate_limited`. Giphy failing or slow (8 s) is `502 { "error":
"GIF search failed", "code": "chat_gifs_unavailable" }`. Rating `g`.

200 `{ "gifs": ChatGif[], "nextOffset": number | null }`. `url` is the GIF's address on its host (no query);
`src` (the GIF) and `previewSrc` (a smaller one) are [chat.gifMedia](#chatgifmedia) paths; `width` and `height`
are those of `src`.

## chat.gifMedia

`GET /api/chat/gifs/media?u=<url>`. Fetches `u`, a GIF or WebP URL of a known host ([GIFs](#gifs); the query of
`u` is dropped), and answers its bytes. Needs an organisation (`404 chat_not_found` otherwise), works with or
without a Giphy key. Any other URL is `400 { "error": "Not a GIF link" }`. Up to 15 MB (`413`), only a GIF
or WebP recognized by its first bytes (`415`), upstream errors `502 { "code": "chat_gifs_unavailable" }`, a
missing one `404`. 120 fetches per user per minute (`429 rate_limited`), 6 at once. Served with
`Cache-Control: private, max-age=86400`, `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`,
`Referrer-Policy: no-referrer`.

## Push notifications

A chat message is pushed to the user's native app installs through the push relay, like new mail
([push.md#chat-message](push.md#chat-message): same encryption, RFC 8291 and the post-quantum layer, same
device table), only to the installs that declared the feature `chat` at registration, and by Web Push to every
browser subscription of the user ([push.md#in-a-browser](push.md#in-a-browser)). For each member of the
conversation, in this order:

1. Never to the author of the message (a webhook message has no author: every member is a candidate).
   In the bot channel ([chat-bots.md](chat-bots.md#the-bot-channel)) only a member the message mentions is a candidate;
   everyone else gets the outcome `silent`, before the rules below.
2. Not when the member muted or hid the conversation ([Mute and hide](#mute-and-hide)): `muted`, a mention included. With
   `computer` or `phone`, the rules below apply and only that kind of device is reached.
3. Not while the member can see it, from the `activity` their clients send on `/ws`
   ([ws.md#activity](../ws.md#activity)), over all their sockets on this process: a visible page or app with
   this conversation open and an activity in the last 2 minutes holds back every push of it; on any other page of
   Plimail, only the browser pushes are held back (the page notifies by itself) and the phones ring. An open socket
   alone (a background tab, another computer, a client that sends no `activity`) holds nothing back.
4. A member with no app install, no browser subscription and no open page that notifies by itself stops here, with the
   outcome `none` (or `active`). Not while the member is in do-not-disturb (chat presence, `specs/api/chat-presence.md`; without it,
   nobody is).
5. During the member's quiet hours (`quietHours` of the preferences, as for mail), only a message that mentions
   them.
6. At most one push per conversation and member every 2 seconds; a message in that window is not pushed
   (the newest one shows when the app opens the conversation). The push's `key` is the conversation id, so the
   phone replaces the previous notification of that conversation.

A push never delays or fails the send: it runs after the answer, and an error is logged with the conversation
and user ids only. Each decision is logged at info level, `chat push`, with the user, conversation and message
ids, the outcome (`sent`, `none` when no install nor browser was reached, or skipped: `muted`, `active`, `foreground`, `dnd`,
`quiet`, `coalesced`) and, once sent, how many app installs (`apps`) and browsers (`web`) it reached, never the
text or names. `PUSH_DISABLED` stops it like every push. What the rules read of the members is read once for all of them,
not once per member.

## Incoming webhooks

Optional, per team. A team member adds one with a name ([chat.createWebhook](#chatcreatewebhook)) and gets its
URL once: `<APP_URL>/api/chat/hooks/plch_<43 base64url characters>` (256 random bits). Only the SHA-256 of the
token is stored; a lost URL is replaced by a new webhook. Revoking deletes it at once (its messages stay, signed
with its name). A webhook also goes when its creator leaves the team or the organisation, or is deleted. Webhooks exist for teams only (a direct message answers `404 chat_not_found`). At most 20 per
team (`409 { "error": "Too many webhooks", "code": "chat_webhook_limit" }`).

## chat.webhooks

`GET /api/chat/conversations/:id/webhooks`. 200 `{ "webhooks": ChatWebhook[] }`, newest first. Each carries `mine`: whether the caller made it, which tells
a client whether to offer the delete of that webhook's messages.

## chat.createWebhook

`POST /api/chat/conversations/:id/webhooks`. Body `{ "name": string (1 to 80 characters, trimmed) }`.
201 `{ "webhook": ChatWebhook, "url": string }`. The URL is built on `APP_URL` (or the request's origin when
unset) and is never shown again.

## chat.revokeWebhook

`DELETE /api/chat/conversations/:id/webhooks/:webhookId`. 200 `{ "ok": true }`; an id not of this team is
`404 chat_not_found`.

## chat.webhookIngress

`POST /api/chat/hooks/:token`, `auth: none`. No session, no `X-Requested-With` needed (the token is the
credential). A session cookie plays no part; an `Authorization: Bearer` value is checked as on every `/api` route
(a bad one is 401) but grants nothing here. Body JSON:

```json
{
  "text": "Disk at 91 %",
  "title": "dev VM",
  "status": "warn",
  "fields": [{ "label": "Host", "value": "dev" }]
}
```

- `text`: required, 1 to 4000 characters. `title`: optional, up to 200 (in a posts channel it is also the post's
  title). `replyTo`: optional, see below. `status`: optional, `ok`, `warn` or
  `bad`. `fields`: optional, up to 20 rows, `label` 1 to 100 and `value` 1 to 1000 characters.
- `replyTo`: in a posts channel, the `id` an earlier call of the same webhook returned for a post. The text then
  becomes a reply of that post, so a long report is one post and its replies. Refused with `400 { "error", "code" }`:
  `chat_reply_title` (together with `title`), `chat_not_posts` (the channel is not a posts channel),
  `chat_reply_to_invalid` (not a post of this webhook: another webhook's, a person's, a reply, unknown),
  `chat_reply_to_deleted`. The same rate limit applies.

```sh
# A report in two calls: the first gives the post, the second answers it.
id=$(curl -s -d '{"title":"Weekly report","text":"Part one","status":"ok"}' -H 'content-type: application/json' "$URL" | jq -r .id)
curl -s -d "{\"text\":\"Part two\",\"replyTo\":\"$id\"}" -H 'content-type: application/json' "$URL"
```

- A bad body is `400 { "error": "Invalid body: ..." }`; malformed JSON `400 { "error": "Invalid JSON body" }`.
- The body is capped at 64 KB (not the 1 MB of other routes): `413 { "error": "Request too large" }`.
- An unknown or revoked token is `404 { "error": "Not found" }`. Unknown tokens count per client address, checked
  before the token is looked up (a known token gives its hit back): past 30 in 15 minutes the address gets `429 { "error": "Too many requests", "code": "rate_limited" }` with
  `Retry-After`.
- One webhook may post 30 messages a minute, and all the webhooks one person made 120 together, the deleted ones
  included; past that `429` as above.
- Every refusal (unknown token, body that does not validate, rate limit) is logged as a warning with the reason, the webhook id when
  known and the client address; never the token or the body.
- The token never reaches a log: wherever the API logs a request path (the 500 handler), it reads
  `/api/chat/hooks/[redacted]`. `last_used_at` is written only when a message is accepted.

201 `{ "ok": true, "id": "<message id>" }`. The message is signed with the webhook's name (`authorName`,
`webhook: true`), carries a card when `title`, `status` or `fields` is given, mentions nobody, and is sent to
the team as any message.

## Instance admin

Under `/api/admin/chat`, every route needs `is_admin` (`403 { "error": "Admin access required" }`).

## chatAdmin.listOrgs

`GET /api/admin/chat/orgs`. 200 `{ "orgs": { id, name, createdAt, memberCount }[] }`, by name.

## chatAdmin.createOrg

`POST /api/admin/chat/orgs`. Body `{ "name": string (1 to 100, trimmed) }`. 201 `{ "org": ChatOrg }`.

## chatAdmin.updateOrg

`PATCH /api/admin/chat/orgs/:id`. Body `{ "name": string }`. 200 `{ "org": ChatOrg }`; 404 when unknown.
Every member gets a `conversations` event.

## chatAdmin.deleteOrg

`DELETE /api/admin/chat/orgs/:id`. Deletes the organisation and everything in it. 200 `{ "ok": true }`. Its
former members get a `conversations` event (the web then reads `chat.me` again and hides the chat).

## chatAdmin.listMembers

`GET /api/admin/chat/orgs/:id/members`. 200 `{ "members": { userId, username, displayName, role, bots }[] }`; `role` is `admin`,
`member` or `external`; `bots` counts the enabled bots they made, which removing them or making them external disables.

## chatAdmin.setMember

`PUT /api/admin/chat/orgs/:id/members/:userId`. Body `{ "role": "admin" | "member" | "external", "email"?: string | null }`.
Adds the user to the organisation, or changes their role. `email` is the person's mail address
([chat-decorations.md](chat-decorations.md#the-address-of-a-member)): left out it stays, null or empty clears it;
`400 chat_email_invalid` for a text that is not an address, `409 chat_email_taken` when another person of the
organisation has it (nothing is changed). `chatAdmin.listMembers` returns it as `email` (null: none); the people who
know them get a `profile` event. An unknown user or organisation is 404; a user already in another
organisation is `409 { "error": "This user is already in another organisation", "code": "chat_other_org" }`.
`external` for the last organisation admin is `409 { "error": "This is the last organisation admin", "code":
"chat_last_admin" }`. What becoming [external](#external-people) removes is gone, and their call cut, before the answer.
200 `{ "ok": true }`; the user gets a `conversations` event (with `reset` when they became external), and so do those who know them when they joined, became
external or became a member.

## chatAdmin.removeMember

`DELETE /api/admin/chat/orgs/:id/members/:userId`. Removes the user from the organisation and its
conversations, deletes their webhooks and disables their bots. 200 `{ "ok": true }`; the user gets a `conversations`
event with `reset`.

## chatAdmin.getGifs

`GET /api/admin/chat/gifs`. 200 `{ "configured": boolean, "source": "database" | "environment" | null }`: whether a
Giphy key is in force and where it comes from (the key saved here comes before `GIPHY_API_KEY`). The key itself
is never returned, nor logged. `Cache-Control: no-store`.

## chatAdmin.setGifKey

`PUT /api/admin/chat/gifs/key`. Body `{ "apiKey": string (8 to 200, trimmed) }`. Saves it in `instance_keys`
(row `chat_giphy_key`), encrypted under `ENCRYPTION_KEY` like the assistant's key. Takes effect at once. 200: the
same shape as [chatAdmin.getGifs](#chatadmingetgifs); `400` for a bad key.

## chatAdmin.deleteGifKey

`DELETE /api/admin/chat/gifs/key`. Removes the saved key; `GIPHY_API_KEY`, if set, is used again. 200: the same
shape as [chatAdmin.getGifs](#chatadmingetgifs).

## chatAdmin.getLinkPreviews

`GET /api/admin/chat/link-previews`. 200 `{ "enabled": boolean }`: whether the server makes [link
previews](#link-previews) (on by default).

## chatAdmin.setLinkPreviews

`PUT /api/admin/chat/link-previews`. Body `{ "enabled": boolean }`. Kept in `system_settings` (`chat_link_previews`), in
force at once. 200: the same shape.

## chatAdmin.getFiles

`GET /api/admin/chat/files`. 200 `{ "limitGb": number }`: the gigabytes (2^30 bytes) of files each organisation may
keep in the chat ([Files](#files)), 20 until an admin sets it. What each one keeps now is `fileBytes` in
[chatAdmin.listOrgs](#chatadminlistorgs).

## chatAdmin.setFiles

`PUT /api/admin/chat/files`. Body `{ "limitGb": number }`, a whole number from 1 to 100000. Kept in `system_settings`
(`chat_files_limit_gb`), in force at the next upload; nothing already stored is removed. 200 as chatAdmin.getFiles.

## Typing

Who is writing, as it happens (« Claire is typing »). In memory only: no table, no push, no sound, no log line.

- The client sends `{ "type": "typing", "conversationId", "parentId"? }` on its socket ([ws.md](../ws.md#typing)) when
  the user types in the message field of a direct conversation or a channel, or in the reply field of a post
  (`parentId` the post), at most every 4 s (`CHAT_TYPING_SEND_MS`). Not when the field is left empty, for a bot's
  command, while a message is edited or a new post is written, nor for a text that is only there.
- The server checks each signal against the database: the sender is a member of the conversation (an external person
  only of theirs), `parentId` is a post of this posts channel, and absent anywhere else. It drops, without an answer: a
  signal less than 3 s after the previous one of the same user and target, the 11th conversation or post within
  10 s, one that a message of the sender overtook, and those of someone who chose to appear offline
  ([chat-presence.md](chat-presence.md)).
- The other members get `chat_typing` `{ "conversationId", "parentId": string | null, "userId", "name" }`
  ([ws.md](../ws.md#chat_typing)); never the sender, on any of their devices.
- A client shows it until 7 s after the last one (`CHAT_TYPING_EXPIRE_MS`), and takes it off at once when a `message` of
  that `authorId` with the same `parentId` arrives. Up to two people are named, then « several people ». With a `parentId`,
  only inside that post.

## WebSocket

One event, `chat` ([ws.md](../ws.md#chat)), sent per user like every other (and `chat_typing`, see [Typing](#typing)). Kinds:

- `message`: `{ "type": "chat", "kind": "message", "conversationId", "message": ChatMessage }`, to every member
  of the conversation (the sender's tabs too).
- `read`: `{ "type": "chat", "kind": "read", "conversationId", "seq" }`, to the reader's sockets.
- `reaction`: `{ "type": "chat", "kind": "reaction", "conversationId", "messageId", "reactions": ChatReaction[] }`,
  to every member of the conversation, each with their own `me`, when a reaction was put or taken off.
- `conversations`: `{ "type": "chat", "kind": "conversations" }`: the list of conversations or the
  organisation changed; read `chat.me` and `chat.conversations` again.
- `profile`: `{ "type": "chat", "kind": "profile", "userId" }`: the name or chat photo of a member changed
  ([chat-profile.md](chat-profile.md#websocket)).
- `presence`: `{ "type": "chat", "kind": "presence", "presence": ChatPresence }`: what a member shows changed
  ([chat-presence.md](chat-presence.md#websocket)).
- `edit` (v2.1): `{ "type": "chat", "kind": "edit", "conversationId", "message": ChatMessage }`, to every member of
  the conversation, `reactions` as each sees them: replace the message in place (and the conversation's
  `lastMessage` when it is that one). Also sent when the message's [link previews](#link-previews) change: only
  `editedAt` says whether the author edited it. `quote` (v2.7): what the [replies](#replies) to it show now.
- `delete` (v2.1): `{ "type": "chat", "kind": "delete", "conversationId", "messageId", "seq", "message":
  ChatMessage }` (the deleted message), to every member of the conversation: show it as deleted, and read
  `chat.conversations` (and `chat.me`) again, as `lastMessage` and `unread` may change. `quote` as for `edit`.

On a reconnect the web reads `chat.conversations` and the open conversation's last page again.

## Later

Not in v1, v2 nor v2.1: mobile apps, an edit history, deleting someone else's message (moderation), threads, several organisations
per user, push notifications to phones, outgoing webhooks,
GIF search through another provider than Giphy.

Source: none in the old backend (new feature, asked by Noé, 2026-12-17; v2 the same day; v2.1 the same day:
reaction names, `around`, photo and status in ChatMember, `calendarDnd`, edit and delete).
