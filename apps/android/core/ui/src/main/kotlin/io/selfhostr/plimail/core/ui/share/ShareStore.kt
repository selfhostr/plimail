package io.selfhostr.plimail.core.ui.share

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Singleton

/** One file another app shared, copied into private storage under [key]; [attachmentId] once the chat's server has it. */
@Serializable
data class SharedFile(val key: String, val name: String, val type: String, val size: Long, val attachmentId: String? = null)

/** Why a shared file was left out. */
@Serializable
enum class SkipReason { TooLarge, TooMany, Unreadable, Empty, Refused, NoSpace, StoreFull, Timeout }

@Serializable
data class SkippedFile(val name: String, val reason: SkipReason)

/** Why a share to a conversation will not go without the user: said on screen, with « Réessayer » and « Supprimer ». */
@Serializable
enum class ShareFailure { TooLarge, StorageFull, Closed, Gone, Refused, Unknown, TooSlow, FilesFull }

/**
 * A message that was handed to the server without an answer yet: [afterSeq] is the newest message just before it, so a
 * later try can look for it among the messages that came since.
 */
@Serializable
data class SendAttempt(val afterSeq: String, val at: Long)

/** Where a share goes: a conversation, or a person ([peerId]) whose conversation is made on the way. */
@Serializable
data class Outgoing(
    val name: String,
    val conversationId: String? = null,
    val peerId: String? = null,
    val attempt: SendAttempt? = null,
    /** The files went up a second time (the server had dropped them): only once. */
    val uploadedAgain: Boolean = false,
    /** The last try did not reach the server; another one comes by itself. */
    val waiting: Boolean = false,
    val failure: ShareFailure? = null,
    /** How many uploads of the file being sent went far and were cut: past a few, the connection is too slow for it. */
    val cutUploads: Int = 0,
)

/**
 * What another app shared, from the copy to the send. [owner] is the session it belongs to, null until the app opened
 * it; [toOpen] is true while its screen is still to be shown (they may have to unlock or sign in first, or it was left
 * unfinished); [opened] once it was shown a first time.
 */
@Serializable
data class SharedItem(
    val id: String,
    val createdAt: Long,
    val text: String = "",
    val subject: String = "",
    val files: List<SharedFile> = emptyList(),
    val skipped: List<SkippedFile> = emptyList(),
    /** The conversation tapped in the system's share sheet; only a proposal, the user still sends. */
    val target: String? = null,
    val owner: String? = null,
    val toOpen: Boolean = true,
    val opened: Boolean = false,
    val outgoing: Outgoing? = null,
) {
    val empty: Boolean get() = text.isBlank() && subject.isBlank() && files.isEmpty()
    val bytes: Long get() = files.sumOf { it.size }
}

/**
 * The shared items, each a folder of private storage with its copies and an `item.json`. Everything is deleted after
 * the send, a cancel, a sign-out the user chose ([erase]), or [LIFE_MS] at most. When a session ends by itself they wait
 * for the same account; another one never sees them. All together they hold at most [maxBytes], as any app of the phone can add to them.
 */
class ShareStore(private val dir: File, private val maxBytes: Long = MAX_BYTES, private val now: () -> Long = System::currentTimeMillis) {
    private val lock = Any()
    private val _items = MutableStateFlow<List<SharedItem>>(emptyList())

    /** Every item, the oldest first. */
    val items: StateFlow<List<SharedItem>> = _items.asStateFlow()

    private val lostMark = File(dir, "lost")
    private val _lost = MutableStateFlow(lostMark.exists())

    /** A share ended without its copy and nobody was told: true, across restarts, until [lostSeen]. */
    val lost: StateFlow<Boolean> = _lost.asStateFlow()

    fun lose() {
        runCatching {
            dir.mkdirs()
            lostMark.createNewFile()
        }
        _lost.value = true
    }

    fun lostSeen() {
        lostMark.delete()
        _lost.value = false
    }

    /** Bytes of the copies being made, by item: they count before the item exists. */
    private val copying = mutableMapOf<String, Long>()

    /** Who is signed in, for [reserve]. */
    private var current: String? = null

    init {
        val read = dir.listFiles { file -> file.isDirectory }.orEmpty().mapNotNull { folder ->
            read(folder).also {
                // No readable item: a copy the app was killed in the middle of.
                if (it == null) {
                    folder.deleteRecursively()
                    lose()
                }
            }
        }
        _items.value = read.sortedBy { it.createdAt }
    }

    fun item(id: String): SharedItem? = _items.value.firstOrNull { it.id == id }

    /** The folder of a new item; the item exists once [save]d. */
    fun newId(): String {
        val id = UUID.randomUUID().toString()
        if (!folder(id).mkdirs()) throw IOException("no folder for a share")
        return id
    }

    fun file(id: String, key: String): File = File(folder(id), key.also { require(KEY.matches(it)) })

    /**
     * Room for [bytes] more of the copy [id]; false when the store is full. What another account left waiting goes first:
     * the user in front cannot see it, so could not make room.
     */
    fun reserve(id: String, bytes: Long): Boolean = synchronized(lock) {
        while (_items.value.sumOf { it.bytes } + copying.values.sum() + bytes > maxBytes) {
            val other = _items.value.firstOrNull { current != null && it.owner != null && it.owner != current } ?: return false
            delete(other.id)
        }
        copying[id] = (copying[id] ?: 0L) + bytes
        true
    }

    /** Whether one more share can be taken: [MAX_ITEMS] at once, whatever their size. */
    fun hasRoom(): Boolean = _items.value.size < MAX_ITEMS

    /** A file of the copy [id] was given up: its [bytes] are free again. */
    fun release(id: String, bytes: Long): Unit = synchronized(lock) { copying[id] = ((copying[id] ?: 0L) - bytes).coerceAtLeast(0) }

    fun save(item: SharedItem) = synchronized(lock) {
        write(item)
        copying.remove(item.id)
        _items.value = (_items.value.filterNot { it.id == item.id } + item).sortedBy { it.createdAt }
    }

    /** Changes an item on disk, then in [items]; null when it is gone (cancelled, signed out). */
    fun update(id: String, change: (SharedItem) -> SharedItem): SharedItem? = synchronized(lock) {
        val next = change(item(id) ?: return null)
        save(next)
        next
    }

    /** [update] for a change that can be lost: null too when the phone has no room to write it. */
    fun tryUpdate(id: String, change: (SharedItem) -> SharedItem): SharedItem? = try {
        update(id, change)
    } catch (_: IOException) {
        null
    }

    fun delete(id: String): Unit = synchronized(lock) {
        if (!ID.matches(id)) return
        copying.remove(id)
        _items.value = _items.value.filterNot { it.id == id }
        folder(id).deleteRecursively()
    }

    fun removeFile(id: String, key: String) {
        tryUpdate(id) { item -> item.copy(files = item.files.filterNot { it.key == key }) }
        file(id, key).delete()
    }

    /** The item now belongs to [owner]; false when it is gone or someone else's. */
    fun claim(id: String, owner: String): Boolean {
        val item = item(id) ?: return false
        return item.owner == owner || item.owner == null && tryUpdate(id) { it.copy(owner = owner) } != null
    }

    /** [owner] is signed in: what was shared before the sign-in is theirs. */
    fun signedIn(owner: String): Unit = synchronized(lock) {
        current = owner
        _items.value.filter { it.owner == null }.forEach { item -> tryUpdate(item.id) { it.copy(owner = owner) } }
    }

    private val _erased = MutableSharedFlow<String>(extraBufferCapacity = MAX_ITEMS * 2)

    /** The shares [erase] took away, by id: whoever was sending them stops. */
    val erased: SharedFlow<String> = _erased.asSharedFlow()

    /** What a sign-out by [owner] would delete. */
    fun waiting(owner: String?): Int = _items.value.count { it.owner == owner && owner != null }

    /**
     * The user signs out themselves: their shares and the copies go now. [owner] null: the session cannot be read, so
     * nobody can say which are theirs, and all go.
     */
    fun erase(owner: String?) = _items.value.filter { owner == null || it.owner == owner }.forEach {
        delete(it.id)
        _erased.tryEmit(it.id)
    }

    /**
     * The session ended by itself. What was on screen is offered again at the next sign-in of the same account; what was on its way
     * to a conversation waits for it.
     */
    fun signedOut(): Unit = synchronized(lock) {
        current = null
        reopen(_items.value.filter { it.owner != null }.map { it.id })
    }

    /** Shared while the session could not be read, then ended: nobody can say whose it was. */
    fun dropUnowned(): Unit = _items.value.filter { it.owner == null }.forEach { delete(it.id) }

    /** The screens of [ids] closed without the user finishing them: they open again. */
    fun reopen(ids: List<String>): Unit = ids.forEach { id ->
        if (item(id)?.let { it.outgoing == null && !it.toOpen } == true) tryUpdate(id) { it.copy(toOpen = true) }
    }

    /** The first screen of [id] is about to show: false when it is gone or someone else's. */
    fun open(id: String, owner: String): Boolean =
        claim(id, owner) && tryUpdate(id) { it.copy(toOpen = false, opened = true) } != null

    /** Deletes [id] unless the app showed it meanwhile. */
    fun deleteUnopened(id: String): Unit = synchronized(lock) { if (item(id)?.opened == false) delete(id) }

    fun expired(item: SharedItem): Boolean = now() - item.createdAt >= LIFE_MS || item.createdAt - now() > LIFE_MS

    /** Deletes what is older than [LIFE_MS]; answers the ones that were on their way to a conversation. */
    fun sweep(): List<SharedItem> {
        val old = _items.value.filter(::expired)
        old.forEach { delete(it.id) }
        return old.filter { it.outgoing != null }
    }

    private fun folder(id: String): File = File(dir, id.also { require(ID.matches(it)) })

    private fun read(folder: File): SharedItem? =
        runCatching { json.decodeFromString<SharedItem>(File(folder, ITEM).readText()) }.getOrNull()?.takeIf { it.id == folder.name && ID.matches(it.id) }

    private fun write(item: SharedItem) {
        val folder = folder(item.id)
        val draft = File(folder, "$ITEM.tmp")
        draft.outputStream().use { out ->
            out.write(json.encodeToString(SharedItem.serializer(), item).encodeToByteArray())
            // On the disk before the network: a send tried twice is told apart by what is written here.
            out.fd.sync()
        }
        if (!draft.renameTo(File(folder, ITEM))) throw IOException("share not saved")
    }

    companion object {
        const val LIFE_MS = 24 * 60 * 60 * 1000L

        /** 1 GB: a full message to a server at its highest setting (10 files of 100 MB). */
        const val MAX_BYTES = 1_073_741_824L
        const val MAX_ITEMS = 50
        private const val ITEM = "item.json"
        private val ID = Regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
        private val KEY = Regex("^f[0-9]{1,3}$")
        private val json = Json { ignoreUnknownKeys = true }
        private val stores = ConcurrentHashMap<String, ShareStore>()

        /** The app's one store: the entry activity, the screens and the worker see the same items. */
        fun of(context: Context): ShareStore {
            val dir = File(context.noBackupFilesDir, "shares")
            return stores.computeIfAbsent(dir.path) { ShareStore(dir) }
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object ShareStoreModule {
    @Provides
    @Singleton
    fun shareStore(@ApplicationContext context: Context): ShareStore = ShareStore.of(context)
}
