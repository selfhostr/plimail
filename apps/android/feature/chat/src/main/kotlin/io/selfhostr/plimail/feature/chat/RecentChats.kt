package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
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

    private val _gone = MutableSharedFlow<String>(extraBufferCapacity = 64)

    /**
     * The conversations that are not the user's any more (deleted or left, here or on another device), by id: what the
     * phone holds of them goes, and their screens close.
     */
    val gone: SharedFlow<String> = _gone.asSharedFlow()

    /** The reads of the list, numbered: an answer older than one already taken says nothing. */
    private var asks = 0
    private var taken = 0

    @Synchronized
    internal fun ask(): Int = ++asks

    @Synchronized
    internal fun read(asked: Int, seat: ChatSeat? = null, conversations: List<ChatConversation>? = null, members: List<ChatMember>? = null, order: Int = 0) {
        if (asked != turn) return
        val list = conversations?.takeIf { order >= taken }
        val before = known.conversations
        known = Known(seat ?: known.seat, list ?: before, members ?: known.members)
        if (list == null) return
        taken = order
        publish(list)
        val now = list.mapTo(HashSet()) { it.id }
        // An empty direct message leaves the list when the other person opens it: nothing was deleted.
        before?.filter { it.id !in now && (it.isTeam || it.lastMessageAt != null) }?.forEach { _gone.tryEmit(it.id) }
    }

    /** The user deleted or left [id] here: it goes at once, and a list asked before does not bring it back. */
    @Synchronized
    internal fun forget(id: String) {
        taken = ++asks
        known.conversations?.let { all ->
            val left = all.filterNot { it.id == id }
            known = Known(known.seat, left, known.members)
            publish(left)
        }
        _chats.value = _chats.value?.filterNot { it.id == id }
        _gone.tryEmit(id)
    }

    private fun publish(conversations: List<ChatConversation>) {
        _chats.value = conversations.filter { !it.hidden && it.lastMessageAt != null }
            .sortedByDescending { it.lastMessageAt }.take(MAX).map { RecentChat(it.id, it.name) }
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
