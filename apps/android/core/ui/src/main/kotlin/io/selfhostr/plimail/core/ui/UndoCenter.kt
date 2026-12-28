package io.selfhostr.plimail.core.ui

import androidx.annotation.StringRes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicLong
import javax.inject.Inject
import javax.inject.Singleton

/**
 * What a toast says, in the strings of the module that posts it: [res] for one item, [many] (with `%1$d`) for
 * [count] above one. Two strings rather than plurals: the single case has no number, which lint refuses.
 * [subject]: the mail it is about, said under the text when a toast is told after the person
 * has left the screen, so that it is known which mail it is. [arg]: what the string of [res] leaves open (a date).
 */
data class ToastText(@StringRes val res: Int, @StringRes val many: Int = 0, val count: Int = 1, val subject: String? = null, val arg: String? = null)

/** The subject as a toast quotes it: one line, short; null when the mail has none worth quoting. */
fun String?.forToast(): String? {
    val line = this?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
    if (line.isEmpty()) return null
    return if (line.length <= SUBJECT_MAX) line else line.take(SUBJECT_MAX - 1).trimEnd() + "…"
}

private const val SUBJECT_MAX = 60

/** A line told later: [onShown] runs when it reaches the screen. */
private class Late(val text: ToastText, val action: ToastAction?, val onShown: (() -> Unit)?)

/** A button of a toast told later, beside its text (« Rouvrir »): [run] when it is tapped. */
data class ToastAction(@StringRes val label: Int, val run: () -> Unit)

/** The toast on screen. [undoable]: it offers « Annuler » for [durationMs]. [action]: another button, without the ring. */
data class ActionToast(val id: Long, val text: ToastText, val undoable: Boolean, val durationMs: Long, val action: ToastAction? = null)

/**
 * The last action of the app and how to take it back, shared by every screen (the reader closes after an
 * archive, and its toast shows over the list), as the web's `screens/mail/undo.ts`.
 *
 * Flag changes go to the server at once and their undo sends the opposite ([offer]). Archive, move and trash
 * are held ([hold]): the messages are only hidden ([hidden]) and reach the server when the toast ends, when
 * another action replaces it, when it is closed, or when the app goes to the background ([flush]), so a
 * process killed in the background does not lose them. A message moved on the server takes a new id, so
 * taking a move back afterwards would mean finding it again: holding it is simpler and safer.
 */
@Singleton
class UndoCenter(
    private val scope: CoroutineScope,
    val windowMs: Long,
    private val slowMs: Long = SLOW_MS,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    @Inject
    constructor() : this(CoroutineScope(SupervisorJob() + Dispatchers.IO), UNDO_MS)

    private class Held(val ids: List<String>, val revert: () -> Unit, val commit: suspend () -> Unit, val timer: Job, val since: Long)

    private class Slot(val toast: ActionToast, val undo: (() -> Unit)?, val held: Held?)

    /**
     * The time a toast stays, from the base one and whether it offers « Annuler »: the host sets it to the system's own
     * recommendation for people who need more time (accessibility timeout). The toast and a held action end together.
     */
    @Volatile
    var timeout: (baseMs: Long, undoable: Boolean) -> Long = { base, _ -> base }

    /**
     * Whether the person is looking at the app (set by the application). What happens while they are not is not told
     * at once to nobody: [tellLater] keeps it for their next opening.
     */
    @Volatile
    var visible: () -> Boolean = { true }

    private val lock = Any()
    private var slot: Slot? = null
    private var nextId = 1L

    /** What was refused while the person was away: told once, at their next opening ([tellMissed]). */
    private val missed = ArrayList<Late>()

    private val _toast = MutableStateFlow<ActionToast?>(null)

    /** The toast to show, null for none. */
    val toast: StateFlow<ActionToast?> = _toast.asStateFlow()

    private val _hidden = MutableStateFlow<Set<String>>(emptySet())

    /** Messages whose removal is held or being sent: the lists leave them out, even after a reload. */
    val hidden: StateFlow<Set<String>> = _hidden.asStateFlow()

    /** An action already sent: « Annuler » runs [undo] (which sends the opposite). */
    fun offer(text: ToastText, undo: () -> Unit) = replace(text, undo = undo, held = null)

    /** A toast without « Annuler » (what happened, or why an action failed). */
    fun inform(text: ToastText) = replace(text, undo = null, held = null, durationMs = timeout(INFO_MS, false))

    /**
     * Something the person must know, that may come when they are not there (a refusal after a long wait): told now when
     * they are in the app, else kept and told once at their next opening. A line of its own, longer than [inform].
     */
    fun tellLater(text: ToastText, action: ToastAction? = null, onShown: (() -> Unit)? = null) {
        if (visible()) {
            show(Late(text, action, onShown))
        } else {
            synchronized(lock) { if (missed.size < MISSED_MAX) missed += Late(text, action, onShown) }
        }
    }

    private fun show(late: Late) {
        replace(late.text, undo = null, held = null, durationMs = timeout(if (late.action != null) ACTION_MS else LATE_MS, false), action = late.action)
        late.onShown?.invoke()
    }

    /** The app is in front again: what [tellLater] kept is told, once, in one toast. */
    fun tellMissed() {
        if (!visible()) return
        // A line with a button of its own (a send to reopen) is told alone, the others at the next opening.
        val told = synchronized(lock) {
            val withAction = missed.firstOrNull { it.action != null }
            if (withAction != null) {
                missed.remove(withAction)
                listOf(withAction)
            } else {
                missed.toList().also { missed.clear() }
            }
        }
        when {
            told.isEmpty() -> Unit
            told.size == 1 -> show(told[0])
            else -> replace(ToastText(R.string.toast_missed_many, R.string.toast_missed_many, told.size), undo = null, held = null, durationMs = timeout(LATE_MS, false))
        }
    }

    /**
     * Runs [block]; when the server has not answered after [slowMs] and the person is looking, says so once, as long as
     * nothing they can take back is on screen. The line goes when the answer comes. [sinceMs]: how long ago they tapped,
     * when that is not now: they have waited for that long already, but the server is given [GRACE_MS] at least.
     */
    suspend fun <T> awaiting(sinceMs: Long = 0, block: suspend () -> T): T = coroutineScope {
        val shown = AtomicLong(0)
        val timer = launch {
            delay((slowMs - sinceMs).coerceAtLeast(minOf(GRACE_MS, slowMs)))
            if (visible()) {
                synchronized(lock) {
                    if (slot?.toast?.undoable != true) {
                        val toast = ActionToast(nextId++, ToastText(R.string.toast_slow), undoable = false, durationMs = timeout(LATE_MS, false))
                        install(Slot(toast, undo = null, held = null))
                        shown.set(toast.id)
                    }
                }
            }
        }
        try {
            block()
        } finally {
            // Joined, so that a line set at this very moment is seen below.
            withContext(NonCancellable) { timer.cancelAndJoin() }
            shown.get().takeIf { it != 0L }?.let(::dismiss)
        }
    }

    /**
     * An action held back: [ids] are hidden at once, [commit] runs after the window (or sooner, see the
     * class), « Annuler » shows them again and runs [revert] without any server call. [commit] reports its
     * own failure (with [inform], say) and must not throw.
     */
    fun hold(text: ToastText, ids: List<String>, revert: () -> Unit = {}, commit: suspend () -> Unit) {
        _hidden.update { it + ids }
        val shownMs = timeout(windowMs, true)
        synchronized(lock) {
            val id = nextId++
            val timer = scope.launch(start = CoroutineStart.LAZY) {
                delay(shownMs)
                val mine = synchronized(lock) {
                    val s = slot
                    if (s?.toast?.id == id) {
                        slot = null
                        _toast.value = null
                        s.held
                    } else {
                        null
                    }
                }
                mine?.let(::release)
            }
            val held = Held(ids, revert, commit, timer, clock())
            install(Slot(ActionToast(id, text, undoable = true, durationMs = shownMs), undo = null, held = held))
            timer.start()
        }
    }

    /**
     * Runs [block] on the app's scope, for an undo sent after its screen is gone (the reader closed); a
     * failure is dropped: the thing taken back was a flag, not mail.
     */
    fun launchQuietly(block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
    }

    /** « Annuler »: takes the last action back. False when there was nothing to take back. */
    fun undo(): Boolean {
        val current = synchronized(lock) {
            val s = slot ?: return false
            if (!s.toast.undoable) return false
            slot = null
            _toast.value = null
            s
        }
        val held = current.held
        if (held != null) {
            held.timer.cancel()
            held.revert()
            _hidden.update { it - held.ids.toSet() }
        } else {
            current.undo?.invoke()
        }
        return true
    }

    /** The toast ran out or was closed: a held action goes to the server now. */
    fun dismiss(id: Long) {
        val held = synchronized(lock) {
            val s = slot
            if (s?.toast?.id != id) return
            slot = null
            _toast.value = null
            s.held
        }
        held?.let(::release)
    }

    /** The app goes to the background: a held action is sent now, its toast goes. */
    fun flush() {
        val held = synchronized(lock) {
            val s = slot ?: return
            if (s.held == null) return
            slot = null
            _toast.value = null
            s.held
        }
        release(held)
    }

    /** The person left: their last action can neither be sent nor taken back any more. */
    fun forget() {
        val held = synchronized(lock) {
            val s = slot
            slot = null
            _toast.value = null
            missed.clear()
            s?.held
        }
        held?.timer?.cancel()
        _hidden.value = emptySet()
    }

    private fun replace(text: ToastText, undo: (() -> Unit)?, held: Held?, durationMs: Long = timeout(windowMs, true), action: ToastAction? = null) = synchronized(lock) {
        install(Slot(ActionToast(nextId++, text, undoable = undo != null || held != null, durationMs = durationMs, action = action), undo, held))
    }

    /** Puts [next] on screen; the action it replaces, if held, goes to the server. Called under [lock]. */
    private fun install(next: Slot) {
        val previous = slot
        slot = next
        _toast.value = next.toast
        previous?.held?.let(::release)
    }

    private fun release(held: Held) {
        held.timer.cancel()
        scope.launch {
            try {
                awaiting(clock() - held.since) { held.commit() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // commit reports its own failures; nothing must escape the app scope.
            } finally {
                _hidden.update { it - held.ids.toSet() }
            }
        }
    }

    companion object {
        /** How long « Annuler » is offered, as the web (`UNDO_MS`). */
        const val UNDO_MS = 6_000L

        /** How long a toast without « Annuler » stays. */
        const val INFO_MS = 4_000L

        /** How long the server may take before the person is told that it has not answered yet. */
        const val SLOW_MS = 5_000L

        /** The time an ordinary answer takes, on a poor network too: nothing is said of the server before. */
        const val GRACE_MS = 2_000L

        /** How long a toast stays that says what a long wait ended in. */
        const val LATE_MS = 8_000L

        /** How long a toast with a button of its own stays: the time to read it and to decide. */
        const val ACTION_MS = 15_000L

        /** Things told at the next opening, at most: the older ones are no news any more. */
        const val MISSED_MAX = 5
    }
}
