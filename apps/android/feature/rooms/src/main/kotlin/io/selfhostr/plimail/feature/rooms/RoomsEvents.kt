package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.shareIn
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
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
internal fun isRoomsEvent(text: String): Boolean = isChatEvent(text, "rooms")

/** The chat event `bots`: the bots or their commands changed, read `chat.bots` again (specs/api/chat-bots.md). */
internal fun isBotsEvent(text: String): Boolean = isChatEvent(text, "bots")

private fun isChatEvent(text: String, kind: String): Boolean {
    val obj = frame(text) ?: return false
    return obj.str("type") == "chat" && obj.str("kind") == kind
}

/** The first frame of a session the server accepted (specs/ws.md: `{"type":"connected"}`). */
internal fun isConnectedFrame(text: String): Boolean = frame(text)?.str("type") == "connected"

/** The chat event `edit`: a message changed. Gives its conversation, null for any other frame (specs/ws.md). */
internal fun editedConversation(text: String): String? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat" || obj.str("kind") != "edit") return null
    return obj.str("conversationId") ?: obj["message"]?.let { (it as? JsonObject)?.str("conversationId") }
}

/** The `quote` an `edit` or `delete` frame carries (what the replies to that message now show of it), as raw JSON. */
internal fun quoteFrame(text: String): ChatFrame.Quote? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat" || (obj.str("kind") != "edit" && obj.str("kind") != "delete")) return null
    val quote = obj["quote"] as? JsonObject ?: return null
    val conversation = obj.str("conversationId") ?: (obj["message"] as? JsonObject)?.str("conversationId") ?: return null
    return ChatFrame.Quote(conversation, quote.toString())
}

private fun frame(text: String): JsonObject? = try {
    Json.parseToJsonElement(text) as? JsonObject
} catch (_: Exception) {
    null
}

private fun JsonObject.str(key: String) = this[key]?.let { runCatching { it.jsonPrimitive.takeIf { p -> p !is JsonNull }?.content }.getOrNull() }

/** What the one socket tells: it (re)opened, the rooms or the bots changed, a message of a conversation was edited. */
internal sealed interface ChatFrame {
    data object Open : ChatFrame
    data object Rooms : ChatFrame
    data object Bots : ChatFrame
    data class Edit(val conversationId: String) : ChatFrame
    data class Quote(val conversationId: String, val quote: String) : ChatFrame
}

/** What a chat screen follows on the socket (see [ChatLive]). */
sealed interface LiveEvent {
    /** The socket (re)opened: nothing is replayed, so the screen reads again and forgets who was typing. */
    data object Reconnected : LiveEvent

    data class Edited(val conversationId: String) : LiveEvent

    /** An edit or a delete of a message: [quote] is the JSON of its `ChatReplyTo` for the replies at hand. */
    data class Quote(val conversationId: String, val quote: String) : LiveEvent
}

/**
 * The chat module's view of the socket for the open conversation. Collecting [events] holds the socket open (it closes
 * with the last collector), so a screen collects only while it is on the front.
 */
interface ChatLive {
    fun events(): Flow<LiveEvent>
}

/** A tick each time the rooms changed on the server. */
internal fun interface RoomTicks {
    fun ticks(): Flow<Unit>
}

/**
 * The chat module's view of the same socket: a tick each time the bots or their commands changed (it reads `chat.bots`
 * again), and the id of the conversation of each message edited (a bot's "now playing" card changes often).
 */
interface BotTicks {
    fun botTicks(): Flow<Unit>

    fun edits(): Flow<String>
}

/**
 * The server's one WebSocket for the chat events the phone follows (rooms, bots, edits). The device token goes as the
 * bearer of the upgrade (specs/api/auth.md, "WebSocket binding"), never in the URL. It is opened while at least one
 * collector needs it and closed with the last one, whoever it serves. It comes back after a loss, with a pause that
 * grows and goes back to the short one only after the server said `connected`; nothing is replayed, so a tick is also
 * sent at each (re)connection: the callers read again.
 */
@Singleton
internal class RoomsEvents(source: Flow<ChatFrame>, scope: CoroutineScope) : RoomTicks, BotTicks, ChatLive {
    @Inject
    constructor(client: OkHttpClient) : this(socket(client), CoroutineScope(SupervisorJob() + Dispatchers.Default))

    private val frames: Flow<ChatFrame> = source.shareIn(scope, SharingStarted.WhileSubscribed(), replay = 0)

    override fun ticks(): Flow<Unit> = frames.filter { it == ChatFrame.Open || it == ChatFrame.Rooms }.map { }

    override fun botTicks(): Flow<Unit> = frames.filter { it == ChatFrame.Open || it == ChatFrame.Bots }.map { }

    override fun edits(): Flow<String> = frames.filterIsInstance<ChatFrame.Edit>().map { it.conversationId }

    override fun events(): Flow<LiveEvent> = frames.mapNotNull {
        when (it) {
            ChatFrame.Open -> LiveEvent.Reconnected
            is ChatFrame.Edit -> LiveEvent.Edited(it.conversationId)
            is ChatFrame.Quote -> LiveEvent.Quote(it.conversationId, it.quote)
            else -> null
        }
    }

    private companion object {
        const val FIRST_PAUSE_MS = 2_000L
        const val MAX_PAUSE_MS = 60_000L

        private enum class Raw { Open, Accepted }

        fun socket(client: OkHttpClient): Flow<ChatFrame> {
            val http = client.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(25, TimeUnit.SECONDS).build()
            return channelFlow {
                var pause = FIRST_PAUSE_MS
                while (true) {
                    val opened = callbackFlow<Any> {
                        val request = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "ws").build()
                        val socket = http.newWebSocket(
                            request,
                            object : WebSocketListener() {
                                override fun onOpen(webSocket: WebSocket, response: Response) {
                                    trySend(Raw.Open)
                                }

                                override fun onMessage(webSocket: WebSocket, text: String) {
                                    when {
                                        isConnectedFrame(text) -> trySend(Raw.Accepted)
                                        isRoomsEvent(text) -> trySend(ChatFrame.Rooms)
                                        isBotsEvent(text) -> trySend(ChatFrame.Bots)
                                        else -> {
                                            editedConversation(text)?.let { trySend(ChatFrame.Edit(it)) }
                                            quoteFrame(text)?.let { trySend(it) }
                                        }
                                    }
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
                        // An upgrade the server then drops (a bad token) is not a good connection: the pause only goes
                        // back to the short one after the server has said `connected`.
                        when (it) {
                            Raw.Accepted -> pause = FIRST_PAUSE_MS
                            Raw.Open -> send(ChatFrame.Open)
                            is ChatFrame -> send(it)
                        }
                    }
                    delay(pause)
                    pause = (pause * 2).coerceAtMost(MAX_PAUSE_MS)
                }
            }
        }
    }
}
