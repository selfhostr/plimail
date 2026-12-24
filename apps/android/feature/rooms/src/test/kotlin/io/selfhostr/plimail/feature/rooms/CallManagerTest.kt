package io.selfhostr.plimail.feature.rooms

import android.content.Intent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

/** The state machine of the call over a fake engine: every path of the brief that does not need Android. */
@OptIn(ExperimentalCoroutinesApi::class)
class CallManagerTest {
    private val session = AuthState.SignedIn(StoredSession("https://plimail.example.test", "plmd_x", "d1", "ada"))

    private class Rig(scope: TestScope, val auth: MutableStateFlow<AuthState>, val noise: MemoryNoiseReduction = MemoryNoiseReduction()) {
        val front = MutableStateFlow(true)
        val api = FakeRoomsApi()
        val host = FakeHost()
        val online = MutableStateFlow(true)
        val engines = mutableListOf<FakeRoomEngine>()

        /** What each new engine starts with (a stuck negotiation, remote microphones to hear). */
        var configure: (FakeRoomEngine) -> Unit = {}
        private val roomTicks = kotlinx.coroutines.flow.MutableSharedFlow<Unit>(extraBufferCapacity = 8)
        fun tick() { roomTicks.tryEmit(Unit) }

        /** How long the phone slept: the time goes on, the timers of the app do not. */
        var slept = 0L
        val manager = CallManager(
            RoomsRepository(api),
            RoomTicks { roomTicks },
            RoomEngineFactory { FakeRoomEngine().also { engines += it; configure(it) } },
            host,
            auth,
            online,
            scope.backgroundScope,
            noise,
            front,
            elapsed = { scope.testScheduler.currentTime + slept },
        )
        val engine get() = engines.last()
    }

    private fun TestScope.rig(): Rig = Rig(this, MutableStateFlow(session))

    private fun TestScope.joined(micAllowed: Boolean = true): Rig {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed)
        runCurrent()
        return r
    }

    @Test
    fun `built while signed out, in the background and offline, on a dispatcher that runs at once, as on the main thread`() = runTest {
        // The app of someone who is not signed in: the collectors of the constructor run before it returns.
        val now = kotlinx.coroutines.CoroutineScope(backgroundScope.coroutineContext + kotlinx.coroutines.test.UnconfinedTestDispatcher(testScheduler))
        val manager = CallManager(
            RoomsRepository(FakeRoomsApi()), noTicks, RoomEngineFactory { FakeRoomEngine() }, FakeHost(),
            MutableStateFlow<AuthState>(AuthState.SignedOut), MutableStateFlow(false), now, appFront = MutableStateFlow(false), elapsed = { 0L },
        )
        assertEquals(CallPhase.Idle, manager.state.value.phase)
        manager.leave()
        assertEquals(CallPhase.Idle, manager.state.value.phase)
    }

    @Test
    fun `joining connects with the token the server gave, starts the service and is connected`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        assertEquals(CallPhase.Joining, r.manager.state.value.phase)
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(listOf("join:r1"), r.api.sent)
        assertTrue("connect:wss://rtc.example.test:jwt:true" in r.engine.calls)
        assertEquals(1, r.host.starts)
        assertEquals("Atelier", r.manager.state.value.roomName)
    }

    @Test
    fun `a join that the server refuses says why and starts nothing`() = runTest(StandardTestDispatcher()) {
        val cases = listOf(
            Triple(403, "chat_room_forbidden", CallProblem.Forbidden),
            Triple(409, "chat_room_full", CallProblem.Full),
            Triple(404, "chat_not_found", CallProblem.Gone),
            Triple(502, "chat_rooms_unreachable", CallProblem.Unreachable),
            Triple(404, "chat_rooms_unavailable", CallProblem.Unavailable),
            Triple(429, "rate_limited", CallProblem.Busy),
            Triple(400, "bad", CallProblem.Failed),
        )
        for ((status, code, problem) in cases) {
            val r = rig()
            r.api.join = failure(status, code)
            r.manager.join("r1", "Atelier", true)
            runCurrent()
            assertEquals(CallPhase.Failed, r.manager.state.value.phase, code)
            assertEquals(problem, r.manager.state.value.problem, code)
            assertTrue(r.engines.isEmpty())
            assertEquals(1, r.host.stops, "the service is stopped: $code")
        }
    }

    @Test
    fun `a service the system refuses to start ends the join before the server is asked`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.host.allowed = false
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallPhase.Failed, r.manager.state.value.phase)
        assertEquals(CallProblem.Failed, r.manager.state.value.problem)
        assertTrue(r.api.sent.isEmpty())
        assertTrue(r.engines.isEmpty())
    }

    @Test
    fun `no network at join is the audio server being unreachable`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.api.join = ok(ChatRoomJoin("wss://x", "t", "u"))
        val failing = object : RoomsApi by r.api {
            override suspend fun join(id: String) = throw IOException("offline")
        }
        val manager = CallManager(RoomsRepository(failing), noTicks, RoomEngineFactory { FakeRoomEngine() }, FakeHost(), r.auth, r.online, backgroundScope)
        manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallProblem.Unreachable, manager.state.value.problem)
    }

    @Test
    fun `the media server not answering fails the join`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        val first = FakeRoomEngine().apply { connectError = IOException("down") }
        val manager = CallManager(RoomsRepository(r.api), noTicks, RoomEngineFactory { first }, r.host, r.auth, r.online, backgroundScope)
        manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallPhase.Failed, manager.state.value.phase)
        assertEquals(CallProblem.Unreachable, manager.state.value.problem)
        assertTrue("disconnect" in first.calls)
    }

    @Test
    fun `a refused microphone is listening only, and the notice says so`() = runTest(StandardTestDispatcher()) {
        val r = joined(micAllowed = false)
        val s = r.manager.state.value
        assertFalse(s.micAllowed)
        assertTrue(s.micMuted)
        assertTrue("connect:wss://rtc.example.test:jwt:false" in r.engine.calls)
        r.engine.emit(EngineEvent.Notice(CallNotice.MicDenied))
        runCurrent()
        assertEquals(CallNotice.MicDenied, r.manager.state.value.notice)
        // The microphone button does nothing until the system lets the app record.
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.engine.micOn)
        r.manager.micPermissionGranted()
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
        assertNull(r.manager.state.value.notice)
        assertEquals(2, r.host.starts, "the service takes the microphone type once it may")
    }

    @Test
    fun `the microphone button opens and closes the microphone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.micOn)
        r.manager.toggleMic()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `a microphone that does not open stays muted`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.micOpens = false
        r.manager.toggleMic()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `deafening closes the microphone too and undeafening gives it back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.manager.state.value.deafened)
        assertTrue(r.manager.state.value.micMuted)
        assertTrue(r.engine.isDeaf)
        assertFalse(r.engine.micOn)
        r.manager.toggleDeafen()
        runCurrent()
        assertFalse(r.manager.state.value.deafened)
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `undeafening leaves a microphone that was off off`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.manager.toggleDeafen()
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `the microphone button while deafened brings the sound back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.manager.state.value.deafened)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `a phone call takes the sound, the microphone closes and comes back with it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `a microphone the user had closed stays closed after a phone call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `the people and the shares come from the engine`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val me = person("u1", "Ada", local = true)
        val bob = person("u2", "Bob", speaking = true, sharing = true)
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(me, bob), listOf(RoomShare("u2", "u2", "Bob", local = false)))))
        runCurrent()
        val s = r.manager.state.value
        assertEquals(listOf("u1", "u2"), s.people.map { it.identity })
        assertTrue(s.people[1].speaking)
        assertEquals(1, s.shares.size)
        assertFalse(s.sharing)
    }

    @Test
    fun `a volume is kept for one person`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2")))))
        runCurrent()
        r.manager.setVolume("u2", 0.25f)
        assertEquals(0.25f, r.engine.volumes["u2"])
        assertEquals(0.25f, r.manager.state.value.people.first { it.identity == "u2" }.volume)
        r.manager.setVolume("u2", 7f)
        assertEquals(1f, r.manager.state.value.people.first { it.identity == "u2" }.volume)
    }

    @Test
    fun `the engine losing the connection shows reconnecting, and getting it back shows connected`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.State(connected = false))
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        r.engine.emit(EngineEvent.State(connected = true))
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `a change from Wi-Fi to mobile data shows reconnecting while there is no network`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.online.value = false
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        r.online.value = true
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(0, r.host.stops, "the call is kept through it")
    }

    @Test
    fun `reconnecting stays while either the engine or the network is down`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.State(connected = false))
        r.online.value = false
        runCurrent()
        r.online.value = true
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
    }

    @Test
    fun `being removed, the room deleted or the call lost ends it with the reason`() = runTest(StandardTestDispatcher()) {
        for (reason in listOf(CallProblem.Removed, CallProblem.Deleted, CallProblem.OtherDevice, CallProblem.Lost)) {
            val r = joined()
            // The room is still there and the user may enter it: a removal is a manager's.
            r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = false))))
            r.engine.emit(EngineEvent.Closed(reason))
            runCurrent()
            assertEquals(CallPhase.Failed, r.manager.state.value.phase)
            assertEquals(reason, r.manager.state.value.problem)
            assertEquals(1, r.host.stops)
            assertTrue(r.manager.state.value.people.isEmpty())
        }
    }

    @Test
    fun `leaving disconnects, stops the service and goes back to idle`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.leave()
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
        assertTrue("disconnect" in r.engine.calls)
        assertEquals(1, r.host.stops)
        // A second leave is nothing.
        r.manager.leave()
        assertEquals(1, r.host.stops)
    }

    @Test
    fun `signing out leaves the call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.auth.value = AuthState.SignedOut
        runCurrent()
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
        assertTrue("disconnect" in r.engine.calls)
        assertEquals(1, r.host.stops)
    }

    @Test
    fun `a session that cannot be read for now does not end a call that is already going`() = runTest(StandardTestDispatcher()) {
        // Unavailable is a keystore that is busy, not a sign-out: the session is still there.
        val r = joined()
        r.auth.value = AuthState.Unavailable
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `entering another room leaves the first`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val first = r.engine
        r.manager.join("r2", "Compta", true)
        runCurrent()
        assertTrue("disconnect" in first.calls)
        assertEquals("r2", r.manager.state.value.roomId)
        assertEquals(2, r.engines.size)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `joining the room already joined does nothing`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(1, r.engines.size)
        assertEquals(listOf("join:r1"), r.api.sent)
    }

    @Test
    fun `a join answered after the user left is dropped`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        r.manager.leave()
        runCurrent()
        assertTrue(r.engines.isEmpty())
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
    }

    @Test
    fun `a manager mutes and removes through the server`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.mute("u2")
        r.manager.remove("u3")
        runCurrent()
        assertEquals(listOf("join:r1", "mute:r1:u2", "remove:r1:u3"), r.api.sent)
        r.api.mute = failure(403, "chat_room_manager_required")
        r.manager.mute("u2")
        runCurrent()
        assertEquals(CallNotice.ActionFailed, r.manager.state.value.notice)
    }

    @Test
    fun `the room says whether the user manages it`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier (renommé)", canJoin = true, canManage = true))))
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertTrue(r.manager.state.value.canManage)
        assertEquals("Atelier (renommé)", r.manager.state.value.roomName)
    }

    @Test
    fun `what a bot says it does comes from the room's participants and follows its changes`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        val dj = { status: BotStatus? -> ChatRoomParticipant("bot:7", "bot", null, "DJ", status = status) }
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(dj(BotStatus("Aria", "https://example.org/a")))))))
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(BotStatus("Aria", "https://example.org/a"), r.manager.state.value.botStatus["bot:7"])
        // The server says the rooms changed (the bot changed its status): the next read replaces it, and clears it.
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(dj(BotStatus("Sonate", null)))))))
        r.tick()
        runCurrent()
        assertEquals(BotStatus("Sonate", null), r.manager.state.value.botStatus["bot:7"])
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(dj(null))))))
        r.tick()
        runCurrent()
        assertTrue(r.manager.state.value.botStatus.isEmpty())
    }

    @Test
    fun `sharing the screen goes through the engine and the system's stop ends it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.startShare(Intent())
        runCurrent()
        assertTrue(r.engine.sharing)
        assertTrue(r.manager.state.value.sharing)
        r.engine.emit(EngineEvent.ShareEnded)
        runCurrent()
        assertFalse(r.manager.state.value.sharing)
        assertFalse(r.engine.sharing)
        r.manager.shareDenied()
        assertEquals(CallNotice.ShareDenied, r.manager.state.value.notice)
    }

    @Test
    fun `the audio outputs are the engine's`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Routes(listOf(AudioRoute(RouteKind.Earpiece, "Earpiece", true), AudioRoute(RouteKind.Speaker, "Speaker", false))))
        runCurrent()
        assertEquals(RouteKind.Earpiece, r.manager.state.value.route?.kind)
        r.manager.selectRoute(RouteKind.Speaker)
        assertEquals(RouteKind.Speaker, r.engine.route)
    }

    @Test
    fun `the app lock changes nothing to a call`() = runTest(StandardTestDispatcher()) {
        // The lock screen is drawn over the app by MainActivity; nothing in the call reads it (the manager has no lock input),
        // so a locked app keeps its microphone and its connection. A session that ends is a different thing: see above.
        val r = joined()
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(0, r.host.stops)
    }

    // The microphone is never open while it is shown muted.

    private fun snapshot(vararg people: RoomPerson) = EngineEvent.Snapshot(RoomSnapshot(people.toList(), emptyList()))

    @Test
    fun `muting while the join is pending leaves the microphone closed once connected`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        r.manager.toggleMic()
        assertTrue(r.manager.state.value.micMuted)
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `deafening while the join is pending deafens and closes the microphone once connected`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.engine.isDeaf)
        assertFalse(r.engine.micOn)
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `deafening while the microphone permission is pending keeps it closed when it is granted`() = runTest(StandardTestDispatcher()) {
        val r = joined(micAllowed = false)
        r.manager.toggleDeafen()
        r.manager.micPermissionGranted()
        runCurrent()
        assertTrue(r.manager.state.value.deafened)
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `a full reconnect that republishes the microphone is undone, and the wanted state comes back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.engine.micOn)
        r.engine.emit(EngineEvent.State(false))
        runCurrent()
        r.engine.micOn = true // the engine publishes the microphone again by itself
        r.engine.emit(EngineEvent.State(true))
        runCurrent()
        assertFalse(r.engine.micOn)
        assertTrue(r.manager.state.value.micMuted)
        // Even a snapshot that says "open" while the user wants it closed is not shown, and is undone.
        r.engine.micOn = true
        r.engine.emit(snapshot(person("u1", local = true, muted = false)))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `after a reconnect a deafened call is still deafened`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        r.engine.isDeaf = false // a new room object forgets it
        r.engine.emit(EngineEvent.State(false))
        r.engine.emit(EngineEvent.State(true))
        runCurrent()
        assertTrue(r.engine.isDeaf)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `a reconnect keeps an open microphone open`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.State(false))
        r.engine.emit(EngineEvent.State(true))
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `a manager's mute shows as muted, and the microphone is not reopened by the next snapshot`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(snapshot(person("u1", local = true, muted = true)))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        r.engine.micOn = true
        r.engine.emit(snapshot(person("u1", local = true, muted = false)))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        // The user opens it again on purpose: that works.
        r.manager.toggleMic()
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `a phone call keeps the microphone closed whatever the engine publishes meanwhile`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        assertFalse(r.engine.micOn)
        r.engine.micOn = true
        r.engine.emit(snapshot(person("u1", local = true, muted = false)))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
    }

    // Leaving A and quickly joining B leaves no ghost call.

    @Test
    fun `leaving a room and joining another at once leaves only the second`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val a = r.engine
        r.manager.leave()
        r.manager.join("r2", "Détente", micAllowed = true)
        runCurrent()
        assertEquals(2, r.engines.size)
        assertEquals(1, a.calls.count { it == "disconnect" })
        assertEquals(0, r.engines[1].calls.count { it == "disconnect" })
        assertEquals("r2", r.manager.state.value.roomId)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        // The first engine speaking up late changes nothing to the second call.
        a.emit(EngineEvent.Closed(CallProblem.Lost))
        a.emit(snapshot(person("ghost")))
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertTrue(r.manager.state.value.people.none { it.identity == "ghost" })
        // The service was stopped then started again, and ends up started.
        assertEquals(1, r.host.stops)
        assertEquals(2, r.host.starts)
    }

    @Test
    fun `leaving before the join of the first room is answered never connects it`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        r.manager.leave()
        r.manager.join("r2", "Détente", micAllowed = true)
        runCurrent()
        assertEquals(listOf("join:r2"), r.api.sent)
        assertEquals(1, r.engines.size)
        assertEquals("r2", r.manager.state.value.roomId)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `joining another room without leaving drops the first engine once`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val a = r.engine
        r.manager.join("r2", "Détente", micAllowed = true)
        runCurrent()
        assertEquals(1, a.calls.count { it == "disconnect" })
        assertEquals("r2", r.manager.state.value.roomId)
        assertEquals(1, r.engines[1].calls.count { it.startsWith("connect:") })
    }

    // After a removal, the reason is read from the rooms.

    private suspend fun TestScope.removedWith(rooms: List<ChatRoom>?): CallProblem? {
        val r = joined()
        r.api.rooms = if (rooms == null) failure(503, "chat_rooms_unreachable") else ok(RoomsResponse(rooms))
        r.engine.emit(EngineEvent.Closed(CallProblem.Removed))
        runCurrent()
        assertEquals(CallPhase.Failed, r.manager.state.value.phase)
        return r.manager.state.value.problem
    }

    @Test
    fun `a removal from a room that is gone is a deleted room`() = runTest(StandardTestDispatcher()) {
        assertEquals(CallProblem.Deleted, removedWith(emptyList()))
    }

    @Test
    fun `a removal from a room the user may no longer enter is a lost access`() = runTest(StandardTestDispatcher()) {
        assertEquals(CallProblem.Forbidden, removedWith(listOf(ChatRoom("r1", "Atelier", canJoin = false, canManage = false))))
    }

    @Test
    fun `a removal from a room that is still open is a manager's`() = runTest(StandardTestDispatcher()) {
        assertEquals(CallProblem.Removed, removedWith(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = false))))
    }

    @Test
    fun `a removal stays the generic one when the rooms cannot be read`() = runTest(StandardTestDispatcher()) {
        assertEquals(CallProblem.Removed, removedWith(null))
    }

    @Test
    fun `another device taking the identity is not looked up`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.rooms = ok(RoomsResponse(emptyList()))
        r.engine.emit(EngineEvent.Closed(CallProblem.OtherDevice))
        runCurrent()
        assertEquals(CallProblem.OtherDevice, r.manager.state.value.problem)
    }

    // The review's blockers: "no track yet" is not "muted".

    @Test
    fun `a join never shows the microphone muted, though the engine has no track yet at connect`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        val seen = mutableListOf<Boolean>()
        backgroundScope.launch { r.manager.state.collect { seen += it.micMuted } }
        r.manager.join("r1", "Atelier", micAllowed = true)
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(seen.none { it }, "muted at some point: $seen")
        assertEquals(1, r.engine.calls.count { it == "mic:true" })
    }

    @Test
    fun `a full reconnect never shows muted, never opens the microphone at once, and reopens it once published`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val seen = mutableListOf<Boolean>()
        backgroundScope.launch { r.manager.state.collect { seen += it.micMuted } }
        runCurrent()
        r.engine.fullReconnect()
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        // Racing the engine's own republish is what must not happen.
        assertEquals(1, r.engine.calls.count { it == "mic:true" })
        // The publication comes back closed: now, and only now, the manager opens it.
        r.engine.republish(muted = true)
        runCurrent()
        assertEquals(2, r.engine.calls.count { it == "mic:true" })
        assertTrue(r.engine.micOn)
        assertTrue(seen.none { it }, "muted at some point: $seen")
    }

    @Test
    fun `a full reconnect that republishes the microphone open needs nothing from the manager`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.fullReconnect()
        r.engine.republish(muted = false)
        runCurrent()
        // Opened once more for real once published (idempotent: it also lifts a device mute).
        assertEquals(2, r.engine.calls.count { it == "mic:true" })
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `a full reconnect of a call the user muted closes what comes back, and shows muted`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.fullReconnect()
        r.engine.republish(muted = false) // the engine republishes it open on its own
        runCurrent()
        assertFalse(r.engine.micOn)
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `muting while the join is pending never opens the microphone at all`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        r.manager.toggleMic()
        runCurrent()
        assertTrue("mic:true" !in r.engine.calls)
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `a late failure of the room left does not mute the room joined since`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val a = r.engine
        a.micGate = CompletableDeferred()
        a.micOpens = false
        r.manager.toggleMic() // closes
        runCurrent()
        r.manager.toggleMic() // opens: held in flight, will fail
        runCurrent()
        r.manager.join("r2", "Détente", micAllowed = true)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        a.micGate!!.complete(Unit)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertEquals("r2", r.manager.state.value.roomId)
    }

    @Test
    fun `a removal while the same person is in another room is another device`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.rooms = ok(
            RoomsResponse(
                listOf(
                    ChatRoom("r1", "Atelier", canJoin = true, canManage = false),
                    ChatRoom("r2", "Détente", canJoin = true, canManage = false, participants = listOf(ChatRoomParticipant("u1", name = "Ada"))),
                ),
            ),
        )
        r.engine.emit(EngineEvent.Closed(CallProblem.Removed))
        runCurrent()
        assertEquals(CallProblem.OtherDevice, r.manager.state.value.problem)
    }

    @Test
    fun `a removal the rooms do not explain yet is asked about again, and corrected when the move shows up`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        // The server cut the call before listing the person in the other room.
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = false))))
        r.engine.emit(EngineEvent.Closed(CallProblem.Removed))
        runCurrent()
        assertEquals(CallProblem.Removed, r.manager.state.value.problem)
        testScheduler.advanceTimeBy(800)
        runCurrent()
        assertEquals(CallProblem.Removed, r.manager.state.value.problem)
        r.api.rooms = ok(
            RoomsResponse(
                listOf(
                    ChatRoom("r1", "Atelier", canJoin = true, canManage = false),
                    ChatRoom("r2", "Détente", canJoin = true, canManage = false, participants = listOf(ChatRoomParticipant("u1"))),
                ),
            ),
        )
        testScheduler.advanceTimeBy(1_600) // 0.7 s, then 1.5 s later: 2.2 s in all
        runCurrent()
        assertEquals(CallProblem.OtherDevice, r.manager.state.value.problem)
    }

    @Test
    fun `a removal nothing ever explains stays the neutral one, after three more reads`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = false))))
        r.engine.emit(EngineEvent.Closed(CallProblem.Removed))
        testScheduler.advanceTimeBy(10_000)
        runCurrent()
        assertEquals(CallProblem.Removed, r.manager.state.value.problem)
    }

    // The second review: outages, device mute, joining.

    @Test
    fun `muting during a LiveKit outage while talking leaves no sound after the return`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.sending)
        r.engine.drop()
        runCurrent()
        r.manager.toggleMic()
        runCurrent()
        r.engine.back()
        r.engine.republish(muted = false) // LiveKit republishes it open on its own
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.sending)
    }

    @Test
    fun `muting then unmuting during an outage gives sound after the return, and nothing is opened during it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.drop()
        runCurrent()
        r.manager.toggleMic() // mute
        runCurrent()
        val opensBefore = r.engine.calls.count { it == "mic:true" }
        r.manager.toggleMic() // unmute: the engine is down, only the state changes
        runCurrent()
        assertEquals(opensBefore, r.engine.calls.count { it == "mic:true" })
        assertFalse(r.manager.state.value.micMuted)
        r.engine.back()
        r.engine.republish(muted = false)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
    }

    @Test
    fun `a microphone that was closed before the outage and opened during it opens at the return`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.drop()
        runCurrent()
        r.manager.toggleMic() // opens: down, only the state changes
        runCurrent()
        assertFalse(r.engine.sending)
        r.engine.back()
        runCurrent()
        assertTrue(r.engine.sending)
    }

    @Test
    fun `a republish that never comes is replaced by an opening after 25 seconds`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.fullReconnect()
        runCurrent()
        testScheduler.advanceTimeBy(REPUBLISH_WAIT_MS - 1_000)
        runCurrent()
        assertFalse(r.engine.sending)
        testScheduler.advanceTimeBy(2_000)
        runCurrent()
        assertTrue(r.engine.sending)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `the wait for a republish of an earlier reconnect does not open a microphone closed since`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.fullReconnect()
        runCurrent()
        r.manager.toggleMic() // mute while waiting
        runCurrent()
        testScheduler.advanceTimeBy(REPUBLISH_WAIT_MS + 1_000)
        runCurrent()
        assertFalse(r.engine.sending)
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `muting and unmuting while joining only changes the state, and the join applies it`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        r.manager.toggleMic()
        r.manager.toggleMic()
        assertEquals(emptyList<FakeRoomEngine>(), r.engines)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
        assertEquals(1, r.engine.calls.count { it.startsWith("mic:") })
    }

    @Test
    fun `the noise reduction is on by default and the engine is told before it connects`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.manager.state.value.noiseReduction)
        val calls = r.engine.calls
        assertTrue(calls.indexOf("noise:true") < calls.indexOfFirst { it.startsWith("connect:") })
    }

    @Test
    fun `a stored off setting is the one a new call starts with`() = runTest(StandardTestDispatcher()) {
        val r = Rig(this, MutableStateFlow(session), MemoryNoiseReduction(enabled = false))
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertFalse(r.manager.state.value.noiseReduction)
        assertEquals(false, r.engine.noise)
    }

    @Test
    fun `the switch applies during the call, is remembered, and leaves the microphone as it was`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.sending)
        r.manager.setNoiseReduction(false)
        runCurrent()
        assertFalse(r.manager.state.value.noiseReduction)
        assertFalse(r.noise.enabled)
        assertEquals(false, r.engine.noise)
        assertTrue(r.engine.sending)
        // Closed microphone: the switch changes the setting, never the microphone.
        r.manager.toggleMic()
        runCurrent()
        val micCalls = r.engine.calls.count { it.startsWith("mic:") }
        r.manager.setNoiseReduction(true)
        runCurrent()
        assertEquals(true, r.engine.noise)
        assertEquals(micCalls, r.engine.calls.count { it.startsWith("mic:") })
        assertFalse(r.engine.sending)
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `a change the engine refuses goes back to the previous setting, says so and keeps the microphone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.sending)
        r.engine.noiseFails = true
        r.manager.setNoiseReduction(false)
        runCurrent()
        val s = r.manager.state.value
        assertTrue(s.noiseReduction)
        assertTrue(r.noise.enabled)
        assertEquals(CallNotice.NoiseFailed, s.notice)
        assertFalse(s.micMuted)
        assertTrue(r.engine.sending)
    }

    // ---- a camera lost with the app still in front (a very short absence), and a microphone nothing carries

    private fun TestScope.camLost(r: Rig) {
        r.engine.emit(EngineEvent.CameraError)
        runCurrent()
    }

    private fun Rig.cameraOpens() = engine.calls.count { it == "camera:true" }

    @Test
    fun `a camera cut by a short absence is opened again with no notice and the button stays on`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        camLost(r)
        assertFalse(r.engine.filming)
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.manager.state.value.cameraBusy)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertTrue(r.engine.filming)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `the tries go on while the screen comes back, and only a failure of all says so`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.cameraResults += listOf(CameraResult.Failed, CameraResult.On)
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + CAMERA_REOPEN_GAP_MS + 10)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
        assertNull(r.manager.state.value.notice)
        // And when every try fails: off, with the notice, nothing filming, bounded tries.
        val r2 = joined()
        cameraOn(r2)
        r2.engine.cameraResult = CameraResult.Failed
        camLost(r2)
        advanceTimeBy(60_000)
        runCurrent()
        assertFalse(r2.manager.state.value.camera)
        assertFalse(r2.manager.state.value.cameraBusy)
        assertEquals(CallNotice.CameraFailed, r2.manager.state.value.notice)
        assertFalse(r2.engine.filming)
        assertEquals(1 + CAMERA_REOPEN_TRIES, r2.cameraOpens())
    }

    @Test
    fun `an off while the tries run ends off with no notice and nothing filming`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        camLost(r)
        val gate = CompletableDeferred<Unit>()
        r.engine.cameraGate = gate
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        assertTrue(r.manager.state.value.cameraBusy)
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        r.engine.cameraGate = null
        advanceTimeBy(60_000)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertNull(r.manager.state.value.notice)
        assertFalse(r.engine.filming)
        assertEquals(2, r.cameraOpens())
    }

    @Test
    fun `leaving the front while the tries run cancels them, and the camera comes back with the front`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.cameraResult = CameraResult.Failed
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        r.front.value = false
        runCurrent()
        advanceTimeBy(60_000)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertNull(r.manager.state.value.notice)
        assertFalse(r.engine.filming)
        assertEquals(2, r.cameraOpens())
        r.engine.cameraResult = CameraResult.On
        r.front.value = true
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `leaving the call while the tries run leaves nothing open`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.cameraResult = CameraResult.Failed
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        r.manager.leave()
        advanceTimeBy(60_000)
        runCurrent()
        assertFalse(r.engine.filming)
        assertEquals(2, r.cameraOpens())
    }

    @Test
    fun `a camera lost again soon after the reopening is not reopened again, a later loss is`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        assertTrue(r.engine.filming)
        assertEquals(2, r.cameraOpens())
        // Android cuts it again at once: no new round, the camera is shown off with the notice.
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        assertEquals(2, r.cameraOpens())
        assertFalse(r.manager.state.value.camera)
        assertEquals(CallNotice.CameraFailed, r.manager.state.value.notice)
        assertFalse(r.engine.filming)
        // Started again by the user, later: a loss gets its round again.
        advanceTimeBy(CAMERA_REOPEN_QUIET_MS + 1)
        r.manager.dismissNotice()
        cameraOn(r)
        camLost(r)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + 1)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `a microphone the engine says is open but publishes nothing is opened again, then shown muted with the notice`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        // The publication goes away without anyone saying so, and the engine no longer manages to publish.
        r.engine.publishNothing = true
        r.engine.published = false
        r.engine.snapshotLocal(muted = false, hasMic = false)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        advanceTimeBy(MIC_VERIFY_MS * MIC_VERIFY_CHECKS + 100)
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertEquals(CallNotice.MicFailed, r.manager.state.value.notice)
        assertFalse(r.engine.sending)
        assertEquals(listOf("mic:true", "mic:true", "mic:true", "mic:false"), r.engine.calls.filter { it.startsWith("mic:") })
    }

    @Test
    fun `a microphone that gets published at the second try stays open, with no notice`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        r.engine.publishNothing = true
        r.engine.published = false
        r.engine.snapshotLocal(muted = false, hasMic = false)
        runCurrent()
        advanceTimeBy(MIC_VERIFY_MS - 100)
        r.engine.publishNothing = false
        advanceTimeBy(200)
        runCurrent()
        advanceTimeBy(60_000)
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertNull(r.manager.state.value.notice)
        assertTrue(r.engine.sending)
    }

    @Test
    fun `a microphone that is published, or one the user closed, is left alone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(1, r.engine.calls.count { it == "mic:true" })
        assertFalse(r.manager.state.value.micMuted)
        r.manager.toggleMic()
        runCurrent()
        advanceTimeBy(60_000)
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertNull(r.manager.state.value.notice)
    }

    // ---- a call that says connected and carries nothing

    private fun TestScope.stuckFor(seconds: Int) {
        advanceTimeBy(seconds * 1_000L)
        runCurrent()
    }

    @Test
    fun `a microphone that sends nothing is repaired by rejoining, shown as reconnecting, and all is kept`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val phases = mutableListOf<CallPhase>()
        backgroundScope.launch(kotlinx.coroutines.test.UnconfinedTestDispatcher(testScheduler)) { r.manager.state.collect { phases += it.phase } }
        r.engine.stuck = true
        stuckFor(14)
        assertEquals(2, r.engines.size)
        assertTrue(r.engines[0].calls.contains("disconnect"))
        assertTrue(phases.contains(CallPhase.Reconnecting))
        // Never "Connecté" between the old engine's end and the new one's connection.
        val firstBack = phases.indexOf(CallPhase.Reconnecting)
        assertEquals(CallPhase.Connected, phases.last())
        assertEquals(CallPhase.Connected, phases[firstBack - 1])
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
        assertNull(r.manager.state.value.notice)
        // Two joins asked of the server, one room.
        assertEquals(listOf("join:r1", "join:r1"), r.api.sent.filter { it.startsWith("join") })
    }

    @Test
    fun `a closed microphone stays closed through the repair`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        // Others are open and nothing at all arrives on this connection: one silent rejoin, with the microphone still closed.
        r.configure = { it.othersOpen = 1 }
        r.engine.othersOpen = 1
        r.engine.remoteSilent = true
        stuckFor(14)
        assertEquals(2, r.engines.size)
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.sending)
        assertFalse(r.engines.last().calls.contains("mic:true"))
    }

    @Test
    fun `the repair keeps the sound off, the camera, the volumes and the route`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2")))))
        runCurrent()
        cameraOn(r)
        r.manager.setVolume("u2", 0.4f)
        r.manager.selectRoute(RouteKind.Speaker)
        r.manager.toggleDeafen()
        runCurrent()
        // The camera sends nothing and the server's list, read twice since it was turned on, says no camera here.
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", camera = false))))))
        r.engine.stuck = true
        r.tick()
        runCurrent()
        r.tick()
        runCurrent()
        stuckFor(20)
        assertEquals(2, r.engines.size)
        assertTrue(r.manager.state.value.deafened)
        assertTrue(r.manager.state.value.micMuted)
        assertTrue(r.engine.isDeaf)
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
        assertEquals(0.4f, r.engine.volumes["u2"])
        assertEquals(RouteKind.Speaker, r.engine.route)
        assertEquals(true, r.api.presenceSent.last().second)
    }

    @Test
    fun `after two repairs the call says the truth with a notice, and does not rejoin again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.stuck = true }
        r.engine.stuck = true
        stuckFor(120)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        stuckFor(300)
        assertEquals(3, r.engines.size)
        // The button: rejoin by hand, the notice goes, a new engine, and all starts over.
        r.configure = {}
        r.manager.rejoin()
        runCurrent()
        assertEquals(4, r.engines.size)
        assertNull(r.manager.state.value.notice)
        stuckFor(60)
        assertEquals(4, r.engines.size)
    }

    @Test
    fun `nothing is repaired without network, in a phone call, or while joining`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.stuck = true
        r.online.value = false
        stuckFor(60)
        assertEquals(1, r.engines.size)
        r.online.value = true
        runCurrent()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        stuckFor(60)
        assertEquals(1, r.engines.size)
        // Joining: the health is not read before the connection.
        val j = rig()
        j.manager.join("r1", "Atelier", true)
        assertEquals(0, j.engines.size)
    }

    @Test
    fun `a call that carries sound is left alone for a long time`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.othersOpen = 1 }
        stuckFor(600)
        assertEquals(1, r.engines.size)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `published but silent, someone's microphone that never sends, is one rejoin and no notice`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.configure = { it.othersOpen = 1; it.remoteSilent = true }
        r.engine.othersOpen = 1
        r.engine.remoteSilent = true
        stuckFor(600)
        assertEquals(2, r.engines.size)
        assertNull(r.manager.state.value.notice)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `a frozen browser, nothing more from someone who did speak, does not rejoin a healthy call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.othersOpen = 1
        stuckFor(5)
        r.engine.remoteSilent = true
        stuckFor(600)
        assertEquals(1, r.engines.size)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `a camera on and watched by nobody sends nothing and the call is left alone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        cameraOn(r)
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", camera = true))))))
        r.engine.stuck = true
        r.tick()
        runCurrent()
        r.tick()
        runCurrent()
        stuckFor(600)
        assertEquals(1, r.engines.size)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `the notice stays while the phone only receives, and goes when our own packets flow again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.stuck = true }
        r.engine.stuck = true
        stuckFor(120)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.engine.othersOpen = 1
        stuckFor(120)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.engine.stuck = false
        stuckFor(5)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `the notice goes when the user closes the microphone that was failing to send`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.stuck = true }
        r.engine.stuck = true
        stuckFor(120)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.manager.toggleMic()
        stuckFor(5)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `after the notice, closing the microphone and opening it again still stuck is repaired anew, then the notice again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.stuck = true }
        r.engine.stuck = true
        stuckFor(120)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.manager.toggleMic()
        stuckFor(5)
        assertNull(r.manager.state.value.notice)
        r.manager.toggleMic()
        stuckFor(120)
        assertEquals(5, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
    }

    @Test
    fun `microphone closed and camera on with no server event, the app reads the list itself and repairs`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        cameraOn(r)
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", camera = false))))))
        r.engine.stuck = true
        stuckFor(25)
        assertEquals(2, r.engines.size)
    }

    @Test
    fun `an unwatched camera makes at most one pair of reads every thirty seconds`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        cameraOn(r)
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", camera = true))))))
        r.engine.stuck = true
        val before = r.api.roomsAsked
        stuckFor(600)
        assertEquals(1, r.engines.size)
        // Twenty windows of thirty seconds, two reads each, at most.
        assertTrue(r.api.roomsAsked - before <= 40)
    }

    @Test
    fun `a good repair followed by quiet is not repaired again, even with the server's list still late`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", muted = true))))))
        r.engine.stuck = true
        stuckFor(14)
        assertEquals(2, r.engines.size)
        // The list says muted a while longer, and the new microphone sends: nothing more happens.
        r.tick()
        runCurrent()
        stuckFor(600)
        assertEquals(2, r.engines.size)
        assertNull(r.manager.state.value.notice)
    }

    // ---- the repair and the user's hand

    /** A rejoin held while the server is asked for the grant: the time in which the user goes on tapping. */
    private fun TestScope.rejoining(r: Rig): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        r.api.joinGate = gate
        r.manager.rejoin()
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        return gate
    }

    private fun TestScope.finish(gate: CompletableDeferred<Unit>) {
        gate.complete(Unit)
        runCurrent()
    }

    private fun Rig.joins() = api.sent.count { it.startsWith("join") }

    @Test
    fun `leaving, signing out or entering another room while the statistics are read wins over the repair`() = runTest(StandardTestDispatcher()) {
        for (way in 0..2) {
            val r = joined()
            r.engine.stuck = true
            stuckFor(10)
            // The reading that would decide the repair is under way.
            val gate = CompletableDeferred<Unit>()
            r.engine.healthGate = gate
            stuckFor(1)
            when (way) {
                0 -> r.manager.leave()
                1 -> r.auth.value = AuthState.SignedOut
                else -> r.manager.join("r2", "Autre", true)
            }
            runCurrent()
            finish(gate)
            stuckFor(5)
            assertEquals(if (way == 2) listOf("join:r1", "join:r2") else listOf("join:r1"), r.api.sent.filter { it.startsWith("join") })
            assertEquals(if (way == 2) "r2" else null, r.manager.state.value.roomId)
        }
    }

    @Test
    fun `leaving or entering another room during a rejoin wins`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = rejoining(r)
        r.manager.leave()
        finish(gate)
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
        assertEquals(1, r.engines.size)
        val q = joined()
        val other = rejoining(q)
        q.manager.join("r2", "Autre", true)
        finish(other)
        assertEquals("r2", q.manager.state.value.roomId)
        assertEquals(CallPhase.Connected, q.manager.state.value.phase)
        assertEquals(2, q.engines.size)
        // And the call that follows can be joined again.
        q.manager.rejoin()
        runCurrent()
        assertEquals(3, q.engines.size)
    }

    @Test
    fun `a microphone closed while the statistics were read is not repaired`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.stuck = true
        stuckFor(10)
        val gate = CompletableDeferred<Unit>()
        r.engine.healthGate = gate
        stuckFor(1)
        r.manager.toggleMic()
        runCurrent()
        finish(gate)
        stuckFor(60)
        assertEquals(1, r.engines.size)
    }

    @Test
    fun `two rejoins at once are one`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = rejoining(r)
        r.manager.rejoin()
        r.manager.rejoin(byUser = false)
        runCurrent()
        finish(gate)
        assertEquals(2, r.joins())
        assertEquals(2, r.engines.size)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `a microphone closed during a rejoin is never opened by it, one opened then is open`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = rejoining(r)
        r.manager.toggleMic()
        finish(gate)
        stuckFor(30)
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.calls.contains("mic:true"))
        assertFalse(r.engine.sending)
        val again = rejoining(r)
        r.manager.toggleMic()
        finish(again)
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
        // While the new engine connects, too.
        val connecting = CompletableDeferred<Unit>()
        r.configure = { it.connectGate = connecting }
        r.manager.rejoin()
        runCurrent()
        r.manager.toggleMic()
        runCurrent()
        finish(connecting)
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.calls.contains("mic:true"))
    }

    @Test
    fun `the sound turned off or on during a rejoin is what the new connection gets`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = rejoining(r)
        r.manager.toggleDeafen()
        finish(gate)
        assertTrue(r.engine.isDeaf)
        assertFalse(r.engine.calls.contains("mic:true"))
        val again = rejoining(r)
        r.manager.toggleDeafen()
        finish(again)
        assertFalse(r.engine.isDeaf)
        assertTrue(r.engine.sending)
    }

    @Test
    fun `a camera turned off during a rejoin stays off, one turned on then films`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        val gate = rejoining(r)
        r.manager.toggleCamera(true)
        finish(gate)
        stuckFor(30)
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertFalse(r.engine.calls.contains("camera:true"))
        val connecting = CompletableDeferred<Unit>()
        r.configure = { it.connectGate = connecting }
        r.manager.rejoin()
        runCurrent()
        r.manager.toggleCamera(true)
        runCurrent()
        // Not before the connection is there.
        assertFalse(r.engine.calls.contains("camera:true"))
        finish(connecting)
        assertTrue(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `no camera is opened in the background by a rejoin, it comes back with the front`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        val gate = rejoining(r)
        r.front.value = false
        runCurrent()
        finish(gate)
        stuckFor(5)
        assertFalse(r.engine.calls.contains("camera:true"))
        r.front.value = true
        runCurrent()
        assertTrue(r.engine.filming)
        // Joined again while in the background: remembered all the same.
        r.front.value = false
        runCurrent()
        r.manager.rejoin()
        runCurrent()
        assertFalse(r.engine.calls.contains("camera:true"))
        r.front.value = true
        runCurrent()
        assertTrue(r.engine.filming)
        assertTrue(r.manager.state.value.camera)
    }

    @Test
    fun `a phone call that ends during a rejoin gives the microphone back, one that begins then takes it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        // The phone call is over when the new engine is there, and no event ever says so.
        r.manager.rejoin()
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
        // One goes on: closed until its end, which the new engine tells.
        r.configure = { it.taken = true }
        r.manager.rejoin()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.calls.contains("mic:true"))
        r.engine.stuck = true
        stuckFor(60)
        assertEquals(3, r.engines.size)
        r.engine.stuck = false
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertTrue(r.engine.sending)
        // A microphone the user had closed is not opened by any of it.
        r.manager.toggleMic()
        runCurrent()
        r.manager.rejoin()
        runCurrent()
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertFalse(r.engine.calls.contains("mic:true"))
    }

    @Test
    fun `a phone call that begins and ends while the new engine connects gives the microphone back`() = runTest(StandardTestDispatcher()) {
        for (closes in listOf(false, true)) {
            val r = joined()
            val connecting = CompletableDeferred<Unit>()
            r.configure = { it.connectGate = connecting }
            r.manager.rejoin()
            runCurrent()
            r.engine.emit(EngineEvent.AudioFocus(lost = true))
            runCurrent()
            assertTrue(r.manager.state.value.micMuted)
            r.engine.emit(EngineEvent.AudioFocus(lost = false))
            runCurrent()
            if (closes) r.manager.toggleMic()
            finish(connecting)
            assertEquals(closes, r.manager.state.value.micMuted)
            assertEquals(!closes, r.engine.sending)
        }
    }

    @Test
    fun `a phone call heard by an engine that could not connect, over before the next one, gives the microphone back`() = runTest(StandardTestDispatcher()) {
        for (closes in listOf(false, true)) {
            val r = joined()
            val connecting = CompletableDeferred<Unit>()
            r.configure = {
                it.connectGate = connecting
                it.connectError = IOException("held back")
            }
            r.manager.rejoin()
            runCurrent()
            r.engine.emit(EngineEvent.AudioFocus(lost = true))
            runCurrent()
            // Opened in spite of the phone call, then closed: the user's own wish.
            if (closes) repeat(2) { r.manager.toggleMic() }
            r.configure = {}
            finish(connecting)
            stuckFor(2)
            assertEquals(3, r.engines.size)
            assertEquals(CallPhase.Connected, r.manager.state.value.phase)
            assertEquals(closes, r.manager.state.value.micMuted)
            assertEquals(!closes, r.engine.sending)
            // And the call is watched again.
            if (!closes) {
                r.engine.stuck = true
                stuckFor(14)
                assertEquals(4, r.engines.size)
            }
        }
    }

    @Test
    fun `a phone call that begins and ends while LiveKit reconnects gives the microphone back`() = runTest(StandardTestDispatcher()) {
        for (closes in listOf(false, true)) {
            val r = joined()
            r.engine.drop()
            runCurrent()
            r.engine.emit(EngineEvent.AudioFocus(lost = true))
            runCurrent()
            r.engine.emit(EngineEvent.AudioFocus(lost = false))
            runCurrent()
            // The engine is down and still has the microphone closed: what it says meanwhile is not the user's wish.
            r.engine.snapshotLocal()
            runCurrent()
            assertFalse(r.manager.state.value.micMuted)
            if (closes) r.manager.toggleMic()
            runCurrent()
            r.engine.emit(EngineEvent.State(true))
            r.engine.snapshotLocal()
            runCurrent()
            assertEquals(closes, r.manager.state.value.micMuted)
            assertEquals(!closes, r.engine.sending)
        }
    }

    @Test
    fun `a microphone opened during a phone call stays open when the call is joined again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        r.manager.toggleMic()
        val connecting = CompletableDeferred<Unit>()
        r.configure = {
            it.connectGate = connecting
            it.taken = true
        }
        r.manager.rejoin()
        runCurrent()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        finish(connecting)
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.sending)
    }

    @Test
    fun `the notice names the camera when the microphone passes`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u1", name = "Moi", camera = false))))))
        r.configure = { it.camStuck = true }
        r.engine.camStuck = true
        cameraOn(r)
        stuckFor(200)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckCamera, r.manager.state.value.notice)
        assertTrue(r.engine.sending)
        r.manager.toggleCamera(true)
        stuckFor(3)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `an answer of the old engine that never comes does not hold the new one back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val held = CompletableDeferred<Unit>()
        r.engine.micGate = held
        r.manager.toggleMic()
        r.manager.toggleMic()
        runCurrent()
        r.configure = { it.stuck = true }
        r.manager.rejoin()
        runCurrent()
        stuckFor(12)
        // The new connection is judged, though the old engine still has two changes in flight.
        assertEquals(3, r.engines.size)
        finish(held)
        stuckFor(12)
        assertEquals(4, r.engines.size)
    }

    // ---- what is judged, and what is said

    @Test
    fun `a camera that sends does not hide a stuck microphone nor take its notice away`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.micStuck = true }
        r.engine.micStuck = true
        cameraOn(r)
        stuckFor(120)
        assertEquals(3, r.engines.size)
        assertTrue(r.engine.filming)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        stuckFor(300)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
    }

    @Test
    fun `statistics that cannot be read for a while neither take the notice away nor start the repairs again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.configure = { it.stuck = true }
        r.engine.stuck = true
        stuckFor(120)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.engine.healthFails = true
        stuckFor(5)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
        r.engine.healthFails = false
        stuckFor(120)
        assertEquals(3, r.engines.size)
        // Nor does a short cut of the network.
        r.online.value = false
        stuckFor(5)
        r.online.value = true
        stuckFor(120)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
    }

    @Test
    fun `late statistics after a repair do not start the count again, the notice comes`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        // Each new connection cannot be read at first.
        r.configure = {
            it.stuck = true
            it.healthFails = true
            backgroundScope.launch {
                kotlinx.coroutines.delay(4_500)
                it.healthFails = false
            }
        }
        r.engine.stuck = true
        stuckFor(200)
        assertEquals(3, r.engines.size)
        assertEquals(CallNotice.StuckMic, r.manager.state.value.notice)
    }

    @Test
    fun `a phone that slept starts the wait again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.stuck = true
        stuckFor(9)
        r.slept += 600_000
        stuckFor(9)
        // Nine seconds before, nine after, and the time asleep proves nothing.
        assertEquals(1, r.engines.size)
        r.engine.stuck = false
        stuckFor(60)
        assertEquals(1, r.engines.size)
    }

    @Test
    fun `a room list that fails is asked once every thirty seconds, no more`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        cameraOn(r)
        r.api.rooms = failure(502, "chat_rooms_unreachable")
        r.engine.stuck = true
        val before = r.api.roomsAsked
        stuckFor(600)
        assertTrue(r.api.roomsAsked - before in 1..20)
        assertEquals(1, r.engines.size)
    }

    @Test
    fun `a sharing of the phone's screen ended by a rejoin is told, and none is ended by the others' silence`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        r.manager.startShare(Intent())
        runCurrent()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true, muted = true, sharing = true)), listOf(RoomShare("u1", "u1", "Moi", true)))))
        runCurrent()
        assertTrue(r.manager.state.value.sharing)
        r.engine.othersOpen = 1
        r.engine.remoteSilent = true
        stuckFor(60)
        assertEquals(1, r.engines.size)
        val gate = rejoining(r)
        assertFalse(r.manager.state.value.sharing)
        assertTrue(r.manager.state.value.shares.isEmpty())
        // A consent given meanwhile cannot be used: said too.
        r.manager.dismissNotice()
        r.manager.startShare(Intent())
        assertEquals(CallNotice.ShareFailed, r.manager.state.value.notice)
        finish(gate)
        assertFalse(r.engine.sharing)
        r.manager.startShare(Intent())
        runCurrent()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true, muted = true, sharing = true)))))
        runCurrent()
        r.manager.rejoin()
        runCurrent()
        assertEquals(CallNotice.ShareStopped, r.manager.state.value.notice)
    }

    @Test
    fun `someone who only listens is not told again at each rejoin`() = runTest(StandardTestDispatcher()) {
        val r = joined(micAllowed = false)
        r.manager.dismissNotice()
        r.manager.rejoin()
        runCurrent()
        r.engine.emit(EngineEvent.Notice(CallNotice.MicDenied))
        runCurrent()
        assertNull(r.manager.state.value.notice)
    }

    // ---- what the new connection gets

    @Test
    fun `the volumes and the output of the last tap go to the new connection, an output never chosen is left to the phone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Routes(listOf(AudioRoute(RouteKind.Earpiece, "Ecouteur", true))))
        r.manager.setVolume("u2", 0.4f)
        runCurrent()
        val gate = rejoining(r)
        r.manager.setVolume("u2", 0f)
        finish(gate)
        assertEquals(0f, r.engine.volumes["u2"])
        assertNull(r.engine.route)
        r.manager.selectRoute(RouteKind.Earpiece)
        val again = rejoining(r)
        r.manager.selectRoute(RouteKind.Speaker)
        finish(again)
        assertEquals(RouteKind.Speaker, r.engine.route)
    }

    @Test
    fun `the pictures are made again for the new connection, once it is there`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val first = r.manager.state.value.connection
        val connecting = CompletableDeferred<Unit>()
        r.configure = { it.connectGate = connecting }
        r.manager.rejoin()
        runCurrent()
        assertEquals(first, r.manager.state.value.connection)
        finish(connecting)
        assertTrue(r.manager.state.value.connection > first)
        // A leave and another room is another one still.
        r.manager.leave()
        r.manager.join("r2", "Autre", true)
        runCurrent()
        assertTrue(r.manager.state.value.connection > first + 1)
    }

    @Test
    fun `a rejoin tries again when the network fails for a moment, and says the reason when it is refused`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.joinFailures += IOException("offline")
        r.manager.rejoin()
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        stuckFor(2)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertTrue(r.engine.sending)
        // A token the audio server refuses: another one is asked for each time, then the call is over and says so.
        r.configure = { it.connectError = IllegalStateException("token expired") }
        val before = r.joins()
        r.manager.rejoin()
        stuckFor(10)
        assertEquals(3, r.joins() - before)
        assertEquals(CallPhase.Failed, r.manager.state.value.phase)
        assertEquals(CallProblem.Unreachable, r.manager.state.value.problem)
        assertTrue(r.engines.drop(2).all { "disconnect" in it.calls })
        // Refused by the server: at once.
        r.configure = {}
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        r.api.join = failure(403, "chat_room_forbidden")
        r.manager.rejoin()
        runCurrent()
        assertEquals(CallProblem.Forbidden, r.manager.state.value.problem)
        // Nothing of the rejoin that failed is left: entering again works, and can be repaired.
        r.api.join = ok(ChatRoomJoin("wss://rtc.example.test", "jwt", "u1"))
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        r.manager.rejoin()
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertTrue(r.engine.sending)
    }

    // ---- crossed-out headphones (chat.roomPresence)

    @Test
    fun `turning the sound off shows at once on the own tile and tells the room, on again too`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2")))))
        runCurrent()
        r.manager.toggleDeafen()
        // At once, before the server answered anything.
        assertTrue(r.manager.state.value.me!!.deafened)
        assertTrue(r.manager.state.value.deafened)
        runCurrent()
        assertEquals(listOf("r1" to true), r.api.presenceSent)
        // The engine's next reading keeps it.
        r.engine.snapshotLocal()
        runCurrent()
        assertTrue(r.manager.state.value.me!!.deafened)
        r.manager.toggleDeafen()
        assertFalse(r.manager.state.value.me!!.deafened)
        runCurrent()
        assertEquals(listOf("r1" to true, "r1" to false), r.api.presenceSent)
    }

    @Test
    fun `the microphone button that brings the sound back tells the room`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        r.manager.toggleMic()
        runCurrent()
        assertEquals(listOf(true, false), r.api.presenceSent.map { it.second })
    }

    @Test
    fun `a 404 is asked again a few times, then dropped with no notice, and the button already acted`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.presenceAnswers = listOf(failure(404, "chat_not_found"))
        r.manager.toggleDeafen()
        runCurrent()
        advanceTimeBy(PRESENCE_RETRY_MS * 10)
        runCurrent()
        assertEquals(PRESENCE_TRIES, r.api.presenceSent.size)
        assertNull(r.manager.state.value.notice)
        assertTrue(r.manager.state.value.deafened)
        assertTrue(r.engine.isDeaf)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `a 404 that the server stops giving is not asked again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.presenceAnswers = listOf(failure(404, "chat_not_found"), ok(OkResponse()))
        r.manager.toggleDeafen()
        runCurrent()
        advanceTimeBy(PRESENCE_RETRY_MS * 10)
        runCurrent()
        assertEquals(2, r.api.presenceSent.size)
    }

    @Test
    fun `any other failure is not asked again and says nothing`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.presenceAnswers = listOf(failure(429, "rate_limited"))
        r.manager.toggleDeafen()
        runCurrent()
        advanceTimeBy(PRESENCE_RETRY_MS * 10)
        runCurrent()
        assertEquals(1, r.api.presenceSent.size)
        assertNull(r.manager.state.value.notice)
        assertTrue(r.manager.state.value.deafened)
    }

    @Test
    fun `when answers cross the last wish is the one sent`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        // On then off before anything left: the first wish is replaced, never sent after the last.
        r.manager.toggleDeafen()
        r.manager.toggleDeafen()
        r.manager.toggleDeafen()
        runCurrent()
        advanceTimeBy(PRESENCE_RETRY_MS * 10)
        runCurrent()
        assertEquals(true, r.api.presenceSent.last().second)
        assertTrue(r.manager.state.value.deafened)
    }

    @Test
    fun `a sound turned off before the connection is told once connected, and after each reconnection`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        // Still joining: nothing to tell yet.
        r.manager.toggleDeafen()
        assertTrue(r.api.presenceSent.isEmpty())
        runCurrent()
        assertEquals(listOf("r1" to true), r.api.presenceSent)
        r.engine.fullReconnect()
        runCurrent()
        assertEquals(listOf("r1" to true, "r1" to true), r.api.presenceSent)
    }

    @Test
    fun `a sound that is on is not announced at join or after a reconnection`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.fullReconnect()
        runCurrent()
        assertTrue(r.api.presenceSent.isEmpty())
    }

    @Test
    fun `others turned off by the server's word show crossed-out headphones, and back`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2", muted = true), person("u3")))))
        runCurrent()
        assertTrue(r.manager.state.value.people.none { it.deafened })
        val deaf = { on: Boolean -> ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, participants = listOf(ChatRoomParticipant("u2", name = "Bob", muted = true, deafened = on)))))) }
        r.api.rooms = deaf(true)
        r.tick()
        runCurrent()
        assertEquals(listOf("u2"), r.manager.state.value.people.filter { it.deafened }.map { it.identity })
        assertEquals(SoundBadge.Deafened, r.manager.state.value.people.first { it.identity == "u2" }.soundBadge())
        // The engine's next reading does not lose it.
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2", muted = true), person("u3")))))
        runCurrent()
        assertEquals(listOf("u2"), r.manager.state.value.people.filter { it.deafened }.map { it.identity })
        r.api.rooms = deaf(false)
        r.tick()
        runCurrent()
        assertTrue(r.manager.state.value.people.none { it.deafened })
        assertEquals(SoundBadge.Muted, r.manager.state.value.people.first { it.identity == "u2" }.soundBadge())
    }

    @Test
    fun `leaving drops what was known of the others and a pending announcement`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.api.presenceAnswers = listOf(failure(404, "chat_not_found"))
        r.manager.toggleDeafen()
        runCurrent()
        r.manager.leave()
        advanceTimeBy(PRESENCE_RETRY_MS * 10)
        runCurrent()
        assertEquals(1, r.api.presenceSent.size)
    }

    // ---- camera

    /** Turns the camera on with the permission granted. */
    private fun TestScope.cameraOn(r: Rig) {
        assertNull(r.manager.toggleCamera(hasPermission = true))
        runCurrent()
    }

    @Test
    fun `the camera is off at every join and never remembered`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertFalse(r.manager.state.value.camera)
        cameraOn(r)
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
        r.manager.leave()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engines.last().filming)
        assertFalse(r.engines.last().calls.contains("camera:true"))
    }

    @Test
    fun `without the permission the first tap asks, a yes starts it, a no says so`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val ticket = r.manager.toggleCamera(hasPermission = false)
        assertNotNull(ticket)
        assertFalse(r.engine.calls.contains("camera:true"))
        r.manager.cameraPermission(ticket!!, granted = false)
        assertEquals(CallNotice.CameraDenied, r.manager.state.value.notice)
        assertFalse(r.manager.state.value.camera)
        val again = r.manager.toggleCamera(hasPermission = false)!!
        r.manager.cameraPermission(again, granted = true)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `turning it off stops the capture and the microphone is not touched`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.sending)
        cameraOn(r)
        assertTrue(r.engine.sending)
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
        assertTrue(r.engine.sending)
        assertEquals(listOf("mic:true"), r.engine.calls.filter { it.startsWith("mic:") })
    }

    @Test
    fun `deafening does not touch the camera`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `a start that answers after leaving closes the capture`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = CompletableDeferred<Unit>()
        r.engine.cameraGate = gate
        r.manager.toggleCamera(true)
        runCurrent()
        assertTrue(r.manager.state.value.cameraBusy)
        r.manager.leave()
        gate.complete(Unit)
        runCurrent()
        assertFalse(r.engine.filming)
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `a start in flight shows on, and a tap cancels it and closes the capture`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = CompletableDeferred<Unit>()
        r.engine.cameraGate = gate
        r.manager.toggleCamera(true)
        runCurrent()
        // The button never says off while the camera opens (B2), and the capture is already running.
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.manager.state.value.cameraBusy)
        assertTrue(r.engine.filming)
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertFalse(r.engine.filming)
        gate.complete(Unit)
        runCurrent()
        assertFalse(r.engine.filming)
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `on, off after a moment, on again ends on and filming`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = CompletableDeferred<Unit>()
        r.engine.cameraGate = gate
        r.manager.toggleCamera(true)
        runCurrent()
        r.manager.toggleCamera(true)
        runCurrent()
        r.engine.cameraGate = null
        r.manager.toggleCamera(true)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertTrue(r.engine.filming)
        // And the other way: off at the end leaves nothing filming.
        r.manager.toggleCamera(true)
        runCurrent()
        assertFalse(r.engine.filming)
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `an off while the SDK lost its publication still closes the capture`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.drop()
        runCurrent()
        // The SDK cleared its publications during the reconnection; the capture still runs.
        r.engine.publicationLost = true
        r.engine.snapshotLocal()
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
    }

    @Test
    fun `after a reconnection that republishes nothing the camera is closed at the end of the wait`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.publicationLost = true
        r.engine.drop()
        runCurrent()
        r.engine.back()
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        advanceTimeBy(26_000)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
    }

    @Test
    fun `a capture Android refuses is shown off with a notice and closed`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        assertTrue(r.manager.state.value.camera)
        // The camera cannot be opened again: after the tries it is shown off, with the notice.
        r.engine.cameraResult = CameraResult.Failed
        r.engine.emit(EngineEvent.CameraError)
        runCurrent()
        // Closed at once; the verdict waits a moment for the news that the app left the front.
        assertFalse(r.engine.filming)
        advanceTimeBy(CAMERA_ERROR_GRACE_MS + CAMERA_REOPEN_GAP_MS * CAMERA_REOPEN_TRIES + 100)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertEquals(CallNotice.CameraFailed, r.manager.state.value.notice)
        assertFalse(r.engine.filming)
        // The next start works again.
        r.engine.cameraResult = CameraResult.On
        r.manager.dismissNotice()
        cameraOn(r)
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `a camera Android cut because the app left the front comes back with it, with no notice`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        // Android cuts the camera first; the app hears it left the front 700 ms later.
        r.engine.emit(EngineEvent.CameraError)
        runCurrent()
        assertFalse(r.engine.filming)
        advanceTimeBy(700)
        r.front.value = false
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertNull(r.manager.state.value.notice)
        assertFalse(r.engine.filming)
        r.front.value = true
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `a button tapped off while a camera error waits ends off, with no notice`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.emit(EngineEvent.CameraError)
        runCurrent()
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertNull(r.manager.state.value.notice)
        assertFalse(r.engine.filming)
    }

    @Test
    fun `the camera notice goes once a later start succeeds`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.cameraResult = CameraResult.Failed
        cameraOn(r)
        assertEquals(CallNotice.CameraFailed, r.manager.state.value.notice)
        r.engine.cameraResult = CameraResult.On
        cameraOn(r)
        assertTrue(r.manager.state.value.camera)
        assertNull(r.manager.state.value.notice)
    }

    @Test
    fun `an off then an on while a start is in flight is not closed by the cancelled start`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val gate = CompletableDeferred<Unit>()
        r.engine.cameraGate = gate
        r.manager.toggleCamera(true)
        runCurrent()
        r.engine.cameraGate = null
        // Off and on again with no pause between: the cancelled start must not queue one more off behind the new start.
        r.manager.toggleCamera(true)
        r.manager.toggleCamera(true)
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertFalse(r.manager.state.value.cameraBusy)
        assertTrue(r.engine.filming)
        assertEquals(1, r.engine.calls.count { it == "camera:false" })
    }

    @Test
    fun `a flip is offered only with a second camera`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.flippable = false
        cameraOn(r)
        assertFalse(r.manager.state.value.cameraFlippable)
        r.manager.toggleCamera(true)
        runCurrent()
        r.engine.flippable = true
        cameraOn(r)
        assertTrue(r.manager.state.value.cameraFlippable)
    }

    @Test
    fun `leaving the app while an off is in flight does not bring the camera back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.manager.toggleCamera(true)
        r.front.value = false
        runCurrent()
        r.front.value = true
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
    }

    @Test
    fun `a flip then off then on asks for the front camera again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.manager.flipCamera()
        runCurrent()
        assertFalse(r.manager.state.value.cameraFront)
        r.manager.toggleCamera(true)
        runCurrent()
        cameraOn(r)
        assertTrue(r.manager.state.value.cameraFront)
    }

    @Test
    fun `a permission answered after leaving starts nothing`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val ticket = r.manager.toggleCamera(false)!!
        r.manager.leave()
        r.manager.cameraPermission(ticket, true)
        runCurrent()
        assertFalse(r.engine.calls.contains("camera:true"))
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `the camera goes off when the app leaves the front, the voice stays, and it comes back with the front`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.front.value = false
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
        assertTrue(r.engine.sending)
        r.front.value = true
        runCurrent()
        assertTrue(r.manager.state.value.camera)
        assertTrue(r.engine.filming)
    }

    @Test
    fun `a camera that was off stays off when the app comes back, and one turned off by the user too`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.front.value = false
        runCurrent()
        r.front.value = true
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        cameraOn(r)
        r.manager.toggleCamera(true)
        runCurrent()
        r.front.value = false
        runCurrent()
        r.front.value = true
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
    }

    @Test
    fun `a camera that was on before leaving the front does not come back in another call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.front.value = false
        runCurrent()
        r.manager.leave()
        r.manager.join("r2", "Autre", true)
        runCurrent()
        r.front.value = true
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engines.last().filming)
    }

    @Test
    fun `the refusals leave it off and say why`() = runTest(StandardTestDispatcher()) {
        for ((result, notice) in listOf(
            CameraResult.Unsupported to CallNotice.CameraUnsupported,
            CameraResult.NoCamera to CallNotice.NoCamera,
            CameraResult.Failed to CallNotice.CameraFailed,
            CameraResult.Denied to CallNotice.CameraDenied,
        )) {
            val r = joined()
            r.engine.cameraResult = result
            cameraOn(r)
            assertFalse(r.manager.state.value.camera)
            assertFalse(r.engine.filming)
            assertEquals(notice, r.manager.state.value.notice)
            assertFalse(r.manager.state.value.cameraBusy)
        }
    }

    @Test
    fun `the camera button flips front and back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.manager.flipCamera()
        runCurrent()
        assertFalse(r.manager.state.value.cameraFront)
        assertFalse(r.engine.front)
        assertTrue(r.manager.state.value.camera)
    }

    @Test
    fun `a removal closes the camera`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.emit(EngineEvent.Closed(CallProblem.Removed))
        runCurrent()
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `the camera can be turned off while reconnecting, and a republish that follows is closed again`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        cameraOn(r)
        r.engine.drop()
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        assertNull(r.manager.toggleCamera(true))
        runCurrent()
        assertFalse(r.manager.state.value.camera)
        assertFalse(r.engine.filming)
        // The SDK republishes the camera it had before the off: it is closed again, never left filming under an "off".
        r.engine.back()
        r.engine.filming = true
        r.engine.snapshotLocal()
        runCurrent()
        assertFalse(r.engine.filming)
        assertFalse(r.manager.state.value.camera)
    }

    @Test
    fun `a failed noise change never touches the microphone being muted`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.noiseFails = true
        r.manager.setNoiseReduction(false)
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.sending)
        assertEquals(listOf("mic:true", "mic:false"), r.engine.calls.filter { it.startsWith("mic:") })
    }
}
