package io.selfhostr.plimail.feature.maillist.offline

import io.selfhostr.plimail.core.database.KeptAttachment
import io.selfhostr.plimail.core.database.KeptMessage
import io.selfhostr.plimail.core.network.ApiException

private const val MIB = 1024L * 1024
private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE

/** The numbers of the mail kept on the phone (specs/mobile-offline.md), in one place: there is no setting. */
object OfflineRules {
    const val DAY_MS = 24 * HOUR

    /** Mail of the last 30 days, whether or not it was opened. */
    const val KEPT_MS = 30 * DAY_MS

    /** Everything kept, bodies and attachments. */
    const val MAX_BYTES = 500 * MIB

    /** The largest attachment kept on any network, and on an unmetered one. */
    const val METERED_MAX = 5 * MIB
    const val UNMETERED_MAX = 25 * MIB

    /** With less free on the phone, no new attachment. */
    const val MIN_FREE = 1024 * MIB

    /** Requests at a time. */
    const val PARALLEL = 2

    /** The mail of these days is whole, documents included, before the older bodies: what one is about to need. */
    const val RECENT_MS = 3 * DAY_MS

    /** The folders are listed again at most this often while the app is used, and to their end every hour. */
    const val LIST_EVERY_MS = 2 * MINUTE
    const val LIST_WHOLE_EVERY_MS = HOUR

    /** An account whose server says « later » is left alone this long. */
    const val PAUSE_MS = 5 * MINUTE
    const val MAX_PAUSE_MS = HOUR

    /** Bodies asked as a read because the server must repair them: at most this many a pass, and once a message (once more, a day later, when that failed). */
    const val REPAIRS_PER_PASS = 10
    const val REPAIRS_PER_MESSAGE = 2
}

/** The phone as it is now. */
data class Conditions(
    val online: Boolean = true,
    /** The app is on screen. */
    val foreground: Boolean = true,
    val metered: Boolean = false,
    /** Data Saver, on a metered network. */
    val dataSaver: Boolean = false,
    val batteryLow: Boolean = false,
    val freeBytes: Long = Long.MAX_VALUE,
)

/** What may be downloaded now: bodies or not, and attachments up to [attachment] bytes (0: none). */
data class Allowance(val bodies: Boolean, val attachment: Long) {
    companion object {
        fun of(c: Conditions): Allowance = when {
            !c.online -> Allowance(false, 0)
            c.dataSaver || c.batteryLow -> Allowance(c.foreground, 0)
            c.freeBytes < OfflineRules.MIN_FREE -> Allowance(true, 0)
            else -> Allowance(true, if (c.metered) OfflineRules.METERED_MAX else OfflineRules.UNMETERED_MAX)
        }
    }
}

/** What a failed request says of the ones to come. */
enum class Failure {
    /** The message is no longer on the server. */
    Gone,

    /** Our server asks to come back later: the account waits for a next pass. */
    Later,

    /** This request alone. */
    Refused,

    /** Not our server, or no session: nothing more in this pass. */
    Stop,
    ;

    companion object {
        fun of(e: Throwable): Failure = when {
            e !is ApiException || e.payload?.error.isNullOrBlank() || e.status == 401 -> Stop
            e.status == 404 -> Gone
            e.status in setOf(429, 503, 504) -> Later
            else -> Refused
        }
    }
}

/**
 * When something that failed [attempts] times is asked again. A refusal of its own waits an hour, then longer; a server
 * that was busy or silent says little of the message, which is put aside only when it is the one that fails every time.
 */
internal fun retryAt(now: Long, attempts: Int, refused: Boolean): Long {
    val times = if (refused) attempts else attempts - 2
    if (times <= 0) return 0
    val base = if (refused) HOUR else HOUR / 4
    return now + minOf(OfflineRules.DAY_MS, base shl minOf(times - 1, 7))
}

/** One thing to download. */
internal sealed interface Download {
    val messageId: String
    val accountId: String
    val sentAt: Long
    val attempts: Int

    data class Body(
        override val messageId: String,
        override val accountId: String,
        override val sentAt: Long,
        override val attempts: Int,
        val plainReads: Int = 0,
    ) : Download

    data class File(
        override val messageId: String,
        override val accountId: String,
        override val sentAt: Long,
        override val attempts: Int,
        val part: String,
        val filename: String,
        val type: String,
        val size: Long,
    ) : Download {
        /** What one shows at a counter: these go first. */
        val document: Boolean
            get() = type.substringBefore(';').trim().lowercase() in documentTypes || filename.substringAfterLast('.', "").lowercase() in setOf("pdf", "pkpass", "pkpasses")
    }
}

private val documentTypes = setOf("application/pdf", "application/x-pdf", "application/vnd.apple.pkpass", "application/vnd.apple.pkpasses")

/**
 * What is missing, in the order it is downloaded: the bodies of the last days, then their documents (PDF and passes),
 * the other bodies, the other documents, then every other attachment; the newest message first each time. What would be
 * thrown out at once to stay under [maxBytes] is not asked.
 */
internal class DownloadQueue(
    messages: List<KeptMessage>,
    attachments: List<KeptAttachment>,
    private val now: Long,
    private val maxBytes: Long = OfflineRules.MAX_BYTES,
) {
    private class Item(val sentAt: Long, val body: Boolean, val bytes: Long)

    private val kept = ArrayList<Item>()
    private val waiting = java.util.TreeSet(
        compareBy<Download> { tier(it) }.thenByDescending { it.sentAt }.thenBy { it.messageId }.thenBy { (it as? Download.File)?.part.orEmpty() },
    )

    init {
        val byId = messages.associateBy { it.id }
        messages.forEach { m ->
            m.bodyBytes?.let { kept += Item(m.sentAt, true, it) }
            if (m.auto && (m.bodyBytes == null || !m.partsKnown) && m.retryAt <= now) {
                waiting += Download.Body(m.id, m.accountId, m.sentAt, m.attempts, m.plainReads)
            }
        }
        attachments.forEach { a ->
            val message = byId[a.messageId] ?: return@forEach
            val bytes = a.keptBytes
            if (bytes != null) kept += Item(message.sentAt, false, bytes) else offer(message.auto, message.accountId, message.sentAt, a)
        }
    }

    /** Everything kept, in bytes. */
    var total: Long = kept.sumOf { it.bytes }
        private set

    private fun offer(auto: Boolean, accountId: String, sentAt: Long, a: KeptAttachment) {
        if (auto && a.retryAt <= now) waiting += Download.File(a.messageId, accountId, sentAt, a.attempts, a.part, a.filename, a.type, a.size)
    }

    private fun tier(d: Download): Int {
        val recent = d.sentAt >= now - OfflineRules.RECENT_MS
        return when {
            d is Download.Body -> if (recent) 0 else 2
            (d as Download.File).document -> if (recent) 1 else 3
            else -> 4
        }
    }

    /** The next one that [allowance] lets through, of an account not in [paused]; null when there is none. */
    fun next(allowance: Allowance, paused: Set<String> = emptySet()): Download? {
        val each = waiting.iterator()
        while (each.hasNext()) {
            val d = each.next()
            val bytes = if (d is Download.File) d.size else BODY_ESTIMATE
            val allowed = if (d is Download.File) allowance.attachment > 0 && d.size <= allowance.attachment else allowance.bodies
            if (d.accountId in paused || !allowed) continue
            each.remove()
            // There will be no more room later in the pass: not looked at again.
            if (fits(d, bytes)) return d
        }
        return null
    }

    /** There is room for it without what is older, which goes first. */
    private fun fits(d: Download, bytes: Long): Boolean = total + bytes <= maxBytes ||
        bytes + kept.filter { if (d is Download.Body) it.body && it.sentAt >= d.sentAt else it.body || it.sentAt >= d.sentAt }.sumOf { it.bytes } <= maxBytes

    fun arrived(d: Download.Body, bytes: Long, attachments: List<KeptAttachment>) {
        kept += Item(d.sentAt, true, bytes)
        total += bytes
        attachments.forEach { if (it.keptBytes == null) offer(true, d.accountId, d.sentAt, it) }
    }

    fun arrived(d: Download.File, bytes: Long) {
        kept += Item(d.sentAt, false, bytes)
        total += bytes
    }

    private companion object {
        const val BODY_ESTIMATE = 64 * 1024L
    }
}
