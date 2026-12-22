package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Whether one frame of the server's `/ws` is the chat event `rooms` ("read `chat.rooms` again", specs/api/chat-rooms.md).
 * Any other frame is not: a kind this app does not know, another event, a pong, something that is not JSON.
 */
internal fun isRoomsEvent(text: String): Boolean {
    val obj = frame(text) ?: return false
    return obj.str("type") == "chat" && obj.str("kind") == "rooms"
}

/** The first frame of a session the server accepted (specs/ws.md: `{"type":"connected"}`). */
internal fun isConnectedFrame(text: String): Boolean = frame(text)?.str("type") == "connected"

private fun frame(text: String): JsonObject? = try {
    Json.parseToJsonElement(text) as? JsonObject
} catch (_: Exception) {
    null
}

private fun JsonObject.str(key: String) = this[key]?.let { runCatching { it.jsonPrimitive.content }.getOrNull() }

/** A tick each time the rooms changed on the server. */
internal fun interface RoomTicks {
    fun ticks(): Flow<Unit>
}

/**
 * The server's WebSocket, for one thing: a tick each time the rooms changed. The device token goes as the bearer of the
 * upgrade (specs/api/auth.md, "WebSocket binding"), never in the URL. The socket comes back after a loss, with a pause
 * that grows; nothing is replayed, so a tick is also sent at each (re)connection: the caller reads the rooms again.
 */
@Singleton
internal class RoomsEvents @Inject constructor(client: OkHttpClient) : RoomTicks {
    private val http: OkHttpClient = client.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(25, TimeUnit.SECONDS).build()

    /** Cold: the socket lives while the flow is collected. */
    override fun ticks(): Flow<Unit> = channelFlow {
        var pause = FIRST_PAUSE_MS
        while (true) {
            val opened = callbackFlow {
                val request = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "ws").build()
                val socket = http.newWebSocket(
                    request,
                    object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            trySend(Frame.Open)
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            if (isConnectedFrame(text)) trySend(Frame.Accepted) else if (isRoomsEvent(text)) trySend(Frame.Rooms)
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(1000, null)
                        }

                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                            close()
                        }

                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                            close()
                        }
                    },
                )
                awaitClose { socket.cancel() }
            }
            opened.collect {
                // An upgrade the server then drops (a bad token) is not a good connection: the pause only goes back
                // to the short one after the server has said `connected`.
                if (it == Frame.Accepted) pause = FIRST_PAUSE_MS else send(Unit)
            }
            delay(pause)
            pause = (pause * 2).coerceAtMost(MAX_PAUSE_MS)
        }
    }

    private enum class Frame { Open, Accepted, Rooms }

    private companion object {
        const val FIRST_PAUSE_MS = 2_000L
        const val MAX_PAUSE_MS = 60_000L
    }
}
