package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** While the socket holds, nothing polls; without it, as often as before. */
@OptIn(ExperimentalCoroutinesApi::class)
class SocketHoldsTest {
    @Test
    fun `the poll rests while the socket holds and starts again when it is lost`() = runTest {
        val connected = MutableStateFlow(false)
        var asked = 0
        backgroundScope.launch { pollWhileDown(6_000, connected) { asked++ } }
        runCurrent()
        advanceTimeBy(60_001)
        assertEquals(10, asked)
        connected.value = true
        advanceTimeBy(600_000)
        assertEquals(10, asked)
        connected.value = false
        advanceTimeBy(60_001)
        assertEquals(20, asked)
    }

    @Test
    fun `the socket holds once the server accepted the session, and says to read again only then`() = runBlocking<Unit> {
        val mock = MockServer(token = "plmd_test")
        val sockets = LinkedBlockingQueue<WebSocket>()
        mock.server.enqueue(
            MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    sockets.put(webSocket)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }
            }),
        )
        val events = RoomsEvents(PlimailHttp.client(mock.current), mock.api())
        val seen = CopyOnWriteArrayList<LiveEvent>()
        val listening = launch(Dispatchers.Default) { events.events().collect { seen += it } }
        val server = sockets.poll(5, TimeUnit.SECONDS)!!
        kotlinx.coroutines.delay(200)
        assertFalse(events.connected.value)
        assertEquals(emptyList<LiveEvent>(), seen)
        assertFalse(events.sendTyping("c1", null))

        server.send("""{"type":"connected"}""")
        withTimeout(5_000) { events.connected.first { it } }
        withTimeout(5_000) { while (seen.isEmpty()) kotlinx.coroutines.delay(10) }
        assertEquals(listOf<LiveEvent>(LiveEvent.Reconnected), seen)

        server.close(1012, "Restarting")
        withTimeout(5_000) { events.connected.first { !it } }
        listening.cancel()
        mock.close()
    }

    @Test
    fun `every kind of change has its event, a kind from the future changes everything`() {
        fun chat(kind: String, rest: String = "") = changeFrame("""{"type":"chat","kind":"$kind"$rest}""")
        assertEquals(ChatFrame.Altered("c1"), chat("delete", ""","conversationId":"c1","messageId":"m""""))
        assertEquals(ChatFrame.Altered("c1"), chat("voice", ""","conversationId":"c1","messageId":"m""""))
        assertEquals(
            ChatFrame.Reaction("c1", "m", """[{"emoji":"+1","count":1,"me":true}]"""),
            chat("reaction", ""","conversationId":"c1","messageId":"m","reactions":[{"emoji":"+1","count":1,"me":true}]"""),
        )
        assertEquals(ChatFrame.Presence("u1", "away"), chat("presence", ""","presence":{"userId":"u1","status":"away","source":"manual"}"""))
        assertEquals(ChatFrame.Changed(people = false), chat("read", ""","conversationId":"c1","seq":"4""""))
        for (kind in listOf("conversations", "profile", "a-kind-from-the-future")) assertEquals(ChatFrame.Changed(people = true), chat(kind), kind)
        // These have their own.
        for (kind in listOf("message", "edit", "rooms", "bots")) assertNull(chat(kind), kind)
        for (frame in listOf("", "[]", """{"type":"pong"}""", """{"type":"chat"}""")) assertNull(changeFrame(frame), frame)
    }
}
