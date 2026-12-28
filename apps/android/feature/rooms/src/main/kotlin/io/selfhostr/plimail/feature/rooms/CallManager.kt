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
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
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
    /** The camera films and is shown to the room. Off at every join; never opened by itself. */
    val camera: Boolean = false,
    /** A camera change is in flight: the button waits. */
    val cameraBusy: Boolean = false,
    /** The front camera is the one in use (the default). */
    val cameraFront: Boolean = true,
    /** The phone has a second camera: the switch is offered only then. */
    val cameraFlippable: Boolean = false,
    /** The microphone's noise reduction is on (the user's setting, kept between calls). */
    val noiseReduction: Boolean = true,
    val routes: List<AudioRoute> = emptyList(),
    /** The user may mute and remove people of this room. */
    val canManage: Boolean = false,
    /** The phone's own screen is being shared. */
    val sharing: Boolean = false,
    /** What each bot of the room says it does, by identity, as `chat.rooms` last said it. */
    val botStatus: Map<String, BotStatus> = emptyMap(),
    /** The number of the connection the media come from: another one, and the views of the old one show nothing any more. */
    val connection: Int = 0,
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
    /** The app is in front (true) or not: the camera goes off with the front and only comes back in the same call. */
    appFront: Flow<Boolean> = kotlinx.coroutines.flow.emptyFlow(),
    /** Milliseconds that go on while the phone sleeps: tells a reading that comes late. */
    private val elapsed: () -> Long = android.os.SystemClock::elapsedRealtime,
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
    ) : this(
        repository,
        events,
        engines,
        host,
        sessions.state,
        network.online,
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        noise,
        processInFront(),
    )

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

    /** Who the server says has their sound off, by identity (chat.rooms); the local person's own state is [CallState.deafened]. */
    private var remoteDeafened: Set<String> = emptySet()

    /** The announcements of the sound being off or on (chat.roomPresence), one after the other; the last wish wins. */
    private var presenceJob: Job? = null
    private var presenceSeq = 0

    /** Microphone changes asked of the engine and not done yet: a snapshot taken meanwhile says nothing about the microphone. */
    private var micBusy = 0

    /** After a full reconnect the engine republishes the microphone by itself: wait for it, then fix what differs. */
    private var reopenOnPublish = false

    /** When the engine dropped, its microphone was published open: LiveKit then republishes it open on its own. */
    private var republishExpected = false

    /** Each reconnect takes a number, so that the wait for a republish of an earlier one is dropped. */
    private var reconnectGen = 0

    /**
     * Each camera start, stop, leave and removal takes a number: an answer (the permission prompt, the start of the
     * capture) that comes after the camera was turned off, the call left or the user removed closes the capture it opened.
     */
    private var cameraGen = 0

    /** The camera was on when the app left the front, in this call: it comes back with the front, not otherwise. */
    private var cameraBeforeBackground = false
    private var appIsFront = true

    /** The identity the server gave this device in the room: the same person in another room means another device. */
    private var myIdentity: String? = null

    /** Enters [roomId]; leaves the room the user was in. [micAllowed]: the system let the app record. */
    fun join(roomId: String, roomName: String, micAllowed: Boolean) {
        val s = _state.value
        if (s.roomId == roomId && s.active) return
        release()
        stuck.reset()
        volumeChoices.clear()
        routeChoice = null
        val mine = ++attempt
        engineUp = true
        _state.value = CallState(phase = CallPhase.Joining, roomId = roomId, roomName = roomName, micAllowed = micAllowed, micMuted = !micAllowed, noiseReduction = noise.enabled)
        if (!host.start()) {
            // Without its service the call would run with no visible sign and the system would cut its microphone.
            fail(mine, CallProblem.Failed)
            return
        }
        rejoined = false
        launchJoin(roomId, mine)
    }

    /**
     * Asks for a grant (a new one each time), makes the engine, connects, and applies what the user wants NOW, not what they
     * wanted when it began; shared by a join and a rejoin.
     */
    private fun launchJoin(roomId: String, mine: Int) {
        join = scope.launch {
            var eng: RoomEngine? = null
            // A rejoin the user did not ask for must not end the call on a passing failure of the network: it is tried again.
            val waits = if (rejoining) REJOIN_AGAIN_MS else emptyList()
            for (i in 0..waits.size) {
                val problem = try {
                    val grant = repository.join(roomId)
                    if (mine != attempt) return@launch
                    myIdentity = grant.identity
                    eng = connectEngine(grant)
                    null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    e.toCallProblem()
                }
                if (mine != attempt) {
                    eng?.disconnect()
                    return@launch
                }
                if (problem == null) break
                if (problem != CallProblem.Unreachable || i == waits.size) {
                    fail(mine, problem)
                    return@launch
                }
                delay(waits[i])
            }
            if (eng == null) return@launch
            engineUp = true
            // From here on the buttons act on the new engine.
            rejoining = false
            _state.update { it.copy(connection = ++connections) }
            routeChoice?.let(eng::selectRoute)
            syncFocus(eng.audioTaken())
            // What the user asked while the join was pending (mute, deafen, a permission still being asked) wins over
            // what the engine did on its own at connect: the microphone is never open while shown muted.
            reconcileMedia()
            // The sound may have been turned off while joining: the server hears of it for this connection.
            if (_state.value.deafened) announceDeafened(true, force = true)
            _state.update { if (it.phase == CallPhase.Joining) it.copy(phase = CallPhase.Connected) else it }
            recomputePhase()
            watchHealth(eng, mine)
            reopenCamera(eng, mine)
            refreshInfo()
            live = scope.launch { events.ticks().collect { refreshInfo() } }
        }
    }

    /** Makes the engine of [grant] and connects it; what it could not connect is let go. */
    private suspend fun connectEngine(grant: ChatRoomJoin): RoomEngine {
        val eng = engines.create()
        engine = eng
        // Subscribed before connecting: what the engine says while it connects is not replayed.
        val listening = scope.launch(start = CoroutineStart.UNDISPATCHED) { eng.events.collect(::onEvent) }
        listen = listening
        // Before connecting: the microphone is created with the user's setting, whatever the engine's default, and nobody is
        // heard louder than the user chose.
        eng.setNoiseReduction(noise.enabled)
        volumeChoices.forEach { (id, v) -> eng.setVolume(id, v) }
        try {
            eng.connect(grant.url, grant.token, _state.value.micAllowed)
        } catch (e: Exception) {
            listening.cancel()
            eng.disconnect()
            if (engine === eng) engine = null
            // What it heard of a phone call ends with it: the next engine says how things are ([syncFocus]).
            focusCarried = focusLost
            // Whatever the media client says (no network, a token refused): the audio server cannot be entered.
            throw if (e is CancellationException) e else java.io.IOException(e)
        }
        return eng
    }

    /** After a rejoin: the camera is on in the user's wish (the button says so, busy) and closed with the old engine. */
    private fun reopenCamera(eng: RoomEngine, mine: Int) {
        val s = _state.value
        if (!rejoined || !s.camera || !s.cameraBusy) return
        val gen = cameraGen
        scope.launch {
            // After what the new engine said first has been read, and no later: the camera is closed meanwhile. An off wins.
            yield()
            if (mine == attempt && eng === engine && gen == cameraGen && _state.value.camera) startCamera()
        }
    }

    // ---- a call that says connected and carries nothing

    /** The detector's clock counts readings, one per [HEALTH_PERIOD_MS]: the same in a test that moves virtual time. */
    private var healthTicks = 0L
    private val stuck = StuckCallDetector { healthTicks * HEALTH_PERIOD_MS }
    private var healthJob: Job? = null

    /** What the user chose for each person's volume in this call, to give a new engine after a rejoin. */
    private val volumeChoices = mutableMapOf<String, Float>()
    private var routeChoice: RouteKind? = null

    /** The phone's audio focus was taken (a phone call): nothing is judged until it comes back. */
    private var focusLost = false

    /** The server's list says this person is muted (chat.rooms), for the confirmation of a stuck microphone. */
    private var serverMutedMe = false

    /**
     * A rejoin is under way, from the end of the old connection until the new one is told what the user wants. Until then the
     * buttons only change that wish, in the state.
     */
    private var rejoining = false

    /** The call was joined again at least once: what was said at its start is not said again. */
    private var rejoined = false
    private var connections = 0

    /** The sound was taken before the rejoin, on a connection whose listener is gone: nobody will say that it came back. */
    private var focusCarried = false

    /** The app is reading the server's list for the camera. */
    private var cameraReading = false

    /** Reads of the server's list in a row, since the camera was turned on, that say this person has no camera. */
    private val cameraReads = CameraReads()
    private fun nowMs() = healthTicks * HEALTH_PERIOD_MS

    private fun watchHealth(eng: RoomEngine, mine: Int) {
        healthJob?.cancel()
        // The counters of this connection start from zero, and it settles before it is judged.
        stuck.newConnection()
        cameraReading = false
        healthJob = scope.launch {
            var readAt = elapsed()
            while (true) {
                delay(HEALTH_PERIOD_MS)
                healthTicks++
                if (mine != attempt || eng !== engine) return@launch
                val h = if (steady(_state.value)) {
                    try {
                        eng.health()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                } else {
                    null
                }
                // Read again: a button, a phone call or a leave may have come while the statistics were read.
                if (mine != attempt || eng !== engine) return@launch
                val s = _state.value
                val late = elapsed() - readAt > StuckCallDetector.LATE_MS
                readAt = elapsed()
                if (late) {
                    stuck.restartWaits()
                    cameraReads.forget()
                    serverMutedMe = false
                }
                val micOpen = wantsOpen(s)
                // Open here and not known to the engine yet: no sign, and not something the user closed.
                val known = h != null && steady(s) && (!micOpen || h.micPublished && s.me?.let { it.hasMic && !it.muted } == true) && (!s.camera || h.camPublished)
                val verdict = stuck.check(
                    StuckCallDetector.Reading(
                        eligible = known,
                        micOpen = micOpen,
                        micSent = h?.micSent ?: 0,
                        camOn = s.camera,
                        camSent = h?.camSent ?: 0,
                        othersOpen = h?.othersOpen ?: 0,
                        received = h?.received ?: 0,
                        serverMuted = serverMutedMe,
                        cameraOffReads = cameraReads.count,
                        sharing = s.sharing,
                    ),
                )
                if (stuck.cameraSending) cameraReads.forget()
                // Answer lost, microphone closed, camera on: no server event comes, so the app reads the list itself.
                if (known && s.camera && !cameraReading && stuck.cameraQuiet() && cameraReads.pollDue(nowMs())) {
                    cameraReading = true
                    launch {
                        refreshInfo()
                        cameraReading = false
                    }
                }
                when (verdict) {
                    StuckCallDetector.Verdict.None -> Unit
                    StuckCallDetector.Verdict.Repair, StuckCallDetector.Verdict.SilentRepair -> {
                        android.util.Log.w("RoomEngine", "call connected but nothing passes ($verdict), rejoining (try ${stuck.attempt})")
                        rejoin(byUser = false)
                        return@launch
                    }
                    StuckCallDetector.Verdict.GiveUp -> {
                        android.util.Log.w("RoomEngine", "call connected but nothing passes after ${StuckCallDetector.MAX_REPAIRS} repairs, saying so")
                        _state.update { it.copy(notice = if (stuck.cameraBlamed) CallNotice.StuckCamera else CallNotice.StuckMic) }
                    }
                    StuckCallDetector.Verdict.Clear -> _state.update { if (it.notice?.stuck == true) it.copy(notice = null) else it }
                }
            }
        }
    }

    /** The call may be judged: connected, a network, no phone call, no change in flight. */
    private fun steady(s: CallState) =
        s.phase == CallPhase.Connected && engineUp && networkUp && !focusLost && !rejoining && micBusy == 0 && !s.cameraBusy

    /**
     * Rejoins the room with a new connection, keeping what the user has: the microphone open or closed, the sound off, the
     * camera, the volumes and the output they chose. The call shows "Reconnexion" until it is back, and the buttons go on
     * working meanwhile: the last wish is what the new connection gets. A closed microphone stays closed. A sharing of the
     * phone's screen ends with the old connection, and the user is told. From the notice's button ([byUser]) the repairs
     * start over. One at a time; a leave, a sign-out or another room wins over it.
     */
    fun rejoin(byUser: Boolean = true) {
        val s = _state.value
        val roomId = s.roomId ?: return
        if (rejoining || !s.active || s.phase == CallPhase.Joining) return
        if (!byUser && !steady(s)) return
        if (byUser) stuck.reset()
        val deafenMic = micBeforeDeafen
        val focusMic = micBeforeFocus
        val taken = focusLost
        val backgroundCamera = cameraBeforeBackground
        val deaf = remoteDeafened
        release()
        micBeforeDeafen = deafenMic
        micBeforeFocus = focusMic
        focusLost = taken
        focusCarried = taken
        cameraBeforeBackground = backgroundCamera
        remoteDeafened = deaf
        rejoining = true
        rejoined = true
        val mine = ++attempt
        // Not connected until the new engine says so: no timer or network event may show "Connecté" meanwhile.
        engineUp = false
        _state.update {
            val notice = when {
                s.sharing -> CallNotice.ShareStopped
                it.notice?.stuck == true -> null
                else -> it.notice
            }
            it.copy(phase = CallPhase.Reconnecting, problem = null, notice = notice, sharing = false, shares = it.shares.filter { share -> !share.local }, people = it.people.map { p -> if (p.local) p.copy(sharing = false) else p }, cameraBusy = it.camera, routes = emptyList())
        }
        launchJoin(roomId, mine)
    }

    private fun fail(mine: Int, problem: CallProblem) {
        if (mine != attempt) return
        stop()
        _state.update { it.copy(phase = CallPhase.Failed, problem = problem, people = emptyList(), shares = emptyList(), sharing = false, camera = false, cameraBusy = false) }
    }

    /** Ends the media and the service, keeps the state. */
    private fun stop() {
        release()
        host.stop()
    }

    /** Ends the media, keeps the state and the service (a join of another room follows). */
    private fun release() {
        attempt++
        rejoining = false
        focusCarried = false
        // What was asked of the old engine and not answered yet no longer holds anything back.
        micBusy = 0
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
        cameraBeforeBackground = false
        cameraReopenedRecently = false
        micVerify?.cancel()
        micVerify = null
        healthJob?.cancel()
        healthJob = null
        focusLost = false
        serverMutedMe = false
        cameraReads.reset(nowMs())
        remoteDeafened = emptySet()
        presenceSeq++
        presenceJob?.cancel()
        presenceJob = null
        cameraJob?.cancel()
        cameraJob = null
        cameraRepublish = false
        // The camera of the call that ends is closed with its engine (disconnect releases every track); an answer that
        // is still on its way is dropped by the number.
        cameraGen++
    }

    /** Leaves the room (or closes the error of a failed join): back to idle. */
    fun leave() {
        stuck.reset()
        if (_state.value.phase == CallPhase.Idle) return
        stop()
        _state.value = CallState()
    }

    private fun onEvent(e: EngineEvent) {
        when (e) {
            is EngineEvent.Snapshot -> onSnapshot(e.snapshot)
            is EngineEvent.State -> {
                // Another connection of the same engine: its counters may start again, and the server's list is late.
                if (e.connected && !rejoining) stuck.newConnection()
                val back = e.connected && !engineUp
                if (!e.connected && engineUp) {
                    // The reconnect has its own way to republish the microphone (afterReconnect).
                    micVerify?.cancel()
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
                _state.update { it.copy(phase = CallPhase.Failed, problem = e.reason, people = emptyList(), shares = emptyList(), sharing = false, camera = false, cameraBusy = false) }
                if (e.reason == CallProblem.Removed) scope.launch { explainRemoval(mine) }
            }
            // Listening only: said when the call began, not at each repair (it would also hide what the repair has to say).
            is EngineEvent.Notice -> if (!(rejoined && e.notice == CallNotice.MicDenied && !_state.value.micAllowed)) _state.update {
                val noMic = e.notice == CallNotice.MicDenied || e.notice == CallNotice.NoMic || e.notice == CallNotice.MicFailed
                it.copy(notice = e.notice, micMuted = it.micMuted || noMic)
            }
            is EngineEvent.Routes -> _state.update { it.copy(routes = e.routes) }
            is EngineEvent.AudioFocus -> onAudioFocus(e.lost)
            EngineEvent.ShareEnded -> {
                _state.update { it.copy(sharing = false) }
                scope.launch { engine?.stopShare() }
            }
            EngineEvent.CameraError -> onCameraError()
        }
    }

    /** A camera reopened after a loss is lost again before this is over: that is Android cutting it, not a blip (no new round). */
    private var cameraReopenedRecently = false
    private var reopening = false

    /**
     * Android refused or lost the camera: closed for good at once. Leaving the app makes Android cut the camera some
     * 700 ms before the app hears it left the front, so the verdict waits a moment: if the app left meanwhile it was
     * that (the camera comes back with the front, no notice). A very short absence never reaches the front's end (the
     * lifecycle waits 700 ms before saying the app left): with the app in front when the wait ends the camera is opened
     * again, a few tries over about 3 s (the screen may still be coming back, another app may hold the camera), and only
     * a failure of those says so. The button stays on and busy meanwhile; an off, a leave or leaving the front cancels the
     * tries at once. One round per loss, and none when the camera is lost again within [CAMERA_REOPEN_QUIET_MS].
     */
    private fun onCameraError() {
        // While the tries run, each one answers for itself (a failure is its result): no new round from their errors.
        if (!_state.value.camera || reopening) return
        cameraGen++
        cameraJob?.cancel()
        cameraRepublish = false
        _state.update { it.copy(cameraBusy = true) }
        stopCameraOnEngine()
        val gen = cameraGen
        val eng = engine ?: return
        val retry = !cameraReopenedRecently
        cameraJob = scope.launch {
            delay(CAMERA_ERROR_GRACE_MS)
            if (gen != cameraGen) return@launch
            // Had the app left the front meanwhile, onAppFront took over (it cancels this wait and remembers the camera).
            var last = CameraResult.Failed
            if (retry && appIsFront && _state.value.active && eng === engine) {
              reopening = true
              try {
                for (i in 0 until CAMERA_REOPEN_TRIES) {
                    last = try {
                        eng.setCamera(true)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        CameraResult.Failed
                    }
                    if (gen != cameraGen || eng !== engine) {
                        // Turned off, left or removed meanwhile: whoever did that owns the state; what opened is closed.
                        if (last == CameraResult.On && (eng !== engine || !_state.value.camera)) withContext(NonCancellable) { runCatching { eng.setCamera(false) } }
                        return@launch
                    }
                    if (last == CameraResult.On) {
                        cameraJob = null
                        finishCameraStart(eng, last)
                        cameraReopenedRecently = true
                        scope.launch {
                            delay(CAMERA_REOPEN_QUIET_MS)
                            cameraReopenedRecently = false
                        }
                        return@launch
                    }
                    if (last != CameraResult.Failed) break
                    delay(CAMERA_REOPEN_GAP_MS)
                    if (gen != cameraGen || !appIsFront) return@launch
                }
                // Whatever half-opened by the last try is closed before saying so.
                withContext(NonCancellable) { runCatching { eng.setCamera(false) } }
                if (gen != cameraGen) return@launch
              } finally {
                reopening = false
              }
            }
            cameraJob = null
            finishCameraStart(eng, if (last == CameraResult.On) CameraResult.Failed else last)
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
                val done = eng.setMic(open)
                if (!done && open && eng === engine) _state.update { it.copy(micMuted = true) }
                if (open && done && eng === engine) verifyMicPublished(eng) else if (!open) micVerify?.cancel()
            } finally {
                micDone(eng)
            }
        }
    }

    /** One microphone change is done; one of an engine that is gone was already forgotten ([release]). */
    private fun micDone(eng: RoomEngine) {
        if (eng === engine && micBusy > 0) micBusy--
    }

    private var micVerify: Job? = null

    /**
     * A microphone the engine says it opened must show up as a publication: the state says "on" only as long as it is
     * true. The engine can answer yes while nothing is published (a publication that failed late, a token that did not
     * allow it, an engine rebuilt under it); the server then hears nothing for as long as the call lasts. A few seconds
     * after an opening the reading is checked: no publication, it is opened again (twice), and then the button says
     * muted, with the notice, rather than on.
     */
    private fun verifyMicPublished(eng: RoomEngine) {
        micVerify?.cancel()
        micVerify = scope.launch {
            for (i in 0 until MIC_VERIFY_CHECKS) {
                delay(MIC_VERIFY_MS)
                val s = _state.value
                // Down, joining, changing, or no longer wanted: the paths of those own the microphone.
                if (eng !== engine || !s.active || !engineUp || reopenOnPublish || s.phase == CallPhase.Joining || micBusy > 0 || !wantsOpen(s)) return@launch
                if (s.me?.hasMic == true) return@launch
                if (i < MIC_VERIFY_CHECKS - 1) {
                    micBusy++
                    try {
                        eng.setMic(true)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                    } finally {
                        micDone(eng)
                    }
                } else {
                    _state.update { it.copy(micMuted = true, notice = CallNotice.MicFailed) }
                    micBusy++
                    try {
                        eng.setMic(false)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                    } finally {
                        micDone(eng)
                    }
                }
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
        if (s.camera) armCameraRepublish(eng)
        eng.setDeafened(s.deafened)
        // A new connection of the same call is a new participant for the server: it must hear of the sound being off again.
        if (s.deafened) announceDeafened(true)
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

    /** The camera was on when the connection was rebuilt: give the SDK time to republish it, then believe what it shows. */
    private fun armCameraRepublish(eng: RoomEngine) {
        cameraRepublish = true
        val gen = cameraGen
        scope.launch {
            delay(REPUBLISH_WAIT_MS)
            if (cameraRepublish && gen == cameraGen && eng === engine && _state.value.camera) {
                cameraRepublish = false
                // It did not come back: shown off, and closed in case it is filming without a publication.
                _state.update { it.copy(camera = false) }
                stopCameraOnEngine()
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
                // Down, the engine still shows what was closed before (a phone call that is over): the return opens it again.
                if (micBusy == 0 && engineUp) muted = true
            } else if (micBusy == 0 && (s.micMuted || !s.micAllowed)) {
                applyMic(false)
            }
            reopenOnPublish = false
        }
        // The camera is shown as the engine has it, with three exceptions: a change in flight (the answer says), the engine
        // being down or just back (the SDK unpublishes and republishes the camera, and a reading in that gap says nothing),
        // and a camera the user closed that is still filming (closed again).
        val engineCamera = me?.camera
        if (engineCamera == true) cameraRepublish = false
        if (engineCamera == true && !s.camera && !s.cameraBusy) stopCameraOnEngine()
        _state.update {
            val keep = me == null || it.cameraBusy || (it.camera && engineCamera != true && (!engineUp || cameraRepublish)) || (!it.camera && engineCamera == true)
            it.copy(people = withDeafened(snapshot.people, remoteDeafened, it.deafened), shares = snapshot.shares, sharing = me?.sharing ?: false, micMuted = if (muted) true else it.micMuted, camera = if (keep) it.camera else me!!.camera)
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
        focusCarried = false
        // The new engine of a rejoin tells of the phone call the old one had told of: what the user did since stands.
        if (lost && focusLost && rejoining) return
        focusLost = lost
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

    /**
     * A new connection: nobody told the call that a phone call began or ended while there was no engine to hear it. Only the
     * state changes, the microphone follows it right after ([reconcileMedia]).
     */
    private fun syncFocus(taken: Boolean) {
        val s = _state.value
        if (taken && !focusLost) {
            focusLost = true
            if (!s.micMuted && !s.deafened) {
                micBeforeFocus = true
                _state.update { it.copy(micMuted = true) }
            }
        } else if (!taken && focusCarried) {
            focusLost = false
            if (micBeforeFocus && !s.deafened && s.micAllowed) _state.update { it.copy(micMuted = false) }
            micBeforeFocus = false
        }
        focusCarried = false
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
            _state.update { it.copy(deafened = true, micMuted = true, people = withDeafened(it.people, remoteDeafened, true)) }
            announceDeafened(true)
            if (micBeforeDeafen) applyMic(false)
        }
    }

    private fun undeafen(openMic: Boolean) {
        engine?.setDeafened(false)
        micBeforeDeafen = false
        val open = openMic && _state.value.micAllowed
        _state.update { it.copy(deafened = false, micMuted = if (open) false else it.micMuted, people = withDeafened(it.people, remoteDeafened, false)) }
        announceDeafened(false)
        if (open) applyMic(true)
    }

    /**
     * Tells the room that the sound is off (or on again). Best effort and never in the way: the button already acted. One
     * request at a time, in order; a wish that a later one replaced is not sent. The server may not know the connection yet
     * (its webhook is a moment behind a join), or be older: a 404 is asked again a few times, then dropped without a word.
     */
    private fun announceDeafened(deafened: Boolean, force: Boolean = false) {
        // While joining the connection does not exist yet: the join announces once connected.
        if (!force && _state.value.phase == CallPhase.Joining) return
        val room = _state.value.roomId ?: return
        val seq = ++presenceSeq
        val mine = attempt
        val before = presenceJob
        presenceJob = scope.launch {
            before?.join()
            for (i in 0 until PRESENCE_TRIES) {
                if (seq != presenceSeq || mine != attempt) return@launch
                val sent = try {
                    repository.presence(room, deafened)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    return@launch
                }
                if (sent) return@launch
                delay(PRESENCE_RETRY_MS)
            }
        }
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

    /**
     * The camera button. Returns null when it was handled (started or stopped); a number when the CAMERA permission is
     * missing: the screen asks, then answers with [cameraPermission] and that number.
     */
    fun toggleCamera(hasPermission: Boolean): Int? {
        val s = _state.value
        // A tap is always heard: while a start is in flight it cancels it (the button already says on), and while a stop is
        // in flight it asks again; the engine does one change at a time, in order, and the last wish wins.
        if (!s.active) return null
        cameraBeforeBackground = false
        if (s.camera) {
            stopCamera()
            return null
        }
        if (!hasPermission) return ++cameraGen
        startCamera()
        return null
    }

    /** The answer of the permission prompt asked for [ticket]; late (the camera was turned off, the call left): ignored. */
    fun cameraPermission(ticket: Int, granted: Boolean) {
        val s = _state.value
        if (ticket != cameraGen || !s.active || s.camera) return
        if (granted) startCamera() else _state.update { it.copy(notice = CallNotice.CameraDenied) }
    }

    private fun startCamera() {
        if (!appIsFront) {
            // Nothing is filmed in the background: it comes with the front.
            cameraBeforeBackground = true
            _state.update { it.copy(camera = false, cameraBusy = false) }
            return
        }
        if (rejoining) {
            // Only the wish: the new connection opens it once it is there ([reopenCamera]).
            cameraGen++
            _state.update { it.copy(camera = true, cameraBusy = true) }
            return
        }
        val eng = engine ?: return
        val gen = ++cameraGen
        // The button says on from the tap (and busy until the camera really films): never "off" while it opens.
        _state.update { it.copy(camera = true, cameraBusy = true) }
        cameraJob?.cancel()
        cameraJob = scope.launch {
            val result = try {
                eng.setCamera(true)
            } catch (e: CancellationException) {
                // Turned off (or the call left) while it opened: the engine closes what it had opened by itself, and whoever
                // cancelled queues its own off. Queueing another one here could land after a newer start and close it.
                throw e
            } catch (_: Exception) {
                CameraResult.Failed
            }
            if (gen != cameraGen || eng !== engine) {
                // Turned off, left or removed meanwhile (or started again): whoever did that owns the state. What this start
                // opened is closed, unless a newer request wants the camera.
                val wanted = _state.value.camera
                if (result == CameraResult.On && (eng !== engine || !wanted)) withContext(NonCancellable) { runCatching { eng.setCamera(false) } }
                return@launch
            }
            finishCameraStart(eng, result)
        }
    }

    /** What a finished start (or reopening) shows: on, or off with the reason. */
    private fun finishCameraStart(eng: RoomEngine, result: CameraResult) {
        cameraRepublish = false
        // The server's list is judged only from reads made after the camera was turned on.
        cameraReads.reset(nowMs())
        _state.update {
            when (result) {
                CameraResult.On -> it.copy(camera = true, cameraBusy = false, cameraFront = true, cameraFlippable = eng.canFlipCamera(), notice = if (it.notice == CallNotice.CameraFailed) null else it.notice)
                CameraResult.Off -> it.copy(camera = false, cameraBusy = false)
                CameraResult.Denied -> it.copy(camera = false, cameraBusy = false, notice = CallNotice.CameraDenied)
                CameraResult.NoCamera -> it.copy(camera = false, cameraBusy = false, notice = CallNotice.NoCamera)
                CameraResult.Unsupported -> it.copy(camera = false, cameraBusy = false, notice = CallNotice.CameraUnsupported)
                CameraResult.Failed -> it.copy(camera = false, cameraBusy = false, notice = CallNotice.CameraFailed)
            }
        }
    }

    /** The start in flight, so that an off can cancel it instead of waiting for the SDK's own timeout. */
    private var cameraJob: Job? = null

    /** After a full reconnect the SDK unpublishes and republishes the camera: for a while "no camera" says nothing. */
    private var cameraRepublish = false

    private fun stopCameraOnEngine() {
        val eng = engine ?: return
        scope.launch { runCatching { eng.setCamera(false) } }
    }

    /**
     * Stops the capture for good (the light goes out). The button reads busy, not off, until the engine has really closed
     * it: an off while a start is in flight waits for that start and then closes what it opened.
     */
    private fun stopCamera() {
        val gen = ++cameraGen
        cameraRepublish = false
        // A start still opening is cancelled: the engine closes what it had opened, then this stop runs.
        cameraJob?.cancel()
        cameraJob = null
        _state.update { it.copy(camera = false, cameraBusy = true) }
        val eng = engine.takeIf { !rejoining }
        if (eng == null) {
            _state.update { it.copy(cameraBusy = false) }
            return
        }
        scope.launch {
            try {
                eng.setCamera(false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The engine did what it could; the picture is shown off below only once nothing else is pending.
            }
            _state.update { if (gen == cameraGen) it.copy(cameraBusy = false) else it }
        }
    }

    fun flipCamera() {
        val s = _state.value
        val eng = engine ?: return
        if (!s.active || !s.camera || s.cameraBusy) return
        val gen = cameraGen
        _state.update { it.copy(cameraBusy = true) }
        scope.launch {
            val done = try {
                eng.flipCamera()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            // A failed switch leaves the old camera filming (the engine checks): the front flag stays, a notice says so.
            _state.update {
                if (gen != cameraGen) it
                else it.copy(cameraBusy = false, cameraFront = if (done) !it.cameraFront else it.cameraFront, notice = if (done) it.notice else CallNotice.CameraFailed)
            }
        }
    }

    /**
     * The app left the front: the camera closes (the others see the avatar, not a frozen picture), the voice goes on.
     * It comes back with the front, only if it was on in this same call.
     */
    private fun onAppFront(front: Boolean) {
        appIsFront = front
        val s = _state.value
        if (!front) {
            // Decided from the last wish: an off still in flight is not "was on".
            if (s.camera) {
                cameraBeforeBackground = true
                stopCamera()
            }
        } else if (cameraBeforeBackground) {
            cameraBeforeBackground = false
            if (s.active && !s.camera) startCamera()
        }
    }

    fun setVolume(identity: String, volume: Float) {
        volumeChoices[identity] = volume.coerceIn(0f, 1f)
        engine?.setVolume(identity, volume)
        _state.update { s -> s.copy(people = s.people.map { if (it.identity == identity) it.copy(volume = volume.coerceIn(0f, 1f)) else it }) }
    }

    fun selectRoute(kind: RouteKind) {
        routeChoice = kind
        engine?.selectRoute(kind)
    }

    fun micDenied() {
        if (_state.value.active) _state.update { it.copy(notice = CallNotice.MicDenied) }
    }

    fun startShare(grant: Intent) {
        if (!_state.value.active) return
        val eng = engine
        if (rejoining || eng == null) {
            // The system gives its consent for once, and nothing is there to use it: said, the user starts it again.
            _state.update { it.copy(notice = CallNotice.ShareFailed) }
            return
        }
        scope.launch { if (eng.startShare(grant) && eng === engine) _state.update { it.copy(sharing = true) } }
    }

    fun shareDenied() {
        _state.update { it.copy(notice = CallNotice.ShareDenied) }
    }

    fun stopShare() {
        _state.update { it.copy(sharing = false) }
        scope.launch { engine?.stopShare() }
    }

    /** The video of a share, for a view of the call screen or of the viewer; null when there is no call. */
    val cameraTileViews = ShareViews { context, id -> engine?.createCameraView(context, id, fill = true) }
    val cameraFullViews = ShareViews { context, id -> engine?.createCameraView(context, id, fill = false) }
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
        val startedAt = nowMs()
        val rooms = try {
            repository.rooms()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Not read: no longer "twice in a row".
            cameraReads.forget()
            return
        }
        val room = rooms.firstOrNull { it.id == id }
        val deaf = room?.participants?.filter { it.deafened }?.map { it.identity }?.toSet() ?: remoteDeafened
        if (room != null && _state.value.roomId == id && _state.value.active) {
            remoteDeafened = deaf
            val mine = room.participants.firstOrNull { it.identity == myIdentity }
            serverMutedMe = mine?.muted == true
            // Only a read made while the camera is on here and settled counts, and any read that shows it resets the count.
            val st = _state.value
            if (mine != null) cameraReads.record(startedAt, st.camera && !st.cameraBusy && !mine.camera) else cameraReads.record(startedAt, false)
        }
        _state.update { s ->
            when {
                s.roomId != id || !s.active -> s
                room == null -> s
                else -> s.copy(
                    canManage = room.canManage,
                    roomName = room.name,
                    botStatus = room.participants.mapNotNull { p -> p.status?.let { p.identity to it } }.toMap(),
                    people = withDeafened(s.people, deaf, s.deafened),
                )
            }
        }
    }

    // Last in the class, after every property: on the main thread these collectors run at once, while the object is still
    // being built, and a session that is already signed out calls leave(), which would find a later property missing.
    init {
        // A sign-out (or a token the server killed, which signs the device out) ends the call. A session that is only
        // unreadable for now (the Keystore busy) does not.
        scope.launch { sessions.collect { if (it is AuthState.SignedOut) leave() } }
        scope.launch {
            appFront.collect(::onAppFront)
        }
        scope.launch {
            online.collect {
                networkUp = it
                recomputePhase()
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

/** How many times a 404 of chat.roomPresence is asked again, and how long apart (milliseconds). */
internal const val PRESENCE_TRIES = 4
internal const val PRESENCE_RETRY_MS = 1_000L

/** After a camera loss with the app in front: the tries to open it again, their gap, and the quiet time after a reopening. */
internal const val CAMERA_REOPEN_TRIES = 3
internal const val CAMERA_REOPEN_GAP_MS = 1_000L
internal const val CAMERA_REOPEN_QUIET_MS = 5_000L

/** An opened microphone is looked for in the published tracks this many times, this far apart (milliseconds). */
internal const val MIC_VERIFY_CHECKS = 3
internal const val MIC_VERIFY_MS = 3_000L

/** How often a connected call is looked at for packets. */
internal const val HEALTH_PERIOD_MS = 1_000L

/** A rejoin that finds no network or no server is tried again after these delays (milliseconds). */
internal val REJOIN_AGAIN_MS = listOf(1_000L, 3_000L)

/** How long a camera error waits for the news that the app left the front (Android cuts the camera first). */
internal const val CAMERA_ERROR_GRACE_MS = 1_000L

/** Whether the app is in front of the user: the process is at least started. Main thread. */
internal fun processInFront(): Flow<Boolean> = kotlinx.coroutines.flow.callbackFlow {
    val owner = androidx.lifecycle.ProcessLifecycleOwner.get()
    val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
        when (event) {
            androidx.lifecycle.Lifecycle.Event.ON_START -> trySend(true)
            androidx.lifecycle.Lifecycle.Event.ON_STOP -> trySend(false)
            else -> Unit
        }
    }
    owner.lifecycle.addObserver(observer)
    awaitClose { owner.lifecycle.removeObserver(observer) }
}
