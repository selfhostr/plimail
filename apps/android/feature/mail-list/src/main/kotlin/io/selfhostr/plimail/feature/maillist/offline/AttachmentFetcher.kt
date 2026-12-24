package io.selfhostr.plimail.feature.maillist.offline

import io.selfhostr.plimail.core.database.PartialFile
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.Background
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.isServerFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.io.OutputStream
import javax.inject.Inject

internal sealed interface Fetched {
    data class Done(val bytes: Long) : Fetched

    /** Larger than asked for: [bytes] at least. */
    data class TooLarge(val bytes: Long) : Fetched

    /** The network or the battery changed while it waited: not asked now. */
    data object NotNow : Fetched
}

/**
 * Downloads an attachment (`mail.getAttachment`) into a [PartialFile], going on where a cut download stopped
 * (`Range` and `If-Range`). A failure throws like the generated APIs do.
 */
class AttachmentFetcher @Inject constructor(@Background private val client: OkHttpClient) {
    /** [open] gives the stream that writes the file from that byte on: its end, or 0 to start over. */
    internal suspend fun fetch(job: Download.File, maxBytes: Long, partial: PartialFile, open: suspend (from: Long) -> OutputStream): Fetched {
        try {
            return withContext(Dispatchers.IO) {
                // The part kept is not of this file any more: once more, from the start.
                run(job, maxBytes, partial, open) ?: run(job, maxBytes, partial, open) ?: throw IOException("the part kept does not match")
            }
        } catch (e: IOException) {
            // A call cancelled with its coroutine fails with an IOException too.
            currentCoroutineContext().ensureActive()
            throw e
        }
    }

    private suspend fun run(job: Download.File, maxBytes: Long, partial: PartialFile, open: suspend (Long) -> OutputStream): Fetched? {
        val have = partial.data.length()
        val etag = partial.etag.takeIf { it.isFile && have > 0 }?.readText()?.takeIf { it.isNotBlank() }
        val request = Request.Builder().url(
            ServerUrlInterceptor.PLACEHOLDER_BASE.toHttpUrl().newBuilder()
                .addPathSegments("api/mail/messages").addPathSegment(job.messageId).addPathSegment("attachments").addPathSegment(job.part).build(),
        ).apply {
            // The length and the ranges of the file itself.
            header("Accept-Encoding", "identity")
            if (etag != null) header("Range", "bytes=$have-").header("If-Range", etag)
        }.build()
        return coroutineScope {
            val call = client.newCall(request)
            // A blocked read ends with the coroutine, not with the time-out.
            val watch = launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    call.cancel()
                }
            }
            try {
                call.execute().use { receive(it, job, maxBytes, partial, have, open) }
            } finally {
                watch.cancel()
            }
        }
    }

    private suspend fun receive(
        response: Response,
        job: Download.File,
        maxBytes: Long,
        partial: PartialFile,
        have: Long,
        open: suspend (Long) -> OutputStream,
    ): Fetched? {
        val range = response.header("Content-Range")?.let { contentRange.matchEntire(it.trim()) }
        if (response.code == 416 && have > 0) {
            // Asked past the end: it was whole already (the process ended before it was kept).
            if (response.header("Content-Range")?.trim() == "bytes */$have") return Fetched.Done(have)
            partial.delete()
            return null
        }
        if (response.code == 206 && range?.groupValues?.get(1)?.toLong() != have) {
            partial.delete()
            return null
        }
        // Its header tells our server's file from a page put in its place, never the look of the content: an attachment may
        // well be a page, whatever type its sender gave it.
        if (!response.isServerFile) {
            if (response.isSuccessful) throw IOException("not a file of our server")
            val payload = runCatching { PlimailHttp.json.decodeFromString(ErrorPayload.serializer(), response.peekBody(ERROR_BYTES).string()) }.getOrNull()
            throw ApiException(response.code, payload)
        }
        val body = response.body ?: throw IOException("no body")
        val start = if (response.code == 206) have else 0
        val total = if (response.code == 206) range?.groupValues?.get(2)?.toLongOrNull() else body.contentLength().takeIf { it >= 0 }
        if (total != null && total > maxBytes) return Fetched.TooLarge(total).also { partial.delete() }
        val input = body.byteStream()
        val buffer = ByteArray(BUFFER)
        var n = input.read(buffer)
        var read = start
        open(start).use { output ->
            if (start == 0L) response.header("ETag")?.let { partial.etag.writeText(it) } ?: partial.etag.delete()
            while (n >= 0) {
                currentCoroutineContext().ensureActive()
                output.write(buffer, 0, n)
                read += n
                if (read > maxBytes) return Fetched.TooLarge(read).also { partial.delete() }
                n = input.read(buffer)
            }
        }
        if (total != null && read < total) throw IOException("cut at $read of $total bytes")
        return Fetched.Done(read)
    }

    private companion object {
        const val BUFFER = 64 * 1024
        const val ERROR_BYTES = 4096L
        val contentRange = Regex("""bytes (\d+)-\d+/(\d+|\*)""")
    }
}
