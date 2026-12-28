package io.selfhostr.plimail.core.push

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatPushTest {
    private val full = """
        {"v":1,"type":"chat_message","key":"chat:c1","conversationId":"c1","messageId":"m1","authorName":"Ann Example",
         "conversationName":"support","mention":true,"excerpt":"@bob can you look at the disk alert?","later":1}
    """.trimIndent().encodeToByteArray()

    @Test
    fun `a chat message payload is read, extra keys ignored`() {
        val p = ChatMessagePayload.parse(full)!!
        assertEquals("c1", p.conversationId)
        assertEquals("chat:c1", p.key)
        assertEquals("Ann Example", p.authorName)
        assertEquals("support", p.conversationName)
        assertTrue(p.mention)
        assertEquals("@bob can you look at the disk alert?", p.excerpt)
        assertEquals("chat:c1", ChatNotifier.tag(p.conversationId))
    }

    @Test
    fun `without previews there is no excerpt`() {
        val p = ChatMessagePayload.parse(
            """{"v":1,"type":"chat_message","conversationId":"c1","authorName":"Ann","conversationName":"support"}""".encodeToByteArray(),
        )!!
        assertNull(p.excerpt)
        assertEquals(ChatNotice("support", null, "Ann"), ChatNotice.of(p))
    }

    @Test
    fun `the title is the conversation name, else the author, the text the excerpt`() {
        val p = ChatMessagePayload.parse(full)!!
        assertEquals(ChatNotice("support", "@bob can you look at the disk alert?", "Ann Example"), ChatNotice.of(p))
        // A direct message carries the author's name as the conversation's: it is not said twice.
        val direct = p.copy(conversationName = "Ann Example")
        assertEquals(ChatNotice("Ann Example", "@bob can you look at the disk alert?", null), ChatNotice.of(direct))
        val unnamed = p.copy(conversationName = " ")
        assertEquals("Ann Example", ChatNotice.of(unnamed).title)
    }

    @Test
    fun `the preview chosen on the phone leaves out the text, or everything`() {
        val p = ChatMessagePayload.parse(full)!!
        assertEquals(ChatNotice("support", null, "Ann Example"), ChatNotice.of(p, NotificationPreview.Sender))
        assertEquals(ChatNotice(null, null, null), ChatNotice.of(p, NotificationPreview.Hidden))
    }

    @Test
    fun `a read removes the notification of the message read, not a newer one`() {
        val p = ChatReadPayload.parse("""{"v":1,"type":"chat_read","key":"chat:c1","conversationId":"c1","messageId":"m1"}""".encodeToByteArray())!!
        assertEquals("c1", p.conversationId)
        assertTrue(p.removes("m1"))
        assertFalse(p.removes("m2"))
        // Shown by an older version of the app, which did not note the message.
        assertTrue(p.removes(null))
        assertNull(ChatReadPayload.parse(full))
        assertNull(ChatMessagePayload.parse("""{"v":1,"type":"chat_read","conversationId":"c1"}""".encodeToByteArray()))
    }

    @Test
    fun `mail and chat payloads are told apart, and anything else is ignored`() {
        val mail = """{"v":1,"type":"new_mail","accountId":"a1","folder":"INBOX","count":1,"messageId":"m1"}""".encodeToByteArray()
        assertNull(ChatMessagePayload.parse(mail))
        assertNotNull(NewMailPayload.parse(mail))
        assertNull(NewMailPayload.parse(full))
        assertNull(ChatMessagePayload.parse("""{"v":2,"type":"chat_message","conversationId":"c1"}""".encodeToByteArray()))
        assertNull(ChatMessagePayload.parse("""{"v":1,"type":"calendar_reminder","conversationId":"c1"}""".encodeToByteArray()))
        assertNull(ChatMessagePayload.parse("not json".encodeToByteArray()))
    }
}
