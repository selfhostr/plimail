package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/** A conversation the system's share sheet may propose. */
data class RecentChat(val id: String, val name: String)

/** The last conversations, as the server last listed them (null: not read yet), for the direct share. */
@Singleton
class RecentChats @Inject constructor() {
    private val _chats = MutableStateFlow<List<RecentChat>?>(null)
    val chats: StateFlow<List<RecentChat>?> = _chats.asStateFlow()

    /** Everything last read of this account's chat, in memory only, to choose a conversation from without network. */
    internal class Known(val seat: ChatSeat? = null, val conversations: List<ChatConversation>? = null, val members: List<ChatMember> = emptyList())

    @Volatile
    internal var known = Known()
        private set

    /** Changes with each [clear]: an answer asked before it is the last account's. */
    @Volatile
    internal var turn = 0
        private set

    @Synchronized
    internal fun read(asked: Int, seat: ChatSeat? = null, conversations: List<ChatConversation>? = null, members: List<ChatMember>? = null) {
        if (asked != turn) return
        known = Known(seat ?: known.seat, conversations ?: known.conversations, members ?: known.members)
        if (conversations != null) {
            _chats.value = conversations.filter { !it.hidden && it.lastMessageAt != null }
                .sortedByDescending { it.lastMessageAt }.take(MAX).map { RecentChat(it.id, it.name) }
        }
    }

    /** Another account, or none: nothing of the last one is proposed. */
    @Synchronized
    fun clear() {
        turn++
        known = Known()
        _chats.value = null
    }

    private companion object {
        const val MAX = 4
    }
}
