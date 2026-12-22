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
    val obj = try {
        Json.parseToJsonElement(text) as? JsonObject
    } catch (_: Exception) {
        null
    } ?: return false
    fun JsonObject.str(key: String) = this[key]?.let { runCatching { it.jsonPrimitive.content }.getOrNull() }
    return obj.str("type") == "chat" && obj.str("kind") == "rooms"
}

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
                            trySend(true)
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            if (isRoomsEvent(text)) trySend(true)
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
            var first = true
            opened.collect {
                if (first) {
                    first = false
                    pause = FIRST_PAUSE_MS
                }
                send(Unit)
            }
            delay(pause)
            pause = (pause * 2).coerceAtMost(MAX_PAUSE_MS)
        }
    }

    private companion object {
        const val FIRST_PAUSE_MS = 2_000L
        const val MAX_PAUSE_MS = 60_000L
    }
}
