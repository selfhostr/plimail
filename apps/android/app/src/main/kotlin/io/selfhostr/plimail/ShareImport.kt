package io.selfhostr.plimail

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.ui.share.SharedNames
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SkipReason
import io.selfhostr.plimail.core.ui.share.SkippedFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import kotlin.coroutines.coroutineContext

/** What an outside app's `ACTION_SEND` or `ACTION_SEND_MULTIPLE` asks to share, before anything of it is read. */
internal data class ShareRequest(
    val text: String = "",
    val subject: String = "",
    val files: List<Uri> = emptyList(),
    /** The conversation of a direct share; any app can name one, so it only preselects. */
    val shortcut: String? = null,
) {
    companion object {
        /** `EXTRA_TEXT` can be a whole page: far more than a message or a mail needs is cut. */
        const val MAX_TEXT = 100_000
        private const val MAX_SUBJECT = 300
        private const val MAX_SHORTCUT = 100

        /** Null for any other action, and for extras that cannot be read (a class this app does not have, a wrong type). */
        fun parse(intent: Intent?): ShareRequest? = try {
            when (intent?.action) {
                Intent.ACTION_SEND -> of(
                    intent,
                    listOfNotNull(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)),
                    listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)),
                )
                Intent.ACTION_SEND_MULTIPLE -> of(
                    intent,
                    intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT) ?: listOfNotNull(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)),
                    IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty(),
                )
                else -> null
            }
        } catch (_: RuntimeException) {
            null
        }

        private fun of(intent: Intent, texts: List<CharSequence?>, files: List<Uri?>) = ShareRequest(
            text = texts.filterNotNull().joinToString("\n") { it.take(MAX_TEXT) }.replace("\r\n", "\n").filter { it != '\u0000' }.take(MAX_TEXT).trim(),
            subject = (intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TITLE))
                ?.take(MAX_SUBJECT)?.map { if (it.isISOControl()) ' ' else it }?.joinToString("")?.trim().orEmpty(),
            files = files.filterNotNull().distinct(),
            shortcut = intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)?.takeIf { it.length <= MAX_SHORTCUT },
        )
    }
}

/**
 * Copies a [ShareRequest] into the [store], while the permission to read it lasts. Only `content://` of another app is
 * opened: a path, or an address of Plimail's own providers, would make this app read its own private files for whoever
 * asked. Names, sizes and types are those of the bytes read, not of what the other app says.
 */
internal class ShareImport(
    private val context: Context,
    private val store: ShareStore,
    private val maxFile: Long = MAX_FILE,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** The id of the item, or null when nothing of it can be shared. Cancelled: nothing stays. */
    suspend fun run(request: ShareRequest): String? = withContext(Dispatchers.IO) {
        val id = store.newId()
        var kept = false
        try {
            val files = mutableListOf<SharedFile>()
            val skipped = mutableListOf<SkippedFile>()
            for (uri in request.files) {
                if (files.size >= MAX_FILES) {
                    // Said once, for the first one left out; a hostile list can be very long.
                    skipped += SkippedFile(nameOf(uri), SkipReason.TooMany)
                    break
                }
                if (skipped.size >= MAX_FILES) break
                if (!accepted(uri)) {
                    skipped += SkippedFile(SharedNames.clean(uri.lastPathSegment), SkipReason.Refused)
                    continue
                }
                val name = nameOf(uri)
                val key = "f${files.size}"
                val target = store.file(id, key)
                val reason = try {
                    copy(uri, target)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Also what another app's provider throws at us: a SecurityException, anything.
                    SkipReason.Unreadable
                }
                if (reason != null) {
                    target.delete()
                    skipped += SkippedFile(name, reason)
                    continue
                }
                val head = target.inputStream().use { input -> ByteArray(SharedNames.HEAD).let { it.copyOf(input.read(it).coerceAtLeast(0)) } }
                val declared = runCatching { context.contentResolver.getType(uri) }.getOrNull()
                files += SharedFile(key, name, SharedNames.type(head, declared), target.length())
            }
            val item = SharedItem(id, now(), request.text, request.subject, files, skipped, target = request.shortcut)
            if (item.empty) return@withContext null
            store.save(item)
            kept = true
            // Cancelled during the last write: the screen is gone, nobody would open it.
            coroutineContext.ensureActive()
            id
        } catch (e: CancellationException) {
            kept = false
            throw e
        } catch (_: java.io.IOException) {
            null
        } finally {
            if (!kept) store.delete(id)
        }
    }

    internal fun accepted(uri: Uri): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        // `content://10@authority/…` names the same provider for another user of the phone.
        val authority = uri.authority?.substringAfterLast('@')?.takeIf { it.isNotEmpty() } ?: return false
        val own = context.packageName
        if (authority == own || authority.startsWith("$own.")) return false
        return context.packageManager.resolveContentProvider(authority, 0)?.packageName != own
    }

    private fun nameOf(uri: Uri): String {
        val shown = if (!accepted(uri)) null else runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                val column = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (column >= 0 && c.moveToFirst()) c.getString(column) else null
            }
        }.getOrNull()
        return SharedNames.clean(shown?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment)
    }

    /** Streams [uri] into [target], stopping at the limit whatever size was announced; null when it is all there. */
    private suspend fun copy(uri: Uri, target: File): SkipReason? {
        val input: InputStream = context.contentResolver.openInputStream(uri) ?: return SkipReason.Unreadable
        input.use {
            target.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    coroutineContext.ensureActive()
                    val read = input.read(buffer)
                    if (read < 0) break
                    total += read
                    if (total > maxFile) return SkipReason.TooLarge
                    if (target.usableSpace in 0 until KEEP_FREE) return SkipReason.NoSpace
                    output.write(buffer, 0, read)
                }
                return if (total == 0L) SkipReason.Empty else null
            }
        }
    }

    companion object {
        /** The most a server can accept (`CHAT_ATTACHMENT_MAX_BYTES`); its own limit is checked before the upload. */
        const val MAX_FILE = 104_857_600L
        const val MAX_FILES = 30
        private const val KEEP_FREE = 200L * 1024 * 1024
    }
}
