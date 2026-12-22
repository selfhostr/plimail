package io.selfhostr.plimail.feature.rooms

import android.content.Intent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.NetworkMonitor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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
    val routes: List<AudioRoute> = emptyList(),
    /** The user may mute and remove people of this room. */
    val canManage: Boolean = false,
    /** The phone's own screen is being shared. */
    val sharing: Boolean = false,
) {
    /** In a call, or on the way into one. */
    val active: Boolean get() = phase == CallPhase.Joining || phase == CallPhase.Connected || phase == CallPhase.Reconnecting
    val me: RoomPerson? get() = people.firstOrNull { it.local }
    val route: AudioRoute? get() = routes.firstOrNull { it.selected }
}

/** What the call asks of the Android side: a foreground service that keeps it alive. */
internal interface CallHost {
    /** Starts, or refreshes the type of, the service of the call. */
    fun start()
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
) {
    @Inject
    constructor(
        repository: RoomsRepository,
        events: RoomTicks,
        engines: RoomEngineFactory,
        host: CallHost,
        sessions: SessionRepository,
        network: NetworkMonitor,
    ) : this(repository, events, engines, host, sessions.state, network.online, CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate))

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
        _state.value = CallState(phase = CallPhase.Joining, roomId = roomId, roomName = roomName, micAllowed = micAllowed, micMuted = !micAllowed)
        host.start()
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
            val eng = engines.create()
            engine = eng
            listen = scope.launch { eng.events.collect(::onEvent) }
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
    }

    /** Leaves the room (or closes the error of a failed join): back to idle. */
    fun leave() {
        if (_state.value.phase == CallPhase.Idle) return
        stop()
        _state.value = CallState()
    }

    private fun onEvent(e: EngineEvent) {
        when (e) {
            is EngineEvent.Snapshot -> _state.update { s ->
                val me = e.snapshot.people.firstOrNull { it.local }
                s.copy(
                    people = e.snapshot.people,
                    shares = e.snapshot.shares,
                    sharing = me?.sharing ?: false,
                    // The microphone follows what the engine says, but never opens by itself while deafened or off the call's audio.
                    micMuted = if (me != null && !s.deafened && !micBeforeFocus && s.micAllowed) me.muted else s.micMuted,
                )
            }
            is EngineEvent.State -> {
                engineUp = e.connected
                recomputePhase()
            }
            is EngineEvent.Closed -> {
                stop()
                _state.update { it.copy(phase = CallPhase.Failed, problem = e.reason, people = emptyList(), shares = emptyList(), sharing = false) }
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
                scope.launch { engine?.setMic(false) }
            }
        } else if (micBeforeFocus) {
            micBeforeFocus = false
            if (!s.deafened && s.micAllowed) {
                _state.update { it.copy(micMuted = false) }
                scope.launch { if (engine?.setMic(true) == false) _state.update { it.copy(micMuted = true) } }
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
        scope.launch { if (engine?.setMic(open) == false && open) _state.update { it.copy(micMuted = true) } }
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
            scope.launch { if (engine?.setMic(true) == false) _state.update { it.copy(micMuted = true) } }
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
            if (micBeforeDeafen) scope.launch { engine?.setMic(false) }
        }
    }

    private fun undeafen(openMic: Boolean) {
        engine?.setDeafened(false)
        micBeforeDeafen = false
        val open = openMic && _state.value.micAllowed
        _state.update { it.copy(deafened = false, micMuted = if (open) false else it.micMuted) }
        if (open) scope.launch { if (engine?.setMic(true) == false) _state.update { it.copy(micMuted = true) } }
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
                else -> s.copy(canManage = room.canManage, roomName = room.name)
            }
        }
    }
}

/** Makes the view that shows one person's shared screen. */
internal fun interface ShareViews {
    fun create(context: android.content.Context, shareId: String): ShareView?
}
