package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.network.openPhoneFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import java.io.ByteArrayOutputStream
import java.io.InputStream
import javax.inject.Inject
import kotlin.math.max

/** A file the user picked: what the thread says of it before it is sent, and a way to read it. */
internal class PickedFile(val name: String, val mime: String, val size: Long, val open: () -> InputStream)

/** What the chat reads from the phone's pickers (the Photo Picker, the document picker), kept apart for the tests. */
internal interface ChatFiles {
    suspend fun describe(uri: String): PickedFile

    /** The picture at [uri] as a JPEG of at most [PHOTO_SIDE] on its long side: the profile photo, whatever the format picked. */
    suspend fun photoJpeg(uri: String): ByteArray

    companion object {
        const val PHOTO_SIDE = 1024
    }
}

internal class ContentChatFiles @Inject constructor(@ApplicationContext private val context: Context) : ChatFiles {
    override suspend fun describe(uri: String): PickedFile = withContext(Dispatchers.IO) {
        val parsed = Uri.parse(uri)
        var name: String? = null
        var size = -1L
        context.contentResolver.query(parsed, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                name = c.getString(0)
                size = if (c.isNull(1)) -1L else c.getLong(1)
            }
        }
        val declared = context.contentResolver.getType(parsed)?.takeIf { it.contains('/') && it != "application/octet-stream" }
        val shown = name?.takeIf { it.isNotBlank() } ?: parsed.lastPathSegment?.substringAfterLast('/') ?: "fichier"
        val mime = declared ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(shown.substringAfterLast('.', "").lowercase())
            ?: "application/octet-stream"
        // A provider that does not say its size: counted by reading once.
        if (size < 0) {
            size = context.contentResolver.openInputStream(parsed)?.use { s ->
                var total = 0L
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = s.read(buffer)
                    if (n < 0) break
                    total += n
                }
                total
            } ?: 0L
        }
        PickedFile(shown, mime, size) { context.contentResolver.openInputStream(parsed) ?: throw java.io.FileNotFoundException(uri) }
    }

    override suspend fun photoJpeg(uri: String): ByteArray = withContext(Dispatchers.IO) {
        val parsed = Uri.parse(uri)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(parsed)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= ChatFiles.PHOTO_SIDE) sample *= 2
        val bitmap = context.contentResolver.openInputStream(parsed)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        } ?: throw java.io.IOException("unreadable photo")
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 88, out)
        out.toByteArray()
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal abstract class ChatFilesModule {
    @Binds
    abstract fun files(impl: ContentChatFiles): ChatFiles
}

/** The file as a request body, telling [onProgress] (0..1) as the bytes leave. */
internal class UploadBody(
    private val type: MediaType?,
    private val size: Long,
    private val open: () -> InputStream,
    /** Written once at most: OkHttp then does not start a cut upload again by itself, unseen. */
    private val once: Boolean = false,
    private val onProgress: (Float) -> Unit = {},
) : RequestBody() {
    override fun isOneShot(): Boolean = once

    override fun contentType(): MediaType? = type

    override fun contentLength(): Long = size

    // A retry (a redirect, a dropped connection) reads the file again from the start.
    override fun writeTo(sink: BufferedSink) {
        var sent = 0L
        openPhoneFile(open).source().use { source ->
            while (true) {
                val read = source.read(sink.buffer, SEGMENT)
                if (read < 0) break
                sink.emit()
                sent += read
                if (size > 0) onProgress((sent.toFloat() / size).coerceIn(0f, 1f))
            }
        }
    }

    private companion object {
        const val SEGMENT = 16L * 1024
    }
}

internal fun PickedFile.uploadBody(onProgress: (Float) -> Unit): RequestBody =
    UploadBody(mime.toMediaTypeOrNull() ?: "application/octet-stream".toMediaTypeOrNull(), size, open, onProgress = onProgress)
