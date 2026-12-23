package io.selfhostr.plimail.feature.chat

import java.time.LocalDate
import java.time.ZoneId

// The decisions of the posts screens (specs/api/chat.md, "Posts channels"), pure so that they are unit tested: what
// names a post, the mark before its name, the days, the paging, what may be published. The screens only draw them.

/** The mark that may open a post's name: the state of a webhook, or the emoji its name starts with. Nothing else takes its place. */
internal sealed interface PostMark {
    /** A coloured dot: a webhook's state, or a coloured circle the name started with ([fromEmoji]: the circle says nothing in words). */
    data class Dot(val status: String, val fromEmoji: Boolean) : PostMark

    /** Any other emoji the name started with. */
    data class Emoji(val emoji: String) : PostMark
}

internal data class MarkedName(val mark: PostMark?, val title: String)

private val CIRCLES = mapOf("🔴" to "bad", "🟠" to "warn", "🟡" to "warn", "🟢" to "ok")

private val PRESENTED_SYMBOLS = setOf(
    0x231A, 0x231B, 0x23E9, 0x23EA, 0x23EB, 0x23EC, 0x23F0, 0x23F3, 0x25FD, 0x25FE, 0x2614, 0x2615, 0x267F, 0x2693, 0x26A1,
    0x26AA, 0x26AB, 0x26BD, 0x26BE, 0x26C4, 0x26C5, 0x26CE, 0x26D4, 0x26EA, 0x26F2, 0x26F3, 0x26F5, 0x26FA, 0x26FD, 0x2705,
    0x270A, 0x270B, 0x2728, 0x274C, 0x274E, 0x2757, 0x27B0, 0x27BF, 0x2B1B, 0x2B1C, 0x2B50, 0x2B55, 0x1F004, 0x1F0CF, 0x1F18E,
    0x1F201, 0x1F21A, 0x1F22F, 0x1F250, 0x1F251,
)

private fun isRegional(cp: Int) = cp in 0x1F1E6..0x1F1FF

/** Emoji_Presentation, as the web tests it: a digit, « # » or a plain letter is not one. */
private fun presentsAsEmoji(cp: Int): Boolean = when (cp) {
    in 0x1F300..0x1F64F, in 0x1F680..0x1F6FF, in 0x1F7E0..0x1F7EB, in 0x1F90C..0x1F9FF, in 0x1FA70..0x1FAFF -> true
    in 0x2648..0x2653, in 0x2753..0x2755, in 0x2795..0x2797, in 0x1F191..0x1F19A, in 0x1F232..0x1F236, in 0x1F238..0x1F23A -> true
    in 0x1F3FB..0x1F3FF -> true
    else -> isRegional(cp) || cp in PRESENTED_SYMBOLS
}

/** The first user-perceived character of [text] (an emoji with its joiners, tones, tags, a flag's two letters), at most. */
private fun firstGrapheme(text: String): String {
    if (text.isEmpty()) return ""
    val first = text.codePointAt(0)
    var end = Character.charCount(first)
    fun at(i: Int) = if (i < text.length) text.codePointAt(i) else -1
    if (isRegional(first) && isRegional(at(end))) return text.substring(0, end + Character.charCount(at(end)))
    while (end < text.length) {
        val cp = at(end)
        val joins = cp == 0xFE0F || cp == 0xFE0E || cp == 0x20E3 || cp in 0x1F3FB..0x1F3FF || cp in 0xE0020..0xE007F
        if (joins) {
            end += Character.charCount(cp)
        } else if (cp == 0x200D && at(end + 1) > 0) {
            end += Character.charCount(cp) + Character.charCount(at(end + 1))
        } else {
            break
        }
    }
    return text.substring(0, end)
}

private fun isEmojiGrapheme(g: String): Boolean {
    if (g.isEmpty()) return false
    if (g.contains('️')) return true
    return presentsAsEmoji(g.codePointAt(0))
}

/**
 * The name of a post split into its mark and the title that goes after it, as the web does: a webhook's [status] wins
 * over an emoji (the emoji is left out of the title all the same); a name made of an emoji only stays as it is, with no
 * mark of its own; a post with neither has no mark and no empty room for one.
 */
internal fun postMark(name: String, status: String?): MarkedName {
    val first = firstGrapheme(name)
    val rest = if (isEmojiGrapheme(first)) name.substring(first.length).trimStart() else ""
    if (first.isEmpty() || !isEmojiGrapheme(first) || rest.isEmpty()) {
        return MarkedName(status?.let { PostMark.Dot(it, fromEmoji = false) }, name)
    }
    if (status != null) return MarkedName(PostMark.Dot(status, fromEmoji = false), rest)
    val circle = CIRCLES[first]
    return MarkedName(if (circle != null) PostMark.Dot(circle, fromEmoji = true) else PostMark.Emoji(first), rest)
}

/**
 * What names a post in the list: the server's heading, else (an older server) the title, then the start of the text; null
 * when none. The start of the text is Markdown as written (« **Déploiement** terminé »): it is shown as plain text.
 */
internal fun ChatPostSummary.name(): String? =
    listOf(heading, title, excerpt?.let(::plainLine)).firstOrNull { !it.isNullOrBlank() }

/** One line of plain words for a row: the marks of the Markdown are gone, a link is its words. */
internal fun plainLine(text: String): String = ChatMarkdown.plainText(text)

/** The grey line of a row: « Auteur : aperçu », the author alone when nothing follows, nothing for a deleted post. */
internal fun ChatPostSummary.previewLine(): String = when {
    deleted -> ""
    !preview.isNullOrBlank() && plainLine(preview).isNotBlank() -> "$authorName : ${plainLine(preview)}"
    else -> authorName
}

/** The posts of a page grouped by the day of their last activity, in the order they come. */
internal fun groupPostsByDay(posts: List<ChatPostSummary>, zone: ZoneId): List<Pair<LocalDate, List<ChatPostSummary>>> {
    val days = LinkedHashMap<LocalDate, MutableList<ChatPostSummary>>()
    for (p in posts) {
        val day = parseInstant(p.lastActivityAt)?.atZone(zone)?.toLocalDate() ?: continue
        days.getOrPut(day) { mutableListOf() } += p
    }
    return days.map { it.key to it.value }
}

/**
 * The list after a new first page ([fresh]) arrived over what was [current] (it may hold older pages too): the fresh
 * posts win, and a post of the first pages that the server no longer lists (deleted) goes; older pages stay. Newest
 * activity first.
 */
internal fun mergePosts(current: List<ChatPostSummary>, fresh: List<ChatPostSummary>, freshHasMore: Boolean): List<ChatPostSummary> {
    val freshIds = fresh.map { it.id }.toSet()
    val oldest = fresh.lastOrNull()?.let { parseInstant(it.lastActivityAt) }
    val keep = if (!freshHasMore || oldest == null) {
        emptyList()
    } else {
        // Older pages already read: what lies beyond the fresh page stays.
        current.filter { it.id !in freshIds && (parseInstant(it.lastActivityAt) ?: return@filter false) < oldest }
    }
    return (fresh + keep).sortedByDescending { parseInstant(it.lastActivityAt) ?: java.time.Instant.EPOCH }
}

/** The older page [more] added under what is [current], one entry per id. */
internal fun appendPosts(current: List<ChatPostSummary>, more: List<ChatPostSummary>): List<ChatPostSummary> {
    val ids = current.map { it.id }.toSet()
    return current + more.filter { it.id !in ids }
}

/** What the composer of a new post says is missing when « Publier » is pressed. */
enum class PublishProblem { TitleRequired, BodyRequired, TitleTooLong, BodyTooLong }

internal const val POST_TITLE_MAX = 200

internal fun publishProblem(title: String, text: String, hasFiles: Boolean): PublishProblem? = when {
    title.isBlank() -> PublishProblem.TitleRequired
    title.trim().length > POST_TITLE_MAX -> PublishProblem.TitleTooLong
    text.isBlank() && !hasFiles -> PublishProblem.BodyRequired
    else -> null
}

/** The text of an open post without its first line when that is already its heading (`bodyStart`), and without the blank line after it. */
internal fun postBody(text: String, bodyStart: Int): String {
    if (bodyStart <= 0) return text
    val rest = text.substring(minOf(bodyStart, text.length))
    // The web's /^\s*\n/: leading blanks up to and including the last line break among them.
    val blanks = rest.takeWhile { it.isWhitespace() }
    val lastBreak = blanks.lastIndexOf('\n')
    return if (lastBreak >= 0) rest.substring(lastBreak + 1) else rest
}

/** A summary seen as the message it stands for, so that the rights of [ChatDeleteRights] apply to a row. */
internal fun ChatPostSummary.asMessage(conversationId: String) = ChatMessage(
    id = id, seq = "0", conversationId = conversationId, authorId = authorId, authorName = authorName, webhookId = webhookId,
    webhook = webhookId != null, text = "", createdAt = createdAt, deletedAt = if (deleted) createdAt else null,
)

/** The confirmation for deleting the post of a row, null when the user may not. */
internal fun ChatDeleteRights.promptForRow(
    post: ChatPostSummary,
    conversation: ChatConversation?,
    botChannelId: String?,
    userId: String?,
    isAdmin: Boolean,
    mineWebhooks: Set<String>,
): ChatDeletePrompt? =
    prompt(post.asMessage(conversation?.id.orEmpty()), conversation, botChannelId, userId, isAdmin, mineWebhooks, post.replyCount)

/** What stops the save of an edited post, or null: the title (when it can be edited) and the text, with the web's limits. */
internal fun editProblem(title: String, titleEditable: Boolean, text: String, hasFilesOrCard: Boolean): PublishProblem? = when {
    titleEditable && title.isBlank() -> PublishProblem.TitleRequired
    titleEditable && title.trim().length > POST_TITLE_MAX -> PublishProblem.TitleTooLong
    text.trim().length > ChatThreadViewModel.TEXT_MAX -> PublishProblem.BodyTooLong
    text.isBlank() && !hasFilesOrCard -> PublishProblem.BodyRequired
    else -> null
}
