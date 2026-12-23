package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.api.models.SearchResult
import io.selfhostr.plimail.feature.maillist.data.toRow as searchRow
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.rows
import io.selfhostr.plimail.feature.maillist.data.toCached
import io.selfhostr.plimail.feature.maillist.data.toRow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * The frame beside a mail's sender (specs/api/mail-sender-verified.md): drawn only when the server says
 * `sender_verified` is exactly true, never in junk, never beside a recipient. A spoofed sender never gets one.
 */
class VerifiedSenderTest {
    private val own = setOf("noe@exemple.ch")

    /** A row of the threaded list, with the given extra members written as the server writes them. */
    private fun threaded(extra: String = "") = decode(row("1", "2026-12-03T10:00:00.000Z").dropLast(1) + extra + "}")

    private fun decode(row: String): MailRow =
        PlimailHttp.json.decodeFromString(MessageListResponse.serializer(), list(row)).rows().single()

    private fun trusted(row: MailRow, sentBox: Boolean = false) =
        row.toItem(NOON, unified = false, own = own, sentBox = sentBox).senderTrusted

    @Test
    fun `only a sender_verified of true gets the frame, absent null and false never`() {
        assertTrue(trusted(threaded(""","sender_verified":true""")))
        assertFalse(trusted(threaded(""","sender_verified":false""")))
        assertFalse(trusted(threaded(""","sender_verified":null""")))
        // An older server: the member is not there at all.
        assertFalse(trusted(threaded()))
        assertNull(threaded().senderVerified)
        assertNull(threaded(""","sender_verified":null""").senderVerified)
        assertEquals(true, threaded(""","sender_verified":true""").senderVerified)
    }

    @Test
    fun `a flat row is read the same`() {
        val flat = row("1", "2026-12-03T10:00:00.000Z").dropLast(1)
            .replace(Regex(""",\"(thread_id|reply_[a-z_]+|message_count|unread_count|others_starred)\":(\"[^\"]*\"|null|\\d+|true|false)"""), "")
        fun flatRow(extra: String) = PlimailHttp.json.decodeFromString(
            MessageListResponse.serializer(),
            """{"messages":[$flat$extra}],"total":1,"nextCursor":null}""",
        ).rows().single()
        assertNull(flatRow("").threadId)
        assertTrue(trusted(flatRow(""","sender_verified":true""")))
        assertFalse(trusted(flatRow(""","sender_verified":false""")))
        assertFalse(trusted(flatRow("")))
    }

    @Test
    fun `the conversation's frame follows the opener whose sender the row shows, not the last reply`() {
        // The row names the opener (from_name, from_email): the last reply's verdict says nothing about them.
        val replyOnly = threaded(""","reply_sender_verified":true,"sender_verified":false""")
        assertFalse(trusted(replyOnly))
        assertFalse(trusted(threaded(""","reply_sender_verified":true""")))
        // The reply is a spoof: the opener, verified, is still the avatar shown.
        assertTrue(trusted(threaded(""","reply_sender_verified":false,"sender_verified":true""")))
    }

    @Test
    fun `junk never gets the frame, nor does an unknown folder`() {
        val verified = threaded(""","sender_verified":true""")
        assertTrue(trusted(verified))
        assertFalse(trusted(verified.copy(folder = "Junk")))
        assertFalse(trusted(verified.copy(folder = "INBOX.Junk")))
        assertFalse(trusted(verified.copy(folder = "[Gmail]/Spam")))
        assertFalse(trusted(verified.copy(folder = "")))
    }

    @Test
    fun `the Sent folder, whose avatar is the recipient's, never gets the frame`() {
        val sent = threaded(""","sender_verified":true""").copy(to = listOf(MailAddress("Camille", "camille@autre.ch")))
        // Sent by the user to someone: the avatar is the first recipient's, who nothing vouches for.
        val own = sent.copy(fromEmail = "noe@exemple.ch")
        assertTrue(own.toItem(NOON, unified = false, own = this.own, sentBox = true).toRecipients)
        assertFalse(trusted(own, sentBox = true))
        // A mail of the Sent folder from an address the app does not know: still the recipient's.
        assertFalse(trusted(sent, sentBox = true))
    }

    @Test
    fun `the value is kept for offline reading and comes back as it was`() {
        for (v in listOf(true, false, null)) {
            val back = threaded().copy(senderVerified = v).toCached().toRow()
            assertEquals(v, back.senderVerified)
            assertEquals(v == true, trusted(back))
        }
    }

    @Test
    fun `a change by sync follows the row, and a local edit keeps it`() {
        val before = threaded(""","sender_verified":null""")
        assertFalse(trusted(before))
        // The next read of the list brings the row again with the verdict the server decided since.
        val after = threaded(""","sender_verified":true""")
        assertTrue(trusted(after))
        // And one that turns false is no frame at once.
        assertFalse(trusted(after.copy(senderVerified = false)))
        // Marking read or starring a row does not touch the verdict.
        assertEquals(true, after.withRead(true).senderVerified)
        assertEquals(true, after.copy(isStarred = true).senderVerified)
    }

    private fun found(folder: String, extra: String): MailRow {
        val json = row("1", "2026-12-03T10:00:00.000Z").replace(""""folder":"INBOX"""", """"folder":"$folder"""").dropLast(1) + extra + "}"
        return PlimailHttp.json.decodeFromString(SearchResult.serializer(), json).searchRow()
    }

    @Test
    fun `a found mail follows the same rule, and one in Junk, even moved there later, has none`() {
        val yes = ""","sender_verified":true"""
        assertTrue(trusted(found("INBOX", yes)))
        assertFalse(trusted(found("INBOX", ""","sender_verified":false""")))
        assertFalse(trusted(found("INBOX", "")))
        // The server's search also reads Junk, and a mail moved there keeps its old verdict.
        assertFalse(trusted(found("Junk", yes)))
        assertFalse(trusted(found("Junk E-mail", yes)))
        assertFalse(trusted(found("INBOX.Spam", yes)))
        assertFalse(trusted(found("Bulk Mail", yes)))
        assertFalse(trusted(found("", yes)))
    }

    @Test
    fun `the user's own mail, even alone in a conversation, has none`() {
        val ownMail = threaded(""","sender_verified":true""").copy(fromEmail = "NOE@exemple.ch")
        assertFalse(trusted(ownMail))
        assertTrue(trusted(ownMail.copy(fromEmail = "camille@exemple.ch")))
    }
}
