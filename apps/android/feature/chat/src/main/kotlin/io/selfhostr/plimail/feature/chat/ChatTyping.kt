package io.selfhostr.plimail.feature.chat

// « X est en train d'écrire » (specs/api/chat.md#typing, specs/ws.md#chat_typing): who is typing, kept in memory.

data class Typist(val userId: String, val name: String)

/** What the line says: nobody, one or two names, or several people (the third person turns the names into « plusieurs personnes »). */
internal sealed interface TypingLine {
    data object Nobody : TypingLine
    data class One(val name: String) : TypingLine
    data class Two(val first: String, val second: String) : TypingLine
    data object Several : TypingLine
}

internal object ChatTyping {
    /** At most one signal this often per conversation (or post): `CHAT_TYPING_SEND_MS`. */
    const val SEND_MS = 4_000L

    /** A signal is shown this long, then forgotten: `CHAT_TYPING_EXPIRE_MS`. */
    const val EXPIRE_MS = 7_000L

    /** The same person who stops and starts again is not spoken again to a screen reader before this. */
    const val SAY_AGAIN_MS = 60_000L

    /**
     * Whether the change of the field from [before] to [after] is the user typing: a text that is there, changed and not
     * only shortened, never while a message is edited, a new post is written, or for a bot's command (a typed prefix of
     * a command included).
     */
    fun isTyping(before: String, after: String, editing: Boolean, newPost: Boolean, forBot: Boolean): Boolean {
        if (editing || newPost || forBot) return false
        if (after.isBlank() || after == before) return false
        return !before.startsWith(after)
    }

    /** [list] with [typist] added (first to start first), or left as it is when already there. */
    fun note(list: List<Typist>, typist: Typist): List<Typist> =
        if (list.any { it.userId == typist.userId }) list else list + typist

    fun remove(list: List<Typist>, userId: String): List<Typist> =
        if (list.any { it.userId == userId }) list.filterNot { it.userId == userId } else list

    fun line(list: List<Typist>): TypingLine = when (list.size) {
        0 -> TypingLine.Nobody
        1 -> TypingLine.One(list[0].name)
        2 -> TypingLine.Two(list[0].name, list[1].name)
        else -> TypingLine.Several
    }

    /** Whether a signal of [event] belongs on the screen of [conversationId] showing the post [postId] (null: the thread itself). */
    fun belongsHere(eventConversation: String, eventParent: String?, conversationId: String, postId: String?, postsList: Boolean): Boolean =
        !postsList && eventConversation == conversationId && eventParent == postId
}

/** Says a signal at most every [ChatTyping.SEND_MS]: the time of the last one that left counts, one that could not leave does not. */
internal class TypingThrottle(private val intervalMs: Long = ChatTyping.SEND_MS) {
    private var lastSent = Long.MIN_VALUE

    /** Calls [send] when [intervalMs] passed since the last signal that went; it answers whether it went. */
    fun tryNow(now: Long, send: () -> Boolean): Boolean {
        if (lastSent != Long.MIN_VALUE && now - lastSent < intervalMs) return false
        val went = send()
        if (went) lastSent = now
        return went
    }

    fun reset() {
        lastSent = Long.MIN_VALUE
    }
}

/** What a screen reader is told: a person already announced in the last [ChatTyping.SAY_AGAIN_MS] is not announced again. */
internal class TypingSpeech {
    private val said = HashMap<String, Long>()

    /** Whether the list holds somebody not announced lately; if so everyone in it counts as announced now. */
    fun fresh(list: List<Typist>, now: Long): Boolean {
        if (list.isEmpty()) return false
        val fresh = list.any { now - (said[it.userId] ?: Long.MIN_VALUE / 2) >= ChatTyping.SAY_AGAIN_MS }
        if (fresh) list.forEach { said[it.userId] = now }
        return fresh
    }
}
