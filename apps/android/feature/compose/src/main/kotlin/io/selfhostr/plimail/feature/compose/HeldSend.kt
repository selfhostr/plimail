package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.models.HeldSendStatus
import io.selfhostr.plimail.api.models.HeldSendStatusName
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/*
 * A held send, once the undo window is over: the server delivers, the app asks how it went (`mailSend.sendStatus`).
 * Some mail servers take minutes to check a message: the status then says `awaitingServer`, and the person is told so
 * after 20 s and after a minute (the web's `screens/compose/held.ts`, same words), and may leave: the send goes on and
 * the app goes on asking, more and more rarely, for as long as the server may wait ([POLL_FOR_MS]).
 */

/** The longest a send can last on the server (`SEND_MAX_MS` of packages/smtp), and a margin. */
internal const val POLL_FOR_MS = 30 * 60_000L

/** The wait between two questions: [baseMs] while the answer usually comes, then 2.5 times, then 7.5 times that. */
internal fun pollDelayMs(elapsedMs: Long, baseMs: Long): Long = when {
    elapsedMs < 60_000 -> baseMs
    elapsedMs < 5 * 60_000 -> baseMs * 5 / 2
    else -> baseMs * 15 / 2
}

/**
 * What has been said of a send that waits, as the web says it: 0 nothing, 1 « Le serveur de mail vérifie le message »
 * (from 20 s), 2 « cela peut prendre quelques minutes » and that one may leave (from a minute). The level reached once
 * [said] was said already; never lower.
 */
internal fun waitingLevel(elapsedMs: Long, said: Int): Int = when {
    elapsedMs >= 60_000 -> maxOf(said, 2)
    elapsedMs >= 20_000 -> maxOf(said, 1)
    else -> said
}

/** How a held send ended, as far as the app could find out. */
internal sealed interface HeldEnd {
    data object Sent : HeldEnd
    data object Cancelled : HeldEnd

    /** `failed` or `lost`: certainly not delivered. */
    data class Failed(val error: String?) : HeldEnd

    /** `unknown`, or no answer for as long as the server may wait: it may have gone out. */
    data object Unknown : HeldEnd
}

/**
 * Asks for the status of [pendingId] until it is final or [forMs] have passed since the window ended ([fromMs] of
 * them already did). [onWaiting] gets each new [waitingLevel] while the server says it still checks the message. A
 * question that fails is asked again.
 */
internal suspend fun followHeldSend(
    status: suspend (String) -> HeldSendStatus,
    pendingId: String,
    fromMs: Long,
    baseMs: Long,
    forMs: Long,
    onWaiting: (Int) -> Unit,
): HeldEnd {
    var waited = fromMs
    var said = 0
    while (true) {
        val answer = try {
            status(pendingId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null // A failed poll is tried again until the deadline.
        }
        when (answer?.status) {
            HeldSendStatusName.SENT -> return HeldEnd.Sent
            HeldSendStatusName.CANCELLED -> return HeldEnd.Cancelled
            HeldSendStatusName.FAILED, HeldSendStatusName.LOST -> return HeldEnd.Failed(answer?.error)
            HeldSendStatusName.UNKNOWN -> return HeldEnd.Unknown
            else -> if (answer?.awaitingServer == true) {
                val level = waitingLevel(waited, said)
                if (level > said) {
                    said = level
                    onWaiting(level)
                }
            }
        }
        if (waited >= forMs) return HeldEnd.Unknown
        val wait = pollDelayMs(waited, baseMs)
        delay(wait)
        waited += wait
    }
}

/**
 * The held sends whose composer is gone (closed after the minute notice, or ended by the system): the app goes on asking,
 * and tells the person what it ended in, at once when they are in the app, else at their next opening. In memory: a
 * process that ends takes the question with it, the server delivers all the same.
 */
@Singleton
class SendWatcher(
    private val status: suspend (String) -> HeldSendStatus,
    private val undo: UndoCenter,
    private val scope: CoroutineScope,
    private val baseMs: Long,
    private val forMs: Long,
) {
    @Inject
    constructor(repo: ComposeRepository, undo: UndoCenter) :
        this(repo::status, undo, CoroutineScope(SupervisorJob() + Dispatchers.IO), POLL_BASE_MS, POLL_FOR_MS)

    private val watched = ConcurrentHashMap<String, Job>()

    /**
     * Takes over [pendingId]: its window ends in [startsInMs], and [elapsedMs] have passed since the end of it. [subject]
     * is what the person is told it was about.
     */
    fun watch(pendingId: String, subject: String?, startsInMs: Long = 0, elapsedMs: Long = 0) {
        if (watched.containsKey(pendingId)) return
        val quoted = subject.forToast()
        watched[pendingId] = scope.launch {
            try {
                delay(startsInMs + 1_000)
                var said = 0
                val end = followHeldSend(status, pendingId, elapsedMs, baseMs, forMs) { said = it }
                when (end) {
                    // A send that was said to take its time is told when it is over; the others went as the person saw.
                    HeldEnd.Sent -> if (said > 0) undo.tellLater(ToastText(R.string.compose_sent, subject = quoted))
                    HeldEnd.Cancelled -> Unit
                    is HeldEnd.Failed -> undo.tellLater(ToastText(R.string.compose_error_send, subject = quoted))
                    HeldEnd.Unknown -> undo.tellLater(ToastText(R.string.compose_error_unknown, subject = quoted))
                }
            } finally {
                watched.remove(pendingId)
            }
        }
    }

    /** The person left: nothing is told about them any more. */
    fun forget() {
        watched.values.forEach { it.cancel() }
        watched.clear()
    }

    private companion object {
        const val POLL_BASE_MS = 2_000L
    }
}
