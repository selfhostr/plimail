package io.selfhostr.plimail

import android.content.Context
import android.net.Uri
import android.os.CancellationSignal
import android.provider.OpenableColumns
import io.selfhostr.plimail.core.ui.share.SharedNames
import io.selfhostr.plimail.core.ui.share.SkipReason
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.io.InputStream
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * One file of another app, read on a thread of its own: its provider can answer never, and no call to it can be
 * interrupted for sure. The app then goes on without that thread, which touches nothing more once it wakes up. [reserve]
 * takes the room of the next bytes, or says there is none.
 */
internal class SharedSource(
    private val context: Context,
    private val uri: Uri,
    private val target: File,
    private val maxFile: Long,
    private val reserve: (Long) -> Boolean,
) {
    /** What the other app calls it, cleaned; null when it says nothing. */
    @Volatile
    var name: String? = null
        private set

    /** The type the other app declares. */
    @Volatile
    var type: String? = null
        private set

    /** The first bytes read. */
    @Volatile
    var head: ByteArray = ByteArray(0)
        private set

    /** The bytes there is room taken for. */
    @Volatile
    var copied: Long = 0L
        private set

    @Volatile
    private var abandoned = false

    /** Goes up with each answer of the other app. */
    @Volatile
    private var steps = 0L

    private val signal = CancellationSignal()
    private val lock = Any()
    private var input: InputStream? = null

    /** Copies the file; null when it is all there. Waits [patienceMs] at most without any answer. */
    suspend fun copy(patienceMs: Long): SkipReason? {
        if (reading.get() >= MAX_READING) return SkipReason.Timeout
        reading.incrementAndGet()
        val result = CompletableDeferred<SkipReason?>()
        thread(name = "share-copy", isDaemon = true) {
            val reason = try {
                read()
            } catch (_: Exception) {
                // Also what another app's provider throws at us: a SecurityException, anything.
                SkipReason.Unreadable
            } finally {
                // Before the answer: the next file needs the place.
                reading.decrementAndGet()
            }
            result.complete(reason)
        }
        try {
            while (true) {
                val before = steps
                val ended = withTimeoutOrNull(patienceMs) { result.await(); true }
                if (ended == true) return result.await()
                if (steps == before) return SkipReason.Timeout
            }
        } finally {
            if (!result.isCompleted) abandon()
        }
    }

    private fun abandon() {
        abandoned = true
        // Off this thread: the other app is asked to stop, and may not answer that either.
        thread(name = "share-abandon", isDaemon = true) {
            runCatching { signal.cancel() }
            runCatching { synchronized(lock) { input }?.close() }
        }
    }

    private fun read(): SkipReason? {
        val resolver = context.contentResolver
        name = runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null, signal)?.use { c ->
                val column = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (column >= 0 && c.moveToFirst()) c.getString(column) else null
            }
        }.getOrNull()?.takeIf { it.isNotBlank() }?.let(SharedNames::clean)
        steps++
        if (abandoned) return SkipReason.Timeout
        type = runCatching { resolver.getType(uri) }.getOrNull()
        steps++
        if (abandoned) return SkipReason.Timeout
        val stream = resolver.openAssetFileDescriptor(uri, "r", signal)?.createInputStream() ?: return SkipReason.Unreadable
        synchronized(lock) { input = stream }
        steps++
        stream.use { source ->
            // The item was deleted with its folder while the other app was thinking.
            if (abandoned) return SkipReason.Timeout
            target.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = source.read(buffer)
                    if (abandoned) return SkipReason.Timeout
                    if (read < 0) break
                    steps++
                    if (copied + read > maxFile) return SkipReason.TooLarge
                    if (target.usableSpace in 0 until KEEP_FREE) return SkipReason.NoSpace
                    if (!reserve(read.toLong())) return SkipReason.StoreFull
                    if (head.size < SharedNames.HEAD) head = (head + buffer.copyOf(read)).copyOf(minOf(SharedNames.HEAD, head.size + read))
                    output.write(buffer, 0, read)
                    copied += read
                }
            }
        }
        return if (copied == 0L) SkipReason.Empty else null
    }

    private companion object {
        const val KEEP_FREE = 200L * 1024 * 1024

        /** Threads still held by apps that do not answer: past a few, no more is given. */
        const val MAX_READING = 4
        val reading = AtomicInteger()
    }
}
