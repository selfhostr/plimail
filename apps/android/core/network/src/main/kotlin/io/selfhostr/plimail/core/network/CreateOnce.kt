package io.selfhostr.plimail.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import java.io.IOException
import java.net.ConnectException
import java.net.UnknownHostException
import java.util.UUID
import javax.inject.Inject

/**
 * Whether the server takes the key of a creation (`createKeys` of `auth.me`, specs/api/calendar.md#create-keys). Asked
 * each time and never kept: an older server ignores the key without a word, and the server may be replaced by one.
 * Throws as the API calls do.
 */
fun interface CreateKeys {
    suspend fun taken(): Boolean
}

/**
 * Whether an answer to an invitation that went without one itself may simply be sent again: such a server knows whether the
 * organizer was told, and answers `unchanged`, or mails what never left. On an older one it would be mailed twice: it is
 * looked for first. [LookFailedException] when the server cannot be asked.
 */
suspend fun CreateKeys.knowWhoWasTold(): Boolean = try {
    taken()
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    throw LookFailedException(e)
}

/** The waits of a creation; tests shorten them. */
class CreateTimes(
    /** How long after it was sent a try may still appear on a server that takes no key. */
    val settleMs: Long,
    /** Between the tries of one "save", on a server that takes one. */
    val pausesMs: List<Long>,
) {
    @Inject
    constructor() : this(settleMs = 8_000, pausesMs = listOf(2_000, 5_000))
}

/** Several tries had no answer: the thing may be there. Asked again, it goes with the same key and is not made twice. */
class StillNoAnswerException(cause: Exception) : Exception(cause)

/** An earlier try made the thing, which was deleted since. Asked again, it is made anew. */
class CreatedThenDeletedException : Exception()

/** What was deleted, to be made elsewhere, and is not known to be made there. The delete had its answer. */
enum class Removed {
    /** Nothing that was sent since can have made it: it is nowhere. */
    NotMade,

    /** A creation sent since had no answer. */
    Unsure,
}

/** The key of a creation, and when it was made (epoch ms). */
@Serializable
data class CreateKey(val value: String, val at: Long) {
    /**
     * The server remembers a key for 30 days after its first use: past [LIFE_MS] it no longer says what the key made. Nor does
     * the age count once the clock of the phone went back.
     */
    fun isUsable(now: Long): Boolean = now - at in -DAY_MS..LIFE_MS

    companion object {
        private const val DAY_MS = 24L * 60 * 60 * 1000
        const val LIFE_MS = 29 * DAY_MS
    }
}

/**
 * What an earlier process knew of a creation: its [key], what went with it without an answer ([tried]), and what [made] the
 * thing that was deleted to make this one elsewhere.
 */
class EarlierTries<C>(val key: CreateKey?, val tried: List<C>, val made: Pair<CreateKey, C>? = null)

sealed interface Created<out C, out T> {
    /** Made as asked, by this try or by an earlier one of the same key. */
    data class Now<T>(val value: T) : Created<Nothing, T>

    /**
     * Made by an earlier try, and left as it was: to be brought to what is wanted now. It says what [asked] does when
     * [exact]; else it is one of [tried], and only of the same kind as [asked].
     */
    data class Before<C>(val id: String, val asked: C, val exact: Boolean, val tried: List<C>) : Created<C, Nothing>
}

/**
 * The creation of one thing, however many times it is asked. On a server that takes a key, each try carries the same one
 * and goes again by itself a few times; on another, an earlier try is looked for before the next ([looks]).
 *
 * The server is asked which it is before the first try, and again before each one that follows a try without an answer:
 * one that was replaced meanwhile by an older one is never sent the same thing twice on the strength of the key.
 *
 * The key that made the thing also says where it is afterwards ([onMade]): a sync may give it another id.
 *
 * [call] sends the content, with the key when there is one; [idOf] reads the id in its answer. [sending] is told before each
 * try leaves the phone.
 */
class CreateOnce<C : Any, T>(
    private val keys: CreateKeys,
    private val times: CreateTimes,
    private val looks: SentWithoutAnswer<C>,
    private val idOf: (T) -> String,
    private val sending: suspend (C, CreateKey?) -> Unit = { _, _ -> },
    private val now: () -> Long = System::currentTimeMillis,
    private val call: suspend (C, String?) -> T,
) {
    private val asking = Mutex()
    private var known = false

    /** Null when the server takes none. */
    private var key: CreateKey? = null

    /** The key of an earlier process, for this creation. */
    private var kept: CreateKey? = null

    /** An earlier try went with a key the server no longer remembers, or without one: another key would make a second thing. */
    private var forgotten = false

    /** The key that made the last thing, with a request of its kind; null when no key did. */
    var madeBy: Pair<CreateKey, C>? = null
        private set

    /** The thing was made, and it cannot be known whether it is still there. */
    private var lost = false

    /** Whether a try had no answer. */
    val inDoubt: Boolean get() = looks.inDoubt

    /** The thing may be there without its id being known. */
    val mayBeThere: Boolean get() = inDoubt || lost

    /** What was sent without an answer. */
    val tried: List<C> get() = looks.sent

    /** The key the next creation goes with, null when the server takes none. Throws when it cannot be asked. */
    suspend fun nextKey(): CreateKey? {
        learn()
        return key
    }

    /** Goes on from what an earlier process left, before anything else is asked of this one. */
    fun resume(earlier: EarlierTries<C>) {
        kept = earlier.key?.takeIf { it.isUsable(now()) }
        earlier.tried.forEach(looks::unanswered)
        forgotten = earlier.tried.isNotEmpty() && kept == null
        madeBy = earlier.made?.takeIf { it.first.isUsable(now()) }
    }

    private fun newKey() = CreateKey(UUID.randomUUID().toString(), now())

    /** Asks the server ahead, when the form opens; a failure leaves it to the first [create]. */
    suspend fun prepare() {
        try {
            learn()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Asked again by the first try.
        }
    }

    private suspend fun learn() = asking.withLock {
        if (known) return@withLock
        val taken = try {
            keys.taken()
        } catch (e: ApiException) {
            // It answers, but does not say it: as one that does not take them.
            false
        }
        key = if (taken) kept ?: newKey() else null
        known = true
    }

    /**
     * [create], for what was deleted to be made here: it is nowhere meanwhile, so that a try that never left the phone goes
     * again by itself too. It ends with that failure.
     */
    suspend fun createAnew(content: C): Created<C, T> {
        for (pause in times.pausesMs) {
            try {
                return create(content)
            } catch (e: IOException) {
                if (e !is UnknownHostException && e !is ConnectException || e.leavesDoubt()) throw e
            }
            delay(pause)
        }
        return create(content)
    }

    suspend fun create(content: C): Created<C, T> = made(content).also { lost = false }

    private suspend fun made(content: C): Created<C, T> {
        learn()
        if (forgotten && key != null) {
            // Never found for sure, as what was there before is not known: said once, then the person has decided.
            looks.arrived()
            looks.forget()
            forgotten = false
        }
        if (key != null) withKey(content)?.let { return it }
        madeBy = null
        looks.arrived()?.let {
            looks.forget()
            return Created.Before(it.id, it.content, exact = true, tried = listOf(it.content))
        }
        return Created.Now(looks.send(content) {
            sending(content, null)
            call(content, null)
        })
    }

    /** Null when the server takes no key any more: what went without an answer is then to be looked for. */
    private suspend fun withKey(content: C): Created<C, T>? = retried(mayRepeat = { looks.inDoubt }) {
        if (looks.inDoubt && !keys.taken()) {
            key = null
            null
        } else {
            sendWithKey(content)
        }
    }

    /** Does [ask] again a few times while it has no answer; a refusal is the caller's. */
    private suspend fun <R> retried(mayRepeat: (Exception) -> Boolean, ask: suspend () -> R): R {
        var last: Exception? = null
        for (pause in listOf(0L) + times.pausesMs) {
            delay(pause)
            try {
                return ask()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!mayRepeat(e) || (e is ApiException && !e.leavesDoubt() && !e.isBusy)) throw e
                last = e
            }
        }
        throw StillNoAnswerException(checkNotNull(last))
    }

    /**
     * Does [act] on the thing made last, by its [id]. After a 404 the server is asked by the key where it is now, and [act]
     * is done there, once: a sync may have given it another id ([moved], told first), and making it anew would make two.
     * Null when it was deleted. [CannotTellException] when no key can say it: nothing is made without the person asking.
     */
    suspend fun <R : Any> onMade(id: String, moved: (String) -> Unit, act: suspend (String) -> R): R? = try {
        act(id)
    } catch (e: ApiException) {
        if (e.status != 404) throw e
        idNow()?.let {
            moved(it)
            act(it)
        }
    }

    /** The id of what [madeBy] made, null when it is deleted. The answer says nothing of what the thing holds now. */
    private suspend fun idNow(): String? = retried(mayRepeat = { it !is CannotTellException }) {
        // Without a key it would be one more.
        val (key, like) = madeBy?.takeIf { keys.taken() } ?: run {
            lost = true
            throw CannotTellException()
        }
        try {
            idOf(call(like, key.value))
        } catch (e: ApiException) {
            when (e.payload?.code) {
                GONE -> null
                CHANGED -> e.payload.id ?: throw e
                else -> throw e
            }
        }
    }

    private suspend fun sendWithKey(content: C): Created<C, T> = try {
        sending(content, key)
        val made = call(content, key?.value)
        settled(content)
        Created.Now(made)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        if (e.leavesDoubt() || e.isBusy) looks.unanswered(content)
        val code = (e as? ApiException)?.payload?.code
        if (code == GONE) {
            settled()
            throw CreatedThenDeletedException()
        }
        if (code != CHANGED) throw e
        val earlier = looks.sent - content
        val id = e.payload?.id
        when {
            id != null -> Created.Before(id, content, exact = false, tried = earlier).also { settled(content) }
            else -> otherKind(earlier) ?: run {
                settled()
                // Never made under this key, nor any other: a first try, with a new one.
                if (earlier.isEmpty()) throw e
                sendWithKey(content)
            }
        }
    }

    /**
     * The key made, or is making, a thing of another kind (a contact, now wanted in an address book), and the server does
     * not say which: that earlier try sent again says it. Null when there is none.
     */
    private suspend fun otherKind(earlier: List<C>): Created.Before<C>? {
        for (content in earlier.asReversed()) {
            try {
                val made = call(content, key?.value)
                settled(content)
                return Created.Before(idOf(made), content, exact = false, tried = listOf(content))
            } catch (e: ApiException) {
                when (e.payload?.code) {
                    GONE -> return null
                    CHANGED -> e.payload?.id?.let {
                        settled(content)
                        return Created.Before(it, content, exact = false, tried = earlier)
                    }
                    else -> throw e
                }
            }
        }
        return null
    }

    /** The key did its work: whatever is created next is another thing. [like]: what it made, or null. */
    private fun settled(like: C? = null) {
        looks.forget()
        madeBy = key?.let { used -> like?.let { used to it } }
        key = newKey()
    }

    companion object {
        private const val CHANGED = "create_changed"
        private const val GONE = "create_gone"
    }
}
