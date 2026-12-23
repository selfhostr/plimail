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

    internal fun read(conversations: List<ChatConversation>) {
        _chats.value = conversations.filter { !it.hidden && it.lastMessageAt != null }
            .sortedByDescending { it.lastMessageAt }.take(MAX).map { RecentChat(it.id, it.name) }
    }

    /** Another account, or none: nothing of the last one is proposed. */
    fun clear() {
        _chats.value = null
    }

    private companion object {
        const val MAX = 4
    }
}
