package io.selfhostr.plimail.feature.compose

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.AttachmentUpload
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.openPhoneFile
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.IOException
import java.io.InputStream
import java.net.ProtocolException
import java.net.URLEncoder
import javax.inject.Inject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * A file the user picked: its name, type and size as the system gives them, and how to read it. [source]: where to find it
 * after a restart ([LocalDraftStore.open]), when there is such a place.
 */
class PickedFile(val name: String, val type: String, val size: Long?, val source: String? = null, val open: () -> InputStream)

/** Sends one file to `POST /api/mail/attachments` and reports the bytes sent. */
fun interface AttachmentUploader {
    suspend fun upload(file: PickedFile, onProgress: (sent: Long, total: Long?) -> Unit): AttachmentUpload
}

/**
 * The upload route takes the file itself as the body (spec mail-send, `mailSend.uploadAttachment`), which the
 * generated client cannot send (it would serialize a `java.io.File` as JSON): this goes through the same
 * OkHttp client, so the server address and the device token are those of every other call.
 */
class HttpAttachmentUploader @Inject constructor(private val client: OkHttpClient) : AttachmentUploader {
    override suspend fun upload(file: PickedFile, onProgress: (Long, Long?) -> Unit): AttachmentUpload = try {
        post(file, onProgress)
    } catch (e: ProtocolException) {
        // Not the number of bytes announced: whoever gave the file was wrong about its size.
        if (file.size == null) throw e
        post(PickedFile(file.name, file.type, null, file.source, file.open), onProgress)
    }

    private suspend fun post(file: PickedFile, onProgress: (Long, Long?) -> Unit): AttachmentUpload {
        val request = Request.Builder()
            .url(ServerUrlInterceptor.PLACEHOLDER_BASE + "api/mail/attachments")
            .header("X-Filename", encodeFilename(file.name))
            .post(StreamBody(file, onProgress))
            .build()
        val call = client.newCall(request)
        val response = call.await()
        return response.use { r ->
            val text = r.body?.string().orEmpty()
            if (!r.isSuccessful) {
                val payload = runCatching { PlimailHttp.json.decodeFromString<ErrorPayload>(text) }.getOrNull()
                throw ApiException(r.code, payload)
            }
            PlimailHttp.json.decodeFromString<AttachmentUpload>(text)
        }
    }

    private class StreamBody(private val file: PickedFile, private val onProgress: (Long, Long?) -> Unit) : RequestBody() {
        override fun contentType(): MediaType? =
            file.type.takeIf { Regex("^[\\w.+-]+/[\\w.+-]+$").matches(it) }?.toMediaTypeOrNull() ?: "application/octet-stream".toMediaTypeOrNull()

        override fun contentLength(): Long = file.size ?: -1L

        override fun writeTo(sink: BufferedSink) {
            var sent = 0L
            onProgress(0, file.size)
            openPhoneFile(file.open).use { input ->
                val buffer = ByteArray(CHUNK)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    sink.write(buffer, 0, n)
                    sent += n
                    onProgress(sent, file.size)
                }
            }
        }
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { cancel() }
        enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (!cont.isCancelled) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) = cont.resume(response) { _, r, _ -> r.close() }
            },
        )
    }

    companion object {
        private const val CHUNK = 16 * 1024

        /**
         * `X-Filename`: `encodeURIComponent` of the name, at most 200 characters, without `/`, `\` or a
         * control character (the server refuses them).
         */
        fun encodeFilename(name: String): String {
            val clean = name.filterNot { it == '/' || it == '\\' || it.isISOControl() }.trim().ifEmpty { "fichier" }.take(200)
            return URLEncoder.encode(clean, Charsets.UTF_8.name()).replace("+", "%20").replace("%7E", "~")
                .replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%2A", "*")
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface ComposeModule {
    @Binds
    fun uploader(impl: HttpAttachmentUploader): AttachmentUploader
}
