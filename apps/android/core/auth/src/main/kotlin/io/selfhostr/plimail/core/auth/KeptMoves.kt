package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.network.CreateKey
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.StandardOpenOption
import java.security.MessageDigest

@Serializable
enum class MoveKind { Event, Contact }

/** How far a move got. Between [Deleted] and the end, the creation was sent if [KeptMove.tried] holds something. */
@Serializable
enum class MoveStep {
    /** The delete is about to leave, or left without an answer. */
    Deleting,

    /** The original is known to be gone. */
    Deleted,
}

/** How a move ended that will not go on by itself: the person is told, and decides. */
@Serializable
enum class MoveEnd {
    /** The original is still where it was. */
    Untouched,

    /** Deleted there, not made here. */
    Removed,

    /** Deleted there, and nobody can tell whether it was made here. */
    Unsure,
}

/** What is deleted: its [id] on the server, where it is ([place], when the kind needs it), and the creation that made it. */
@Serializable
data class MoveOriginal(val id: String, val place: String? = null, val key: CreateKey? = null, val content: JsonElement? = null) {
    override fun toString(): String = "MoveOriginal"
}

/**
 * A thing deleted in one place to be made in another, whole, so that neither the end of the process nor a refused session
 * loses it. Like the drafts being written: private storage, out of the backups, behind the app's lock.
 */
@Serializable
data class KeptMove(
    val id: String,
    /** Whose it is: an account of a server ([shareOwner]). */
    val owner: String,
    val kind: MoveKind,
    /** What the person knows it by; may be empty. */
    val title: String,
    /** When the delete was about to leave (epoch ms). */
    val at: Long,
    val original: MoveOriginal,
    /** What is to be made. */
    val content: JsonElement,
    /** The key of its creation, null on a server that takes none. */
    val key: CreateKey?,
    val step: MoveStep = MoveStep.Deleting,
    /** What was sent with [key], without a known answer. */
    val tried: List<JsonElement> = emptyList(),
    val end: MoveEnd? = null,
    val format: Int = FORMAT,
) {
    /** What the person wrote is nowhere else. */
    val atStake: Boolean get() = end != MoveEnd.Untouched

    /** Never what it says: it must reach no log. */
    override fun toString(): String = "KeptMove($id, $kind, $step, tried=${tried.size}, end=$end)"

    companion object {
        const val FORMAT = 1
    }
}

/** The move could not be written on the phone: nothing was deleted. */
class MoveNotKeptException : Exception()

/** Where the records are, a text for each, apart for each owner: those of somebody else can be erased without being read. */
interface MoveFiles {
    fun ids(owner: String): List<String>
    fun read(owner: String, id: String): String?

    /** Whole and on the disk, or not at all (false). */
    fun write(owner: String, id: String, text: String): Boolean
    fun delete(owner: String, id: String)

    /** Every record of every owner. */
    fun texts(): List<String>

    /** Erases all but those of [owner]; null: all. */
    fun eraseBut(owner: String?)
}

class InMemoryMoveFiles : MoveFiles {
    val all = mutableMapOf<Pair<String, String>, String>()

    override fun ids(owner: String) = all.keys.filter { it.first == owner }.map { it.second }
    override fun read(owner: String, id: String) = all[owner to id]
    override fun write(owner: String, id: String, text: String): Boolean {
        all[owner to id] = text
        return true
    }
    override fun delete(owner: String, id: String) {
        all -= owner to id
    }
    override fun texts() = all.values.toList()
    override fun eraseBut(owner: String?) {
        all.keys.retainAll { it.first == owner }
    }
}

/** One JSON file per move, in a folder of [dir] per owner, whose name says nothing of them. */
class DiskMoveFiles(private val dir: File) : MoveFiles {
    private fun folder(owner: String) = File(dir, nameOf(owner))

    private fun file(owner: String, id: String) = File(folder(owner), "$id.json")

    private fun nameOf(owner: String) =
        MessageDigest.getInstance("SHA-256").digest(owner.encodeToByteArray()).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    override fun ids(owner: String) = folder(owner).list().orEmpty().filter { it.endsWith(".json") }.map { it.removeSuffix(".json") }

    override fun read(owner: String, id: String): String? = try {
        file(owner, id).readText()
    } catch (_: Exception) {
        null
    }

    override fun write(owner: String, id: String, text: String): Boolean {
        val folder = folder(owner)
        val part = File(folder, "$id.part")
        return try {
            folder.mkdirs()
            FileOutputStream(part).use {
                it.write(text.encodeToByteArray())
                it.fd.sync()
            }
            part.renameTo(file(owner, id)).also { if (it) sync(folder) else part.delete() }
        } catch (_: Exception) {
            part.delete()
            false
        }
    }

    /** The new name too survives a phone that stops: not every file system can be asked. */
    private fun sync(folder: File) {
        runCatching { FileChannel.open(folder.toPath(), StandardOpenOption.READ).use { it.force(true) } }
    }

    override fun delete(owner: String, id: String) {
        file(owner, id).delete()
        File(folder(owner), "$id.part").delete()
    }

    override fun texts() = dir.listFiles().orEmpty().flatMap { it.listFiles().orEmpty().toList() }
        .filter { it.name.endsWith(".json") }.mapNotNull { runCatching { it.readText() }.getOrNull() }

    override fun eraseBut(owner: String?) {
        val kept = owner?.let(::nameOf)
        dir.listFiles().orEmpty().filter { it.name != kept }.forEach { it.deleteRecursively() }
    }
}

/**
 * The [KeptMove]s of whoever is signed in ([owner]); nobody else's is ever read. The form or the work that does a move holds
 * its record ([hold]), and only a held one is written or erased: once the person left ([leave], [clear]), a write still on
 * its way brings nothing back.
 */
class KeptMoves(
    private val files: MoveFiles = InMemoryMoveFiles(),
    private val owner: () -> String? = { "" },
    internal val now: () -> Long = System::currentTimeMillis,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    /** The id of each record held, and for whom. */
    private val held = mutableMapOf<String, String>()

    /** Those a form let go of, and nothing was said of since. */
    private val justLeft = mutableSetOf<String>()

    private val _released = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** A form or a work left a record behind: it can go on by itself. */
    val released: SharedFlow<Unit> = _released.asSharedFlow()

    /** False when nobody is signed in, or somebody has it already. */
    @Synchronized
    fun hold(id: String): Boolean {
        val person = owner() ?: return false
        if (id in held) return false
        held[id] = person
        return true
    }

    @Synchronized
    fun isHeld(id: String): Boolean = held[id].let { it != null && it == owner() }

    /** [tell]: what is left of it is to be looked after ([released]). */
    fun release(id: String, tell: Boolean = true) {
        synchronized(this) {
            held -= id
            if (tell) justLeft += id
        }
        if (tell) _released.tryEmit(Unit)
    }

    /** True once after a form let go of it. */
    @Synchronized
    internal fun wasJustLeft(id: String): Boolean = justLeft.remove(id)

    /** On the disk when it returns true. */
    suspend fun put(move: KeptMove): Boolean = withContext(io) {
        synchronized(this@KeptMoves) {
            isHeld(move.id) && move.owner == owner() && files.write(move.owner, move.id, json.encodeToString(KeptMove.serializer(), move))
        }
    }

    /** For the record of a new move: whose it will be. */
    internal fun person(): String? = owner()

    suspend fun erase(id: String) = withContext(io) {
        synchronized(this@KeptMoves) { if (isHeld(id)) owner()?.let { files.delete(it, id) } }
        Unit
    }

    /** Null when it is gone, damaged, or of a format this version does not know. */
    suspend fun read(id: String): KeptMove? = withContext(io) { synchronized(this@KeptMoves) { owner()?.let { readNow(it, id) } } }

    private fun readNow(person: String, id: String): KeptMove? = files.read(person, id)?.let(::decoded)?.takeIf { it.owner == person && it.id == id }

    private fun decoded(text: String): KeptMove? =
        runCatching { json.decodeFromString(KeptMove.serializer(), text) }.getOrNull()?.takeIf { it.format == KeptMove.FORMAT }

    /** The oldest first. */
    suspend fun all(): List<KeptMove> = withContext(io) {
        synchronized(this@KeptMoves) {
            val person = owner() ?: return@withContext emptyList()
            files.ids(person).mapNotNull { readNow(person, it) }.sortedBy { it.at }
        }
    }

    /** What a sign-out would lose, of anybody: for a sign-out before the session can be read, or before the unlock. */
    suspend fun countAtStake(): Int = withContext(io) { synchronized(this@KeptMoves) { files.texts().count { decoded(it)?.atStake == true } } }

    /** [person] is signed in: what somebody else left, or the same name on another server, goes unread. */
    @Synchronized
    fun signedIn(person: String) {
        held.values.retainAll { it == person }
        files.eraseBut(person)
    }

    /** The session ended without the person asking: the records wait for the same one. Nothing here writes them any more. */
    @Synchronized
    fun leave() = held.clear()

    /** The person signed out. */
    @Synchronized
    fun clear() {
        held.clear()
        files.eraseBut(null)
    }

    private companion object {
        val json = Json {
            encodeDefaults = true
            ignoreUnknownKeys = true
        }
    }
}
