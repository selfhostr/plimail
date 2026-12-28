package io.selfhostr.plimail.core.ui

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Which conversation the user is reading right now. The app never says on its socket what it shows, so the server
 * counts it as never active and pushes every message; a push for the conversation on screen, with the app in front, would only say what
 * the thread shows already. The thread marks itself here while it is resumed (the app in front, the screen on top), and
 * the push service asks [swallow]: true means the message is not shown as a notification and the thread reads again at
 * once, instead of at its next tick.
 */
object ChatFocus {
    @Volatile
    private var open: String? = null

    private val _refresh = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** The conversations that must reload now, by id. */
    val refresh: SharedFlow<String> = _refresh.asSharedFlow()

    private val _entered = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** The conversations asked for again while they were already open (a tapped notification), by id. */
    val entered: SharedFlow<String> = _entered.asSharedFlow()

    /** [conversationId] is asked for and its screen is already the one on top: nothing opens, the screen is told. */
    fun enteredAgain(conversationId: String) {
        _entered.tryEmit(conversationId)
    }

    /** The thread of [conversationId] is in front. */
    fun opened(conversationId: String) {
        open = conversationId
    }

    /** The thread left the front (back, another screen, the app in the background); a newer one already set stays. */
    fun closed(conversationId: String) {
        if (open == conversationId) open = null
    }

    /** True when a push for [conversationId] is already on screen: then it asks that thread to reload. */
    fun swallow(conversationId: String): Boolean {
        if (open != conversationId) return false
        _refresh.tryEmit(conversationId)
        return true
    }

    /** The tag and the id of a conversation's notification: the push service shows it, the thread removes it. */
    fun notificationTag(conversationId: String) = "chat:$conversationId"

    const val NOTIFICATION_ID = 3

    /** Test only: forgets the open thread. */
    fun reset() {
        open = null
    }
}
