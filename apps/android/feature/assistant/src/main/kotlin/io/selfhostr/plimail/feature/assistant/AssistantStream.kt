package io.selfhostr.plimail.feature.assistant

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.AiChatBody
import io.selfhostr.plimail.api.models.AiFoundMessage
import io.selfhostr.plimail.api.models.SseDelta
import io.selfhostr.plimail.api.models.SseFound
import io.selfhostr.plimail.api.models.SseSearch
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.inject.Inject

/** What the chat stream says, in order: pieces of the answer, the searches the model runs, the mails it found. */
sealed interface ChatEvent {
    data class Delta(val text: String) : ChatEvent
    data class Search(val query: String) : ChatEvent
    data class Found(val messages: List<AiFoundMessage>) : ChatEvent
}

/** The assistant's conversation (`ai.chat`). */
fun interface AssistantStream {
    fun chat(body: AiChatBody): Flow<ChatEvent>
}

/** The `error` event of the stream: the provider failed after the first byte. */
class AiStreamException(val code: String?, message: String?) : IOException(message ?: code ?: "ai stream error")

/**
 * `POST /api/ai/chat` answers `text/event-stream` (`event: delta`, in search mode `event: search` and one
 * `event: found`, then `event: done`, or one `event: error`), which the generated client cannot read: this goes
 * through the same OkHttp client, so the server address and the device token are those of every other call. The
 * body is the generated [AiChatBody]. A stream that ends with neither `done` nor `error` is a failure, as the spec
 * says. Cancelling the collector cancels the call, even while a read waits for the next byte.
 */
class HttpAssistantStream @Inject constructor(client: OkHttpClient) : AssistantStream {
    // The provider has up to 120 s (`AI_TIMEOUT_SECONDS`) from the request to the last byte.
    private val client = client.newBuilder().readTimeout(130, TimeUnit.SECONDS).build()

    override fun chat(body: AiChatBody): Flow<ChatEvent> = channelFlow {
        val request = Request.Builder()
            .url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/ai/chat")
            .header("Accept", "text/event-stream")
            .post(PlimailHttp.requestJson.encodeToString(AiChatBody.serializer(), body).toRequestBody(JSON))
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
                val source = response.body?.source() ?: throw IOException("ai chat: no body")
                var event = "message"
                val data = StringBuilder()
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val line = source.readUtf8Line() ?: throw IOException("ai chat: the stream ended without done")
                    when {
                        line.isEmpty() -> {
                            val payload = data.toString()
                            data.clear()
                            when (event) {
                                "delta" -> PlimailHttp.json.decodeFromString<SseDelta>(payload).text.takeIf { it.isNotEmpty() }?.let { send(ChatEvent.Delta(it)) }
                                "search" -> send(ChatEvent.Search(PlimailHttp.json.decodeFromString<SseSearch>(payload).query))
                                "found" -> send(ChatEvent.Found(PlimailHttp.json.decodeFromString<SseFound>(payload).messages))
                                "done" -> return@channelFlow
                                "error" -> {
                                    val o = runCatching { PlimailHttp.json.decodeFromString<JsonObject>(payload) }.getOrNull()
                                    fun field(name: String) = (o?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
                                    throw AiStreamException(field("code"), field("error"))
                                }
                            }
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
        } finally {
            watcher.cancel()
            call.cancel()
        }
    }.flowOn(Dispatchers.IO)

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface AssistantStreamModule {
    @Binds
    fun assistantStream(impl: HttpAssistantStream): AssistantStream
}
