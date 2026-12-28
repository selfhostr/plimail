package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.LiveMail
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.shareIn
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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

/** `chat_typing` (specs/ws.md): [userId] is typing in the conversation, or in the replies of the post [parentId]. */
internal fun typingFrame(text: String): ChatFrame.Typing? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat_typing") return null
    val conversation = obj.str("conversationId") ?: return null
    val user = obj.str("userId") ?: return null
    return ChatFrame.Typing(conversation, obj.str("parentId"), user, obj.str("name").orEmpty())
}

/**
 * The chat events that say what changed besides the messages themselves (specs/api/chat.md#websocket). A kind this app
 * does not know counts as a change of everything: what it is about must not wait for the next opening.
 */
internal fun changeFrame(text: String): ChatFrame? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat") return null
    val conversation = obj.str("conversationId")
    return when (obj.str("kind")) {
        null, "message", "edit", "rooms", "bots" -> null
        "delete", "voice" -> conversation?.let { ChatFrame.Altered(it) }
        "reaction" -> {
            val message = obj.str("messageId")
            val reactions = obj["reactions"] as? JsonArray
            if (conversation == null || message == null || reactions == null) null else ChatFrame.Reaction(conversation, message, reactions.toString())
        }
        "presence" -> (obj["presence"] as? JsonObject)?.let { p ->
            val user = p.str("userId")
            val status = p.str("status")
            if (user == null || status == null) null else ChatFrame.Presence(user, status)
        }
        "read" -> ChatFrame.Changed(people = false)
        else -> ChatFrame.Changed(people = true)
    }
}

/** The chat event `message`: someone's message arrived in a conversation (and, with it, they stopped typing). */
internal fun postedFrame(text: String): ChatFrame.Posted? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat" || obj.str("kind") != "message") return null
    val message = obj["message"] as? JsonObject
    val conversation = obj.str("conversationId") ?: message?.str("conversationId") ?: return null
    return ChatFrame.Posted(conversation, message?.str("authorId"), message?.str("parentId"), message?.str("id"))
}

/** The `quote` an `edit` or `delete` frame carries (what the replies to that message now show of it), as raw JSON. */
internal fun quoteFrame(text: String): ChatFrame.Quote? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "chat" || (obj.str("kind") != "edit" && obj.str("kind") != "delete")) return null
    val quote = obj["quote"] as? JsonObject ?: return null
    val conversation = obj.str("conversationId") ?: (obj["message"] as? JsonObject)?.str("conversationId") ?: return null
    return ChatFrame.Quote(conversation, quote.toString())
}

/** `new_messages` (specs/ws.md): a folder got mail. It names five at most; `count` says how many there are. */
internal fun newMailFrame(text: String): ChatFrame.Mail? {
    val obj = frame(text) ?: return null
    if (obj.str("type") != "new_messages") return null
    val account = obj.str("accountId") ?: return null
    val folder = obj.str("folder") ?: return null
    // Only « Notify me » mail filed elsewhere: nothing new in this folder.
    val count = obj.str("count")?.toIntOrNull()?.also { if (it <= 0) return null }
    val ids = (obj["messages"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.str("id") }
    return ChatFrame.Mail(MailNews.Arrived(account, folder, ids, all = ids.isNotEmpty() && count == ids.size))
}

/**
 * The other mail events: a list read before may hold mail that left. `folder_updated` names the folder the mail went to as
 * often as the one it came from, so only the account counts.
 */
internal fun mailChangeFrame(text: String): ChatFrame.Mail? {
    val obj = frame(text) ?: return null
    return when (obj.str("type")) {
        "sync_complete", "flags_synced", "folder_updated", "folder_emptied" -> ChatFrame.Mail(MailNews.Changed(obj.str("accountId")))
        "message_flags" -> {
            val changes = (obj["changes"] as? JsonArray).orEmpty().mapNotNull { change ->
                val c = change as? JsonObject ?: return@mapNotNull null
                MailNews.Flags(
                    id = c.str("id") ?: return@mapNotNull null,
                    read = c.str("is_read")?.toBooleanStrictOrNull(),
                    starred = c.str("is_starred")?.toBooleanStrictOrNull(),
                    labels = (c["labels"] as? JsonArray)?.mapNotNull { runCatching { it.jsonPrimitive.content }.getOrNull() },
                )
            }
            if (changes.isEmpty()) null else ChatFrame.Mail(MailNews.Flagged(changes))
        }
        else -> null
    }
}

/** What the phone says on the socket: `{"type":"typing","conversationId","parentId"?}` (specs/ws.md#typing). */
internal fun typingPayload(conversationId: String, parentId: String?): String = buildJsonObject {
    put("type", "typing")
    put("conversationId", conversationId)
    if (parentId != null) put("parentId", parentId)
}.toString()

private fun frame(text: String): JsonObject? = try {
    Json.parseToJsonElement(text) as? JsonObject
} catch (_: Exception) {
    null
}

private fun JsonObject.str(key: String) = this[key]?.let { runCatching { it.jsonPrimitive.takeIf { p -> p !is JsonNull }?.content }.getOrNull() }

/** What the one socket tells: it (re)opened, the rooms or the bots changed, a message of a conversation was edited, mail came. */
internal sealed interface ChatFrame {
    data object Open : ChatFrame
    data object Rooms : ChatFrame
    data object Bots : ChatFrame
    data class Edit(val conversationId: String) : ChatFrame
    data class Typing(val conversationId: String, val parentId: String?, val userId: String, val name: String) : ChatFrame
    data class Posted(val conversationId: String, val authorId: String?, val parentId: String?, val messageId: String? = null) : ChatFrame

    /** A message was deleted, or its voice note written out. */
    data class Altered(val conversationId: String) : ChatFrame

    /** The reactions of a message as this user sees them, as raw JSON. */
    data class Reaction(val conversationId: String, val messageId: String, val reactions: String) : ChatFrame
    data class Presence(val userId: String, val status: String) : ChatFrame

    /** The conversations changed; [people]: maybe their members, names or photos too, not only what was read. */
    data class Changed(val people: Boolean) : ChatFrame
    data class Quote(val conversationId: String, val quote: String) : ChatFrame
    data class Mail(val news: MailNews) : ChatFrame
}

/** What a chat screen follows on the socket (see [ChatLive]). */
sealed interface LiveEvent {
    /** The socket (re)opened: nothing is replayed, so the screen reads again and forgets who was typing. */
    data object Reconnected : LiveEvent

    data class Typing(val conversationId: String, val parentId: String?, val userId: String, val name: String) : LiveEvent

    /** A message arrived: [authorId] is no longer typing in [conversationId] (in the post [parentId], if any). */
    data class Posted(val conversationId: String, val authorId: String?, val parentId: String?, val messageId: String? = null) : LiveEvent

    /** A message is no longer what it was: edited, deleted, its voice note written out. */
    data class Edited(val conversationId: String) : LiveEvent

    /** An edit or a delete of a message: [quote] is the JSON of its `ChatReplyTo` for the replies at hand. */
    data class Quote(val conversationId: String, val quote: String) : LiveEvent

    /** The reactions of a message, the JSON of its `ChatReaction[]` for this user. */
    data class Reaction(val conversationId: String, val messageId: String, val reactions: String) : LiveEvent

    /** What a member shows now: `online`, `away`, `dnd` or `offline`. */
    data class Presence(val userId: String, val status: String) : LiveEvent

    /** The list of conversations is to read again; [people]: the members and their photos too. */
    data class Changed(val people: Boolean) : LiveEvent
}

/**
 * The chat module's view of the socket for the open conversation. Collecting [events] holds the socket open (it closes
 * with the last collector), so a screen collects only while it is on the front. [sendTyping] says it to the server and
 * is false when no accepted socket is there to carry it: nothing is queued or sent later.
 */
interface ChatLive {
    /** The server accepted the socket and it holds: every change comes by [events], a screen has nothing to ask meanwhile. */
    val connected: StateFlow<Boolean> get() = NeverConnected

    fun events(): Flow<LiveEvent>

    fun sendTyping(conversationId: String, parentId: String?): Boolean
}

private val NeverConnected: StateFlow<Boolean> = MutableStateFlow(false)

/**
 * Asks again every [intervalMs] while the socket does not hold, and not at all while it does (it says what changed, and
 * what was missed is read when it comes back). A socket that died without a word is found out by its pings.
 */
suspend fun pollWhileDown(intervalMs: Long, connected: Flow<Boolean>, tick: () -> Unit) =
    connected.distinctUntilChanged().collectLatest { up ->
        while (!up) {
            delay(intervalMs)
            tick()
        }
    }

/** The accepted socket, for what the phone sends. */
internal class SocketSender {
    @Volatile
    private var socket: WebSocket? = null
    val connected = MutableStateFlow(false)

    @Synchronized
    fun accepted(by: WebSocket) {
        socket = by
        connected.value = true
    }

    /** [by] ended; another one may be there already. */
    @Synchronized
    fun lost(by: WebSocket) {
        if (socket !== by) return
        socket = null
        connected.value = false
    }

    fun send(text: String): Boolean = socket?.send(text) ?: false
}

/** A tick each time the rooms changed on the server. */
internal fun interface RoomTicks {
    /** See [ChatLive.connected]. */
    val connected: StateFlow<Boolean> get() = NeverConnected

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

/** A close with 1008 and the reason the server writes for a signed-out or locked session (specs/ws.md). */
internal fun isSessionRefusal(code: Int, reason: String) = code == 1008 && (reason == "Unauthorized" || reason == "Locked")

/**
 * The server's one WebSocket for the events the phone follows (rooms, bots, messages, new mail). The device token goes as the
 * bearer of the upgrade (specs/api/auth.md, "WebSocket binding"), never in the URL. It is opened while at least one
 * collector needs it and closed with the last one, whoever it serves. It comes back after a loss, with a pause that
 * grows and goes back to the short one only after the server said `connected`; nothing is replayed, so a tick is also
 * sent at each (re)connection: the callers read again.
 */
@Singleton
internal class RoomsEvents(
    source: Flow<ChatFrame>,
    scope: CoroutineScope,
    private val sender: (String) -> Boolean = { false },
    override val connected: StateFlow<Boolean> = NeverConnected,
) : RoomTicks, BotTicks, ChatLive, LiveMail {
    @Inject
    constructor(client: OkHttpClient, auth: AuthApi) : this(SocketSender(), client, auth)

    private constructor(sender: SocketSender, client: OkHttpClient, auth: AuthApi) : this(
        sender, client, CoroutineScope(SupervisorJob() + Dispatchers.Default), auth,
    )

    /**
     * The server closed the socket with 1008 "Unauthorized" or "Locked": the session is over or the account locked. The
     * answer of `auth.me` is what tells the app so (a 401 ends the session as for any request, a lock shows), at once
     * and not at the next request, which may be far away.
     */
    private constructor(sender: SocketSender, client: OkHttpClient, scope: CoroutineScope, auth: AuthApi) : this(
        socket(client, sender) { scope.launch { runCatching { auth.authMe() } } }, scope, sender::send, sender.connected,
    )

    private val frames: Flow<ChatFrame> = source.shareIn(scope, SharingStarted.WhileSubscribed(), replay = 0)

    override fun ticks(): Flow<Unit> = frames.filter { it == ChatFrame.Open || it == ChatFrame.Rooms }.map { }

    override fun botTicks(): Flow<Unit> = frames.filter { it == ChatFrame.Open || it == ChatFrame.Bots }.map { }

    override fun edits(): Flow<String> = frames.filterIsInstance<ChatFrame.Edit>().map { it.conversationId }

    override fun events(): Flow<LiveEvent> = frames.mapNotNull {
        when (it) {
            ChatFrame.Open -> LiveEvent.Reconnected
            is ChatFrame.Typing -> LiveEvent.Typing(it.conversationId, it.parentId, it.userId, it.name)
            is ChatFrame.Posted -> LiveEvent.Posted(it.conversationId, it.authorId, it.parentId, it.messageId)
            is ChatFrame.Altered -> LiveEvent.Edited(it.conversationId)
            is ChatFrame.Reaction -> LiveEvent.Reaction(it.conversationId, it.messageId, it.reactions)
            is ChatFrame.Presence -> LiveEvent.Presence(it.userId, it.status)
            is ChatFrame.Changed -> LiveEvent.Changed(it.people)
            is ChatFrame.Edit -> LiveEvent.Edited(it.conversationId)
            is ChatFrame.Quote -> LiveEvent.Quote(it.conversationId, it.quote)
            else -> null
        }
    }

    override fun news(): Flow<MailNews> = frames.mapNotNull {
        when (it) {
            ChatFrame.Open -> MailNews.Connected
            is ChatFrame.Mail -> it.news
            else -> null
        }
    }

    override fun sendTyping(conversationId: String, parentId: String?): Boolean = sender(typingPayload(conversationId, parentId))

    private companion object {
        const val FIRST_PAUSE_MS = 2_000L
        const val MAX_PAUSE_MS = 60_000L

        private object Accepted

        fun socket(client: OkHttpClient, sender: SocketSender, onRefused: () -> Unit = {}): Flow<ChatFrame> {
            val http = PlimailHttp.socketClient(client).readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(25, TimeUnit.SECONDS).build()
            return channelFlow {
                var pause = FIRST_PAUSE_MS
                while (true) {
                    val opened = callbackFlow<Any> {
                        val request = Request.Builder().url(ServerUrlInterceptor.PLACEHOLDER_BASE + "ws").build()
                        val socket = http.newWebSocket(
                            request,
                            object : WebSocketListener() {
                                override fun onMessage(webSocket: WebSocket, text: String) {
                                    when {
                                        isConnectedFrame(text) -> {
                                            // Only a session the server accepted carries what the phone says.
                                            sender.accepted(webSocket)
                                            trySend(Accepted)
                                        }
                                        isRoomsEvent(text) -> trySend(ChatFrame.Rooms)
                                        isBotsEvent(text) -> trySend(ChatFrame.Bots)
                                        else -> {
                                            editedConversation(text)?.let { trySend(ChatFrame.Edit(it)) }
                                            quoteFrame(text)?.let { trySend(it) }
                                            typingFrame(text)?.let { trySend(it) }
                                            postedFrame(text)?.let { trySend(it) }
                                            newMailFrame(text)?.let { trySend(it) }
                                            mailChangeFrame(text)?.let { trySend(it) }
                                            changeFrame(text)?.let { trySend(it) }
                                        }
                                    }
                                }

                                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                                    if (isSessionRefusal(code, reason)) onRefused()
                                    webSocket.close(1000, null)
                                }

                                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                                    sender.lost(webSocket)
                                    close()
                                }

                                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                                    sender.lost(webSocket)
                                    close()
                                }
                            },
                        )
                        awaitClose {
                            sender.lost(socket)
                            socket.cancel()
                        }
                    }
                    opened.collect {
                        // An upgrade the server then drops (a bad token) is not a good connection: the pause only goes
                        // back to the short one after the server has said `connected`.
                        when (it) {
                            // Read again only from here: what comes from now on is told, what came before is in the answer.
                            Accepted -> {
                                pause = FIRST_PAUSE_MS
                                send(ChatFrame.Open)
                            }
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
