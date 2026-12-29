package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// Muted and hidden conversations and the user's own order (specs/api/chat.md, Mute and hide; the `chatOrder`
// preference of auth.md). All of it pure: the server already counts a muted or hidden conversation as 0, the phone
// only has to show the choice and to count the same way when it changes one before the server has answered.

internal const val NOTIFY_ALL = "all"
internal const val NOTIFY_COMPUTER = "computer"
internal const val NOTIFY_PHONE = "phone"
internal const val NOTIFY_NONE = "none"

/** The choices of the menu, in the order of the web's. */
internal val NOTIFY_CHOICES = listOf(NOTIFY_ALL, NOTIFY_COMPUTER, NOTIFY_PHONE, NOTIFY_NONE)

/** Muted everywhere: the row is grey, shows a crossed bell and counts nothing. */
internal val ChatConversation.muted: Boolean get() = notifications == NOTIFY_NONE

/** Muted or hidden: counts nothing, says only that something is new. */
internal val ChatConversation.silent: Boolean get() = hidden || muted

/** The dot of a channel not opened yet. Once something is unread in it, the count says it. */
internal val ChatConversation.newDot: Boolean get() = isNew && unread == 0 && !silent

/**
 * What a row says once [notifications] and/or [hidden] change, before the server has answered (as the web's
 * `withSettings`): a silent conversation counts nothing and keeps a dot if something was unread.
 */
internal fun ChatConversation.withSettings(notifications: String? = null, hidden: Boolean? = null): ChatConversation {
    val next = copy(notifications = notifications ?: this.notifications, hidden = hidden ?: this.hidden)
    return if (next.silent) next.copy(unread = 0, mentioned = false, hasNew = this.hasNew || unread > 0, isNew = false) else next
}

/**
 * This conversation with the choices it had in [old], for a change the server refused: what it counted before comes
 * back with them (a mute had set it to 0 and kept a dot).
 */
internal fun ChatConversation.restoringChoices(old: ChatConversation): ChatConversation {
    val back = copy(notifications = old.notifications, hidden = old.hidden)
    return if (silent && !old.silent) back.copy(unread = maxOf(unread, old.unread), mentioned = mentioned || old.mentioned, hasNew = old.hasNew, isNew = old.isNew) else back
}

/**
 * The tab's badge as the web counts it: the unread messages of the conversations that are neither muted nor hidden.
 * `computer` and `phone` keep their counts.
 */
internal fun badgeCount(conversations: List<ChatConversation>): Int = conversations.filterNot { it.silent }.sumOf { it.unread }

/** `chatOrder` of the preferences: the ids of the text teams and of the voice rooms, in the order the user gave. */
internal data class ChatOrder(val teams: List<String> = emptyList(), val rooms: List<String> = emptyList()) {
    companion object {
        /** Reads the stored value; anything that is not a list of ids (and the doubles and empty ids) is left out. */
        fun of(value: JsonElement?): ChatOrder {
            val o = value as? JsonObject ?: return ChatOrder()
            fun ids(key: String): List<String> =
                (o[key] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.takeIf { s -> s.isNotEmpty() } }.distinct()
            return ChatOrder(ids("teams"), ids("rooms"))
        }
    }
}

/**
 * [items] in the order the user gave: the listed ones first, as listed, then the others (a new one) in the order they
 * came. An id that is listed but not there any more is skipped.
 */
internal fun <T> sortByOrder(items: List<T>, order: List<String>, id: (T) -> String): List<T> {
    if (order.isEmpty()) return items
    val rank = order.withIndex().associate { (i, x) -> x to i }
    val (listed, others) = items.partition { id(it) in rank }
    return listed.sortedBy { rank.getValue(id(it)) } + others
}

/** The list as it is shown: the shown directs, the shown teams in the user's order, what is hidden, under « Salons masqués », and the bots. */
internal data class ChatSections(
    val teams: List<ConversationRow>,
    val directs: List<ConversationRow>,
    val hidden: List<ConversationRow>,
    /** The bot channel, last of all: bots are people one writes to rarely, not a channel among the others. */
    val bots: List<ConversationRow> = emptyList(),
) {
    companion object {
        fun of(rows: List<ConversationRow>, order: ChatOrder): ChatSections {
            val teams = sortByOrder(rows.filter { it.conversation.isTeam }, order.teams) { it.conversation.id }
            val directs = rows.filterNot { it.conversation.isTeam }
            return ChatSections(
                teams = teams.filterNot { it.conversation.hidden || it.conversation.bots },
                directs = directs.filterNot { it.conversation.hidden },
                hidden = (teams + directs).filter { it.conversation.hidden },
                bots = teams.filter { it.conversation.bots && !it.conversation.hidden },
            )
        }
    }
}

/** Whether « Marquer comme lu » has something to do: messages to read (a muted one says it with a dot), or a channel never opened. */
internal val ChatConversation.canBeRead: Boolean get() = unread > 0 || hasNew || isNew

/** This conversation once read: nothing to count, no dot. */
internal fun ChatConversation.read(): ChatConversation = copy(unread = 0, mentioned = false, hasNew = false, isNew = false)

/** The bell of an open conversation: shown for a conversation, never in an open post. */
internal fun bellShown(own: ChatConversation?, postId: String?): Boolean = own != null && postId == null
