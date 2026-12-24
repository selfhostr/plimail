package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.api.models.SearchResult
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.rows
import io.selfhostr.plimail.feature.maillist.data.toCached
import io.selfhostr.plimail.feature.maillist.data.toRow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/**
 * `sender_verified` (specs/api/mail-sender-verified.md) is decoded and kept on the phone for later; nothing draws
 * from it (the decoration shows in the Messagerie only: see `NoMailDecorationTest`).
 */
class VerifiedSenderTest {
    private fun threaded(extra: String = ""): MailRow =
        PlimailHttp.json.decodeFromString(MessageListResponse.serializer(), list(row("1", "2026-12-03T10:00:00.000Z").dropLast(1) + extra + "}"))
            .rows().single()

    @Test
    fun `true, false, null and absent are decoded as they are`() {
        assertEquals(true, threaded(""","sender_verified":true""").senderVerified)
        assertEquals(false, threaded(""","sender_verified":false""").senderVerified)
        assertNull(threaded(""","sender_verified":null""").senderVerified)
        // An older server: the member is not there at all.
        assertNull(threaded().senderVerified)
    }

    @Test
    fun `a conversation row carries the opener's value, not the last reply's`() {
        assertEquals(false, threaded(""","reply_sender_verified":true,"sender_verified":false""").senderVerified)
        assertNull(threaded(""","reply_sender_verified":true""").senderVerified)
    }

    @Test
    fun `a flat row and a found mail are decoded the same`() {
        val flat = row("1", "2026-12-03T10:00:00.000Z").dropLast(1)
            .replace(Regex(""",\"(thread_id|reply_[a-z_]+|message_count|unread_count|others_starred)\":(\"[^\"]*\"|null|\\d+|true|false)"""), "")
        val one = PlimailHttp.json.decodeFromString(
            MessageListResponse.serializer(), """{"messages":[$flat,"sender_verified":true}],"total":1,"nextCursor":null}""",
        ).rows().single()
        assertEquals(true, one.senderVerified)
        val found = PlimailHttp.json.decodeFromString(
            SearchResult.serializer(), row("1", "2026-12-03T10:00:00.000Z").dropLast(1) + ""","sender_verified":true}""",
        ).toRow()
        assertEquals(true, found.senderVerified)
    }

    @Test
    fun `the value is kept for offline reading and comes back as it was`() {
        for (v in listOf(true, false, null)) {
            assertEquals(v, threaded().copy(senderVerified = v).toCached().toRow().senderVerified)
        }
    }

    @Test
    fun `a local edit keeps the value`() {
        val verified = threaded(""","sender_verified":true""")
        assertEquals(true, verified.withRead(true).senderVerified)
        assertEquals(true, verified.copy(isStarred = true).senderVerified)
    }
}
