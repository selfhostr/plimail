package io.selfhostr.plimail.core.database

import java.io.File
import java.text.Normalizer

/** A message as a list of the server gives it: [detail] is what the reader opens, as JSON. */
data class KeptHeader(val row: CachedRow, val sentAt: Long, val detail: String)

/** What is known of a message without reading it. [bodyBytes] null: no body. [auto]: kept without having been opened. */
data class KeptMessage(
    val id: String,
    val accountId: String,
    val sentAt: Long,
    val auto: Boolean,
    val bodyBytes: Long?,
    /** False for a body kept by a version that did not write its attachments down: it is asked again. */
    val partsKnown: Boolean,
    val attempts: Int,
    val retryAt: Long,
    /** Times its body was asked as a read, because the server had to repair it (see `OfflineMail.repair`). */
    val plainReads: Int = 0,
)

/** An attachment of a kept message. [keptBytes] null: not on the phone. */
data class KeptAttachment(
    val messageId: String,
    val part: String,
    val filename: String,
    val type: String,
    val size: Long,
    val keptBytes: Long?,
    val attempts: Int,
    val retryAt: Long,
)

/**
 * The mail kept on the phone without the user doing anything (specs/mobile-offline.md): the recent mail of the inboxes
 * and sent folders with its attachments. The same storage as [MailCache], for the one who fills it. Every write goes
 * through [guarded].
 */
interface KeptMail {
    val generation: Int

    suspend fun guarded(generation: Int, write: suspend () -> Unit): Boolean

    suspend fun value(key: String): String?

    /** Keeps these headers; answers how many are new or changed. */
    suspend fun keepHeaders(headers: List<KeptHeader>): Int

    /**
     * The folder was read down to [from]: a message kept of it that is not in [seen] left it (deleted, junk, moved) and
     * goes, but one kept after [readAt] (the read began before it was there).
     */
    suspend fun leftFolder(accountId: String, folder: String, seen: Set<String>, from: Long, readAt: Long)

    /** Messages of the folder sent before [before] stay only when in [starred]; the opened ones as opened messages. */
    suspend fun keepOldOnly(accountId: String, folder: String, before: Long, starred: Set<String>)

    /** The same for every folder, by what the phone knows: what became too old and has no star. */
    suspend fun forgetOlder(before: Long)

    suspend fun messages(): List<KeptMessage>

    suspend fun attachments(): List<KeptAttachment>

    suspend fun putBody(id: String, body: String, text: String, parts: List<MailPart>)

    /** A body, or an attachment ([part]), that did not come: not asked again before [retryAt]. */
    suspend fun failed(messageId: String, part: String?, attempts: Int, retryAt: Long)

    /** The body is about to be asked as a read: counted first, so that a failure is not repeated before [retryAt]. */
    suspend fun plainRead(messageId: String, retryAt: Long)

    /** The real size of an attachment that turned out larger than the server said. */
    suspend fun setSize(messageId: String, part: String, size: Long)

    /** Where an attachment is written while it comes; [keepAttachment] makes it the kept file. */
    fun partial(messageId: String, part: String): PartialFile

    /** False when the message or the attachment is not kept any more: the file goes. */
    suspend fun keepAttachment(messageId: String, part: String): Boolean

    suspend fun remove(ids: Collection<String>)

    /**
     * At most [maxBytes] in all: attachments go first, those of the oldest messages first, then the oldest bodies. What
     * goes is not asked again before [retryAt].
     */
    suspend fun fit(maxBytes: Long, retryAt: Long)

    /** Files no message has any more, and copies made to open a kept attachment that are a day old. */
    suspend fun sweepFiles(now: Long)
}

/** An attachment on its way: its bytes so far, and the server's tag of the file they belong to. */
class PartialFile(val data: File, val etag: File) {
    fun delete() {
        data.delete()
        etag.delete()
    }
}

/** One thing that takes room: an attachment ([part]) or a body. */
internal data class Kept(val messageId: String, val part: String?, val sentAt: Long, val bytes: Long)

/** What goes so that [items] fit in [maxBytes]: attachments of the oldest messages first, then the oldest bodies. */
internal fun toEvict(items: List<Kept>, maxBytes: Long): List<Kept> {
    var over = items.sumOf { it.bytes } - maxBytes
    if (over <= 0) return emptyList()
    return items.sortedWith(compareBy<Kept> { it.part == null }.thenBy { it.sentAt }.thenByDescending { it.bytes }).takeWhile { item ->
        (over > 0).also { over -= item.bytes }
    }
}

private val marks = Regex("\\p{Mn}+")

/** Lower case, without accents: « Zurich » finds « ZÜRICH ». */
internal fun searchable(text: String): String =
    marks.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase().replace(Regex("\\s+"), " ").trim()

/**
 * [text] in pieces of [size] characters at most, never cut inside a pair of surrogates (an emoji): half of one does not
 * survive the way to the database and back.
 */
internal fun pieces(text: String, size: Int): List<String> {
    val result = ArrayList<String>(text.length / size + 1)
    var from = 0
    while (from < text.length) {
        var to = minOf(from + size, text.length)
        if (to < text.length && text[to - 1].isHighSurrogate() && text[to].isLowSurrogate()) to--
        result += text.substring(from, to)
        from = to
    }
    return result
}

/** The words of [query] as LIKE patterns (`\` escapes). */
internal fun likePatterns(query: String): List<String> = searchable(query).split(' ').filter { it.isNotEmpty() }
    .map { word -> "%" + word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" }
