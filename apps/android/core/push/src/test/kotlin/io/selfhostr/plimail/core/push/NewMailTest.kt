package io.selfhostr.plimail.core.push

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class NewMailTest {
    @Test
    fun `a payload without previews, the count, no sender or subject`() {
        val p = NewMailPayload.parse(
            """{"v":1,"type":"new_mail","accountId":"a1","folder":"INBOX","count":3,"messageId":"m1","unreadCount":14}""".encodeToByteArray(),
        )!!
        assertEquals("m1", p.messageId)
        assertEquals(14, p.unreadCount)
        assertEquals(MailNotice(sender = null, count = 3, subject = null), MailNotice.of(p))
    }

    @Test
    fun `a payload with previews, sender and subject, blank ones left out`() {
        val p = NewMailPayload.parse(
            """{"v":1,"type":"new_mail","accountId":"a1","folder":"INBOX","count":1,"messageId":"m1","from":"Léa Martin","subject":"Réunion…","later":true}""".encodeToByteArray(),
        )!!
        assertEquals(MailNotice("Léa Martin", 1, "Réunion…"), MailNotice.of(p))
        assertEquals(MailNotice(null, 1, null), MailNotice.of(p.copy(from = " ", subject = "", count = 0)))
    }

    @Test
    fun `the preview chosen on the phone leaves out the subject, or the sender too`() {
        val p = NewMailPayload(1, "new_mail", "a1", "INBOX", 1, "m1", from = "Léa Martin", subject = "Réunion")
        assertEquals(MailNotice("Léa Martin", 1, null), MailNotice.of(p, NotificationPreview.Sender))
        assertEquals(MailNotice(null, 1, null), MailNotice.of(p, NotificationPreview.Hidden))
    }

    @Test
    fun `another version or type, or no JSON, is ignored`() {
        assertNull(NewMailPayload.parse("""{"v":2,"type":"new_mail","accountId":"a","folder":"INBOX","count":1,"messageId":"m"}""".encodeToByteArray()))
        assertNull(NewMailPayload.parse("""{"v":1,"type":"calendar","accountId":"a","folder":"INBOX","count":1,"messageId":"m"}""".encodeToByteArray()))
        assertNull(NewMailPayload.parse("not json".encodeToByteArray()))
        assertNull(NewMailPayload.parse("""{"v":1}""".encodeToByteArray()))
    }
}
