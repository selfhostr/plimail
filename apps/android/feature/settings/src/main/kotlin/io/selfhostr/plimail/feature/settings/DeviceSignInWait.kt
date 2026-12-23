package io.selfhostr.plimail.feature.settings

import kotlin.math.max
import kotlin.math.min

/**
 * When to ask the server whether the code was typed at Microsoft (specs/api/oauth.md, "Sign-in with a code"). It
 * holds no code, no address and no coroutine: only times, on the clock given, which must go on while the phone sleeps.
 *
 * - the first check comes one interval after the code, the next ones when the server says (`retryAfter`, which grows
 *   when Microsoft asks to slow down);
 * - only while the screen is in front; back in front (from the browser), at once, but never sooner after the check
 *   before than the server asked, however often the person comes and goes;
 * - without an answer, less and less often, then as before once the server answers;
 * - at the end of the code's life one last check, since it may have been typed just before; then it is [over].
 */
internal class DeviceSignInWait(
    private val now: () -> Long,
    /** On the clock of [now], in milliseconds. */
    val expiresAt: Long,
    private val intervalMs: Long,
    private var dueAt: Long,
) {
    private var inFront = true
    private var losses = 0

    /** What the server last asked for, never under its interval. */
    private var paceMs = intervalMs

    /** No check before this, whatever happens. */
    private var notBefore = dueAt

    /** The code's life ended and the check that followed did not end the sign-in. */
    var over = false
        private set

    /** The last check got no answer. */
    val lost: Boolean get() = losses > 0

    /** Milliseconds until the next check, 0 for now, null while the screen is not in front. */
    fun untilNext(): Long? = if (inFront) max(0, min(dueAt, expiresAt) - now()) else null

    fun left() {
        inFront = false
    }

    fun back() {
        if (inFront) return
        inFront = true
        hurry()
    }

    /** The person asks to try again now: the longer waits of a lost network are dropped, the server's pace is not. */
    fun hurry() {
        dueAt = notBefore
    }

    /** The server answered: not yet, ask again in [retryAfterSeconds]. */
    fun pending(retryAfterSeconds: Long) {
        losses = 0
        val asked = retryAfterSeconds.coerceIn(MIN_WAIT_S, MAX_WAIT_S) * 1000
        paceMs = max(intervalMs, asked)
        next(asked, asked)
    }

    /** No answer (network, or a server in trouble). */
    fun noAnswer() {
        next(min(paceMs shl min(losses, MAX_DOUBLINGS), MAX_WAIT_S * 1000), paceMs)
        losses++
    }

    private fun next(waitMs: Long, atLeastMs: Long) {
        val t = now()
        if (t >= expiresAt) over = true
        dueAt = t + waitMs
        notBefore = t + atLeastMs
    }

    companion object {
        private const val MIN_WAIT_S = 1L
        private const val MAX_WAIT_S = 60L
        private const val MAX_DOUBLINGS = 6

        /** No code lives longer, whatever the server says (its own ceiling). */
        private const val MAX_LIFE_S = 15 * 60L

        /** A code just received. */
        fun started(now: () -> Long, expiresInSeconds: Long, intervalSeconds: Long): DeviceSignInWait {
            val t = now()
            val interval = intervalSeconds.coerceIn(MIN_WAIT_S, MAX_WAIT_S) * 1000
            return DeviceSignInWait(now, t + expiresInSeconds.coerceIn(1, MAX_LIFE_S) * 1000, interval, t + interval)
        }

        /** The process died while the person was in the browser: the sign-in goes on, with a check at once. */
        fun resumed(now: () -> Long, expiresAt: Long): DeviceSignInWait {
            val t = now()
            // The clock restarts at a reboot: an end too far away is not one of this clock.
            return DeviceSignInWait(now, min(expiresAt, t + MAX_LIFE_S * 1000), MIN_WAIT_S * 5000, t)
        }
    }
}
