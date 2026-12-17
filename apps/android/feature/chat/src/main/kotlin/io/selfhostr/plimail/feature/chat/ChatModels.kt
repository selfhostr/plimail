package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.Serializable

// The shapes of specs/api/chat.md, as the phone reads them. Written by hand: the generated client takes only the
// contract tags of `apiTags`, and chat is not one of them yet.

@Serializable
data class ChatOrg(val id: String, val name: String)

/** `chat.me`: [org] is null for a user who is in no organisation, which is how the chat knows to show nothing. */
@Serializable
data class ChatMe(val org: ChatOrg? = null, val role: String? = null, val userId: String)

@Serializable
data class ChatMember(
    val id: String,
    val username: String,
    val displayName: String? = null,
    val role: String = "member",
    val online: Boolean = false,
) {
    /** What the person is called on screen: the display name, else the username. */
    val label: String get() = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: username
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
) {
    val isTeam: Boolean get() = kind == KIND_TEAM
}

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
) {
    /** [seq] as a number (at most 18 digits, so a Long), for ordering. */
    val order: Long get() = seq.toLongOrNull() ?: 0L
}

@Serializable
internal data class MembersResponse(val members: List<ChatMember>)

@Serializable
internal data class ConversationsResponse(val conversations: List<ChatConversation>)

@Serializable
internal data class ConversationResponse(val conversation: ChatConversation)

@Serializable
data class MessagesPage(val messages: List<ChatMessage>, val hasMore: Boolean = false)

@Serializable
internal data class MessageResponse(val message: ChatMessage)

@Serializable
internal data class OpenDirectBody(val userId: String)

@Serializable
internal data class SendBody(val text: String)

@Serializable
internal data class ReadBody(val seq: String)

@Serializable
internal data class OkBody(val ok: Boolean = true)

internal const val KIND_TEAM = "team"
internal const val KIND_DIRECT = "direct"
