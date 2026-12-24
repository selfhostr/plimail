package io.selfhostr.plimail.feature.assistant

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.AiChatBody
import io.selfhostr.plimail.api.models.AiFoundMessage
import io.selfhostr.plimail.api.models.AiRead
import io.selfhostr.plimail.api.models.AiResult
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.SseDelta
import io.selfhostr.plimail.api.models.SseFound
import io.selfhostr.plimail.api.models.SseSearch
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.decodeLenient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.channels.ProducerScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.inject.Inject

/**
 * What the chat stream says, in order: pieces of the answer, the searches the model runs, the mails it reads or finds, and
 * what it wanted to look up in other mails and may not without the person ([Ask]).
 */
sealed interface ChatEvent {
    data class Delta(val text: String) : ChatEvent
    data class Search(val query: String) : ChatEvent

    /** `event: read`: what the model reads as it does (a mail, a part of the calendar, ...), as the contract's `SseRead`. */
    data class Read(val read: AiRead) : ChatEvent
    data class Found(val messages: List<AiFoundMessage>) : ChatEvent

    /** `event: ask` (`SseAsk`): the searches (and the inbox list, `unread` or `waiting`) to allow for this question. */
    data class Ask(val searches: List<String>, val inbox: String?) : ChatEvent
}

/** The assistant's conversation (`ai.chat`). */
fun interface AssistantStream {
    fun chat(body: AiChatBody): Flow<ChatEvent>
}

/** The `error` event of the stream: the provider failed after the first byte. */
class AiStreamException(val code: String?, message: String?) : IOException(message ?: code ?: "ai stream error")

/** What `ai.run` streams for a text action: pieces of the answer, then the final result. */
sealed interface RunEvent {
    data class Delta(val text: String) : RunEvent
    data class Result(val result: AiResult) : RunEvent
}

/** One action of the assistant on a message (`ai.run`), streamed when the server streams it. */
fun interface AssistantRunStream {
    fun run(body: AiRunBody): Flow<RunEvent>
}

/**
 * `POST /api/ai/chat` answers `text/event-stream` (`event: delta`, in search mode `event: search` and one
 * `event: found`, then `event: done`, or one `event: error`), which the generated client cannot read: this goes
 * through the same OkHttp client, so the server address and the device token are those of every other call. The
 * body is the generated [AiChatBody]. A stream that ends with neither `done` nor `error` is a failure, as the spec
 * says. Cancelling the collector cancels the call, even while a read waits for the next byte.
 *
 * `POST /api/ai/run` with `Accept: text/event-stream, application/json` (iOS `aiRun`): a text action streams
 * `delta` pieces then one `result`; `tasks` and `event` (and a server that does not stream) answer one JSON
 * `AiResult`, given as one [RunEvent.Delta] and its [RunEvent.Result].
 */
class HttpAssistantStream @Inject constructor(client: OkHttpClient) : AssistantStream, AssistantRunStream {
    // The provider has up to 120 s (`AI_TIMEOUT_SECONDS`) from the request to the last byte.
    private val client = client.newBuilder().readTimeout(130, TimeUnit.SECONDS).build()

    override fun chat(body: AiChatBody): Flow<ChatEvent> =
        sse("chat", "text/event-stream", PlimailHttp.requestJson.encodeToString(AiChatBody.serializer(), body), json = null) { event, payload ->
            when (event) {
                "delta" -> PlimailHttp.json.decodeLenient<SseDelta>(payload).text.takeIf { it.isNotEmpty() }?.let { send(ChatEvent.Delta(it)) }
                "search" -> send(ChatEvent.Search(PlimailHttp.json.decodeLenient<SseSearch>(payload).query))
                // What a later server adds to a read it can say (a new kind of look) is no failure: the line is left out.
                "read" -> runCatching { PlimailHttp.json.decodeLenient<AiRead>(payload) }.getOrNull()?.let { send(ChatEvent.Read(it)) }
                "found" -> send(ChatEvent.Found(PlimailHttp.json.decodeLenient<SseFound>(payload).messages))
                "ask" -> askOf(payload)?.let { send(it) }
                "done" -> return@sse true
            }
            false
        }

    override fun run(body: AiRunBody): Flow<RunEvent> = sse(
        "run",
        "text/event-stream, application/json",
        PlimailHttp.requestJson.encodeToString(AiRunBody.serializer(), body),
        json = { text ->
            val result = PlimailHttp.json.decodeLenient<AiResult>(text)
            if (result.text.isNotEmpty()) send(RunEvent.Delta(result.text))
            send(RunEvent.Result(result))
        },
    ) { event, payload ->
        when (event) {
            "delta" -> PlimailHttp.json.decodeLenient<SseDelta>(payload).text.takeIf { it.isNotEmpty() }?.let { send(RunEvent.Delta(it)) }
            "result" -> {
                send(RunEvent.Result(PlimailHttp.json.decodeLenient<AiResult>(payload)))
                return@sse true
            }
        }
        false
    }

    /**
     * Posts [body] to `/api/ai/[path]` and reads the event stream: [onEvent] gets each event but `error`, and says
     * when the stream is over. A JSON answer goes to [json] when given (else it is a failure).
     */
    private fun <T> sse(
        path: String,
        accept: String,
        body: String,
        json: (suspend ProducerScope<T>.(String) -> Unit)?,
        onEvent: suspend ProducerScope<T>.(event: String, payload: String) -> Boolean,
    ): Flow<T> = channelFlow {
        val request = Request.Builder()
            .url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/ai/" + path)
            .header("Accept", accept)
            .post(body.toRequestBody(JSON))
            .build()
        val call = client.newCall(request)
        // The read below blocks: cancelling the collector ("Arrêter") must close the call itself to wake it up.
        val watcher = launch {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    val text = response.body?.string().orEmpty()
                    throw ApiException(response.code, runCatching { PlimailHttp.json.decodeFromString<ErrorPayload>(text) }.getOrNull())
                }
                val responseBody = response.body ?: throw IOException("ai $path: no body")
                val type = responseBody.contentType()
                if (json != null && !(type?.type == "text" && type.subtype == "event-stream")) {
                    json(responseBody.string())
                    return@channelFlow
                }
                val source = responseBody.source()
                var event = "message"
                val data = StringBuilder()
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val line = source.readUtf8Line() ?: throw IOException("ai $path: the stream ended before its end")
                    when {
                        line.isEmpty() -> {
                            val payload = data.toString()
                            data.clear()
                            if (event == "error") {
                                val o = runCatching { PlimailHttp.json.decodeFromString<JsonObject>(payload) }.getOrNull()
                                fun field(name: String) = (o?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
                                throw AiStreamException(field("code"), field("error"))
                            }
                            if (onEvent(event, payload)) return@channelFlow
                            event = "message"
                        }
                        line.startsWith(":") -> Unit
                        line.startsWith("event:") -> event = line.removePrefix("event:").trim()
                        line.startsWith("data:") -> {
                            if (data.isNotEmpty()) data.append('\n')
                            data.append(line.removePrefix("data:").removePrefix(" "))
                        }
                    }
                }
            }
        } catch (e: IOException) {
            // Stopped: the read the cancel woke fails, and that is the stop, not a failure. Rethrown as is, the
            // IOException would win over the cancellation whenever this ends before the collector resumes.
            ensureActive()
            throw e
        } finally {
            watcher.cancel()
            call.cancel()
        }
    }.flowOn(Dispatchers.IO)

    private companion object {
        val JSON = "application/json".toMediaType()

        /** The `ask` event, read by hand: not a schema of the spec the client is generated from. Nothing to ask for: null. */
        fun askOf(payload: String): ChatEvent.Ask? {
            val o = runCatching { PlimailHttp.json.decodeFromString<JsonObject>(payload) }.getOrNull() ?: return null
            val searches = (o["searches"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            val inbox = (o["inbox"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it == "unread" || it == "waiting" }
            return if (searches.isEmpty() && inbox == null) null else ChatEvent.Ask(searches, inbox)
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface AssistantStreamModule {
    @Binds
    fun assistantStream(impl: HttpAssistantStream): AssistantStream

    @Binds
    fun assistantRunStream(impl: HttpAssistantStream): AssistantRunStream
}
