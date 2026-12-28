package io.selfhostr.plimail

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.ui.share.SharedNames
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SkipReason
import io.selfhostr.plimail.core.ui.share.SkippedFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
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

/** How a copy ended: an item for the share screen, or nothing, with the reason when there is one to say. */
internal sealed interface ShareCopied {
    data class Item(val id: String) : ShareCopied
    data class Nothing(val reason: SkipReason? = null) : ShareCopied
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
    private val patienceMs: Long = PATIENCE_MS,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** Cancelled: it ends at once and nothing stays, even when the other app does not answer. */
    suspend fun run(request: ShareRequest): ShareCopied = withContext(Dispatchers.IO) {
        if (!store.hasRoom()) return@withContext ShareCopied.Nothing(SkipReason.StoreFull)
        val id = store.newId()
        var kept = false
        try {
            val files = mutableListOf<SharedFile>()
            val skipped = mutableListOf<SkippedFile>()
            // An app that did not answer for one file will not for the next: not the same wait again for each.
            var silent = false
            for (uri in request.files) {
                val fallback = SharedNames.clean(uri.lastPathSegment)
                if (files.size >= MAX_FILES) {
                    // Said once, for the first one left out; a hostile list can be very long.
                    skipped += SkippedFile(fallback, SkipReason.TooMany)
                    break
                }
                if (skipped.size >= MAX_FILES) break
                if (silent) {
                    skipped += SkippedFile(fallback, SkipReason.Timeout)
                    continue
                }
                if (!accepted(uri)) {
                    skipped += SkippedFile(fallback, SkipReason.Refused)
                    continue
                }
                val key = "f${files.size}"
                val target = store.file(id, key)
                val source = SharedSource(context, uri, target, maxFile) { store.reserve(id, it) }
                val reason = source.copy(patienceMs)
                val name = source.name ?: fallback
                if (reason == null) {
                    files += SharedFile(key, name, SharedNames.type(source.head, source.type), source.copied)
                    continue
                }
                target.delete()
                store.release(id, source.copied)
                skipped += SkippedFile(name, reason)
                silent = reason == SkipReason.Timeout
            }
            val item = SharedItem(id, now(), request.text, request.subject, files, skipped, target = request.shortcut)
            if (item.empty) return@withContext ShareCopied.Nothing(skipped.firstOrNull()?.reason)
            coroutineContext.ensureActive()
            store.save(item)
            kept = true
            ShareCopied.Item(id)
        } catch (_: java.io.IOException) {
            ShareCopied.Nothing(SkipReason.NoSpace)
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

    companion object {
        /** The most a server can accept (`CHAT_ATTACHMENT_MAX_BYTES`); its own limit is checked before the upload. */
        const val MAX_FILE = 104_857_600L
        const val MAX_FILES = 30

        /** Without a single byte or answer. Long: an app of a cloud storage downloads the file before it gives any. */
        const val PATIENCE_MS = 60_000L
    }
}
