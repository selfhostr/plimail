package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.MailNews
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.cancel
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/** The frames of `/ws` that mean "read the rooms again": only the chat event `rooms`, and anything else is harmless. */
class RoomsEventsTest {
    @Test
    fun `the chat event of kind rooms is the tick`() {
        assertTrue(isRoomsEvent("""{"type":"chat","kind":"rooms"}"""))
        assertTrue(isRoomsEvent("""{"kind":"rooms","type":"chat","extra":1}"""))
    }

    @Test
    fun `other chat kinds, unknown kinds and other events are not`() {
        for (kind in listOf("message", "read", "conversations", "reaction", "profile", "presence", "edit", "delete", "voice", "a-kind-from-the-future", "")) {
            assertFalse(isRoomsEvent("""{"type":"chat","kind":"$kind"}"""), kind)
        }
        assertFalse(isRoomsEvent("""{"type":"new_messages","kind":"rooms"}"""))
        assertFalse(isRoomsEvent("""{"type":"chat"}"""))
        assertFalse(isRoomsEvent("""{"type":"pong"}"""))
    }

    @Test
    fun `a frame that is not an object, or not JSON, does not throw`() {
        for (frame in listOf("", "pong", "[]", "null", "42", "\"chat\"", "{", """{"type":{"a":1},"kind":[1]}""", """{"type":null,"kind":null}""")) {
            assertFalse(isRoomsEvent(frame), frame)
        }
    }

    @Test
    fun `the connected frame is the one that tells the server accepted the session`() {
        assertTrue(isConnectedFrame("""{"type":"connected"}"""))
        assertFalse(isConnectedFrame("""{"type":"chat","kind":"rooms"}"""))
        assertFalse(isConnectedFrame("not json"))
    }

    @Test
    fun `the chat event of kind bots is its own tick and never the rooms one`() {
        assertTrue(isBotsEvent("""{"type":"chat","kind":"bots"}"""))
        assertFalse(isRoomsEvent("""{"type":"chat","kind":"bots"}"""))
        assertFalse(isBotsEvent("""{"type":"chat","kind":"rooms"}"""))
        for (frame in listOf("", "pong", "[]", """{"type":"chat"}""", """{"type":"new_messages","kind":"bots"}""", """{"type":"chat","kind":["bots"]}""")) {
            assertFalse(isBotsEvent(frame), frame)
        }
    }

    @Test
    fun `an edit frame gives its conversation, nothing else does`() {
        assertEquals("c1", editedConversation("""{"type":"chat","kind":"edit","conversationId":"c1","messageId":"m"}"""))
        assertEquals("c2", editedConversation("""{"type":"chat","kind":"edit","message":{"conversationId":"c2"}}"""))
        for (frame in listOf("", """{"type":"chat","kind":"message","conversationId":"c1"}""", """{"type":"chat","kind":"edit"}""", """{"type":"x","kind":"edit","conversationId":"c1"}""", "[]")) {
            assertNull(editedConversation(frame), frame)
        }
    }

    /** One connection serves rooms, bots and edits: opened by the first collector, closed with the last. */
    @Test
    fun `rooms and bots share one socket that lives while someone listens`() = kotlinx.coroutines.runBlocking {
        var opened = 0
        var closed = 0
        val bus = MutableSharedFlow<ChatFrame>(extraBufferCapacity = 16)
        val source = callbackFlow<ChatFrame> {
            opened++
            val job = launch { bus.collect { send(it) } }
            awaitClose { closed++; job.cancel() }
        }
        val scope = CoroutineScope(Job() + Dispatchers.Default)
        val events = RoomsEvents(source, scope)
        val rooms = mutableListOf<Unit>()
        val bots = mutableListOf<Unit>()
        val edits = mutableListOf<String>()
        val a = scope.launch { events.ticks().collect { rooms += it } }
        val b = scope.launch { events.botTicks().collect { bots += it } }
        val c = scope.launch { events.edits().collect { edits += it } }
        withTimeout(5_000) { while (opened == 0) delay(10) }
        delay(200)
        assertEquals(1, opened)
        bus.emit(ChatFrame.Rooms)
        bus.emit(ChatFrame.Bots)
        bus.emit(ChatFrame.Edit("c1"))
        bus.emit(ChatFrame.Open)
        withTimeout(5_000) { while (rooms.size < 2 || bots.size < 2 || edits.isEmpty()) delay(10) }
        // Each one hears its own and the reconnection tick, not the other's.
        assertEquals(2, rooms.size)
        assertEquals(2, bots.size)
        assertEquals(listOf("c1"), edits)
        a.cancel(); b.cancel()
        delay(300)
        assertEquals(0, closed)
        c.cancel()
        withTimeout(5_000) { while (closed == 0) delay(10) }
        assertEquals(1, opened)
        assertEquals(1, closed)
        scope.cancel()
    }

    @Test
    fun `a typing frame gives its conversation, post, person and name`() {
        val t = typingFrame("""{"type":"chat_typing","conversationId":"c1","parentId":null,"userId":"u1","name":"Léa"}""")
        assertEquals(ChatFrame.Typing("c1", null, "u1", "Léa"), t)
        assertEquals("p1", typingFrame("""{"type":"chat_typing","conversationId":"c1","parentId":"p1","userId":"u1","name":"Léa"}""")?.parentId)
        for (frame in listOf("", """{"type":"chat","kind":"typing"}""", """{"type":"chat_typing","userId":"u1"}""", """{"type":"chat_typing","conversationId":"c1"}""", "[]")) {
            assertNull(typingFrame(frame), frame)
        }
    }

    @Test
    fun `a message frame says who posted where`() {
        val f = postedFrame("""{"type":"chat","kind":"message","conversationId":"c1","message":{"id":"m","authorId":"u1","parentId":null,"conversationId":"c1"}}""")
        assertEquals(ChatFrame.Posted("c1", "u1", null, "m"), f)
        assertEquals("p9", postedFrame("""{"type":"chat","kind":"message","conversationId":"c1","message":{"authorId":"u1","parentId":"p9"}}""")?.parentId)
        assertNull(postedFrame("""{"type":"chat","kind":"edit","conversationId":"c1","message":{"authorId":"u1"}}"""))
    }

    @Test
    fun `a new_messages frame names the folder and its mail, any other frame does not`() {
        fun frame(count: Int, vararg ids: String) =
            """{"type":"new_messages","accountId":"a1","folder":"INBOX","messages":[${ids.joinToString(",") { """{"id":"$it","subject":null}""" }}],"count":$count,"alertMessages":[],"alertCount":0}"""
        assertEquals(MailNews.Arrived("a1", "INBOX", listOf("m1", "m2"), all = true), newMailFrame(frame(2, "m1", "m2"))?.news)
        assertEquals(false, (newMailFrame(frame(9, "m1", "m2", "m3", "m4", "m5"))?.news as MailNews.Arrived).all)
        // Filed elsewhere by a rule: nothing came in this folder.
        assertNull(newMailFrame(frame(0)))
        for (other in listOf("", "[]", """{"type":"sync_complete","accountId":"a1"}""", """{"type":"new_messages","folder":"INBOX"}""", """{"type":"chat","kind":"message"}""")) {
            assertNull(newMailFrame(other), other)
        }
    }

    @Test
    fun `mail that left or changed is told by its account, a flag by its message`() {
        for (type in listOf("sync_complete", "flags_synced", "folder_updated", "folder_emptied")) {
            assertEquals(MailNews.Changed("a1"), mailChangeFrame("""{"type":"$type","accountId":"a1","folder":"Archive"}""")?.news, type)
        }
        assertEquals(MailNews.Changed(null), mailChangeFrame("""{"type":"sync_complete","accountId":null}""")?.news)
        assertEquals(
            MailNews.Flagged(listOf(MailNews.Flags("m1", true, null, null), MailNews.Flags("m2", null, false, listOf("l1")))),
            mailChangeFrame("""{"type":"message_flags","changes":[{"id":"m1","is_read":true},{"id":"m2","is_starred":false,"labels":["l1"]},{"is_read":true}]}""")?.news,
        )
        for (other in listOf("", "[]", """{"type":"folder_counts","accountId":"a1"}""", """{"type":"message_flags","changes":[]}""", """{"type":"new_messages","accountId":"a1","folder":"INBOX","count":1}""")) {
            assertNull(mailChangeFrame(other), other)
        }
    }

    @Test
    fun `an edit or a delete frame with a quote gives it, one without gives nothing`() {
        val edit = quoteFrame("""{"type":"chat","kind":"edit","conversationId":"c1","message":{"id":"m"},"quote":{"id":"m","seq":"4","excerpt":"Salut","deleted":false}}""")
        assertEquals("c1", edit?.conversationId)
        assertTrue(edit!!.quote.contains(""""excerpt":"Salut""""))
        assertEquals("c1", quoteFrame("""{"type":"chat","kind":"delete","conversationId":"c1","messageId":"m","seq":"4","quote":{"id":"m"}}""")?.conversationId)
        assertNull(quoteFrame("""{"type":"chat","kind":"edit","conversationId":"c1"}"""))
        assertNull(quoteFrame("""{"type":"chat","kind":"message","conversationId":"c1","quote":{"id":"m"}}"""))
    }

    @Test
    fun `what the phone says of typing is the frame of the spec`() {
        assertEquals("""{"type":"typing","conversationId":"c1"}""", typingPayload("c1", null))
        assertEquals("""{"type":"typing","conversationId":"c1","parentId":"p1"}""", typingPayload("c1", "p1"))
    }

    @Test
    fun `live events are the frames a chat screen follows, and the signal goes through the sender`() = kotlinx.coroutines.runBlocking {
        val bus = MutableSharedFlow<ChatFrame>(extraBufferCapacity = 16)
        val sent = mutableListOf<String>()
        val scope = CoroutineScope(Job() + Dispatchers.Default)
        val events = RoomsEvents(flow { bus.collect { emit(it) } }, scope, sender = { sent += it; true })
        val got = mutableListOf<LiveEvent>()
        val job = scope.launch { events.events().collect { got += it } }
        delay(200)
        bus.emit(ChatFrame.Rooms)
        bus.emit(ChatFrame.Open)
        bus.emit(ChatFrame.Typing("c1", null, "u1", "Léa"))
        bus.emit(ChatFrame.Posted("c1", "u1", null))
        bus.emit(ChatFrame.Edit("c1"))
        bus.emit(ChatFrame.Quote("c1", "{}"))
        withTimeout(5_000) { while (got.size < 5) delay(10) }
        assertEquals(
            listOf(LiveEvent.Reconnected, LiveEvent.Typing("c1", null, "u1", "Léa"), LiveEvent.Posted("c1", "u1", null), LiveEvent.Edited("c1"), LiveEvent.Quote("c1", "{}")),
            got.toList(),
        )
        assertTrue(events.sendTyping("c1", "p1"))
        assertEquals(listOf("""{"type":"typing","conversationId":"c1","parentId":"p1"}"""), sent)
        job.cancel()
        scope.cancel()
    }

    @org.junit.jupiter.api.Test
    fun `only 1008 Unauthorized or Locked asks the session again`() {
        org.junit.jupiter.api.Assertions.assertTrue(isSessionRefusal(1008, "Unauthorized"))
        org.junit.jupiter.api.Assertions.assertTrue(isSessionRefusal(1008, "Locked"))
        org.junit.jupiter.api.Assertions.assertFalse(isSessionRefusal(1008, "Too many sockets"))
        org.junit.jupiter.api.Assertions.assertFalse(isSessionRefusal(1000, "Unauthorized"))
        org.junit.jupiter.api.Assertions.assertFalse(isSessionRefusal(1001, ""))
    }
}
