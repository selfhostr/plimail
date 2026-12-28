package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.Serializable

// The shapes of specs/api/chat.md, as the phone reads them. Written by hand: the generated client takes only the
// contract tags of `apiTags`, and chat is not one of them yet.

@Serializable
data class ChatOrg(val id: String, val name: String)

/** `chat.me`: [org] is null for a user who is in no organisation, which is how the chat knows to show nothing. */
@Serializable
data class ChatMe(
    val org: ChatOrg? = null,
    val role: String? = null,
    val userId: String,
    val features: ChatFeatures = ChatFeatures(),
    /** Unread messages over all the conversations: the badge of the Messagerie tab. */
    val unreadTotal: Int = 0,
    /** False for an external user of the organisation: no group and no voice room to create. Absent (an older server): allowed. */
    val createChannels: Boolean = true,
)

/** What the server offers the chat: GIF search (a provider key is set), the largest file and voice rooms. */
@Serializable
data class ChatFeatures(
    val gifs: Boolean = false,
    val maxAttachmentBytes: Long = DEFAULT_MAX_ATTACHMENT,
    /** Voice rooms are set up on this server (specs/api/chat-rooms.md); absent from an older server, then false. */
    val rooms: Boolean = false,
    /** v2.6, `features.createChannels`: false for an external user (no group, no voice room); absent from an older server: allowed. */
    val createChannels: Boolean = true,
    /** The decorations the server has images for (specs/api/chat-decorations.md); null (absent or null): none, no choice offered. */
    val decorations: DecorationsFeature? = null,
)

/** `features.decorations`: the decorations whose two images are on the server, and the version that goes in their URLs. */
@Serializable
data class DecorationsFeature(
    val version: String,
    val available: List<String> = emptyList(),
    /** Those of [available] that have animated images too; absent from an older server (and then null or empty): none. */
    val animated: List<String>? = null,
)

internal const val DEFAULT_MAX_ATTACHMENT = 26_214_400L

@Serializable
data class ChatMember(
    val id: String,
    val username: String,
    val displayName: String? = null,
    val role: String = "member",
    val online: Boolean = false,
    /** v2.1: the chat photo (a path of the server) and what the member shows; null from an older server. */
    val photoUrl: String? = null,
    val status: String? = null,
    /** Chat profile: the member's job title, null when they set none. */
    val jobTitle: String? = null,
    /** v2.6: an external person (not of the organisation): the members see them and may write to them. */
    val external: Boolean = false,
    /** The decoration worn around the photo (specs/api/chat-decorations.md); null: none, or an older server. */
    val decoration: String? = null,
) {
    /** What the person is called on screen: the display name, else the username. */
    val label: String get() = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: username

    val presence: ChatStatus? get() = ChatStatus.of(status)
}

@Serializable
data class ChatConversation(
    val id: String,
    /** `team` or `direct`. */
    val kind: String,
    val name: String,
    val peer: ChatMember? = null,
    val unread: Int = 0,
    val mentioned: Boolean = false,
    val lastMessageAt: String? = null,
    val lastReadSeq: String = "0",
    val lastMessage: ChatLastMessage? = null,
    /** A team's creator (null for a direct message): with an organisation admin, the only one who manages it. */
    val createdBy: String? = null,
    /** v2.5: the organisation's bot channel (specs/api/chat-bots.md); absent from an older server. */
    val bots: Boolean = false,
    /** v2.6: a posts channel (specs/api/chat.md, Posts channels); absent from an older server. */
    val posts: Boolean = false,
    /** v2.6 (specs/api/chat.md, Mute and hide): the caller's own choices; absent from an older server (all, shown). */
    val notifications: String = NOTIFY_ALL,
    val hidden: Boolean = false,
    /** Muted or hidden, `unread` is 0 and this says that something is unread in it. */
    val hasNew: Boolean = false,
    /** Someone else put the caller in this channel and they have not opened it (specs/api/chat.md, New channels); absent from an older server. */
    val isNew: Boolean = false,
) {
    val isTeam: Boolean get() = kind == KIND_TEAM

    /** The team's creator or an organisation admin: who manages it (and may delete in a posts channel). */
    fun canBeManaged(userId: String?, isAdmin: Boolean): Boolean =
        isTeam && (isAdmin || (userId != null && createdBy != null && createdBy.equals(userId, ignoreCase = true)))
}

/** The newest message of a conversation, for the list: its author, a short plain excerpt (`📎 name`, `GIF`) and its place. */
@Serializable
data class ChatLastMessage(
    val seq: String,
    val authorId: String? = null,
    val authorName: String,
    val excerpt: String,
    val createdAt: String,
)

@Serializable
data class ChatCardField(val label: String, val value: String)

/** The card of a webhook message: shown, never written, on the phone. */
@Serializable
data class ChatCard(val title: String? = null, val status: String? = null, val fields: List<ChatCardField> = emptyList())

@Serializable
data class ChatMessage(
    val id: String,
    /** A decimal string: the place of the message in the instance's order. */
    val seq: String,
    val conversationId: String,
    val authorId: String? = null,
    val authorName: String,
    val webhookId: String? = null,
    val webhook: Boolean = false,
    val text: String,
    val card: ChatCard? = null,
    val mentions: List<String> = emptyList(),
    val createdAt: String,
    val attachments: List<ChatAttachment> = emptyList(),
    val reactions: List<ChatReaction> = emptyList(),
    val gifs: List<ChatGifLink> = emptyList(),
    /** v2.6: the cards of its links, up to 3; empty for an older server, a bad entry being dropped (ChatLinkPreviews.kt). */
    @kotlinx.serialization.Serializable(with = LinkPreviewsSerializer::class)
    val previews: List<ChatLinkPreview> = emptyList(),
    /** v2.1: when the author last changed the text, and when they deleted the message (null for neither). */
    val editedAt: String? = null,
    val deletedAt: String? = null,
    /** v2.5: the bot that wrote it; null for a person, a webhook, a deleted bot and an older server. */
    val botId: String? = null,
    /** The post a reply answers, in a posts channel; null for any other message and on an older server. */
    val parentId: String? = null,
    /** The title a post was written with (a posts channel); null for a reply, a message and an older server. */
    val title: String? = null,
    /** The last editor when it was not the author: « modifié par <name> »; null otherwise and on an older server. */
    val editedBy: ChatEditor? = null,
    /** v2.7: what the message answers. Read as the three states of the wire (key absent, null, set): see [ReplyField]. */
    @kotlinx.serialization.SerialName("replyTo")
    @kotlinx.serialization.Serializable(with = ReplyFieldSerializer::class)
    val replyField: ReplyField? = ReplyField.Unknown,
) {
    /** The message this one answers (`replyTo`), null for an ordinary message, a deleted one and a server without replies. */
    val replyTo: ChatReplyTo? get() = (replyField as? ReplyField.To)?.reply

    /**
     * The server knows replies (v2.7: `replyTo` is always on a message, null when it answers nothing). A null is the field
     * set to null (the client's `coerceInputValues` would turn it into the default of a non-null property, so it is nullable).
     */
    val repliesKnown: Boolean get() = replyField != ReplyField.Unknown

    val deleted: Boolean get() = deletedAt != null

    /** Written by a bot: it has no author and is shown with the "Bot" badge. */
    val fromBot: Boolean get() = botId != null

    /** [seq] as a number (at most 18 digits, so a Long), for ordering. */
    val order: Long get() = seq.toLongOrNull() ?: 0L
}

/**
 * A file of a message. [url] is the authenticated download (a path of the server); [inline] is true for a PNG,
 * JPEG, GIF or WebP, which the thread shows as a picture at [width] x [height], every other file being a card.
 */
@Serializable
data class ChatAttachment(
    val id: String,
    val filename: String,
    val contentType: String = "application/octet-stream",
    val size: Long = 0,
    val width: Int? = null,
    val height: Int? = null,
    val inline: Boolean = false,
    val url: String,
    /** v2.2: set for a voice note, null for every other file and from an older server. */
    val voice: ChatVoice? = null,
    /** The server was restored from a backup made without the files: nothing to download. False from an older server. */
    val missing: Boolean = false,
)

/**
 * What makes a file a voice note (specs/api/chat-voice.md): its length, the bars of its player and its transcription.
 * [transcript] is null when the server gives none (a transcription an administrator switched off, an older server): the
 * note is played, nothing is said about a transcription, and nothing waits for one.
 */
@Serializable
data class ChatVoice(
    val durationMs: Long = 0,
    val waveform: List<Int> = emptyList(),
    val transcript: ChatVoiceTranscript? = null,
)

/**
 * The transcription of a voice note. [status] is `pending`, `done`, `failed` or `unavailable`; it stays a string so a
 * status a later server adds breaks nothing (see [TranscriptView]). [text] is set once `done`.
 */
@Serializable
data class ChatVoiceTranscript(
    val status: String = "pending",
    val text: String? = null,
    val language: String? = null,
    val words: Int = 0,
    val summary: String? = null,
)

@Serializable
internal data class VoiceSummaryResponse(val summary: String, val transcript: ChatVoiceTranscript? = null)

/** One emoji on a message: how many members put it, and whether the user is one of them. */
@Serializable
data class ChatReaction(val emoji: String, val count: Int, val me: Boolean = false, val users: List<ChatReactor> = emptyList())

/** The reactions of a frame of the socket (raw JSON), null when they do not read. */
internal fun parseReactions(json: String): List<ChatReaction>? =
    runCatching { kotlinx.serialization.json.Json { ignoreUnknownKeys = true }.decodeFromString(kotlinx.serialization.builtins.ListSerializer(ChatReaction.serializer()), json) }.getOrNull()

/** A member who put an emoji: the first ten of [ChatReaction.count] come with the message (v2.1). */
@Serializable
data class ChatReactor(val userId: String, val name: String)

/** A GIF link of a known host found in the text, to show animated from [src], the server's proxy. */
@Serializable
data class ChatGifLink(val url: String, val src: String)

/** A result of the GIF search: [url] goes into a message's text, [src] and [previewSrc] load through the proxy. */
@Serializable
data class ChatGif(
    val id: String,
    val title: String = "",
    val url: String,
    val src: String,
    val previewSrc: String,
    val width: Int = 1,
    val height: Int = 1,
)

@Serializable
data class GifsPage(val gifs: List<ChatGif> = emptyList(), val nextOffset: Int? = null)

@Serializable
data class ChatTeam(val id: String, val name: String, val memberIds: List<String> = emptyList(), val createdBy: String? = null)

/** The status a member shows: `online`, `away`, `dnd` or `offline`. */
enum class ChatStatus(val wire: String) {
    Online("online"),
    Away("away"),
    Dnd("dnd"),
    Offline("offline"),
    ;

    companion object {
        fun of(wire: String?): ChatStatus? = entries.firstOrNull { it.wire == wire }
    }
}

/** What a member shows now; [source] is `manual`, `auto` or `calendar`. */
@Serializable
data class ChatPresence(val userId: String, val status: String, val source: String = "auto")

/** The user's own choice ([status] null: automatic), whether an event of their calendar means do-not-disturb, and what shows. */
@Serializable
data class ChatPresenceSettings(val status: String? = null, val calendarDnd: Boolean = true, val effective: ChatPresence? = null)

/** What the chat shows of a member besides the name: [photoUrl] is a path of the server, null for none. */
@Serializable
data class ChatProfile(
    val userId: String,
    val photoUrl: String? = null,
    val jobTitle: String? = null,
    /** The decoration worn (specs/api/chat-decorations.md); null: none, or an older server. */
    val decoration: String? = null,
)

@Serializable
internal data class ReactionsResponse(val reactions: List<ChatReaction>)

@Serializable
internal data class AttachmentResponse(val attachment: ChatAttachment)

@Serializable
internal data class TeamResponse(val team: ChatTeam)

@Serializable
internal data class CreateTeamBody(val name: String, val memberIds: List<String>)

@Serializable
internal data class ProfilesResponse(val profiles: List<ChatProfile> = emptyList())

@Serializable
internal data class ProfileResponse(val profile: ChatProfile)

@Serializable
internal data class MembersResponse(val members: List<ChatMember>)

@Serializable
internal data class ConversationsResponse(val conversations: List<ChatConversation>)

@Serializable
internal data class ConversationResponse(val conversation: ChatConversation)

@Serializable
data class MessagesPage(
    val messages: List<ChatMessage>,
    val hasMore: Boolean = false,
    /** v2.1: older and newer messages exist (the page of `around` and `after`); absent from an older server. */
    val hasBefore: Boolean? = null,
    val hasAfter: Boolean? = null,
)


@Serializable
internal data class UpdateTeamBody(val name: String? = null, val memberIds: List<String>? = null)

@Serializable
internal data class MessageResponse(val message: ChatMessage)

@Serializable
internal data class OpenDirectBody(val userId: String)

@Serializable
internal data class SendBody(
    val text: String,
    val attachmentIds: List<String>? = null,
    /** Starts a post (a posts channel only: `400 chat_not_posts` elsewhere). */
    val title: String? = null,
    /** Answers this post (a reply has no title). */
    val parentId: String? = null,
    /** v2.7: answers this message of the same conversation (never in a posts channel: `400 chat_reply_in_posts`). */
    val replyTo: String? = null,
)

@Serializable
internal data class ReadBody(val seq: String)

@Serializable
internal data class OkBody(val ok: Boolean = true)

internal const val KIND_TEAM = "team"
internal const val KIND_DIRECT = "direct"

/** A webhook of a team, as far as the phone needs it: `mine` says the user made it (chat.webhooks). */
@Serializable
internal data class ChatWebhook(val id: String, val name: String = "", val mine: Boolean = false)

@Serializable
internal data class WebhooksResponse(val webhooks: List<ChatWebhook> = emptyList())

/**
 * A line of the posts list (`chat.posts`). [heading], [preview] and [status] are the server's one rule for the name of a
 * post, the grey line and the webhook's state; optional because an older server sends none (then [title], then [excerpt]).
 */
@Serializable
data class ChatPostSummary(
    val id: String,
    val title: String? = null,
    val authorId: String? = null,
    val authorName: String = "",
    val createdAt: String = "",
    val lastActivityAt: String = "",
    val replyCount: Int = 0,
    val excerpt: String = "",
    val deleted: Boolean = false,
    val webhookId: String? = null,
    val heading: String? = null,
    val preview: String? = null,
    val status: String? = null,
)

@Serializable
data class PostsPage(val posts: List<ChatPostSummary> = emptyList(), val hasMore: Boolean = false)

/** `chat.post`: the post, its replies oldest first, its name, and where its text goes on once the heading is its first line. */
@Serializable
data class PostResponse(
    val post: ChatMessage,
    val replies: List<ChatMessage> = emptyList(),
    val heading: String? = null,
    val bodyStart: Int = 0,
)
