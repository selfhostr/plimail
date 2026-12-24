package io.selfhostr.plimail.core.ui

import androidx.annotation.StringRes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/**
 * What a toast says, in the strings of the module that posts it: [res] for one item, [many] (with `%1$d`) for
 * [count] above one. Two strings rather than plurals: the single case has no number, which lint refuses.
 */
data class ToastText(@StringRes val res: Int, @StringRes val many: Int = 0, val count: Int = 1)

/** The toast on screen. [undoable]: it offers « Annuler » for [durationMs]. */
data class ActionToast(val id: Long, val text: ToastText, val undoable: Boolean, val durationMs: Long)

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
class UndoCenter(private val scope: CoroutineScope, val windowMs: Long) {
    @Inject
    constructor() : this(CoroutineScope(SupervisorJob() + Dispatchers.IO), UNDO_MS)

    private class Held(val ids: List<String>, val revert: () -> Unit, val commit: suspend () -> Unit, val timer: Job)

    private class Slot(val toast: ActionToast, val undo: (() -> Unit)?, val held: Held?)

    /**
     * The time a toast stays, from the base one and whether it offers « Annuler »: the host sets it to the system's own
     * recommendation for people who need more time (accessibility timeout). The toast and a held action end together.
     */
    @Volatile
    var timeout: (baseMs: Long, undoable: Boolean) -> Long = { base, _ -> base }

    private val lock = Any()
    private var slot: Slot? = null
    private var nextId = 1L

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
            val held = Held(ids, revert, commit, timer)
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
            s?.held
        }
        held?.timer?.cancel()
        _hidden.value = emptySet()
    }

    private fun replace(text: ToastText, undo: (() -> Unit)?, held: Held?, durationMs: Long = timeout(windowMs, true)) = synchronized(lock) {
        install(Slot(ActionToast(nextId++, text, undoable = undo != null || held != null, durationMs = durationMs), undo, held))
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
                held.commit()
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
    }
}
