package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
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
}
