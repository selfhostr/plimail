package io.selfhostr.plimail.feature.compose

import android.content.Context
import android.content.Intent
import android.net.Uri
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.InputStream
import javax.inject.Singleton

/** A file of a kept message: what is needed to find it again, never its bytes. */
@Serializable
data class KeptFile(
    val name: String,
    val type: String,
    val size: Long?,
    /** On the server since [uploadedAt] (epoch ms), where an upload nobody uses lasts a day. */
    val serverId: String? = null,
    val uploadedAt: Long = 0,
    /** Where the phone reads it again ([LocalDraftStore.open]). */
    val source: String? = null,
    /** The SHA-256 of its bytes. */
    val print: String? = null,
    /** A file of the message being forwarded, or an inline image of the quote. */
    val forwarded: ForwardedFile? = null,
)

/**
 * The copy the phone keeps of a message being written, so that neither a lost network nor the end of the process loses it.
 * Like the kept mail: private storage, out of the backups, behind the app's lock. Never of an encrypted message: this app
 * writes none.
 */
@Serializable
data class LocalDraft(
    val id: String,
    val at: Long,
    /** The server's draft [draft] holds all of it. */
    val saved: Boolean = false,
    /** It was handed to the server, whose answer is not known: it may have gone out. */
    val sending: Boolean = false,
    /** The held send it is the only copy of: the notice of [SendWatcher] opens it, not the next start. */
    val pendingId: String? = null,
    val mode: ComposeMode = ComposeMode.New,
    val sourceId: String? = null,
    val sharedId: String? = null,
    val from: Identity? = null,
    val to: List<Recipient> = emptyList(),
    val cc: List<Recipient> = emptyList(),
    val bcc: List<Recipient> = emptyList(),
    val inputs: Map<RecipientField, String> = emptyMap(),
    val subject: String = "",
    val body: String = "",
    val rich: Boolean = false,
    val quote: Quote? = null,
    /** The quote was too large to keep: only its reply headers are here. */
    val quoteLeft: Boolean = false,
    val signatureRemoved: Boolean = false,
    val signatureInText: Boolean = false,
    val highPriority: Boolean = false,
    val readReceipt: Boolean = false,
    val replyElsewhere: List<String> = emptyList(),
    val files: List<KeptFile> = emptyList(),
    val draft: DraftRef? = null,
    /** The idempotency keys: sent again after a restart, it is still the same message. */
    val sendKey: String = "",
    val scheduleKey: String = "",
    val attempt: SendAttempt? = null,
    /** A save the server did not answer: it may hold this draft already. */
    val unanswered: DraftTrace? = null,
)

/**
 * The [LocalDraft]s. A composer holds its own ([hold]) and only a held one is written: once dropped (sent, scheduled,
 * deleted) or cleared (the person left), a write still on its way cannot bring it back.
 */
interface LocalDraftStore {
    /** Moves on at each [clear]. */
    val generation: Int

    /** This composer has [id]; false when the person left since [generation] was read. */
    fun hold(id: String, generation: Int): Boolean

    fun isHeld(id: String): Boolean

    /** The composer is gone without an end: its copy stays. */
    fun leave(id: String)

    fun read(id: String): LocalDraft?

    /** False when it was not written: not held, too large, or no room. */
    fun put(draft: LocalDraft): Boolean

    /** Nothing is left to keep, but the composer goes on. */
    fun erase(id: String)

    fun drop(id: String)

    /** The held send [LocalDraft.pendingId] is over: the next start offers the message. [failed]: it surely did not go. */
    fun settle(id: String, failed: Boolean)

    /**
     * The messages no composer has, to open again, the newest first; without those whose held send is in [told], which
     * tells about them. One whose send nobody knows any more (killed between two writes) is here.
     */
    fun waiting(told: Set<String>): List<String>

    fun clear()

    /** The [KeptFile.source] of a file: throws [FileNotFoundException] when the phone no longer lets it be read. */
    fun open(source: String): InputStream
}

/** Nothing kept (tests, and a composer built without a store). */
object NoLocalDrafts : LocalDraftStore {
    override val generation = 0
    override fun hold(id: String, generation: Int) = false
    override fun isHeld(id: String) = false
    override fun leave(id: String) = Unit
    override fun read(id: String): LocalDraft? = null
    override fun put(draft: LocalDraft) = false
    override fun erase(id: String) = Unit
    override fun drop(id: String) = Unit
    override fun settle(id: String, failed: Boolean) = Unit
    override fun waiting(told: Set<String>): List<String> = emptyList()
    override fun clear() = Unit
    override fun open(source: String): InputStream = throw FileNotFoundException(source)
}

/** The picked files, by their `content:` address. */
interface PickedSources {
    fun open(source: String): InputStream
    fun release(sources: Collection<String>)
    fun releaseAll()
}

/** One JSON file per message in [dir]; at most [MAX_DRAFTS], [MAX_CHARS] each, [LIFE_MS] long. */
class FileLocalDraftStore(
    private val dir: File,
    private val sources: PickedSources,
    private val now: () -> Long = System::currentTimeMillis,
) : LocalDraftStore {
    private val held = mutableSetOf<String>()

    @Volatile
    override var generation = 0
        private set

    @Synchronized
    override fun hold(id: String, generation: Int): Boolean {
        if (generation != this.generation || !ID.matches(id)) return false
        held += id
        return true
    }

    @Synchronized
    override fun isHeld(id: String) = id in held

    @Synchronized
    override fun leave(id: String) {
        held -= id
    }

    @Synchronized
    override fun read(id: String): LocalDraft? {
        if (!ID.matches(id)) return null
        val text = try {
            file(id).readText()
        } catch (_: Exception) {
            return null
        }
        return runCatching { json.decodeFromString(LocalDraft.serializer(), text) }.getOrNull()
    }

    @Synchronized
    override fun put(draft: LocalDraft): Boolean = draft.id in held && write(draft)

    /** Whole or not at all: a kill or a full disk in the middle leaves the copy of before. */
    private fun write(draft: LocalDraft): Boolean {
        val text = json.encodeToString(LocalDraft.serializer(), draft)
        if (text.length > MAX_CHARS) return false
        val part = part(draft.id)
        return try {
            dir.mkdirs()
            FileOutputStream(part).use {
                it.write(text.encodeToByteArray())
                it.fd.sync()
            }
            part.renameTo(file(draft.id)).also { trim() }
        } catch (_: Exception) {
            part.delete()
            false
        }
    }

    private fun trim() {
        val ids = ids()
        if (ids.size <= MAX_DRAFTS) return
        ids.filterNot { it in held }.sortedBy { file(it).lastModified() }.take(ids.size - MAX_DRAFTS).forEach(::drop)
    }

    private fun ids(): List<String> = dir.list().orEmpty().map { it.substringBefore('.') }.filter(ID::matches).distinct()

    @Synchronized
    override fun erase(id: String) {
        if (!ID.matches(id)) return
        file(id).delete()
        part(id).delete()
    }

    @Synchronized
    override fun drop(id: String) {
        held -= id
        read(id)?.let { sources.release(it.files.mapNotNull(KeptFile::source)) }
        erase(id)
    }

    @Synchronized
    override fun settle(id: String, failed: Boolean) {
        val draft = read(id) ?: return
        if (draft.pendingId != null) write(draft.copy(pendingId = null, sending = draft.sending && !failed, attempt = draft.attempt?.let { it.copy(unsure = it.unsure && !failed) }))
    }

    @Synchronized
    override fun waiting(told: Set<String>): List<String> = ids().filterNot { it in held }.mapNotNull { id ->
        val draft = read(id)
        if (draft == null || now() - draft.at > LIFE_MS) {
            drop(id)
            null
        } else {
            draft.takeIf { it.pendingId == null || it.pendingId !in told }
        }
    }.sortedByDescending { it.at }.map { it.id }

    @Synchronized
    override fun clear() {
        generation++
        held.clear()
        sources.releaseAll()
        dir.deleteRecursively()
    }

    override fun open(source: String): InputStream = sources.open(source)

    private fun file(id: String) = File(dir, "$id.json")

    private fun part(id: String) = File(dir, "$id.part")

    private companion object {
        const val MAX_DRAFTS = 10
        const val MAX_CHARS = 2_000_000
        const val LIFE_MS = 30L * 24 * 60 * 60 * 1000
        val ID = Regex("^[0-9a-f-]{36}$")
        val json = Json { ignoreUnknownKeys = true }
    }
}

internal class ContentSources(private val context: Context) : PickedSources {
    override fun open(source: String): InputStream = try {
        context.contentResolver.openInputStream(Uri.parse(source)) ?: throw FileNotFoundException("picked file")
    } catch (e: SecurityException) {
        // The right to read it ended with the process, or the file's app took it back.
        throw FileNotFoundException("picked file: ${e.javaClass.simpleName}")
    }

    override fun release(sources: Collection<String>) = sources.forEach { release(Uri.parse(it)) }

    override fun releaseAll() = context.contentResolver.persistedUriPermissions.forEach { release(it.uri) }

    private fun release(uri: Uri) {
        runCatching { context.contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object LocalDraftStoreModule {
    @Provides
    @Singleton
    fun localDraftStore(@ApplicationContext context: Context): LocalDraftStore =
        FileLocalDraftStore(File(context.filesDir, "compose_drafts"), ContentSources(context))
}
