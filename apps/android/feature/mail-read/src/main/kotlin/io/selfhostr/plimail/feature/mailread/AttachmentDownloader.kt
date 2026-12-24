package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import io.selfhostr.plimail.core.network.UserRequests
import io.selfhostr.plimail.core.network.isServerFile
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

sealed interface DownloadProgress {
    data class Running(val read: Long, val total: Long?) : DownloadProgress
    data class Done(val file: File) : DownloadProgress
}

/**
 * Downloads an attachment through the streaming route (`GET /api/mail/messages/:id/attachments/:part`, spec
 * mail.getAttachment) into [root]/<message>/<part>/<name>. The bytes go to `<name>.part` with the ETag beside
 * it; a download cut short resumes with `Range: bytes=<have>-` and `If-Range: <etag>`, so a 206 appends and a
 * 200 (the file changed, or no range support) starts over. A finished file is served from disk.
 */
class AttachmentDownloader(
    private val client: OkHttpClient,
    private val root: File,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    /** Moves on when the mail of the phone is erased (`MailCache.generation`): a download then ends and leaves nothing. */
    private val generation: () -> Int = { 0 },
    /** The user waits for the whole file, not only for the start of the answer ([UserRequests.during]). */
    private val user: UserRequests = UserRequests(),
) {
    private fun target(messageId: String, part: String, filename: String) =
        File(root, "${safeSegment(messageId)}/${safeSegment(part)}/${fileName(filename)}")

    /** Downloaded before, and still here. */
    fun isHere(messageId: String, part: String, filename: String): Boolean = target(messageId, part, filename).isFile

    /** A copy of [kept] under the attachment's own name, the only one another app may see. */
    suspend fun copyOf(kept: File, messageId: String, part: String, filename: String): File = withContext(io) {
        val gen = generation()
        val target = target(messageId, part, filename)
        if (target.length() != kept.length()) {
            target.parentFile?.mkdirs()
            val partial = File(target.path + ".part")
            kept.copyTo(partial, overwrite = true)
            if (gen != generation()) partial.delete()
            if (!partial.renameTo(target)) throw IOException("Could not copy the kept file")
        }
        target.also { stillOurs(it, gen) }
    }

    /** An erase that came while [file] took its name maybe did not see it. */
    private fun stillOurs(file: File, gen: Int) {
        if (gen == generation()) return
        file.delete()
        throw IOException("Erased")
    }

    fun download(messageId: String, part: String, filename: String): Flow<DownloadProgress> =
        flow { user.during { fetch(messageId, part, filename) } }.flowOn(io)

    private suspend fun FlowCollector<DownloadProgress>.fetch(messageId: String, part: String, filename: String) {
        val gen = generation()
        val target = target(messageId, part, filename)
        val dir = checkNotNull(target.parentFile).apply { mkdirs() }
        if (target.isFile) {
            emit(DownloadProgress.Done(target))
            return
        }
        val partial = File(dir, target.name + ".part")
        val etagFile = File(dir, target.name + ".etag")
        var attempts = 0
        while (true) {
            attempts++
            val have = if (partial.isFile) partial.length() else 0L
            val etag = etagFile.takeIf { it.isFile }?.readText()?.trim()?.takeIf { it.isNotEmpty() }
            val request = Request.Builder().url(url(messageId, part)).apply {
                if (have > 0 && etag != null) {
                    header("Range", "bytes=$have-")
                    header("If-Range", etag)
                }
            }.build()
            val restart = client.newCall(request).execute().use { response ->
                // The sign-in page of an airport Wi-Fi is not the file.
                if (response.code in setOf(200, 206) && !response.isServerFile) throw IOException("Not a file of the server")
                if (gen != generation()) throw IOException("Erased")
                when (response.code) {
                    200 -> {
                        val etagHeader = response.header("ETag")
                        if (etagHeader != null) etagFile.writeText(etagHeader) else etagFile.delete()
                        val length = response.body?.contentLength()?.takeIf { it >= 0 }
                        copy(response, partial, append = false, start = 0, total = length)
                        false
                    }
                    206 -> {
                        val range = ContentRange.parse(response.header("Content-Range"))
                        if (range == null || range.first != have) {
                            partial.delete()
                            true
                        } else {
                            copy(response, partial, append = true, start = have, total = range.size)
                            false
                        }
                    }
                    416 -> {
                        // Asked past the end: the part file is whole when its length is the size, else start over.
                        val size = ContentRange.unsatisfiedSize(response.header("Content-Range"))
                        if (size != null && size == have) false else {
                            partial.delete()
                            true
                        }
                    }
                    else -> throw ApiException(
                        response.code,
                        runCatching { PlimailHttp.json.decodeFromString(ErrorPayload.serializer(), response.peekBody(4096).string()) }.getOrNull(),
                    )
                }
            }
            if (!restart) break
            if (attempts >= 2) throw IOException("The attachment could not be resumed")
        }
        etagFile.delete()
        if (gen != generation()) {
            partial.delete()
            throw IOException("Erased")
        }
        if (!partial.renameTo(target)) throw IOException("Could not keep the downloaded file")
        stillOurs(target, gen)
        emit(DownloadProgress.Done(target))
    }

    private suspend fun FlowCollector<DownloadProgress>.copy(response: Response, file: File, append: Boolean, start: Long, total: Long?) {
        val body = response.body ?: throw IOException("Empty response")
        var read = start
        var reported = -1L
        emit(DownloadProgress.Running(read, total))
        body.byteStream().use { input ->
            FileOutputStream(file, append).use { output ->
                val buffer = ByteArray(BUFFER)
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val n = input.read(buffer)
                    if (n < 0) break
                    output.write(buffer, 0, n)
                    read += n
                    if (read - reported >= REPORT_EVERY) {
                        reported = read
                        emit(DownloadProgress.Running(read, total))
                    }
                }
            }
        }
        // A connection cut after the headers ends the body early (spec: "the client sees a short body").
        if (total != null && read < total) throw IOException("Short body: $read of $total bytes")
    }

    companion object {
        private const val BUFFER = 64 * 1024
        private const val REPORT_EVERY = 128 * 1024L

        fun url(messageId: String, part: String): HttpUrl = ServerUrlInterceptor.PLACEHOLDER_BASE.toHttpUrl().newBuilder()
            .addPathSegments("api/mail/messages").addPathSegment(messageId).addPathSegment("attachments").addPathSegment(part)
            .build()

        internal fun safeSegment(value: String) = value.replace(Regex("[^A-Za-z0-9.-]"), "_").trim('.').ifEmpty { "_" }

        /** The sender's file name, without path separators or control characters. */
        internal fun fileName(value: String): String {
            val clean = value.replace(Regex("[/\\\\:\\p{Cntrl}]"), "_").trim().trimStart('.')
            return clean.take(120).ifEmpty { "piece-jointe" }
        }
    }
}

/** `Content-Range: bytes <first>-<last>/<size>` of a 206, and `bytes *&#47;<size>` (unsatisfied) of a 416. */
internal data class ContentRange(val first: Long, val last: Long, val size: Long?) {
    companion object {
        private val range = Regex("""bytes (\d+)-(\d+)/(\d+|\*)""")
        private val unsatisfied = Regex("""bytes \*/(\d+)""")

        fun parse(header: String?): ContentRange? {
            val m = range.matchEntire(header?.trim() ?: return null) ?: return null
            return ContentRange(m.groupValues[1].toLong(), m.groupValues[2].toLong(), m.groupValues[3].toLongOrNull())
        }

        fun unsatisfiedSize(header: String?): Long? {
            val m = unsatisfied.matchEntire(header?.trim() ?: return null) ?: return null
            return m.groupValues[1].toLong()
        }
    }
}
