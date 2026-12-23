package io.selfhostr.plimail.feature.rooms

import android.content.Intent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.NetworkMonitor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

enum class CallPhase { Idle, Joining, Connected, Reconnecting, Failed }

data class CallState(
    val phase: CallPhase = CallPhase.Idle,
    val roomId: String? = null,
    val roomName: String = "",
    val problem: CallProblem? = null,
    val notice: CallNotice? = null,
    val people: List<RoomPerson> = emptyList(),
    val shares: List<RoomShare> = emptyList(),
    /** Everyone is silenced locally; the microphone is closed too, as in a voice channel. */
    val deafened: Boolean = false,
    /** The user's own microphone is closed (or was never opened: listening only). */
    val micMuted: Boolean = false,
    /** The system let the app record: false means listening only until the user allows it. */
    val micAllowed: Boolean = true,
    /** The microphone's noise reduction is on (the user's setting, kept between calls). */
    val noiseReduction: Boolean = true,
    val routes: List<AudioRoute> = emptyList(),
    /** The user may mute and remove people of this room. */
    val canManage: Boolean = false,
    /** The phone's own screen is being shared. */
    val sharing: Boolean = false,
    /** What each bot of the room says it does, by identity, as `chat.rooms` last said it. */
    val botStatus: Map<String, BotStatus> = emptyMap(),
) {
    /** In a call, or on the way into one. */
    val active: Boolean get() = phase == CallPhase.Joining || phase == CallPhase.Connected || phase == CallPhase.Reconnecting
    val me: RoomPerson? get() = people.firstOrNull { it.local }
    val route: AudioRoute? get() = routes.firstOrNull { it.selected }
}

/** What the call asks of the Android side: a foreground service that keeps it alive. */
internal interface CallHost {
    /** Starts, or refreshes the type of, the service of the call; false when the system refuses it (app not on screen). */
    fun start(): Boolean
    fun stop()
}

/**
 * The one call of the app: a small state machine (Idle, Joining, Connected, Reconnecting, Failed) over a [RoomEngine]
 * that carries the media. It lives with the process, not with a screen: the call goes on when the screen is left, and
 * ends with [leave], with a loss the engine reports, or when the session ends.
 */
@Singleton
internal class CallManager(
    private val repository: RoomsRepository,
    private val events: RoomTicks,
    private val engines: RoomEngineFactory,
    private val host: CallHost,
    sessions: Flow<AuthState>,
    online: Flow<Boolean>,
    private val scope: CoroutineScope,
    private val noise: NoiseReductionStore = MemoryNoiseReduction(),
) {
    @Inject
    constructor(
        repository: RoomsRepository,
        events: RoomTicks,
        engines: RoomEngineFactory,
        host: CallHost,
        sessions: SessionRepository,
        network: NetworkMonitor,
        noise: PrefsNoiseReduction,
    ) : this(repository, events, engines, host, sessions.state, network.online, CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate), noise)

    private val _state = MutableStateFlow(CallState())
    val state: StateFlow<CallState> = _state.asStateFlow()

    private var engine: RoomEngine? = null
    private var join: Job? = null
    private var listen: Job? = null
    private var live: Job? = null

    /** Each join takes a number: an answer that arrives after the user left or joined another room is dropped. */
    private var attempt = 0
    private var engineUp = true
    private var networkUp = true
    private var micBeforeDeafen = false
    private var micBeforeFocus = false

    /** Microphone changes asked of the engine and not done yet: a snapshot taken meanwhile says nothing about the microphone. */
    private var micBusy = 0

    /** After a full reconnect the engine republishes the microphone by itself: wait for it, then fix what differs. */
    private var reopenOnPublish = false

    /** When the engine dropped, its microphone was published open: LiveKit then republishes it open on its own. */
    private var republishExpected = false

    /** Each reconnect takes a number, so that the wait for a republish of an earlier one is dropped. */
    private var reconnectGen = 0

    /** The identity the server gave this device in the room: the same person in another room means another device. */
    private var myIdentity: String? = null

    init {
        // A sign-out (or a token the server killed, which signs the device out) ends the call. A session that is only
        // unreadable for now (the Keystore busy) does not.
        scope.launch { sessions.collect { if (it is AuthState.SignedOut) leave() } }
        scope.launch {
            online.collect {
                networkUp = it
                recomputePhase()
            }
        }
    }

    /** Enters [roomId]; leaves the room the user was in. [micAllowed]: the system let the app record. */
    fun join(roomId: String, roomName: String, micAllowed: Boolean) {
        val s = _state.value
        if (s.roomId == roomId && s.active) return
        release()
        val mine = ++attempt
        engineUp = true
        _state.value = CallState(phase = CallPhase.Joining, roomId = roomId, roomName = roomName, micAllowed = micAllowed, micMuted = !micAllowed, noiseReduction = noise.enabled)
        if (!host.start()) {
            // Without its service the call would run with no visible sign and the system would cut its microphone.
            fail(mine, CallProblem.Failed)
            return
        }
        join = scope.launch {
            val grant = try {
                repository.join(roomId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(mine, e.toCallProblem())
                return@launch
            }
            if (mine != attempt) return@launch
            myIdentity = grant.identity
            val eng = engines.create()
            engine = eng
            // Subscribed before connecting: what the engine says while it connects is not replayed.
            listen = scope.launch(start = CoroutineStart.UNDISPATCHED) { eng.events.collect(::onEvent) }
            // Before connecting: the microphone is created with the user's setting, whatever the engine's default.
            eng.setNoiseReduction(noise.enabled)
            try {
                eng.connect(grant.url, grant.token, micAllowed)
            } catch (e: CancellationException) {
                eng.disconnect()
                throw e
            } catch (e: Exception) {
                fail(mine, CallProblem.Unreachable)
                return@launch
            }
            if (mine != attempt) {
                eng.disconnect()
                return@launch
            }
            // What the user asked while the join was pending (mute, deafen, a permission still being asked) wins over
            // what the engine did on its own at connect: the microphone is never open while shown muted.
            reconcileMedia()
            _state.update { if (it.phase == CallPhase.Joining) it.copy(phase = CallPhase.Connected) else it }
            recomputePhase()
            refreshInfo()
            live = scope.launch { events.ticks().collect { refreshInfo() } }
        }
    }

    private fun fail(mine: Int, problem: CallProblem) {
        if (mine != attempt) return
        stop()
        _state.update { it.copy(phase = CallPhase.Failed, problem = problem, people = emptyList(), shares = emptyList(), sharing = false) }
    }

    /** Ends the media and the service, keeps the state. */
    private fun stop() {
        release()
        host.stop()
    }

    /** Ends the media, keeps the state and the service (a join of another room follows). */
    private fun release() {
        attempt++
        join?.cancel()
        listen?.cancel()
        live?.cancel()
        join = null
        listen = null
        live = null
        engine?.disconnect()
        engine = null
        micBeforeDeafen = false
        micBeforeFocus = false
        reopenOnPublish = false
    }

    /** Leaves the room (or closes the error of a failed join): back to idle. */
    fun leave() {
        if (_state.value.phase == CallPhase.Idle) return
        stop()
        _state.value = CallState()
    }

    private fun onEvent(e: EngineEvent) {
        when (e) {
            is EngineEvent.Snapshot -> onSnapshot(e.snapshot)
            is EngineEvent.State -> {
                val back = e.connected && !engineUp
                if (!e.connected && engineUp) {
                    val me = _state.value.me
                    republishExpected = me != null && me.hasMic && !me.muted
                }
                engineUp = e.connected
                recomputePhase()
                if (back) afterReconnect()
            }
            is EngineEvent.Closed -> {
                val mine = attempt
                stop()
                _state.update { it.copy(phase = CallPhase.Failed, problem = e.reason, people = emptyList(), shares = emptyList(), sharing = false) }
                if (e.reason == CallProblem.Removed) scope.launch { explainRemoval(mine) }
            }
            is EngineEvent.Notice -> _state.update {
                val noMic = e.notice == CallNotice.MicDenied || e.notice == CallNotice.NoMic || e.notice == CallNotice.MicFailed
                it.copy(notice = e.notice, micMuted = it.micMuted || noMic)
            }
            is EngineEvent.Routes -> _state.update { it.copy(routes = e.routes) }
            is EngineEvent.AudioFocus -> onAudioFocus(e.lost)
            EngineEvent.ShareEnded -> {
                _state.update { it.copy(sharing = false) }
                scope.launch { engine?.stopShare() }
            }
        }
    }

    private fun applyMic(open: Boolean, force: Boolean = false) {
        val eng = engine ?: return
        // While joining only the state changes: the join applies it once connected. While the engine is down, opening
        // waits for the return (a closing is applied at once).
        if (!force && _state.value.phase == CallPhase.Joining) return
        if (!force && open && !engineUp) return
        micBusy++
        scope.launch {
            try {
                // A late failure of the room left must not mute the room joined since.
                if (!eng.setMic(open) && open && eng === engine) _state.update { it.copy(micMuted = true) }
            } finally {
                micBusy--
            }
        }
    }

    /** Gives the engine the microphone and the sound the user wants, once connected. */
    private fun reconcileMedia() {
        val s = _state.value
        val eng = engine ?: return
        eng.setDeafened(s.deafened)
        applyMic(wantsOpen(s), force = true)
    }

    private fun wantsOpen(s: CallState) = s.micAllowed && !s.micMuted && !s.deafened

    /**
     * A full reconnect republishes the microphone on its own, a moment later. Closing is safe at once; opening is
     * not (it races the republish): it waits for a snapshot that shows the publication.
     */
    private fun afterReconnect() {
        val s = _state.value
        val eng = engine ?: return
        eng.setDeafened(s.deafened)
        when {
            !wantsOpen(s) -> applyMic(false)
            // The engine had nothing published (or the user opened it during the outage, which waited): open it now.
            !republishExpected -> applyMic(true)
            else -> {
                reopenOnPublish = true
                val gen = ++reconnectGen
                scope.launch {
                    // LiveKit gives up republishing after 20 s: if nothing came, open it ourselves.
                    delay(REPUBLISH_WAIT_MS)
                    if (gen == reconnectGen && reopenOnPublish && engine === eng && wantsOpen(_state.value)) {
                        reopenOnPublish = false
                        applyMic(true)
                    }
                }
            }
        }
    }

    private fun onSnapshot(snapshot: RoomSnapshot) {
        val s = _state.value
        val me = snapshot.people.firstOrNull { it.local }
        var muted = s.micMuted
        // "No publication yet" says nothing about the microphone (just joined, just reconnected): only a real
        // publication is read. The engine closing it (a manager's mute) shows as muted; the engine having it open while
        // the user wants it closed (a republish, a phone call, deafened) is undone, never shown.
        if (me != null && me.hasMic) {
            if (reopenOnPublish && wantsOpen(s)) {
                // The publication is back: open it for real (this also lifts a device-level mute made during the outage).
                applyMic(true)
            } else if (me.muted) {
                if (micBusy == 0) muted = true
            } else if (micBusy == 0 && (s.micMuted || !s.micAllowed)) {
                applyMic(false)
            }
            reopenOnPublish = false
        }
        _state.update {
            it.copy(people = snapshot.people, shares = snapshot.shares, sharing = me?.sharing ?: false, micMuted = if (muted) true else it.micMuted)
        }
    }

    /**
     * After a removal, says why: the room is gone, the user lost access to it, or a manager took them out. The list is
     * read again; if it cannot be, the removal stays the generic one.
     */
    private suspend fun explainRemoval(mine: Int) {
        val id = _state.value.roomId ?: return
        // The server may cut the old call a moment before the rooms list the person in the new one (a move to another
        // device): when nothing explains the removal yet, ask again after these delays, as the web does.
        for (wait in listOf(0L) + EXPLAIN_AGAIN_MS) {
            if (wait > 0) delay(wait)
            if (mine != attempt - 1 || _state.value.problem != CallProblem.Removed) return
            val why = removalReason(id) ?: continue
            if (why == CallProblem.Removed) continue
            _state.update { if (it.phase == CallPhase.Failed && it.roomId == id && it.problem == CallProblem.Removed && mine == attempt - 1) it.copy(problem = why) else it }
            return
        }
    }

    /** What the rooms say about the removal, or null when they cannot be read. */
    private suspend fun removalReason(id: String): CallProblem? {
        val rooms = try {
            repository.rooms()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return null
        }
        val room = rooms.firstOrNull { it.id == id }
        val me = myIdentity
        // A move to another device removes this one: the same identity shows up in another room.
        val movedOn = me != null && rooms.any { it.id != id && it.participants.any { p -> p.identity == me } }
        return when {
            movedOn -> CallProblem.OtherDevice
            room == null -> CallProblem.Deleted
            !room.canJoin -> CallProblem.Forbidden
            else -> CallProblem.Removed
        }
    }

    private fun recomputePhase() {
        _state.update {
            if (it.phase != CallPhase.Connected && it.phase != CallPhase.Reconnecting) it
            else it.copy(phase = if (engineUp && networkUp) CallPhase.Connected else CallPhase.Reconnecting)
        }
    }

    // A phone call or another app took the sound: the microphone closes, and comes back with it.
    private fun onAudioFocus(lost: Boolean) {
        val s = _state.value
        if (!s.active) return
        if (lost) {
            if (!s.micMuted && !s.deafened) {
                micBeforeFocus = true
                _state.update { it.copy(micMuted = true) }
                applyMic(false)
            }
        } else if (micBeforeFocus) {
            micBeforeFocus = false
            if (!s.deafened && s.micAllowed) {
                _state.update { it.copy(micMuted = false) }
                applyMic(true)
            }
        }
    }

    /** The microphone button. While deafened it brings the sound back too. */
    fun toggleMic() {
        val s = _state.value
        if (!s.active || !s.micAllowed) return
        micBeforeFocus = false
        if (s.deafened) {
            undeafen(openMic = true)
            return
        }
        val open = s.micMuted
        _state.update { it.copy(micMuted = !open) }
        applyMic(open)
    }

    /** The system just let the app record (asked from the call screen): the microphone opens. */
    fun micPermissionGranted() {
        val s = _state.value
        if (!s.active || s.micAllowed) return
        _state.update { it.copy(micAllowed = true, notice = null) }
        // The service takes the microphone type now that it may.
        host.start()
        if (!s.deafened) {
            _state.update { it.copy(micMuted = false) }
            applyMic(true)
        }
    }

    fun toggleDeafen() {
        val s = _state.value
        if (!s.active) return
        if (s.deafened) {
            undeafen(openMic = micBeforeDeafen)
        } else {
            micBeforeDeafen = !s.micMuted
            engine?.setDeafened(true)
            _state.update { it.copy(deafened = true, micMuted = true) }
            if (micBeforeDeafen) applyMic(false)
        }
    }

    private fun undeafen(openMic: Boolean) {
        engine?.setDeafened(false)
        micBeforeDeafen = false
        val open = openMic && _state.value.micAllowed
        _state.update { it.copy(deafened = false, micMuted = if (open) false else it.micMuted) }
        if (open) applyMic(true)
    }

    /**
     * The noise reduction switch. The new setting is shown and kept at once; if the engine cannot apply it the previous
     * one comes back (shown, kept) and the call says so. The microphone is never touched: open stays open, closed
     * stays closed.
     */
    fun setNoiseReduction(on: Boolean) {
        val before = noise.enabled
        if (on == before && _state.value.noiseReduction == on) return
        noise.enabled = on
        _state.update { it.copy(noiseReduction = on) }
        val eng = engine ?: return
        scope.launch {
            val done = try {
                eng.setNoiseReduction(on)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            if (!done && eng === engine && noise.enabled == on) {
                noise.enabled = before
                _state.update { it.copy(noiseReduction = before, notice = CallNotice.NoiseFailed) }
            }
        }
    }

    fun setVolume(identity: String, volume: Float) {
        engine?.setVolume(identity, volume)
        _state.update { s -> s.copy(people = s.people.map { if (it.identity == identity) it.copy(volume = volume.coerceIn(0f, 1f)) else it }) }
    }

    fun selectRoute(kind: RouteKind) {
        engine?.selectRoute(kind)
    }

    fun micDenied() {
        if (_state.value.active) _state.update { it.copy(notice = CallNotice.MicDenied) }
    }

    fun startShare(grant: Intent) {
        if (!_state.value.active) return
        scope.launch { if (engine?.startShare(grant) == true) _state.update { it.copy(sharing = true) } }
    }

    fun shareDenied() {
        _state.update { it.copy(notice = CallNotice.ShareDenied) }
    }

    fun stopShare() {
        _state.update { it.copy(sharing = false) }
        scope.launch { engine?.stopShare() }
    }

    /** The video of a share, for a view of the call screen or of the viewer; null when there is no call. */
    val shareViews = ShareViews { context, id -> engine?.createShareView(context, id) }

    fun notificationsOff() {
        if (_state.value.active) _state.update { it.copy(notice = CallNotice.NotificationsOff) }
    }

    fun dismissNotice() {
        _state.update { it.copy(notice = null) }
    }

    /** A manager closes someone's microphone. */
    fun mute(identity: String) = manage { repository.mute(it, identity) }

    /** A manager takes someone out of the room. */
    fun remove(identity: String) = manage { repository.remove(it, identity) }

    private fun manage(action: suspend (String) -> Unit) {
        val id = _state.value.roomId ?: return
        scope.launch {
            try {
                action(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = CallNotice.ActionFailed) }
            }
        }
    }

    /** Reads the room again: whether the user manages it, and whether it is still theirs. */
    private suspend fun refreshInfo() {
        val id = _state.value.roomId ?: return
        val rooms = try {
            repository.rooms()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        val room = rooms.firstOrNull { it.id == id }
        _state.update { s ->
            when {
                s.roomId != id || !s.active -> s
                room == null -> s
                else -> s.copy(
                    canManage = room.canManage,
                    roomName = room.name,
                    botStatus = room.participants.mapNotNull { p -> p.status?.let { p.identity to it } }.toMap(),
                )
            }
        }
    }
}

/** Makes the view that shows one person's shared screen. */
internal fun interface ShareViews {
    fun create(context: android.content.Context, shareId: String): ShareView?
}

/** A removal nothing explains yet is asked about again after these delays (milliseconds). */
internal val EXPLAIN_AGAIN_MS = listOf(700L, 1500L, 3000L)

/** How long to wait for LiveKit's own republish of the microphone after a full reconnect (its limit is 20 s). */
internal const val REPUBLISH_WAIT_MS = 25_000L
