package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.models.HeldSendStatus
import io.selfhostr.plimail.api.models.HeldSendStatusName
import io.selfhostr.plimail.core.ui.ToastAction
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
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

/** Where a message handed over without an answer was found. */
enum class Whereabouts { Sent, Scheduled, Unknown }

/** How a held send ended, as far as the app could find out. */
internal sealed interface HeldEnd {
    data object Sent : HeldEnd
    data object Cancelled : HeldEnd

    /** `failed` or `lost`: certainly not delivered. */
    data class Failed(val error: String?, val code: String? = null) : HeldEnd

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
            HeldSendStatusName.FAILED, HeldSendStatusName.LOST -> return HeldEnd.Failed(answer?.error, answer?.code)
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
 * and tells the person what it ended in, at once when they are in the app, else at their next opening. Until the server
 * says « envoyé », the message exists in the Drafts folder (the server deletes that copy only once the mail server has
 * accepted the message), and [store] keeps, on the phone, the id of the send and the pointer of that draft: a failed or
 * doubtful end is told with « Rouvrir », which brings the composer back with the whole message ([reopens]), also after the
 * process ended ([resume]).
 */
@Singleton
class SendWatcher(
    private val status: suspend (String) -> HeldSendStatus,
    private val undo: UndoCenter,
    private val scope: CoroutineScope,
    private val baseMs: Long,
    private val forMs: Long,
    private val store: HeldSendStore = NoHeldSends,
    /** Has the message itself when the server has no draft of it ([DraftRef.keptId]). */
    private val locals: LocalDraftStore = NoLocalDrafts,
    /** Where a message is found that was handed over without an answer. */
    private val whereabouts: suspend (LocalDraft) -> Whereabouts = { Whereabouts.Unknown },
) {
    @Inject
    constructor(repo: ComposeRepository, undo: UndoCenter, store: HeldSendStore, locals: LocalDraftStore) :
        this(repo::status, undo, CoroutineScope(SupervisorJob() + Dispatchers.IO), POLL_BASE_MS, POLL_FOR_MS, store, locals, repo::whereabouts)

    private val watched = ConcurrentHashMap<String, Job>()

    private val _reopens = MutableSharedFlow<HeldReopen>(extraBufferCapacity = 1)

    /** The draft a tap on « Rouvrir » asks to open: the navigation of the app collects it. */
    val reopens: SharedFlow<HeldReopen> = _reopens.asSharedFlow()

    /**
     * [copy] was handed over by a process that ended before the answer, and the server has its draft no more, which it
     * deletes once the message is accepted: it does not come back, and the person is told that it went. A draft can also
     * be deleted by hand: « envoyé » is only said of a message found.
     */
    fun wentWithoutAnswer(copy: LocalDraft) {
        watched.computeIfAbsent("$GONE${copy.id}") { key ->
            scope.launch {
                try {
                    val found = try {
                        withTimeoutOrNull(WHERE_MS) { whereabouts(copy) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    val said = when (found) {
                        Whereabouts.Sent -> R.string.compose_sent
                        Whereabouts.Scheduled -> R.string.scheduled_done_time
                        Whereabouts.Unknown, null -> R.string.compose_probably_sent
                    }
                    undo.tellLater(ToastText(said, subject = copy.subject.forToast()))
                } finally {
                    watched.remove(key)
                }
            }
        }
    }

    /** Asks for the composer with [reopen], from a toast that outlives its screen. */
    fun open(reopen: HeldReopen) {
        _reopens.tryEmit(reopen)
    }

    /** [pendingId] is held with [draft] as its copy: kept on the phone until the send is over. */
    fun track(pendingId: String, draft: DraftRef, options: ReopenOptions = ReopenOptions()) = store.put(HeldEntry(HeldEntry.Kind.Held, pendingId, draft, options))

    /** The composer saw the end of [pendingId] itself (it is on screen, with the message). */
    fun release(pendingId: String) = store.remove(pendingId)

    /**
     * Takes over [pendingId]: its window ends in [startsInMs], and [elapsedMs] have passed since the end of it. [subject]
     * is what the person is told it was about. [draft] is the copy to reopen (read from the store when null).
     */
    fun watch(pendingId: String, subject: String?, startsInMs: Long = 0, elapsedMs: Long = 0, draft: DraftRef? = null, options: ReopenOptions = ReopenOptions()) {
        if (watched.containsKey(pendingId)) return
        val quoted = subject.forToast()
        val kept = store.all().firstOrNull { it.pendingId == pendingId }
        val copy = draft ?: kept?.draft
        val opts = if (draft != null) options else kept?.options ?: options
        if (draft != null) track(pendingId, draft, options)
        watched[pendingId] = scope.launch {
            try {
                delay(startsInMs + 1_000)
                var said = 0
                val end = followHeldSend(status, pendingId, elapsedMs, baseMs, forMs) { said = it }
                when (end) {
                    // A send that was said to take its time is told when it is over; the others went as the person saw.
                    HeldEnd.Sent -> {
                        store.remove(pendingId)
                        copy?.keptId?.let(locals::drop)
                        if (said > 0) undo.tellLater(ToastText(R.string.compose_sent, subject = quoted))
                    }
                    HeldEnd.Cancelled -> {
                        store.remove(pendingId)
                        copy?.keptId?.let { locals.settle(it, failed = true) }
                    }
                    // « check_sent »: the mail server may have taken it.
                    is HeldEnd.Failed ->
                        ended(if (end.code == "check_sent") HeldEntry.Kind.Unknown else HeldEntry.Kind.Failed, pendingId, copy, opts, quoted)
                    HeldEnd.Unknown -> ended(HeldEntry.Kind.Unknown, pendingId, copy, opts, quoted)
                }
            } finally {
                watched.remove(pendingId)
            }
        }
    }

    /** The messages being written when the app ended that no held send tells about ([LocalDraftStore.waiting]). */
    fun unfinished(): List<String> = locals.waiting(told = store.all().map { it.pendingId }.toSet())

    /** What the phone kept from a process that ended: the sends still held are asked about again, the ended ones told. */
    fun resume() {
        store.all().forEach { entry ->
            when (entry.kind) {
                HeldEntry.Kind.Held -> watch(entry.pendingId, null, draft = entry.draft, options = entry.options)
                else -> if (!watched.containsKey(entry.pendingId)) tell(entry.kind, entry.pendingId, entry.draft, entry.options, null)
            }
        }
    }

    private fun ended(kind: HeldEntry.Kind, pendingId: String, draft: DraftRef?, options: ReopenOptions, subject: String?) {
        if (draft == null) {
            // Nothing to reopen: told as before.
            store.remove(pendingId)
            undo.tellLater(ToastText(textOf(kind), subject = subject))
            return
        }
        // Kept until the person has been told: a kill between the end and the next opening does not lose the way back.
        store.put(HeldEntry(kind, pendingId, draft, options))
        tell(kind, pendingId, draft, options, subject)
    }

    private val told = ConcurrentHashMap.newKeySet<String>()

    private fun tell(kind: HeldEntry.Kind, pendingId: String, draft: DraftRef, options: ReopenOptions, subject: String?) {
        // Once per process: the app coming to the front again does not tell it twice.
        if (!told.add(pendingId)) return
        undo.tellLater(
            ToastText(textOf(kind), subject = subject),
            action = ToastAction(R.string.compose_reopen) { open(HeldReopen(draft, if (kind == HeldEntry.Kind.Unknown) options else options.copy(sendKey = null))) },
            onShown = {
                store.remove(pendingId)
                // Not taken from here, the next start offers it.
                draft.keptId?.let { locals.settle(it, failed = kind == HeldEntry.Kind.Failed) }
            },
        )
    }

    private fun textOf(kind: HeldEntry.Kind) = if (kind == HeldEntry.Kind.Unknown) R.string.compose_error_unknown else R.string.compose_error_send

    /** The person left: nothing is told about them any more, nothing kept, the messages being written neither. */
    fun forget() {
        watched.values.forEach { it.cancel() }
        watched.clear()
        told.clear()
        store.clear()
        locals.clear()
    }

    private companion object {
        const val POLL_BASE_MS = 2_000L
        const val WHERE_MS = 15_000L
        const val GONE = "gone:"
    }
}
