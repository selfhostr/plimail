package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.isBusy
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.meansNoServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import javax.inject.Inject
import javax.inject.Singleton

/** What the moves of one kind need of the server and of the screens. The calls throw as those of the API do. */
interface MoveHandler {
    val kind: MoveKind

    /** Reads [original] by its id: a 404 when it is not there. */
    suspend fun read(original: MoveOriginal)

    /** Sends the creation of [content] with [key], and gives the id of the thing. [again]: only to ask what the key made. */
    suspend fun create(content: JsonElement, key: String, again: Boolean = false): String

    /** What the creation of [content] did not say in its one call. */
    suspend fun complete(content: JsonElement, id: String) = Unit

    /**
     * Says how [move] ended ([KeptMove.end]), once however often it is asked, until the person closes it; without an end, that
     * it is still to be made.
     */
    fun tell(move: KeptMove)

    /** [move] is over, or thrown away: nothing is said of it any more. [made]: the lists read again. */
    fun over(move: String, made: Boolean)
}

/**
 * Ends the moves an earlier process left ([KeptMoves]), and those whose form was closed before their end. Only for the
 * person signed in, the app unlocked. Nothing is concluded without an answer of the server: the record then waits for the
 * next time.
 */
@Singleton
class MoveResumer(
    private val kept: KeptMoves,
    private val sessions: SessionRepository,
    private val lock: AppLock,
    private val keys: CreateKeys,
    private val times: CreateTimes,
    handlers: Set<MoveHandler>,
    private val scope: CoroutineScope,
    private val network: NetworkMonitor? = null,
) {
    @Inject
    constructor(
        kept: KeptMoves,
        sessions: SessionRepository,
        lock: AppLock,
        keys: CreateKeys,
        times: CreateTimes,
        handlers: Set<@JvmSuppressWildcards MoveHandler>,
        network: NetworkMonitor,
    ) : this(kept, sessions, lock, keys, times, handlers, CoroutineScope(SupervisorJob() + Dispatchers.Default), network)

    private val handlers = handlers.associateBy { it.kind }
    private val front = MutableStateFlow(false)
    private var pass: Job? = null
    private var again = false

    /** The person asks for what the server refused too. */
    @Volatile
    private var retrying = false

    /** The app is in front, its lock decided; or no longer. */
    fun onScreen(now: Boolean) {
        front.value = now
    }

    /** At each start, return, sign-in, unlock and new connection. Called once by the application. */
    fun follow(scope: CoroutineScope) {
        scope.launch {
            combine(sessions.state.map { it.shareOwner }.distinctUntilChanged(), lock.locked, front) { person, locked, front -> person != null && !locked && front }
                .distinctUntilChanged().collect { if (it) resume() }
        }
        network?.let { n -> scope.launch { n.online.collect { if (it && front.value) resume() } } }
        scope.launch { kept.released.collect { if (front.value) resume() } }
    }

    private fun mayGoOn() = sessions.session != null && !lock.locked.value

    @Synchronized
    fun resume(): Job {
        pass?.takeIf { it.isActive }?.let {
            again = true
            return it
        }
        return scope.launch {
            do {
                kept.all().forEach { if (mayGoOn()) one(it.id) }
            } while (more())
        }.also { pass = it }
    }

    @Synchronized
    private fun more(): Boolean = again.also {
        again = false
        if (!it) pass = null
    }

    /** The person left: nothing more is sent. */
    @Synchronized
    fun forget() {
        again = false
        pass?.cancel()
    }

    private suspend fun stop() {
        val running = synchronized(this) {
            again = false
            pass
        }
        running?.cancelAndJoin()
    }

    /** For the form that opens [id] again, which then holds it; null when it is over, or another form has it. */
    suspend fun open(id: String): KeptMove? {
        // Cut off in the middle, its creation has the same key as the one the form sends.
        stop()
        val move = if (kept.hold(id)) kept.read(id) else return null
        if (move == null) kept.release(id, tell = false)
        resume()
        return move
    }

    /**
     * The person gives [id] up, or closes the notice of an original still there: one whose delete reached the server after all
     * is told again, as deleted.
     */
    suspend fun discard(id: String) {
        stop()
        if (kept.hold(id)) {
            try {
                val move = kept.read(id)
                val handler = move?.let { handlers[it.kind] }
                if (move?.end == MoveEnd.Untouched && handler != null && mayGoOn() && isGone(move, handler)) {
                    end(move, MoveEnd.Removed, handler)
                } else {
                    kept.erase(id)
                    handlers.values.forEach { it.over(id, made = false) }
                }
            } finally {
                kept.release(id, tell = false)
            }
        }
        resume()
    }

    /** Known not to be there any more. */
    private suspend fun isGone(move: KeptMove, handler: MoveHandler): Boolean = try {
        isThere(move, handler) != true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    /**
     * Before a sign-out: tries to end what is left, for [limitMillis] at most, and gives what would be lost. Nothing is waited
     * for without a record. [retry]: the person asks for those the server refused too.
     */
    suspend fun finish(limitMillis: Long = FINISH_MS, retry: Boolean = false): List<KeptMove> {
        if (left().isEmpty()) return emptyList()
        if (retry) {
            stop()
            retrying = true
        }
        try {
            endWithin(limitMillis)
        } finally {
            retrying = false
        }
        return left()
    }

    private suspend fun endWithin(limitMillis: Long) {
        withTimeoutOrNull(limitMillis) {
            resume().join()
            // Those a form that was left is still at.
            while (left().any { kept.isHeld(it.id) }) delay(100)
        } ?: stop()
    }

    private suspend fun left() = kept.all().filter { it.atStake }

    private suspend fun one(id: String) {
        if (!kept.hold(id)) return
        val left = kept.wasJustLeft(id)
        try {
            val move = kept.read(id) ?: return
            val handler = handlers[move.kind] ?: return
            try {
                goOn(move, handler)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Not known: the next time. What failed must not be logged with what it says.
                if (kept.isHeld(id)) kept.read(id)?.let { if (left || it.end != null) handler.tell(it) }
            }
        } finally {
            kept.release(id, tell = false)
        }
    }

    private suspend fun goOn(move: KeptMove, handler: MoveHandler) {
        // Told once, only the person decides: they may have made it again by hand.
        val asked = retrying && move.end == MoveEnd.Removed && move.key != null
        if (move.end == MoveEnd.Removed && !asked || move.end == MoveEnd.Unsure) return handler.tell(move)
        // Once its creation was sent, the original was known to be gone, or the person had decided.
        if (move.tried.isEmpty()) {
            when (isThere(move, handler)) {
                true -> return end(move, MoveEnd.Untouched, handler)
                // Nothing was sent where it goes; but where it was, nobody can tell: not without the person.
                null -> return end(move, MoveEnd.Removed, handler)
                // Said to be there, then gone: by the delete that came late, or by the person.
                false -> if (move.end == MoveEnd.Untouched) return end(move, MoveEnd.Removed, handler)
            }
        }
        val key = move.key?.takeIf { it.isUsable(kept.now()) }
        val sent = move.tried.isNotEmpty()
        if (key == null || !keys.taken()) return end(move, if (sent) MoveEnd.Unsure else MoveEnd.Removed, handler)
        val going = move.copy(step = MoveStep.Deleted, tried = move.tried - move.content + move.content, end = move.end?.let { MoveEnd.Unsure })
        // Not written, the record still has the content and the key: enough not to make two.
        if (going != move) kept.put(going)
        val id = try {
            asOwner(move) { handler.create(move.content, key.value) }
        } catch (e: ApiException) {
            when {
                e.payload?.code == GONE -> return end(going.copy(key = null, tried = emptyList()), MoveEnd.Removed, handler)
                e.payload?.code == CHANGED -> return end(going, MoveEnd.Unsure, handler)
                !e.refuses() -> throw e
                // After a try without an answer, a refusal says nothing of what that one left.
                sent -> return end(going, MoveEnd.Unsure, handler)
                else -> return end(going.copy(tried = emptyList()), MoveEnd.Removed, handler)
            }
        }
        try {
            asOwner(move) { handler.complete(move.content, id) }
        } catch (e: ApiException) {
            // Made, but for a detail the server does not want: nothing to keep.
            if (!e.refuses()) throw e
        }
        kept.erase(move.id)
        handler.over(move.id, made = true)
    }

    /**
     * Whether the original is still there; null when nobody can tell. A 404 of its id alone does not say that it is gone, as a
     * sync may give a thing another id: the key that made it says where it is.
     */
    private suspend fun isThere(move: KeptMove, handler: MoveHandler): Boolean? {
        if (isRead(move, handler)) {
            // The server may still be at the delete of a moment ago.
            val young = times.settleMs - (kept.now() - move.at).coerceAtLeast(0)
            if (young <= 0) return true
            delay(young)
            if (isRead(move, handler)) return true
        }
        if (move.step == MoveStep.Deleted) return false
        val key = move.original.key?.takeIf { it.isUsable(kept.now()) } ?: return null
        val content = move.original.content ?: return null
        if (!keys.taken()) return null
        return try {
            asOwner(move) { handler.create(content, key.value, again = true) }
            true
        } catch (e: ApiException) {
            when (e.payload?.code) {
                GONE -> false
                CHANGED -> if (e.payload?.id != null) true else null
                // Refused before its key was looked at.
                else -> if (e.refuses()) null else throw e
            }
        }
    }

    private suspend fun isRead(move: KeptMove, handler: MoveHandler): Boolean = try {
        asOwner(move) { handler.read(move.original) }
        true
    } catch (e: ApiException) {
        if (e.status != 404 || e.meansNoServer()) throw e
        false
    }

    /** Never with the session of somebody else. */
    private suspend fun <T> asOwner(move: KeptMove, ask: suspend () -> T): T {
        if (!kept.isHeld(move.id)) throw CancellationException("the person left")
        return ask()
    }

    private suspend fun end(move: KeptMove, end: MoveEnd, handler: MoveHandler) {
        val ended = move.copy(end = end)
        kept.put(ended)
        handler.tell(ended)
    }

    /** The server itself said no: neither a doubt, nor something that passes. */
    private fun ApiException.refuses(): Boolean = when {
        isBusy || status in PASSING -> false
        isSwitchedOff && payload?.code != null -> true
        else -> !meansNoServer() && !leavesDoubt()
    }

    companion object {
        private const val FINISH_MS = 5_000L
        private const val CHANGED = "create_changed"
        private const val GONE = "create_gone"

        /** The session, a time-out, too early, too many requests. */
        private val PASSING = setOf(401, 408, 425, 429)
    }
}
