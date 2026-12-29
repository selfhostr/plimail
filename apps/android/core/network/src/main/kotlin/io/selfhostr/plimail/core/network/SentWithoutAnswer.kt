package io.selfhostr.plimail.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.net.ConnectException
import java.net.UnknownHostException

/**
 * After this failure of a write, the server may still have carried it out: the answer was lost, or something on the way
 * spoke in its place. A 408 too: whoever gave up waiting may have passed the request on. Not after a refusal (another 4xx,
 * a function switched off), nor when no connection was ever made. OkHttp sends a `PUT`, `PATCH` or `DELETE` again by itself:
 * when that one finds no connection, the first is only told in what the failure carries along.
 */
fun Throwable.leavesDoubt(): Boolean = when (this) {
    is ApiException -> status == 408 || status >= 500 && !(isSwitchedOff && payload?.code != null)
    is UnknownHostException, is ConnectException -> (suppressed.toList() + listOfNotNull(cause)).any { it.leavesDoubt() }
    else -> meansNoServer()
}

/** The server could not be asked whether an earlier try arrived: nothing was sent again. */
class LookFailedException(cause: Exception) : Exception(cause)

/** The server answers, but its answer cannot tell whether an earlier try arrived. Asked again after this, it is sent. */
class CannotTellException : Exception()

/**
 * Asks the server with [ask] what became of an earlier try: null when it answers that it cannot say.
 * [LookFailedException] when it does not answer.
 */
suspend fun <T : Any> look(ask: suspend () -> T?): T? = try {
    ask()
} catch (e: CancellationException) {
    throw e
} catch (e: LookFailedException) {
    throw e
} catch (e: AnswerTooLargeException) {
    null
} catch (e: Exception) {
    if (e is ApiException && !e.payload?.error.isNullOrBlank()) null else throw LookFailedException(e)
}

/**
 * The tries at creating one thing, on a server that takes no key ([CreateOnce]): before a second one, whether an earlier one
 * arrived. A try is known by its content, among what was not there before it was sent, so that an identical thing of
 * before is never taken for it.
 *
 * [there]: the ids of what the server holds with this content now, null when it cannot say. It throws as the API calls do.
 */
class SentWithoutAnswer<C : Any>(private val settleMs: Long, private val there: suspend (C) -> Set<String>?) {
    /** [before]: null when it is not known what was there. [over]: the server itself said it failed, it is not at it any more. */
    private class Try<C>(val content: C, val before: Set<String>?, val at: Long, val over: Boolean = false)

    data class Arrived<C>(val content: C, val id: String)

    private val tries = mutableListOf<Try<C>>()
    private var saidCannotTell = false

    /** Whether a try had no answer. */
    val inDoubt: Boolean get() = tries.isNotEmpty()

    /** What the tries without an answer said, the last one at the end. */
    val sent: List<C> get() = tries.map { it.content }

    /** A try that went without [send], and had no answer: what was there before it is not known. */
    fun unanswered(content: C) {
        tries.removeAll { it.content == content }
        tries += Try(content, before = null, at = System.nanoTime())
        saidCannotTell = false
    }

    /**
     * The try that arrived, if one did; null when none did and the thing may be sent. The server may still be at work on
     * the last one: looked for until [settleMs] after it was sent.
     */
    suspend fun arrived(): Arrived<C>? {
        if (tries.isEmpty()) return null
        val now = System.nanoTime()
        var left = tries.filterNot { it.over }.maxOfOrNull { settleMs - (now - it.at) / 1_000_000 } ?: 0
        while (true) {
            var unsure = false
            for (one in tries.asReversed()) {
                val found = look { there(one.content) }
                val new = found.orEmpty() - one.before.orEmpty()
                if (one.before != null && new.isNotEmpty()) return Arrived(one.content, new.first())
                if (found == null || new.isNotEmpty()) unsure = true
            }
            if (unsure) {
                // Said once: asked again, the person has decided.
                if (saidCannotTell) return null
                saidCannotTell = true
                throw CannotTellException()
            }
            if (left <= 0) return null
            delay(LOOK_AGAIN_MS)
            left -= LOOK_AGAIN_MS
        }
    }

    /** Sends [content] with [create], after [arrived] said it may be. */
    suspend fun <T> send(content: C, create: suspend () -> T): T {
        val same = tries.firstOrNull { it.content == content }
        val before = if (same != null) same.before else before(content)
        val at = System.nanoTime()
        return try {
            create().also { tries.clear() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.leavesDoubt()) {
                same?.let(tries::remove)
                tries += Try(content, before, at, over = e is ApiException && !e.payload?.error.isNullOrBlank())
                saidCannotTell = false
            }
            throw e
        }
    }

    /** What is there already. Without a server to ask, nothing is sent: the failure is the caller's. */
    private suspend fun before(content: C): Set<String>? = try {
        look { there(content) }
    } catch (e: LookFailedException) {
        throw e.cause as Exception
    }

    /** What was made is gone from the server, or never was: the next [send] is a first one. */
    fun forget() = tries.clear()

    private companion object {
        const val LOOK_AGAIN_MS = 1_500L
    }
}
