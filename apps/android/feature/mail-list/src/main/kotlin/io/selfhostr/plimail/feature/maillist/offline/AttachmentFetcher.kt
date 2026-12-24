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

    /** What came is not what the mail says it is (a page instead of a PDF): not kept. */
    data object NotTheFile : Fetched
}

/**
 * Downloads an attachment (`mail.getAttachment`) into a [PartialFile], going on where a cut download stopped
 * (`Range` and `If-Range`). A failure throws like the generated APIs do.
 */
class AttachmentFetcher @Inject constructor(@Background private val client: OkHttpClient) {
    /** [open] gives the stream to write to, at the end of the file or at its start. */
    internal suspend fun fetch(job: Download.File, maxBytes: Long, partial: PartialFile, open: suspend (append: Boolean) -> OutputStream): Fetched {
        try {
            return withContext(Dispatchers.IO) { run(job, maxBytes, partial, open) }
        } catch (e: IOException) {
            // A call cancelled with its coroutine fails with an IOException too.
            currentCoroutineContext().ensureActive()
            throw e
        }
    }

    private suspend fun run(job: Download.File, maxBytes: Long, partial: PartialFile, open: suspend (Boolean) -> OutputStream): Fetched {
        val have = partial.data.length()
        val etag = partial.etag.takeIf { it.isFile && have > 0 }?.readText()?.takeIf { it.isNotBlank() }
        val request = Request.Builder().url(
            ServerUrlInterceptor.PLACEHOLDER_BASE.toHttpUrl().newBuilder()
                .addPathSegments("api/mail/messages").addPathSegment(job.messageId).addPathSegment("attachments").addPathSegment(job.part).build(),
        ).apply {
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
        open: suspend (Boolean) -> OutputStream,
    ): Fetched {
        val range = response.header("Content-Range")?.let { contentRange.matchEntire(it.trim()) }
        if (response.code == 416 || (response.code == 206 && range?.groupValues?.get(1)?.toLong() != have)) {
            partial.delete()
            throw IOException("the part kept does not match, the next pass starts over")
        }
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
        if (start == 0L && n > 0 && !plausible(job.type, job.filename, buffer.copyOf(minOf(n, SNIFF)))) return Fetched.NotTheFile
        var read = start
        open(start > 0).use { output ->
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
        const val SNIFF = 512
        const val ERROR_BYTES = 4096L
        val contentRange = Regex("""bytes (\d+)-\d+/(\d+|\*)""")
    }
}

/**
 * False when a file said to be a PDF, a pass or an image starts like a web page: a page put in front of the server, which
 * must never be kept as the document. Any other type may well be a page (a bank's « .xls » often is).
 */
internal fun plausible(type: String, filename: String, start: ByteArray): Boolean {
    val ext = filename.substringAfterLast('.', "").lowercase()
    val binary = ext in setOf("pdf", "pkpass", "png", "jpg", "jpeg", "gif", "webp") ||
        type.trim().lowercase().let { it.startsWith("application/pdf") || it.startsWith("application/vnd.apple.pkpass") || (it.startsWith("image/") && "svg" !in it) }
    if (!binary) return true
    val text = start.decodeToString().trimStart('﻿', ' ', '\n', '\r', '\t').lowercase()
    return listOf("<!doctype html", "<html", "<head", "<body", "<script", "<meta", "<!--").none { text.startsWith(it) }
}
