package io.selfhostr.plimail.feature.compose

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.AiChatBody
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.inject.Inject

/** The assistant's conversation (`ai.chat`): the pieces of the answer as they arrive. */
fun interface AiChatClient {
    fun chat(body: AiChatBody): Flow<String>
}

/** The `error` event of the stream: the provider failed after the first byte. */
class AiStreamException(val code: String?, message: String?) : IOException(message ?: code ?: "ai stream error")

/**
 * `POST /api/ai/chat` answers `text/event-stream` (`event: delta` with `{"text"}`, then `event: done`, or one
 * `event: error`), which the generated client cannot read: this goes through the same OkHttp client, so the server
 * address and the device token are those of every other call. The body is the generated [AiChatBody]. A stream that
 * ends with neither `done` nor `error` is a failure, as the spec says (read as `ai_unreachable`).
 */
class HttpAiChatClient @Inject constructor(client: OkHttpClient) : AiChatClient {
    // The provider has up to 120 s (`AI_TIMEOUT_SECONDS`) from the request to the last byte.
    private val client = client.newBuilder().readTimeout(130, TimeUnit.SECONDS).build()

    override fun chat(body: AiChatBody): Flow<String> = flow {
        val request = Request.Builder()
            .url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/ai/chat")
            .header("Accept", "text/event-stream")
            .post(PlimailHttp.requestJson.encodeToString(AiChatBody.serializer(), body).toRequestBody(JSON))
            .build()
        val call = client.newCall(request)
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
                                "delta" -> PlimailHttp.json.decodeFromString<Delta>(payload).text.takeIf { it.isNotEmpty() }?.let { emit(it) }
                                "done" -> return@flow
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
            call.cancel()
        }
    }.flowOn(Dispatchers.IO)

    /** `data` of `event: delta` (`SseDelta` of the contract, not reached by a route so not generated). */
    @Serializable
    private class Delta(val text: String = "")

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface AiChatModule {
    @Binds
    fun aiChat(impl: HttpAiChatClient): AiChatClient
}
