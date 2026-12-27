package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.capitalizedFor
import io.selfhostr.plimail.core.ui.appLocale
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle

/** One line of a conversation, oldest first: a day separator or a message with how it sits in its run. */
sealed interface ThreadItem {
    val key: String

    data class Day(val date: LocalDate) : ThreadItem {
        override val key: String get() = "day-$date"
    }

    /** « Nouveaux messages »: above the first message that came while the connection was cut (or the app away). */
    data object NewLine : ThreadItem {
        override val key: String get() = "new-line"
    }

    /**
     * [joinsPrevious] and [joinsNext]: the neighbour is the same author's, close in time (the bubbles touch and
     * only the last of a run carries its time). [showAuthor]: the name above the first bubble of someone else's run.
     */
    data class Bubble(
        val message: ChatMessage,
        val mine: Boolean,
        val showAuthor: Boolean,
        val showTime: Boolean,
        val joinsPrevious: Boolean,
        val joinsNext: Boolean,
        val time: LocalTime?,
    ) : ThreadItem {
        override val key: String get() = message.id
    }
}

/** Messages of one author this close together make one run. */
internal val RUN_GAP: Duration = Duration.ofMinutes(5)

internal fun parseInstant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

private fun ChatMessage.authorKey(): String = when {
    webhook -> "w:${webhookId ?: authorName}"
    authorId != null -> "u:$authorId"
    else -> "n:$authorName"
}

/**
 * Groups [messages] (any order, sorted here by `seq`): day separators, and consecutive messages of one author on the
 * same day, at most [RUN_GAP] apart, as one run. [showNames] is false in a direct message, where the name above
 * each run would only repeat the title.
 */
fun buildThread(messages: List<ChatMessage>, myId: String?, zone: ZoneId, showNames: Boolean, legacyQuotes: Boolean = false, newFrom: String? = null): List<ThreadItem> {
    val sorted = messages.sortedBy { it.order }
    val moments = sorted.map { parseInstant(it.createdAt) }
    fun joins(a: Int, b: Int): Boolean {
        val x = moments[a] ?: return false
        val y = moments[b] ?: return false
        // A reply starts its run: what it answers shows above it.
        if (sorted[b].replyTo != null || (legacyQuotes && ChatReplies.legacyQuoteIn(sorted[b]) != null)) return false
        return sorted[a].authorKey() == sorted[b].authorKey() &&
            x.atZone(zone).toLocalDate() == y.atZone(zone).toLocalDate() &&
            Duration.between(x, y).abs() <= RUN_GAP
    }
    val out = ArrayList<ThreadItem>(sorted.size + 4)
    var day: LocalDate? = null
    sorted.forEachIndexed { i, message ->
        val moment = moments[i]?.atZone(zone)
        val date = moment?.toLocalDate()
        if (date != null && date != day) {
            out += ThreadItem.Day(date)
            day = date
        }
        if (newFrom != null && message.id == newFrom) out += ThreadItem.NewLine
        val joinsPrevious = i > 0 && joins(i - 1, i)
        val joinsNext = i < sorted.lastIndex && joins(i, i + 1)
        val mine = myId != null && message.authorId == myId
        out += ThreadItem.Bubble(
            message = message,
            mine = mine,
            showAuthor = showNames && !mine && !joinsPrevious,
            showTime = !joinsNext,
            joinsPrevious = joinsPrevious,
            joinsNext = joinsNext,
            time = moment?.toLocalTime(),
        )
    }
    return out
}

/** [incoming] merged into [current]: one entry per message id, the newer copy winning, ordered by `seq`. */
internal fun mergeMessages(current: List<ChatMessage>, incoming: List<ChatMessage>): List<ChatMessage> =
    (current.associateBy { it.id } + incoming.associateBy { it.id }).values.sortedBy { it.order }

/**
 * The conversation's last line, as the list shows it: « Léa : Salut », « Vous : Merci ». The server's excerpt is plain
 * text already (`📎 plan.pdf`, `GIF`); a direct message names nobody but the user.
 */
internal fun previewOf(last: ChatLastMessage, myId: String?, withAuthor: Boolean, you: String): String {
    val line = last.excerpt.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
    val mine = myId != null && last.authorId == myId
    return when {
        mine -> "$you : $line"
        withAuthor -> "${last.authorName} : $line"
        else -> line
    }
}

/**
 * The reactions of a message once the user's [emoji] is put on ([on]) or taken off: the same count the server will
 * answer, shown at once. An emoji nobody has left disappears; a new one goes last.
 */
internal fun applyReaction(reactions: List<ChatReaction>, emoji: String, on: Boolean): List<ChatReaction> {
    val current = reactions.firstOrNull { it.emoji == emoji }
    return when {
        on && current == null -> reactions + ChatReaction(emoji, 1, me = true)
        on && !current!!.me -> reactions.map { if (it.emoji == emoji) it.copy(count = it.count + 1, me = true) else it }
        !on && current != null && current.me ->
            reactions.mapNotNull { if (it.emoji != emoji) it else if (it.count <= 1) null else it.copy(count = it.count - 1, me = false) }
        else -> reactions
    }
}

/** The text a bubble shows: nothing for a message that is only the link of a GIF shown under it. */
internal fun ChatMessage.shownText(base: String = text): String {
    if (gifs.isEmpty()) return base
    val rest = gifs.fold(base) { acc, g -> acc.replace(g.url, "") }
    return if (rest.isBlank()) "" else base
}

/** When a conversation last spoke, as the list says it (the mail list's wording): the hour, « Hier », a weekday, a date. */
sealed interface WhenLabel {
    data class Clock(val time: LocalTime) : WhenLabel
    data object Yesterday : WhenLabel
    data class Day(val text: String) : WhenLabel
}

private val dayMonth get() = dateFormat("d MMM")

fun whenLabel(iso: String, today: LocalDate, zone: ZoneId): WhenLabel? {
    val at = parseInstant(iso)?.atZone(zone) ?: return null
    val day = at.toLocalDate()
    return when {
        !day.isBefore(today) -> WhenLabel.Clock(at.toLocalTime())
        day == today.minusDays(1) -> WhenLabel.Yesterday
        day.isAfter(today.minusDays(7)) ->
            WhenLabel.Day(day.dayOfWeek.getDisplayName(TextStyle.SHORT, appLocale()).capitalizedFor())
        else -> WhenLabel.Day(at.format(dayMonth))
    }
}
