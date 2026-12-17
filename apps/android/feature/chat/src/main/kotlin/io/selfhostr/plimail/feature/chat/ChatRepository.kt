package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.bodyOrThrow
import javax.inject.Inject
import javax.inject.Singleton

/** What `chat.me` says: no [org] means the user is in none, and the chat has nothing to show. */
internal class ChatSeat(val org: ChatOrg?, val userId: String)

/**
 * The chat routes behind plain calls. A failure is an `ApiException` (an answer) or an `IOException` (the
 * network): [toChatError] tells the screens apart.
 */
@Singleton
internal class ChatRepository @Inject constructor(private val api: ChatApi) {
    @Volatile
    private var userId: String? = null

    suspend fun me(): ChatSeat {
        val me = api.me().bodyOrThrow()
        userId = me.userId
        return ChatSeat(me.org, me.userId)
    }

    /** The caller's own id (to tell their messages), read once. */
    suspend fun myId(): String = userId ?: me().userId

    suspend fun conversations(): List<ChatConversation> = api.conversations().bodyOrThrow().conversations

    suspend fun members(): List<ChatMember> = api.members().bodyOrThrow().members

    suspend fun openDirect(userId: String): ChatConversation = api.openDirect(OpenDirectBody(userId)).bodyOrThrow().conversation

    /** The [limit] messages just before [before] (the newest when null), oldest first. */
    suspend fun messages(conversationId: String, before: String? = null, limit: Int = PAGE): MessagesPage =
        api.messages(conversationId, before, limit).bodyOrThrow()

    suspend fun send(conversationId: String, text: String): ChatMessage =
        api.send(conversationId, SendBody(text)).bodyOrThrow().message

    suspend fun markRead(conversationId: String, seq: String) {
        api.markRead(conversationId, ReadBody(seq)).bodyOrThrow()
    }

    companion object {
        const val PAGE = 50
    }
}
