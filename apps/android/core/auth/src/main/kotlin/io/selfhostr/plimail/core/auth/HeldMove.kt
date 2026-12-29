package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreateKey
import io.selfhostr.plimail.core.network.EarlierTries
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.StillNoAnswerException
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import java.util.UUID

/**
 * The record of the move one form does ([KeptMoves]), none until it deletes something. [from]: the one it was opened again
 * from, already held.
 */
class HeldMove<C : Any>(
    private val kept: KeptMoves,
    private val kind: MoveKind,
    private val serializer: KSerializer<C>,
    from: KeptMove? = null,
    private val title: (C) -> String,
) {
    private var record: KeptMove? = from
    private var written: KeptMove? = from
    private var users = 0
    private var closed = false
    private var released = false

    /** Of the record, null without one. */
    @get:Synchronized
    val id: String? get() = record?.id

    private fun encode(content: C): JsonElement = PlimailHttp.json.encodeToJsonElement(serializer, content)

    private fun decode(content: JsonElement): C = PlimailHttp.json.decodeFromJsonElement(serializer, content)

    /** What the record says of the creation. */
    fun earlier(move: KeptMove): EarlierTries<C> = EarlierTries(
        key = move.key,
        tried = move.tried.map(::decode),
        made = move.original.key?.let { key -> move.original.content?.let { key to decode(it) } },
    )

    fun content(move: KeptMove): C = decode(move.content)

    /** On the disk when it returns; [MoveNotKeptException] otherwise, and nothing may be deleted. */
    suspend fun begin(id: String, place: String?, made: Pair<CreateKey, C>?, content: C, key: CreateKey?, step: MoveStep = MoveStep.Deleting) {
        val before = record
        val person = kept.person() ?: throw MoveNotKeptException()
        val move = KeptMove(
            id = before?.id ?: UUID.randomUUID().toString().also { if (!kept.hold(it)) throw MoveNotKeptException() },
            owner = person,
            kind = kind,
            title = title(content),
            at = kept.now(),
            original = MoveOriginal(id, place, made?.first, made?.second?.let(::encode)),
            content = encode(content),
            key = key,
            step = step,
        )
        if (!kept.put(move)) {
            if (before == null) kept.release(move.id, tell = false)
            throw MoveNotKeptException()
        }
        record = move
        written = move
    }

    suspend fun deleted() = change { it.copy(step = MoveStep.Deleted) }

    /** [content] is about to be sent with [key]. */
    suspend fun sending(content: C, key: CreateKey?) = change {
        val said = encode(content)
        it.copy(
            title = title(content),
            content = said,
            key = key,
            tried = (if (key?.value == it.key?.value) it.tried - said else emptyList()) + said,
            // Told once, it stays the person's to decide; and this one may arrive.
            end = it.end?.let { MoveEnd.Unsure },
        )
    }

    /** Whatever was sent is known not to be there. */
    suspend fun nothingSent() = change { it.copy(tried = emptyList(), end = it.end?.let { MoveEnd.Removed }) }

    /**
     * The delete ended with [failure], which leaves no doubt of it by itself. Refused, or never sent, the original is there and
     * the form says so: nothing to keep. But not when it was not found, nor when the session ended, and the form with it.
     */
    suspend fun refused(failure: Exception) {
        val unknown = failure is CannotTellException || failure is StillNoAnswerException || failure is ApiException && failure.status in setOf(401, 404)
        if (!unknown) erase()
    }

    /** Made, then deleted by somebody else: only the person makes it again, with another key. */
    suspend fun gone() = change { it.copy(key = null, tried = emptyList(), step = MoveStep.Deleted, end = MoveEnd.Removed) }

    /**
     * Nothing was deleted without a record; a later step that cannot be written stops nothing: the one there has the content
     * and the key.
     */
    private suspend fun change(change: (KeptMove) -> KeptMove) {
        val next = change(record ?: return)
        record = next
        if (next == written) return
        if (kept.put(next)) written = next else if (!kept.isHeld(next.id)) throw CancellationException("the person left")
    }

    /** The move ended, and nothing is left to keep. */
    suspend fun erase() {
        val id = record?.id ?: return
        kept.erase(id)
        record = null
        written = null
        kept.release(id, tell = false)
    }

    /** The record is held as long as [work] runs, even when the form is closed meanwhile. */
    suspend fun <T> during(work: suspend () -> T): T {
        synchronized(this) { users++ }
        try {
            return work()
        } finally {
            synchronized(this) { users-- }
            letGo()
        }
    }

    /** The form is closed: what is left goes on without it. */
    fun close() {
        synchronized(this) { closed = true }
        letGo()
    }

    private fun letGo() {
        val id = synchronized(this) {
            // Once: somebody else may hold it since.
            if (!closed || users > 0 || released) null else record?.id.also { released = true }
        } ?: return
        kept.release(id)
    }
}
