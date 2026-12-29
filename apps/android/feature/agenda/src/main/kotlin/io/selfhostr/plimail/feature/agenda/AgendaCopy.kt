package io.selfhostr.plimail.feature.agenda

import android.util.Log
import io.selfhostr.plimail.api.models.Calendar
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.network.PlimailHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.time.LocalDate
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/** The agenda as the phone keeps it between two starts: every event of the days from [start] to [end]. */
@Serializable
data class KeptAgenda(val start: String, val end: String, val calendars: List<Calendar>, val events: List<Occurrence>) {
    val range: DayRange get() = DayRange(LocalDate.parse(start), LocalDate.parse(end))
}

/**
 * [KeptAgenda] in the storage of the mail kept on the phone ([MailCache]), which erases it with the rest at a sign-out. It
 * names its owner, an account of a server: nobody else's is ever shown, even before the erase.
 */
@Singleton
class AgendaCopy internal constructor(private val cache: MailCache, private val owner: () -> String?) {
    @Inject
    constructor(cache: MailCache, sessions: SessionRepository) : this(cache, { sessions.state.value.shareOwner })

    /** A row over 2 MB cannot be read back: the copy is in [pieces], each naming the copy it is of. */
    @Serializable
    private data class Head(val format: Int, val owner: String, val id: String, val pieces: Int)

    // Not the screen's: what is written as it closes is written whole.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val writing = Mutex()

    /** Moves at each erase; read before the server is asked, for [save]. */
    val generation: Int get() = cache.generation

    /** Null when there is none, or none that can be read. */
    suspend fun read(): KeptAgenda? = withContext(Dispatchers.Default) {
        val me = owner() ?: return@withContext null
        try {
            val head = head()?.takeIf { it.format == FORMAT && it.owner == me } ?: return@withContext null
            val pieces = (0 until head.pieces).mapNotNull { cache.value(piece(it)) }.filter { it.startsWith(head.id) }
            if (pieces.size < head.pieces) return@withContext null
            PlimailHttp.json.decodeFromString(KeptAgenda.serializer(), pieces.joinToString("") { it.removePrefix(head.id) })
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("AgendaCopy", "not read (${e.javaClass.simpleName})")
            null
        }
    }

    /** Written unless something was erased since [generation]. */
    fun save(picture: AgendaPicture, calendars: List<Calendar>, today: LocalDate, generation: Int): Job? {
        val me = owner() ?: return null
        return scope.launch {
            try {
                val text = textOf(picture, calendars, today) ?: return@launch
                writing.withLock {
                    val before = runCatching { head() }.getOrNull()?.pieces ?: 0
                    val id = UUID.randomUUID().toString()
                    val pieces = text.chunked(PIECE)
                    cache.guarded(generation) {
                        pieces.forEachIndexed { n, piece -> cache.putValue(piece(n), null, id + piece) }
                        for (n in pieces.size until before) cache.putValue(piece(n), null, "")
                        cache.putValue(HEAD, null, PlimailHttp.json.encodeToString(Head.serializer(), Head(FORMAT, me, id, pieces.size)))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The previous copy stays, or none: the server has it all.
                Log.w("AgendaCopy", "not written (${e.javaClass.simpleName})")
            }
        }
    }

    private suspend fun head(): Head? =
        cache.value(HEAD)?.takeIf { it.isNotEmpty() }?.let { PlimailHttp.json.decodeFromString(Head.serializer(), it) }

    /** The months around [today] that were read; fewer when they hold too much to be read at a start. */
    private fun textOf(picture: AgendaPicture, calendars: List<Calendar>, today: LocalDate): String? {
        val known = picture.around(today) ?: return null
        var after = MONTHS_AFTER
        while (after > 0) {
            val month = today.withDayOfMonth(1)
            val start = maxOf(known.start, month.minusMonths(MONTHS_BEFORE))
            val end = minOf(known.end, month.plusMonths(after + 1).minusDays(1))
            val events = DayRange(start, end).days().flatMap { picture.days[it].orEmpty() }.distinctBy { it.id }.toList()
            val text = PlimailHttp.json.encodeToString(KeptAgenda.serializer(), KeptAgenda("$start", "$end", calendars, events))
            if (text.length <= MOST) return text
            after /= 2
        }
        return null
    }

    private fun piece(n: Int) = "$HEAD:$n"

    private companion object {
        const val FORMAT = 1
        const val HEAD = "agenda"
        const val MONTHS_BEFORE = 3L
        const val MONTHS_AFTER = 12L
        const val PIECE = 500_000
        const val MOST = 6_000_000
    }
}
