package io.selfhostr.plimail.feature.maillist.offline

import io.selfhostr.plimail.core.database.KeptAttachment
import io.selfhostr.plimail.core.database.KeptMessage
import io.selfhostr.plimail.core.network.AnswerTooLargeException
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

class OfflineRulesTest {
    private val now = 100 * OfflineRules.DAY_MS
    private val all = Allowance(true, OfflineRules.UNMETERED_MAX)

    private fun message(id: String, daysAgo: Int, body: Long? = 100, auto: Boolean = true, account: String = "a", retryAt: Long = 0, partsKnown: Boolean = body != null) =
        KeptMessage(id, account, now - daysAgo * OfflineRules.DAY_MS, auto, body, partsKnown, 0, retryAt)

    private fun file(id: String, name: String, size: Long = 1000, type: String = "application/octet-stream", kept: Long? = null, retryAt: Long = 0) =
        KeptAttachment(id, name, name, type, size, kept, 0, retryAt)

    private fun DownloadQueue.drain(allowance: Allowance = all, paused: Set<String> = emptySet()) =
        generateSequence { next(allowance, paused) }.map { if (it is Download.File) "${it.messageId}/${it.filename}" else it.messageId }.toList()

    @Test
    fun `the last days whole first, documents before the rest, the newest first`() {
        val queue = DownloadQueue(
            listOf(message("old", 20, null), message("new", 0, null), message("yesterday", 1), message("week", 7)),
            listOf(
                file("week", "photo.jpg"), file("week", "billet.PDF"), file("yesterday", "photo.jpg"),
                file("yesterday", "carte.pkpass"), file("yesterday", "x", type = "application/pdf; name=x"),
            ),
            now,
        )
        assertEquals(
            listOf("new", "yesterday/carte.pkpass", "yesterday/x", "old", "week/billet.PDF", "yesterday/photo.jpg", "week/photo.jpg"),
            queue.drain(),
        )
    }

    @Test
    fun `the attachments of a body that just came join the queue at their place`() {
        val queue = DownloadQueue(listOf(message("new", 0, null), message("old", 20, null)), emptyList(), now)
        val body = queue.next(all) as Download.Body
        queue.arrived(body, 100, listOf(file("new", "billet.pdf")))
        assertEquals(listOf("new/billet.pdf", "old"), queue.drain())
    }

    @Test
    fun `opened only, waiting for a retry, too large or paused are not asked`() {
        val queue = {
            DownloadQueue(
                listOf(
                    message("opened", 0, null, auto = false), message("later", 0, null, retryAt = now + 1), message("a", 0),
                    message("b", 0, null, account = "b"), message("legacy", 1, 50, partsKnown = false),
                ),
                listOf(file("a", "6mb.pdf", size = 6L shl 20), file("a", "30mb.pdf", size = 30L shl 20), file("a", "retry.pdf", retryAt = now + 1), file("a", "kept.pdf", kept = 5)),
                now,
            )
        }
        assertEquals(listOf("b", "legacy", "a/6mb.pdf"), queue().drain())
        assertEquals(listOf("legacy"), queue().drain(Allowance(true, OfflineRules.METERED_MAX), paused = setOf("b")))
        assertTrue(queue().drain(Allowance(false, 0)).isEmpty())
    }

    @Test
    fun `what would be thrown out at once is not asked, what is newer than the rest is`() {
        val messages = listOf(message("new", 0, 0), message("mid", 10, 0), message("old", 20, 0))
        val attachments = listOf(file("mid", "kept", size = 900, kept = 900), file("new", "n", size = 500), file("old", "o", size = 500))
        assertEquals(listOf("new/n"), DownloadQueue(messages, attachments, now, maxBytes = 1000).drain())
    }

    @Test
    fun `the network, the battery and the room decide`() {
        assertEquals(Allowance(true, 25L shl 20), Allowance.of(Conditions()))
        assertEquals(Allowance(true, 5L shl 20), Allowance.of(Conditions(metered = true, foreground = false)))
        assertEquals(Allowance(true, 0), Allowance.of(Conditions(freeBytes = (1L shl 30) - 1)))
        for (c in listOf(Conditions(dataSaver = true, metered = true), Conditions(batteryLow = true))) {
            assertEquals(Allowance(true, 0), Allowance.of(c))
            assertEquals(Allowance(false, 0), Allowance.of(c.copy(foreground = false)))
        }
        assertEquals(Allowance(false, 0), Allowance.of(Conditions(online = false)))
    }

    @Test
    fun `a failure says what comes next, and only our server is believed`() {
        fun ours(status: Int) = Failure.of(ApiException(status, ErrorPayload("x")))
        assertEquals(listOf(Failure.Gone, Failure.Later, Failure.Later, Failure.Later), listOf(404, 429, 503, 504).map(::ours))
        assertEquals(listOf(Failure.Refused, Failure.Stop), listOf(500, 401).map(::ours))
        for (status in listOf(302, 401, 404, 502)) assertEquals(Failure.Stop, Failure.of(ApiException(status, null)))
        assertEquals(Failure.Stop, Failure.of(IOException()))
    }

    @Test
    fun `retries get rarer, and a silent server does not put a message aside at once`() {
        val hour = 3_600_000L
        assertEquals(listOf(now + hour / 4, now + hour / 2, now + hour, now + 2 * hour), (1..4).map { retryAt(now, it, refused = true) })
        assertEquals(now + OfflineRules.DAY_MS, retryAt(now, 50, refused = true))
        assertEquals(listOf(0L, 0L, now + hour / 4), (1..3).map { retryAt(now, it, refused = false) })
        // A day in trains and lifts: never for more than an hour.
        assertEquals(now + hour, retryAt(now, 50, refused = false))
    }

    @Test
    fun `a wait written by a clock that was wrong is over, a body too large is never asked again`() {
        val wrong = now + 400 * OfflineRules.DAY_MS
        val messages = listOf(message("a", 0, null, retryAt = wrong), message("b", 1), message("c", 0, null).copy(attempts = OfflineRules.GIVEN_UP))
        assertEquals(listOf("a", "b/x.pdf"), DownloadQueue(messages, listOf(file("b", "x.pdf", retryAt = wrong)), now).drain())
        assertEquals(Failure.TooLarge, Failure.of(AnswerTooLargeException()))
    }

    @Test
    fun `a bar code to repair comes with the documents of its days, before the older mail`() {
        val queue = DownloadQueue(listOf(message("pass", 0, null), message("old", 20, null), message("ticket", 1)), listOf(file("ticket", "t.pdf")), now)
        queue.toRepair(queue.next(all) as Download.Body)
        assertTrue((queue.next(all) as Download.Body).repair)
        assertEquals(listOf("ticket/t.pdf", "old"), queue.drain())
    }
}
